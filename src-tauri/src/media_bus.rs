//! Unified media bus and idle renderer reaper for the Apps ecosystem.
//!
//! Replaces 7 separate per-second IPC round-trips from both the sidebar
//! miniplayer and the in-game overlay with one batched `media_all_snapshot`
//! call, exposes live per-app runtime badges (`apps_runtime_status`), enforces
//! a single global cross-source auto-pause cooldown (`media_pause_others`),
//! and periodically unloads long-idle silent embedded webviews to reclaim RAM.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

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
    let pip = crate::youtube_pip::youtube_pip_state(app);

    MediaAllSnapshot {
        spotify_status,
        spotify_now,
        spotify_page,
        ytmusic,
        youtube,
        web_apps,
        pip,
    }
}

/// Returns lightweight live status badges for the Apps Hub and Pinned strip.
#[tauri::command]
pub fn apps_runtime_status(app: AppHandle) -> AppsRuntimeStatus {
    let mut alive = Vec::new();
    let mut playing = Vec::new();
    let mut tracks: HashMap<String, AppTrackSummary> = HashMap::new();

    if crate::spotify_host::player_alive(&app) || crate::spotify::playback::status(&app).running {
        alive.push("spotify".to_string());
    }
    if crate::youtube_host::player_alive(&app, "ytmusic") {
        alive.push("ytmusic".to_string());
    }
    if crate::youtube_host::player_alive(&app, "youtube") {
        alive.push("youtube".to_string());
    }
    for web in crate::web_apps::builtin_ids() {
        if crate::web_apps::web_app_alive(&app, web) {
            alive.push((*web).to_string());
        }
    }
    alive.extend(crate::web_apps::alive_custom_ids(&app));
    if crate::discord_host::page_alive(&app) {
        alive.push("discord".to_string());
    }

    let snap = media_all_snapshot(app.clone());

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
    if !try_claim_auto_pause_window(now_millis(), 3_500) {
        return false;
    }
    let snap = media_all_snapshot(app.clone());
    let mut paused_any = false;

    let sp_page_live = snap
        .spotify_page
        .as_ref()
        .is_some_and(|p| p.audio || p.playing);
    let sp_rec_live = snap.spotify_now.as_ref().is_some_and(|r| r.is_playing);

    if winner == "spotify" {
        let eng = winner_engine.as_deref().unwrap_or("");
        if sp_page_live && eng != "page" {
            crate::spotify_host::spotify_page_control(app.clone(), "pause".to_string());
            paused_any = true;
        }
        if sp_rec_live && eng != "receiver" {
            let _ = crate::spotify::playback::spotify_playback_control("pause".to_string(), None);
            paused_any = true;
        }
    } else {
        if sp_page_live {
            crate::spotify_host::spotify_page_control(app.clone(), "pause".to_string());
            paused_any = true;
        }
        if sp_rec_live {
            let _ = crate::spotify::playback::spotify_playback_control("pause".to_string(), None);
            paused_any = true;
        }
    }

    for (svc, opt) in [("ytmusic", &snap.ytmusic), ("youtube", &snap.youtube)] {
        if winner == svc {
            continue;
        }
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
        if winner == entry.service {
            continue;
        }
        if entry.now.audio || entry.now.playing {
            crate::web_apps::web_app_media_control(
                app.clone(),
                entry.service.to_string(),
                "pause".to_string(),
                None,
            );
            paused_any = true;
        }
    }

    paused_any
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
    use super::{apps_set_idle_discard_mins, try_claim_auto_pause_window, LAST_AUTO_PAUSE_MS};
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
}
