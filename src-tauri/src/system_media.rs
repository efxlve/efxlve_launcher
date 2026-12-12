//! System media sessions from other apps (Windows SMTC, Linux MPRIS).
//!
//! The launcher's own pages are filtered out: the overlay only offers the
//! browser or desktop player that is playing elsewhere. The card is read-only
//! metadata plus the transport commands those systems expose.

use base64::Engine;
use serde::Serialize;

/// 100 ns ticks between the Windows FILETIME epoch (1601-01-01) and the Unix
/// epoch (1970-01-01).
const WINDOWS_UNIX_EPOCH_TICKS: i64 = 116_444_736_000_000_000;
const MAX_ART_BYTES: usize = 512 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMediaNow {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub art_url: String,
    pub is_playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub can_seek: bool,
    pub can_next: bool,
    pub can_previous: bool,
    pub app: String,
}

#[tauri::command]
pub async fn system_media_now() -> Option<SystemMediaNow> {
    platform::now().await
}

#[tauri::command]
pub async fn system_media_control(action: String, value: Option<f64>) -> Result<(), String> {
    platform::control(action, value).await
}

fn is_launcher_session(app: &str) -> bool {
    let app = app.to_ascii_lowercase();
    app.contains("efxlve")
        || app.contains("librespot")
        || app.contains("msedgewebview2")
        || app.contains("webview")
}

fn safe_seek_ratio(value: Option<f64>) -> f64 {
    match value {
        Some(v) if v.is_finite() => v.clamp(0.0, 1.0),
        _ => 0.0,
    }
}

/// Computes `(position_ms, duration_ms)` from WinRT 100 ns ticks, advancing
/// `position` by `now - last_updated` while actively playing so the overlay
/// scrub bar moves smoothly even when the player only updates SMTC on events.
fn adjusted_position_ms(
    start_100ns: i64,
    end_100ns: i64,
    pos_100ns: i64,
    last_updated_100ns: i64,
    now_unix_100ns: i64,
    is_playing: bool,
) -> (u64, u64) {
    let duration_100ns = end_100ns.saturating_sub(start_100ns).max(0);
    let base_100ns = pos_100ns.saturating_sub(start_100ns).max(0);
    let elapsed_100ns = if is_playing && last_updated_100ns > WINDOWS_UNIX_EPOCH_TICKS {
        let now_win_100ns = now_unix_100ns.saturating_add(WINDOWS_UNIX_EPOCH_TICKS);
        now_win_100ns.saturating_sub(last_updated_100ns).max(0)
    } else {
        0
    };
    let advanced_100ns = base_100ns.saturating_add(elapsed_100ns);
    let clamped_100ns = if duration_100ns > 0 {
        advanced_100ns.min(duration_100ns)
    } else {
        advanced_100ns
    };
    (
        (clamped_100ns as u64) / 10_000,
        (duration_100ns as u64) / 10_000,
    )
}

fn image_data_url(bytes: &[u8]) -> String {
    if bytes.is_empty() || bytes.len() > MAX_ART_BYTES {
        return String::new();
    }
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "image/jpeg"
    };
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// Parses a `playerctl` metadata line separated by ASCII Unit Separator (`\x1f`).
#[allow(dead_code)]
fn parse_mpris_line(raw: &str) -> Option<(&str, &str, &str, &str, u64, u64, &str)> {
    let fields: Vec<&str> = raw.splitn(7, '\x1f').collect();
    if fields.len() < 7 || fields[1].trim().is_empty() {
        return None;
    }
    let duration_ms = fields[4].trim().parse::<u64>().unwrap_or(0) / 1000;
    let position_ms = fields[5].trim().parse::<u64>().unwrap_or(0) / 1000;
    Some((
        fields[0].trim(),
        fields[1].trim(),
        fields[2].trim(),
        fields[3].trim(),
        duration_ms,
        position_ms,
        fields[6].trim(),
    ))
}

#[cfg(windows)]
mod platform {
    use super::{
        adjusted_position_ms, image_data_url, is_launcher_session, safe_seek_ratio,
        SystemMediaNow, MAX_ART_BYTES,
    };
    use std::sync::{mpsc, OnceLock};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tokio::sync::oneshot;
    use windows::core::Interface;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionMediaProperties,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStream};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    enum SmtcJob {
        Now(oneshot::Sender<Option<SystemMediaNow>>),
        Control {
            action: String,
            value: Option<f64>,
            reply: oneshot::Sender<Result<(), String>>,
        },
    }

    struct ArtCache {
        key: String,
        data_url: String,
    }

    struct RankedSession {
        session: GlobalSystemMediaTransportControlsSession,
        props: GlobalSystemMediaTransportControlsSessionMediaProperties,
        app: String,
        title: String,
        artist: String,
        album: String,
        status: GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    }

    /// Single dedicated MTA worker thread for all WinRT SMTC calls so we never
    /// collide with STA threads in the shared Tokio blocking pool or leak
    /// repeated `CoInitializeEx` refcounts.
    fn worker() -> &'static mpsc::Sender<SmtcJob> {
        static TX: OnceLock<mpsc::Sender<SmtcJob>> = OnceLock::new();
        TX.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<SmtcJob>();
            std::thread::Builder::new()
                .name("efxlve-smtc".to_string())
                .spawn(move || {
                    unsafe {
                        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                    }
                    let mut art_cache: Option<ArtCache> = None;
                    while let Ok(job) = rx.recv() {
                        match job {
                            SmtcJob::Now(reply) => {
                                let _ = reply.send(query_now(&mut art_cache));
                            }
                            SmtcJob::Control {
                                action,
                                value,
                                reply,
                            } => {
                                let _ = reply.send(run_control(&action, value));
                            }
                        }
                    }
                })
                .expect("failed to spawn SMTC worker thread");
            tx
        })
    }

    pub async fn now() -> Option<SystemMediaNow> {
        let (tx, rx) = oneshot::channel();
        worker().send(SmtcJob::Now(tx)).ok()?;
        tokio::time::timeout(Duration::from_secs(2), rx)
            .await
            .ok()?
            .ok()
            .flatten()
    }

    pub async fn control(action: String, value: Option<f64>) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        worker()
            .send(SmtcJob::Control {
                action,
                value,
                reply: tx,
            })
            .map_err(|_| "smtc_worker_closed".to_string())?;
        tokio::time::timeout(Duration::from_secs(2), rx)
            .await
            .map_err(|_| "smtc_timeout".to_string())?
            .map_err(|_| "smtc_worker_dropped".to_string())?
    }

    fn status_score(status: GlobalSystemMediaTransportControlsSessionPlaybackStatus) -> u8 {
        match status {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => 3,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => 2,
            GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped => 1,
            _ => 0,
        }
    }

    /// Selects the single best external media session using the exact same
    /// rules for both `now()` and `control()`, so transport actions always hit
    /// the track currently displayed in the overlay.
    fn pick_best_session(
        manager: &GlobalSystemMediaTransportControlsSessionManager,
    ) -> Option<RankedSession> {
        let sessions = manager.GetSessions().ok()?;
        let count = sessions.Size().unwrap_or(0);
        let mut best: Option<(u8, RankedSession)> = None;
        for index in 0..count {
            let Ok(session) = sessions.GetAt(index) else {
                continue;
            };
            let app = session
                .SourceAppUserModelId()
                .map(|value| value.to_string())
                .unwrap_or_default();
            if is_launcher_session(&app) {
                continue;
            }
            let status = session
                .GetPlaybackInfo()
                .ok()
                .and_then(|info| info.PlaybackStatus().ok())
                .unwrap_or(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Closed);
            let score = status_score(status);
            let Ok(props) = session
                .TryGetMediaPropertiesAsync()
                .and_then(|op| op.get())
            else {
                continue;
            };
            let title = props
                .Title()
                .map(|value| value.to_string())
                .unwrap_or_default();
            if title.trim().is_empty() {
                continue;
            }
            let artist = props
                .Artist()
                .map(|value| value.to_string())
                .unwrap_or_default();
            let album = props
                .AlbumTitle()
                .map(|value| value.to_string())
                .unwrap_or_default();
            if best.as_ref().is_none_or(|(best_score, _)| score > *best_score) {
                best = Some((
                    score,
                    RankedSession {
                        session,
                        props,
                        app,
                        title,
                        artist,
                        album,
                        status,
                    },
                ));
            }
        }
        best.map(|(_, ranked)| ranked)
    }

    fn query_now(art_cache: &mut Option<ArtCache>) -> Option<SystemMediaNow> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;
        let best = pick_best_session(&manager)?;
        let is_playing =
            best.status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;

        let cache_key = format!(
            "{}\x1f{}\x1f{}\x1f{}",
            best.app, best.title, best.artist, best.album
        );
        let art_url = match art_cache.as_ref() {
            Some(cached) if cached.key == cache_key => cached.data_url.clone(),
            _ => {
                let encoded = read_art(&best.props);
                *art_cache = Some(ArtCache {
                    key: cache_key,
                    data_url: encoded.clone(),
                });
                encoded
            }
        };

        let controls = best
            .session
            .GetPlaybackInfo()
            .ok()
            .and_then(|info| info.Controls().ok());
        let can_seek = controls
            .as_ref()
            .and_then(|controls| controls.IsPlaybackPositionEnabled().ok())
            .unwrap_or(false);
        let can_next = controls
            .as_ref()
            .and_then(|controls| controls.IsNextEnabled().ok())
            .unwrap_or(true);
        let can_previous = controls
            .as_ref()
            .and_then(|controls| controls.IsPreviousEnabled().ok())
            .unwrap_or(true);
        let (position_ms, duration_ms) = timeline(&best.session, is_playing);
        Some(SystemMediaNow {
            title: best.title,
            artist: best.artist,
            album: best.album,
            art_url,
            is_playing,
            position_ms,
            duration_ms,
            can_seek: can_seek && duration_ms > 0,
            can_next,
            can_previous,
            app: best.app,
        })
    }

    fn timeline(
        session: &GlobalSystemMediaTransportControlsSession,
        is_playing: bool,
    ) -> (u64, u64) {
        let Ok(timeline) = session.GetTimelineProperties() else {
            return (0, 0);
        };
        let start = timeline
            .StartTime()
            .map(|value| value.Duration)
            .unwrap_or(0);
        let end = timeline.EndTime().map(|value| value.Duration).unwrap_or(0);
        let position = timeline
            .Position()
            .map(|value| value.Duration)
            .unwrap_or(0);
        let last_updated = timeline
            .LastUpdatedTime()
            .map(|dt| dt.UniversalTime)
            .unwrap_or(0);
        let now_unix_100ns = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|dur| (dur.as_nanos() / 100) as i64)
            .unwrap_or(0);
        adjusted_position_ms(
            start,
            end,
            position,
            last_updated,
            now_unix_100ns,
            is_playing,
        )
    }

    fn read_art(props: &GlobalSystemMediaTransportControlsSessionMediaProperties) -> String {
        let Ok(reference) = props.Thumbnail() else {
            return String::new();
        };
        let Ok(stream) = reference.OpenReadAsync().and_then(|operation| operation.get()) else {
            return String::new();
        };
        let Ok(size) = stream.Size() else {
            return String::new();
        };
        if size == 0 || size > MAX_ART_BYTES as u64 {
            return String::new();
        }
        let Ok(base) = stream.cast::<IRandomAccessStream>() else {
            return String::new();
        };
        let Ok(reader) = DataReader::CreateDataReader(&base) else {
            return String::new();
        };
        if reader.LoadAsync(size as u32).and_then(|op| op.get()).is_err() {
            return String::new();
        }
        let mut bytes = vec![0u8; size as usize];
        if reader.ReadBytes(&mut bytes).is_err() {
            return String::new();
        }
        image_data_url(&bytes)
    }

    fn run_control(action: &str, value: Option<f64>) -> Result<(), String> {
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|error| error.to_string())?
            .get()
            .map_err(|error| error.to_string())?;
        let best = pick_best_session(&manager).ok_or_else(|| "no_system_media".to_string())?;
        let session = best.session;
        match action {
            "toggle" => session.TryTogglePlayPauseAsync(),
            "play" => session.TryPlayAsync(),
            "pause" => session.TryPauseAsync(),
            "next" => session.TrySkipNextAsync(),
            "previous" => session.TrySkipPreviousAsync(),
            "seek" => {
                let ratio = safe_seek_ratio(value);
                let timeline = session
                    .GetTimelineProperties()
                    .map_err(|error| error.to_string())?;
                let start = timeline
                    .StartTime()
                    .map(|value| value.Duration)
                    .unwrap_or(0);
                let end = timeline.EndTime().map(|value| value.Duration).unwrap_or(0);
                let target = start + ((end - start).max(0) as f64 * ratio) as i64;
                session.TryChangePlaybackPositionAsync(target)
            }
            _ => return Err("unknown_system_media_action".to_string()),
        }
        .map_err(|error| error.to_string())?
        .get()
        .map_err(|error| error.to_string())?;
        Ok(())
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::{
        image_data_url, is_launcher_session, parse_mpris_line, safe_seek_ratio, SystemMediaNow,
        MAX_ART_BYTES,
    };
    use std::process::Command;
    use std::sync::Mutex;
    use std::time::Duration;

    static FILE_ART_CACHE: Mutex<Option<(String, String)>> = Mutex::new(None);

    pub async fn now() -> Option<SystemMediaNow> {
        tokio::time::timeout(
            Duration::from_secs(2),
            tauri::async_runtime::spawn_blocking(query_now),
        )
        .await
        .ok()?
        .ok()
        .flatten()
    }

    pub async fn control(action: String, value: Option<f64>) -> Result<(), String> {
        tokio::time::timeout(
            Duration::from_secs(2),
            tauri::async_runtime::spawn_blocking(move || run_control(&action, value)),
        )
        .await
        .map_err(|_| "system_media_timeout".to_string())?
        .map_err(|error| error.to_string())?
    }

    fn run(args: &[&str]) -> Option<String> {
        let output = Command::new("playerctl").args(args).output().ok()?;
        if !output.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }

    fn players() -> Vec<String> {
        run(&["-l"])
            .map(|text| {
                text.lines()
                    .map(str::trim)
                    .filter(|name| !name.is_empty() && !is_launcher_session(name))
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    }

    fn resolve_art(raw: &str) -> String {
        if raw.starts_with("http://") || raw.starts_with("https://") || raw.starts_with("data:") {
            return raw.to_string();
        }
        if raw.starts_with("file://") {
            if let Ok(guard) = FILE_ART_CACHE.lock() {
                if let Some((cached_url, data_url)) = guard.as_ref() {
                    if cached_url == raw {
                        return data_url.clone();
                    }
                }
            }
            let encoded = url::Url::parse(raw)
                .ok()
                .and_then(|parsed| parsed.to_file_path().ok())
                .and_then(|path| {
                    let meta = std::fs::metadata(&path).ok()?;
                    if meta.len() == 0 || meta.len() > MAX_ART_BYTES as u64 {
                        return None;
                    }
                    std::fs::read(&path).ok()
                })
                .map(|bytes| image_data_url(&bytes))
                .unwrap_or_default();
            if let Ok(mut guard) = FILE_ART_CACHE.lock() {
                *guard = Some((raw.to_string(), encoded.clone()));
            }
            return encoded;
        }
        String::new()
    }

    fn query_now() -> Option<SystemMediaNow> {
        let mut best: Option<(u8, SystemMediaNow)> = None;
        for player in players() {
            let Some(raw) = run(&[
                "-p",
                player.as_str(),
                "metadata",
                "--format",
                "{{status}}\x1f{{title}}\x1f{{artist}}\x1f{{album}}\x1f{{mpris:length}}\x1f{{position}}\x1f{{mpris:artUrl}}",
            ]) else {
                continue;
            };
            let Some((status, title, artist, album, duration_ms, position_ms, art)) =
                parse_mpris_line(&raw)
            else {
                continue;
            };
            let score = match status {
                "Playing" => 3,
                "Paused" => 2,
                _ => 1,
            };
            let current = SystemMediaNow {
                title: title.to_string(),
                artist: artist.to_string(),
                album: album.to_string(),
                art_url: resolve_art(art),
                is_playing: status == "Playing",
                position_ms,
                duration_ms,
                can_seek: duration_ms > 0,
                can_next: true,
                can_previous: true,
                app: player,
            };
            if best.as_ref().is_none_or(|(best_score, _)| score > *best_score) {
                best = Some((score, current));
            }
        }
        best.map(|(_, current)| current)
    }

    fn run_control(action: &str, value: Option<f64>) -> Result<(), String> {
        let player = query_now()
            .map(|current| current.app)
            .ok_or_else(|| "no_system_media".to_string())?;
        let result = match action {
            "seek" => {
                let raw = run(&[
                    "-p",
                    player.as_str(),
                    "metadata",
                    "--format",
                    "{{mpris:length}}",
                ])
                .ok_or_else(|| "no_system_media".to_string())?;
                let length = raw.parse::<f64>().unwrap_or(0.0) / 1_000_000.0;
                let seconds = (length * safe_seek_ratio(value)).max(0.0);
                let seconds_text = format!("{seconds:.3}");
                run(&[
                    "-p",
                    player.as_str(),
                    "position",
                    seconds_text.as_str(),
                ])
            }
            "toggle" => run(&["-p", player.as_str(), "play-pause"]),
            "play" => run(&["-p", player.as_str(), "play"]),
            "pause" => run(&["-p", player.as_str(), "pause"]),
            "next" => run(&["-p", player.as_str(), "next"]),
            "previous" => run(&["-p", player.as_str(), "previous"]),
            _ => return Err("unknown_system_media_action".to_string()),
        };
        result
            .map(|_| ())
            .ok_or_else(|| "system_media_command_failed".to_string())
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod platform {
    use super::SystemMediaNow;

    pub async fn now() -> Option<SystemMediaNow> {
        None
    }

    pub async fn control(_action: String, _value: Option<f64>) -> Result<(), String> {
        Err("system_media_unsupported".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        adjusted_position_ms, image_data_url, is_launcher_session, parse_mpris_line,
        safe_seek_ratio, WINDOWS_UNIX_EPOCH_TICKS,
    };

    #[test]
    fn launcher_and_webview_sessions_are_filtered() {
        assert!(is_launcher_session("efxlve-launcher"));
        assert!(is_launcher_session("MSEdgeWebView2"));
        assert!(is_launcher_session("librespot"));
        assert!(!is_launcher_session("chrome.exe"));
        assert!(!is_launcher_session("Spotify"));
        assert!(!is_launcher_session("msedge.exe"));
    }

    #[test]
    fn playing_timeline_advances_from_last_updated_and_clamps() {
        let now_unix_100ns = 1_700_000_010_i64 * 10_000_000;
        let last_updated_100ns = WINDOWS_UNIX_EPOCH_TICKS + 1_700_000_000_i64 * 10_000_000;
        let start = 0;
        let end = 180 * 10_000_000; // 180s
        let pos = 30 * 10_000_000; // 30s at last update

        // 10s elapsed while playing -> 40s
        assert_eq!(
            adjusted_position_ms(start, end, pos, last_updated_100ns, now_unix_100ns, true),
            (40_000, 180_000)
        );
        // Paused does not advance
        assert_eq!(
            adjusted_position_ms(start, end, pos, last_updated_100ns, now_unix_100ns, false),
            (30_000, 180_000)
        );
        // Never overshoots track duration
        let far_future = 1_700_000_999_i64 * 10_000_000;
        assert_eq!(
            adjusted_position_ms(start, end, pos, last_updated_100ns, far_future, true),
            (180_000, 180_000)
        );
    }

    #[test]
    fn mpris_parser_handles_unit_separator_and_tabs_in_titles() {
        let raw = "Playing\x1fTrack\tWith Tab\x1fArtist\x1fAlbum\x1f215000000\x1f45000000\x1ffile:///tmp/cover.jpg";
        let parsed = parse_mpris_line(raw).unwrap();
        assert_eq!(parsed.0, "Playing");
        assert_eq!(parsed.1, "Track\tWith Tab");
        assert_eq!(parsed.4, 215_000);
        assert_eq!(parsed.5, 45_000);
        assert_eq!(parsed.6, "file:///tmp/cover.jpg");
        assert!(parse_mpris_line("Playing\x1f   \x1fA\x1fB\x1f0\x1f0\x1f").is_none());
    }

    #[test]
    fn seek_ratio_and_image_mime_detection() {
        assert_eq!(safe_seek_ratio(Some(f64::NAN)), 0.0);
        assert_eq!(safe_seek_ratio(Some(1.5)), 1.0);
        assert_eq!(safe_seek_ratio(Some(-0.2)), 0.0);
        assert_eq!(safe_seek_ratio(Some(0.5)), 0.5);
        assert!(image_data_url(&[0x89, b'P', b'N', b'G', 1, 2]).starts_with("data:image/png;base64,"));
        assert!(image_data_url(b"RIFF1234WEBPdata").starts_with("data:image/webp;base64,"));
        assert!(image_data_url(&[0xFF, 0xD8, 0xFF]).starts_with("data:image/jpeg;base64,"));
        assert!(image_data_url(&[]).is_empty());
    }
}
