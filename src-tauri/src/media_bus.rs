//! Unified media bus and idle renderer reaper for the Apps ecosystem.
//!
//! Replaces 7 separate per-second IPC round-trips from both the sidebar
//! miniplayer and the in-game overlay with one batched `media_all_snapshot`
//! call, exposes live per-app runtime badges (`apps_runtime_status`), enforces
//! a single global cross-source auto-pause cooldown (`media_pause_others`),
//! and periodically unloads long-idle silent embedded webviews to reclaim RAM.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use tauri::AppHandle;

use crate::spotify::playback::{PlaybackNow, PlaybackStatus};
use crate::spotify_host::SpotifyPageNow;
use crate::web_apps::WebAppMediaState;
use crate::youtube_host::MediaPageNow;

/// Default auto-discard delay (minutes) for hidden silent embedded app tabs.
/// `0` disables automatic unloading.
static IDLE_DISCARD_MINS: AtomicU64 = AtomicU64::new(20);
static REAPER_STARTED: AtomicBool = AtomicBool::new(false);
/// Global millisecond timestamp of the last cross-source auto-pause, preventing
/// the sidebar miniplayer and the overlay from racing each other.
static LAST_AUTO_PAUSE_MS: AtomicU64 = AtomicU64::new(0);

/// Settings governing how the media bus reacts when a tracked game starts/exits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameAutomationConfig {
    pub pause_video_on_game: bool,
    pub duck_music_on_game: bool,
    pub duck_volume_percent: u8,
    pub unload_idle_on_game: bool,
}

impl Default for GameAutomationConfig {
    fn default() -> Self {
        Self {
            pause_video_on_game: false,
            duck_music_on_game: false,
            duck_volume_percent: 35,
            unload_idle_on_game: true,
        }
    }
}

impl GameAutomationConfig {
    fn sanitized(self) -> Self {
        Self {
            duck_volume_percent: self.duck_volume_percent.clamp(10, 80),
            ..self
        }
    }
}

static GAME_AUTOMATION: Mutex<GameAutomationConfig> = Mutex::new(GameAutomationConfig {
    pause_video_on_game: false,
    duck_music_on_game: false,
    duck_volume_percent: 35,
    unload_idle_on_game: true,
});

/// Original pre-duck volume percent (0..100) saved for each music source that
/// was lowered when a game started, so closing the game restores it cleanly.
static DUCKED_VOLUMES: Mutex<Option<HashMap<String, f64>>> = Mutex::new(None);

fn is_video_media_source(service: &str) -> bool {
    matches!(
        service,
        "youtube"
            | "twitch"
            | "kick"
            | "netflix"
            | "primevideo"
            | "disneyplus"
            | "hbomax"
            | "crunchyroll"
            | "appletv"
            | "plex"
    )
}

fn is_music_media_source(service: &str) -> bool {
    matches!(
        service,
        "spotify" | "ytmusic" | "applemusic" | "soundcloud" | "tidal" | "deezer"
    )
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAllSnapshot {
    pub spotify_status: PlaybackStatus,
    pub spotify_now: Option<PlaybackNow>,
    pub spotify_page: Option<SpotifyPageNow>,
    pub ytmusic: Option<MediaPageNow>,
    pub youtube: Option<MediaPageNow>,
    pub web_apps: Vec<WebAppMediaState>,
    pub pip: serde_json::Value,
    pub unread: HashMap<String, u32>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppTrackSummary {
    pub title: String,
    pub artist: String,
    pub playing: bool,
    pub is_live: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppsRuntimeStatus {
    pub alive: Vec<String>,
    pub playing: Vec<String>,
    pub pip_service: Option<String>,
    pub tracks: HashMap<String, AppTrackSummary>,
    pub unread: HashMap<String, u32>,
}

/// Returns every media source's current state plus PiP status in one round-trip.
#[tauri::command]
pub fn media_all_snapshot(app: AppHandle) -> MediaAllSnapshot {
    let spotify_status = crate::spotify::playback::status(&app);
    let spotify_now = if spotify_status.running {
        crate::spotify::playback::spotify_playback_now()
    } else {
        None
    };
    let spotify_page = crate::spotify_host::spotify_page_now(app.clone());
    let ytmusic = crate::youtube_host::youtube_page_now(app.clone(), "ytmusic".to_string());
    let youtube = crate::youtube_host::youtube_page_now(app.clone(), "youtube".to_string());
    let web_apps = crate::web_apps::web_app_media_snapshot(app.clone());
    let unread = crate::web_apps::unread_counts(&app);
    let pip = crate::youtube_pip::youtube_pip_state(app);

    MediaAllSnapshot {
        spotify_status,
        spotify_now,
        spotify_page,
        ytmusic,
        youtube,
        web_apps,
        pip,
        unread,
    }
}

/// Returns lightweight live status badges for the Apps Hub and Pinned strip.
#[tauri::command]
pub fn apps_runtime_status(app: AppHandle) -> AppsRuntimeStatus {
    let mut alive = Vec::new();
    let mut playing = Vec::new();
    let mut tracks: HashMap<String, AppTrackSummary> = HashMap::new();

    let snap = media_all_snapshot(app.clone());

    if crate::spotify_host::player_alive(&app) || snap.spotify_status.running {
        alive.push("spotify".to_string());
    }
    if crate::youtube_host::player_alive(&app, "ytmusic") {
        alive.push("ytmusic".to_string());
    }
    if crate::youtube_host::player_alive(&app, "youtube") {
        alive.push("youtube".to_string());
    }
    alive.extend(
        crate::web_apps::alive_builtin_ids(&app)
            .into_iter()
            .map(str::to_string),
    );
    alive.extend(crate::web_apps::alive_custom_ids(&app));
    if crate::discord_host::page_alive(&app) {
        alive.push("discord".to_string());
    }

    let spotify_page_live = snap
        .spotify_page
        .as_ref()
        .is_some_and(|page| page.audio || page.playing);
    let spotify_receiver_live = snap
        .spotify_now
        .as_ref()
        .is_some_and(|receiver| receiver.is_playing);
    if spotify_page_live || spotify_receiver_live {
        playing.push("spotify".to_string());
    }
    // The page and the Connect receiver are independent engines: an open but
    // paused page must not hide a receiver that is actually playing.
    let page_track = snap
        .spotify_page
        .as_ref()
        .filter(|page| !page.title.is_empty())
        .map(|page| AppTrackSummary {
            title: page.title.clone(),
            artist: page.artist.clone(),
            playing: spotify_page_live,
            is_live: false,
        });
    let receiver_track = snap
        .spotify_now
        .as_ref()
        .filter(|receiver| !receiver.title.is_empty())
        .map(|receiver| AppTrackSummary {
            title: receiver.title.clone(),
            artist: receiver.artist.clone(),
            playing: receiver.is_playing,
            is_live: false,
        });
    let spotify_track = if spotify_receiver_live && !spotify_page_live {
        receiver_track
    } else {
        page_track.or(receiver_track)
    };
    if let Some(track) = spotify_track {
        tracks.insert("spotify".to_string(), track);
    }

    for (svc, opt) in [("ytmusic", &snap.ytmusic), ("youtube", &snap.youtube)] {
        if let Some(now) = opt {
            let is_playing = now.audio || now.playing;
            if is_playing {
                playing.push(svc.to_string());
            }
            if !now.title.is_empty() {
                tracks.insert(
                    svc.to_string(),
                    AppTrackSummary {
                        title: now.title.clone(),
                        artist: now.artist.clone(),
                        playing: is_playing,
                        is_live: now.is_live,
                    },
                );
            }
        }
    }

    for entry in &snap.web_apps {
        let is_playing = entry.now.audio || entry.now.playing;
        if is_playing {
            playing.push(entry.service.to_string());
        }
        if !entry.now.title.is_empty() {
            tracks.insert(
                entry.service.to_string(),
                AppTrackSummary {
                    title: entry.now.title.clone(),
                    artist: entry.now.artist.clone(),
                    playing: is_playing,
                    is_live: entry.now.is_live,
                },
            );
        }
    }

    let pip_service = if snap.pip.get("open").and_then(|v| v.as_bool()) == Some(true) {
        snap.pip
            .get("service")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };

    AppsRuntimeStatus {
        alive,
        playing,
        pip_service,
        tracks,
        unread: snap.unread,
    }
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Checks and records the shared 3.5s auto-pause cooldown atomically.
fn try_claim_auto_pause_window(now_ms: u64, cooldown_ms: u64) -> bool {
    let prev = LAST_AUTO_PAUSE_MS.load(Ordering::Relaxed);
    if now_ms.saturating_sub(prev) < cooldown_ms {
        return false;
    }
    LAST_AUTO_PAUSE_MS
        .compare_exchange(prev, now_ms, Ordering::SeqCst, Ordering::Relaxed)
        .is_ok()
}

/// Centralized cross-source auto-pause with a shared global cooldown so the
/// sidebar miniplayer and the overlay never race each other.
#[tauri::command]
pub fn media_pause_others(app: AppHandle, winner: String, winner_engine: Option<String>) -> bool {
    let snap = media_all_snapshot(app.clone());

    let sp_page_live = snap
        .spotify_page
        .as_ref()
        .is_some_and(|p| p.audio || p.playing);
    let sp_rec_live = snap.spotify_now.as_ref().is_some_and(|r| r.is_playing);
    let eng = winner_engine.as_deref().unwrap_or("");

    let pause_sp_page = if winner == "spotify" {
        sp_page_live && eng != "page"
    } else {
        sp_page_live
    };
    let pause_sp_rec = if winner == "spotify" {
        sp_rec_live && eng != "receiver"
    } else {
        sp_rec_live
    };
    let yt_targets: Vec<&str> = [("ytmusic", &snap.ytmusic), ("youtube", &snap.youtube)]
        .into_iter()
        .filter(|(svc, opt)| winner != *svc && opt.as_ref().is_some_and(|n| n.audio || n.playing))
        .map(|(svc, _)| svc)
        .collect();
    let web_targets: Vec<String> = snap
        .web_apps
        .iter()
        .filter(|entry| winner != entry.service && (entry.now.audio || entry.now.playing))
        .map(|entry| entry.service.clone())
        .collect();

    if !pause_sp_page && !pause_sp_rec && yt_targets.is_empty() && web_targets.is_empty() {
        return false;
    }
    // Only claim the global 3.5s cooldown once we know another source actually
    // needs pausing, so a no-op poll never blocks a real handoff right after.
    if !try_claim_auto_pause_window(now_millis(), 3_500) {
        return false;
    }

    if pause_sp_page {
        crate::spotify_host::spotify_page_control(app.clone(), "pause".to_string());
    }
    if pause_sp_rec {
        let _ = crate::spotify::playback::spotify_playback_control("pause".to_string(), None);
    }
    for svc in yt_targets {
        let _ = crate::youtube_host::youtube_page_control(
            app.clone(),
            svc.to_string(),
            "pause".to_string(),
            None,
        );
    }
    for svc in web_targets {
        crate::web_apps::web_app_media_control(app.clone(), svc, "pause".to_string(), None);
    }

    true
}

/// Pauses every currently playing media source across Spotify, YouTube and
/// embedded web apps (used by the mini-player sleep timer).
#[tauri::command]
pub fn media_pause_all(app: AppHandle) -> bool {
    let snap = media_all_snapshot(app.clone());
    let mut paused_any = false;

    if snap
        .spotify_page
        .as_ref()
        .is_some_and(|p| p.audio || p.playing)
    {
        crate::spotify_host::spotify_page_control(app.clone(), "pause".to_string());
        paused_any = true;
    }
    if snap.spotify_now.as_ref().is_some_and(|r| r.is_playing) {
        let _ = crate::spotify::playback::spotify_playback_control("pause".to_string(), None);
        paused_any = true;
    }
    for (svc, opt) in [("ytmusic", &snap.ytmusic), ("youtube", &snap.youtube)] {
        if opt.as_ref().is_some_and(|n| n.audio || n.playing) {
            let _ = crate::youtube_host::youtube_page_control(
                app.clone(),
                svc.to_string(),
                "pause".to_string(),
                None,
            );
            paused_any = true;
        }
    }
    for entry in &snap.web_apps {
        if entry.now.audio || entry.now.playing {
            crate::web_apps::web_app_media_control(
                app.clone(),
                entry.service.clone(),
                "pause".to_string(),
                None,
            );
            paused_any = true;
        }
    }

    paused_any
}

#[tauri::command]
pub fn apps_set_game_automation(config: GameAutomationConfig) -> GameAutomationConfig {
    let clean = config.sanitized();
    if let Ok(mut guard) = GAME_AUTOMATION.lock() {
        *guard = clean;
    }
    clean
}

#[tauri::command]
pub fn apps_get_game_automation() -> GameAutomationConfig {
    GAME_AUTOMATION
        .lock()
        .map(|g| *g)
        .unwrap_or_default()
}

/// Runs configured media and memory automations when a tracked game starts.
/// Videos intentionally popped out into PiP are never auto-paused.
pub(crate) fn on_game_started(app: &AppHandle) {
    let cfg = apps_get_game_automation();
    if !cfg.pause_video_on_game && !cfg.duck_music_on_game && !cfg.unload_idle_on_game {
        return;
    }

    if cfg.pause_video_on_game || cfg.duck_music_on_game {
        let snap = media_all_snapshot(app.clone());

        if cfg.pause_video_on_game {
            if snap
                .youtube
                .as_ref()
                .is_some_and(|n| n.audio || n.playing)
                && !crate::youtube_pip::owns_service(app, "youtube")
            {
                let _ = crate::youtube_host::youtube_page_control(
                    app.clone(),
                    "youtube".to_string(),
                    "pause".to_string(),
                    None,
                );
            }
            for entry in &snap.web_apps {
                if (entry.now.audio || entry.now.playing)
                    && is_video_media_source(&entry.service)
                    && !crate::youtube_pip::owns_service(app, &entry.service)
                {
                    crate::web_apps::web_app_media_control(
                        app.clone(),
                        entry.service.clone(),
                        "pause".to_string(),
                        None,
                    );
                }
            }
        }

        if cfg.duck_music_on_game {
            let target = cfg.duck_volume_percent.clamp(10, 80) as f64;
            let mut ducked = DUCKED_VOLUMES
                .lock()
                .ok()
                .map(|mut g| g.get_or_insert_with(HashMap::new).clone())
                .unwrap_or_default();

            if let Some(rec) = snap.spotify_now.as_ref().filter(|r| r.is_playing) {
                let current = rec.volume_percent as f64;
                if current > target {
                    ducked.entry("spotify-receiver".to_string()).or_insert(current);
                    let _ = crate::spotify::playback::spotify_playback_control(
                        "volume".to_string(),
                        Some(target.round() as i64),
                    );
                }
            }

            if let Some(ytm) = snap
                .ytmusic
                .as_ref()
                .filter(|n| (n.audio || n.playing) && !n.muted)
            {
                let current = ytm.volume_percent as f64;
                if current > target {
                    ducked.entry("ytmusic".to_string()).or_insert(current);
                    let _ = crate::youtube_host::youtube_page_control(
                        app.clone(),
                        "ytmusic".to_string(),
                        "volume".to_string(),
                        Some(target),
                    );
                }
            }

            for entry in &snap.web_apps {
                if (entry.now.audio || entry.now.playing)
                    && !entry.now.muted
                    && is_music_media_source(&entry.service)
                    && entry.now.volume_percent > target
                {
                    ducked
                        .entry(entry.service.clone())
                        .or_insert(entry.now.volume_percent);
                    crate::web_apps::web_app_media_control(
                        app.clone(),
                        entry.service.clone(),
                        "volume".to_string(),
                        Some((target / 100.0).clamp(0.0, 1.0)),
                    );
                }
            }

            if let Ok(mut guard) = DUCKED_VOLUMES.lock() {
                *guard = Some(ducked);
            }
        }
    }

    if cfg.unload_idle_on_game {
        crate::web_apps::evict_lru_silent(app, None, 0);
    }
}

/// Restores any music source volumes that were ducked while the game was running.
pub(crate) fn on_game_stopped(app: &AppHandle) {
    let saved = DUCKED_VOLUMES
        .lock()
        .ok()
        .and_then(|mut g| g.take())
        .unwrap_or_default();
    if saved.is_empty() {
        return;
    }
    for (source, original_pct) in saved {
        let clamped_pct = original_pct.clamp(0.0, 100.0);
        if source == "spotify-receiver" {
            let _ = crate::spotify::playback::spotify_playback_control(
                "volume".to_string(),
                Some(clamped_pct.round() as i64),
            );
        } else if source == "ytmusic" {
            let _ = crate::youtube_host::youtube_page_control(
                app.clone(),
                "ytmusic".to_string(),
                "volume".to_string(),
                Some(clamped_pct),
            );
        } else {
            crate::web_apps::web_app_media_control(
                app.clone(),
                source,
                "volume".to_string(),
                Some((clamped_pct / 100.0).clamp(0.0, 1.0)),
            );
        }
    }
}

/// Sets the auto-unload timeout in minutes (`0` disables auto-discard, max 240).
#[tauri::command]
pub fn apps_set_idle_discard_mins(mins: u64) -> u64 {
    let clamped = mins.min(240);
    IDLE_DISCARD_MINS.store(clamped, Ordering::Relaxed);
    clamped
}

#[tauri::command]
pub fn apps_get_idle_discard_mins() -> u64 {
    IDLE_DISCARD_MINS.load(Ordering::Relaxed)
}

/// Starts the lightweight 60s background reaper that unloads hidden silent app
/// renderers past `IDLE_DISCARD_MINS` to keep launcher RAM lean on low-end PCs.
pub(crate) fn start_idle_reaper(app: AppHandle) {
    if REAPER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let mins = IDLE_DISCARD_MINS.load(Ordering::Relaxed);
            if mins == 0 {
                continue;
            }
            let max_idle_secs = mins.saturating_mul(60);
            crate::youtube_host::reap_idle(&app, max_idle_secs);
            crate::spotify_host::reap_idle(&app, max_idle_secs);
            crate::web_apps::reap_idle(&app, max_idle_secs);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        apps_set_game_automation, apps_set_idle_discard_mins, is_music_media_source,
        is_video_media_source, try_claim_auto_pause_window, GameAutomationConfig,
        LAST_AUTO_PAUSE_MS,
    };
    use std::sync::atomic::Ordering;

    #[test]
    fn idle_discard_mins_clamps_safely() {
        assert_eq!(apps_set_idle_discard_mins(0), 0);
        assert_eq!(apps_set_idle_discard_mins(30), 30);
        assert_eq!(apps_set_idle_discard_mins(999), 240);
        assert_eq!(apps_set_idle_discard_mins(20), 20);
    }

    #[test]
    fn auto_pause_cooldown_prevents_double_trigger() {
        LAST_AUTO_PAUSE_MS.store(0, Ordering::SeqCst);
        assert!(try_claim_auto_pause_window(10_000, 3_500));
        assert!(!try_claim_auto_pause_window(11_000, 3_500));
        assert!(!try_claim_auto_pause_window(13_499, 3_500));
        assert!(try_claim_auto_pause_window(13_500, 3_500));
    }

    #[test]
    fn game_automation_clamps_volume_and_classifies_sources() {
        let saved = apps_set_game_automation(GameAutomationConfig {
            pause_video_on_game: true,
            duck_music_on_game: true,
            duck_volume_percent: 3,
            unload_idle_on_game: false,
        });
        assert_eq!(saved.duck_volume_percent, 10);
        assert!(saved.pause_video_on_game);

        let high = apps_set_game_automation(GameAutomationConfig {
            duck_volume_percent: 250,
            ..GameAutomationConfig::default()
        });
        assert_eq!(high.duck_volume_percent, 80);

        assert!(is_video_media_source("hbomax"));
        assert!(is_video_media_source("crunchyroll"));
        assert!(is_video_media_source("twitch"));
        assert!(!is_video_media_source("spotify"));
        assert!(is_music_media_source("tidal"));
        assert!(is_music_media_source("deezer"));
        assert!(is_music_media_source("applemusic"));
        assert!(!is_music_media_source("netflix"));
    }
}
