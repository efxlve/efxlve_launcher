//! Auto-follow watcher, handoff pause guards and PiP-to-tab return logic.

use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

use super::url::{
    build_pip_url, build_service_pip_url, clean_url_without_fragment, is_web_app_service,
    is_youtube_service, parse_pip_return, ReturnHint,
};
use super::win32::raise_topmost_noactivate;
use super::{
    active_game_hwnd, clear_pip_state, close_window, sync_bar_badges, CURRENT_SERVICE,
    CURRENT_TITLE, CURRENT_URL, CURRENT_VIDEO, IS_OPEN, PIP_AUTO_FOLLOW, PIP_SCRIPT, WINDOW_GEN,
    WINDOW_LABEL,
};

pub(crate) fn pause_source_tab(app: &AppHandle, service: &str) {
    if is_youtube_service(service) {
        crate::youtube_host::pause_if_alive(app, service);
    } else if is_web_app_service(service) {
        crate::web_apps::pause_if_alive(app, service);
    }
}

pub(crate) fn watch_key_for_service(app: &AppHandle, service: &str) -> String {
    if is_youtube_service(service) {
        crate::youtube_host::watch_snapshot(app, service)
            .map(|s| s.video_id)
            .unwrap_or_default()
    } else {
        crate::web_apps::watch_snapshot(app, service)
            .map(|s| s.key)
            .unwrap_or_default()
    }
}

/// Navigates an already-open PiP window to a new YouTube / YT Music video
/// picked from the overlay, keeping its position, size, focus and click-through.
pub(crate) async fn follow_media(
    app: &AppHandle,
    service: &str,
    video_id: &str,
    playlist_id: Option<&str>,
) -> Result<(), String> {
    if !super::is_open(app) {
        return Err("pip_not_open".to_string());
    }
    let url = build_pip_url(service, video_id, playlist_id, Some(0))?;
    let pip_gen = WINDOW_GEN.load(Ordering::SeqCst);
    follow_target(
        app.clone(),
        service.to_string(),
        url,
        video_id.trim().to_string(),
        playlist_id.is_some(),
        pip_gen,
    )
}

/// Navigates an already-open PiP window to a new Twitch / Kick / Apple Music
/// URL picked from the overlay.
pub(crate) async fn follow_url(
    app: &AppHandle,
    service: &str,
    raw_url: &str,
) -> Result<(), String> {
    if !super::is_open(app) {
        return Err("pip_not_open".to_string());
    }
    let (url, video_id) = build_service_pip_url(service, raw_url, Some(0))?;
    let pip_gen = WINDOW_GEN.load(Ordering::SeqCst);
    follow_target(app.clone(), service.to_string(), url, video_id, false, pip_gen)
}

/// Switches an already-open PiP window to a newly opened video/stream without
/// stealing focus or resetting click-through or opacity.
pub(crate) fn follow_target(
    app: AppHandle,
    service: String,
    url: url::Url,
    video_id: String,
    force_navigate: bool,
    pip_gen: u64,
) -> Result<(), String> {
    let clean_url = clean_url_without_fragment(&url);
    let handoff_key = if is_youtube_service(&service) {
        video_id.clone()
    } else {
        clean_url.clone()
    };

    schedule_handoff_pause(app.clone(), service.clone(), handoff_key, pip_gen);

    if !force_navigate {
        let fallback_service = CURRENT_SERVICE
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default();
        let fallback_video = CURRENT_VIDEO
            .lock()
            .map(|v| v.clone())
            .unwrap_or_default();
        let fallback_url = CURRENT_URL
            .lock()
            .map(|u| u.clone())
            .unwrap_or_default();
        let live_url = app
            .get_webview(WINDOW_LABEL)
            .and_then(|view| view.url().ok());
        let same_target = if is_youtube_service(&service) {
            let (live_service, live_video, _) = live_url
                .as_ref()
                .map(|u| parse_pip_return(u, &fallback_service, &fallback_video))
                .unwrap_or((fallback_service, fallback_video, 0));
            live_service == service && live_video == video_id && !video_id.is_empty()
        } else {
            let live_clean = live_url
                .as_ref()
                .map(clean_url_without_fragment)
                .unwrap_or(fallback_url);
            fallback_service == service && live_clean == clean_url
        };
        if same_target {
            return Ok(());
        }
    }

    clear_pip_state();
    if let Ok(mut slot) = CURRENT_SERVICE.lock() {
        *slot = service;
    }
    if let Ok(mut slot) = CURRENT_VIDEO.lock() {
        *slot = video_id;
    }
    if let Ok(mut slot) = CURRENT_URL.lock() {
        *slot = clean_url;
    }
    if let Ok(mut slot) = CURRENT_TITLE.lock() {
        slot.clear();
    }

    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        let _ = crate::webview_power::resume(&view);
        view.navigate(url).map_err(|error| error.to_string())?;
        schedule_script(app);
    }
    Ok(())
}

/// Pauses the Player/WebApp tab immediately and re-checks briefly while the
/// site's SPA finishes buffering so autoplay cannot leak double audio.
pub(crate) fn schedule_handoff_pause(app: AppHandle, service: String, key: String, pip_gen: u64) {
    pause_source_tab(&app, &service);
    tauri::async_runtime::spawn(async move {
        for delay in [350u64, 550, 800, 1_100] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || WINDOW_GEN.load(Ordering::SeqCst) != pip_gen {
                return;
            }
            if is_youtube_service(&service) {
                let Some(snap) = crate::youtube_host::watch_snapshot(&app, &service) else {
                    continue;
                };
                if snap.video_id != key {
                    return;
                }
                if snap.playing {
                    pause_source_tab(&app, &service);
                }
            } else {
                let Some(snap) = crate::web_apps::watch_snapshot(&app, &service) else {
                    continue;
                };
                if !key.is_empty() && !snap.url.is_empty() && snap.url != key {
                    return;
                }
                if snap.playing {
                    pause_source_tab(&app, &service);
                }
            }
        }
    });
}

/// Decides whether a Player or WebApp tab's latest snapshot represents a newly
/// opened video/stream that an active PiP window should follow.
pub(crate) fn detect_player_video_change(
    service: &str,
    last_seen: &mut String,
    key: &str,
    playing: bool,
    on_watch_url: bool,
) -> Option<String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        last_seen.clear();
        return None;
    }
    if trimmed == last_seen.as_str() {
        return None;
    }
    let active = match service {
        "ytmusic" => on_watch_url || playing,
        "applemusic" | "soundcloud" | "tidal" | "deezer" => playing,
        _ => on_watch_url,
    };
    if !active {
        return None;
    }
    *last_seen = trimmed.to_string();
    Some(trimmed.to_string())
}

/// Watches embedded service tabs while PiP is open so clicking a new
/// video/stream switches PiP automatically (when Auto-Follow is enabled), and
/// periodically keeps PiP above borderless games without stealing focus.
pub(crate) fn watch_player_changes(
    app: AppHandle,
    pip_gen: u64,
    initial: Vec<(String, String)>,
) {
    let mut tracked = initial;
    tauri::async_runtime::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || WINDOW_GEN.load(Ordering::SeqCst) != pip_gen {
                return;
            }
            tick = tick.wrapping_add(1);
            if tick % 4 == 0
                && !crate::overlay::panel_visible()
                && !crate::pip_unlock_pill::is_visible()
            {
                if let Some(window) = app.get_window(WINDOW_LABEL) {
                    raise_topmost_noactivate(&window);
                }
            }
            if !PIP_AUTO_FOLLOW.load(Ordering::Relaxed) {
                continue;
            }
            // Pick up any newly opened custom web apps every ~2.2s so Auto-Follow
            // tracks custom streaming tabs opened after PiP started too.
            if tick % 5 == 0 {
                for custom_id in crate::web_apps::alive_custom_ids(&app) {
                    if !tracked.iter().any(|(svc, _)| svc == &custom_id) {
                        let key = watch_key_for_service(&app, &custom_id);
                        tracked.push((custom_id, key));
                    }
                }
            }
            for (service, last_seen) in &mut tracked {
                let svc = service.as_str();
                if is_youtube_service(svc) {
                    let Some(snap) = crate::youtube_host::watch_snapshot(&app, svc) else {
                        continue;
                    };
                    if let Some(next_video) = detect_player_video_change(
                        svc,
                        last_seen,
                        &snap.video_id,
                        snap.playing,
                        snap.on_watch_url,
                    ) {
                        if let Ok(url) = build_pip_url(
                            svc,
                            &next_video,
                            snap.playlist_id.as_deref(),
                            Some(snap.position_ms),
                        ) {
                            if let Err(error) = follow_target(
                                app.clone(),
                                service.clone(),
                                url,
                                next_video,
                                snap.playlist_id.is_some(),
                                pip_gen,
                            ) {
                                eprintln!("[youtube-pip] {error}");
                            }
                        }
                    }
                } else {
                    let Some(snap) = crate::web_apps::watch_snapshot(&app, svc) else {
                        continue;
                    };
                    if detect_player_video_change(
                        svc,
                        last_seen,
                        &snap.key,
                        snap.playing,
                        snap.on_watch_url,
                    )
                    .is_some()
                    {
                        if let Ok((url, video_id)) =
                            build_service_pip_url(svc, &snap.url, Some(snap.position_ms))
                        {
                            if let Err(error) = follow_target(
                                app.clone(),
                                service.clone(),
                                url,
                                video_id,
                                false,
                                pip_gen,
                            ) {
                                eprintln!("[youtube-pip] {error}");
                            }
                        }
                    }
                }
            }
        }
    });
}

pub(crate) async fn return_from_pip(app: AppHandle, hint: Option<ReturnHint>) -> Result<(), String> {
    let fallback_service = CURRENT_SERVICE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_else(|_| "youtube".to_string());
    let fallback_video = CURRENT_VIDEO
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();
    let fallback_url = CURRENT_URL
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();

    let live_url = app
        .get_webview(WINDOW_LABEL)
        .and_then(|page| page.url().ok());
    let (page_service, page_video, page_seconds) = live_url
        .as_ref()
        .map(|url| parse_pip_return(url, &fallback_service, &fallback_video))
        .unwrap_or((fallback_service, fallback_video, 0));
    let page_clean_url = live_url
        .as_ref()
        .map(clean_url_without_fragment)
        .filter(|u| !u.is_empty())
        .unwrap_or(fallback_url);

    let (service, video_id, target_url, seconds) = match hint {
        Some(h) => (
            h.service.unwrap_or(page_service),
            h.video_id.unwrap_or(page_video),
            h.url.unwrap_or(page_clean_url),
            h.position_ms.map(|ms| ms / 1000).unwrap_or(page_seconds),
        ),
        None => (page_service, page_video, page_clean_url, page_seconds),
    };

    close_window(&app);

    let game_active = active_game_hwnd() != 0;
    if is_youtube_service(&service) {
        if !video_id.is_empty() {
            crate::youtube_host::resume_media_at(&app, &service, &video_id, seconds).await?;
            if !game_active {
                let _ = app.emit_to("main", "media-open", service.as_str());
            }
        }
    } else if is_web_app_service(&service) && !target_url.is_empty() {
        crate::web_apps::resume_media_url(&app, &service, &target_url, seconds).await?;
        if !game_active {
            let _ = app.emit_to("main", "webapp-open", service.as_str());
        }
    }
    Ok(())
}

/// Initialization scripts can beat a site's SPA boot; re-run the small
/// idempotent mount hook after the first paint and restore active badges /
/// CSS opacity / localized tooltips right after each page load.
pub(crate) fn schedule_script(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        for delay in [150u64, 450] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::Relaxed) {
                return;
            }
            sync_bar_badges(&app);
        }
        for delay in [750u64, 1_300, 3_500] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::Relaxed) {
                return;
            }
            if let Some(view) = app.get_webview(WINDOW_LABEL) {
                let _ = view.eval(PIP_SCRIPT);
                sync_bar_badges(&app);
            }
        }
    });
}
