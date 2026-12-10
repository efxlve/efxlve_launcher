//! System media sessions from other apps (Windows SMTC, Linux MPRIS).
//!
//! The launcher's own pages are filtered out: the overlay only offers the
//! browser or desktop player that is playing elsewhere. The card is read-only
//! metadata plus the transport commands those systems expose.

use serde::Serialize;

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
    tauri::async_runtime::spawn_blocking(platform::now)
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn system_media_control(action: String, value: Option<f64>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || platform::control(&action, value))
        .await
        .map_err(|error| error.to_string())?
}

fn is_launcher_session(app: &str) -> bool {
    let app = app.to_ascii_lowercase();
    app.contains("efxlve")
        || app.contains("librespot")
        || app.contains("msedgewebview2")
        || app.contains("webview")
}

#[cfg(windows)]
mod platform {
    use super::{is_launcher_session, SystemMediaNow};
    use base64::Engine;
    use windows::core::Interface;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSession,
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Storage::Streams::{DataReader, IRandomAccessStream};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    fn init_apartment() {
        // WinRT needs an initialized apartment on the blocking worker. A second
        // call on the same thread returns S_FALSE, which is harmless.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    pub fn now() -> Option<SystemMediaNow> {
        init_apartment();
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;
        let sessions = manager.GetSessions().ok()?;
        let count = sessions.Size().unwrap_or(0);
        let mut best: Option<(u8, SystemMediaNow)> = None;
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
            let score = match status {
                GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing => 3,
                GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused => 2,
                GlobalSystemMediaTransportControlsSessionPlaybackStatus::Stopped => 1,
                _ => 0,
            };
            let Some(current) = read_session(&session, &app, status) else {
                continue;
            };
            if best.as_ref().is_none_or(|(best_score, _)| score > *best_score) {
                best = Some((score, current));
            }
        }
        best.map(|(_, current)| current)
    }

    fn read_session(
        session: &GlobalSystemMediaTransportControlsSession,
        app: &str,
        status: GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    ) -> Option<SystemMediaNow> {
        let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props
            .Title()
            .map(|value| value.to_string())
            .unwrap_or_default();
        if title.trim().is_empty() {
            return None;
        }
        let artist = props
            .Artist()
            .map(|value| value.to_string())
            .unwrap_or_default();
        let album = props
            .AlbumTitle()
            .map(|value| value.to_string())
            .unwrap_or_default();
        let art_url = read_art(&props);
        let controls = session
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
        let (position_ms, duration_ms) = timeline(session);
        Some(SystemMediaNow {
            title,
            artist,
            album,
            art_url,
            is_playing: status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing,
            position_ms,
            duration_ms,
            can_seek: can_seek && duration_ms > 0,
            can_next,
            can_previous,
            app: app.to_string(),
        })
    }

    fn timeline(session: &GlobalSystemMediaTransportControlsSession) -> (u64, u64) {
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
        let duration = (end - start).max(0) as u64 / 10_000;
        let position = (position - start).max(0) as u64 / 10_000;
        (position, duration)
    }

    fn read_art(
        props: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties,
    ) -> String {
        let Ok(reference) = props.Thumbnail() else {
            return String::new();
        };
        let Ok(stream) = reference.OpenReadAsync().and_then(|operation| operation.get()) else {
            return String::new();
        };
        let Ok(size) = stream.Size() else {
            return String::new();
        };
        if size == 0 || size > 512 * 1024 {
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
        let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            "image/png"
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            "image/webp"
        } else {
            "image/jpeg"
        };
        format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    }

    pub fn control(action: &str, value: Option<f64>) -> Result<(), String> {
        init_apartment();
        let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .map_err(|error| error.to_string())?
            .get()
            .map_err(|error| error.to_string())?;
        let sessions = manager.GetSessions().map_err(|error| error.to_string())?;
        let count = sessions.Size().map_err(|error| error.to_string())?;
        let mut chosen = None;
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
            let playing = session
                .GetPlaybackInfo()
                .ok()
                .and_then(|info| info.PlaybackStatus().ok())
                == Some(GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing);
            if playing {
                chosen = Some(session);
                break;
            }
            if chosen.is_none() {
                chosen = Some(session);
            }
        }
        let session = chosen.ok_or_else(|| "no_system_media".to_string())?;
        match action {
            "toggle" => session.TryTogglePlayPauseAsync(),
            "play" => session.TryPlayAsync(),
            "pause" => session.TryPauseAsync(),
            "next" => session.TrySkipNextAsync(),
            "previous" => session.TrySkipPreviousAsync(),
            "seek" => {
                let ratio = value.unwrap_or(0.0).clamp(0.0, 1.0);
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
    use super::{is_launcher_session, SystemMediaNow};
    use std::process::Command;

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

    pub fn now() -> Option<SystemMediaNow> {
        let mut best: Option<(u8, SystemMediaNow)> = None;
        for player in players() {
            let Some(raw) = run(&[
                "-p",
                player.as_str(),
                "metadata",
                "--format",
                "{{status}}\t{{title}}\t{{artist}}\t{{album}}\t{{mpris:length}}\t{{position}}\t{{mpris:artUrl}}",
            ]) else {
                continue;
            };
            let fields: Vec<&str> = raw.splitn(7, '\t').collect();
            if fields.len() < 7 || fields[1].trim().is_empty() {
                continue;
            }
            let status = fields[0].trim();
            let score = match status {
                "Playing" => 3,
                "Paused" => 2,
                _ => 1,
            };
            let duration_ms = fields[4].trim().parse::<u64>().unwrap_or(0) / 1000;
            let position_ms = fields[5].trim().parse::<u64>().unwrap_or(0) / 1000;
            let art = fields[6].trim();
            let art_url = if art.starts_with("http://")
                || art.starts_with("https://")
                || art.starts_with("data:")
            {
                art.to_string()
            } else {
                String::new()
            };
            let current = SystemMediaNow {
                title: fields[1].to_string(),
                artist: fields[2].to_string(),
                album: fields[3].to_string(),
                art_url,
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

    fn chosen_player() -> Option<String> {
        now().map(|current| current.app)
    }

    pub fn control(action: &str, value: Option<f64>) -> Result<(), String> {
        let player = chosen_player().ok_or_else(|| "no_system_media".to_string())?;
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
                let seconds = (length * value.unwrap_or(0.0).clamp(0.0, 1.0)).max(0.0);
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

    pub fn now() -> Option<SystemMediaNow> {
        None
    }

    pub fn control(_action: &str, _value: Option<f64>) -> Result<(), String> {
        Err("system_media_unsupported".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::is_launcher_session;

    #[test]
    fn launcher_and_webview_sessions_are_filtered() {
        assert!(is_launcher_session("efxlve-launcher"));
        assert!(is_launcher_session("MSEdgeWebView2"));
        assert!(is_launcher_session("librespot"));
        assert!(!is_launcher_session("chrome.exe"));
        assert!(!is_launcher_session("Spotify"));
        assert!(!is_launcher_session("msedge.exe"));
    }
}
