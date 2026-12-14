//! Floating always-on-top Picture-in-Picture window for YouTube, YouTube Music,
//! Twitch, Kick and Apple Music.
//!
//! Split along clear responsibilities:
//! - `prefs`: disk persistence (`pip-prefs.json`)
//! - `url`: host validation, fragment decoding and corner geometry
//! - `win32`: Windows DWM/click-through/topmost/Unlock-pill hover handling
//! - `follow`: multi-tab auto-follow watcher and PiP-to-tab handback

mod follow;
mod prefs;
pub(crate) mod url;
mod win32;

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

pub(crate) use follow::{follow_media, follow_url};
use follow::{
    pause_source_tab, return_from_pip, schedule_handoff_pause, schedule_script,
    watch_key_for_service, watch_player_changes,
};
use prefs::PipPrefs;
use url::{
    build_pip_url, build_service_pip_url, clean_url_without_fragment, corner_position,
    infer_service_from_url, is_allowed_pip_navigation, is_supported_service, is_web_app_service,
    is_youtube_service, next_opacity_percent, parse_pip_fragment, parse_pip_fragment_json,
    parse_pip_return_query, PipFragment,
};
use win32::{
    apply_pip_click_through_on_ui_thread, hide_notopmost_immediately, launcher_is_foreground,
    raise_topmost_noactivate, reset_win32_hooks, show_window_topmost,
};

pub const WINDOW_LABEL: &str = "youtube-pip";
pub(crate) const PIP_SCRIPT: &str = include_str!("../youtube_pip.js");

pub(crate) static IS_OPEN: AtomicBool = AtomicBool::new(false);
pub(crate) static WINDOW_GEN: AtomicU64 = AtomicU64::new(0);
/// 0 top-right, 1 bottom-right, 2 bottom-left, 3 top-left.
static PIP_CORNER: AtomicUsize = AtomicUsize::new(0);
pub(crate) static PIP_CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
pub(crate) static CLICK_THROUGH_GEN: AtomicU64 = AtomicU64::new(0);
/// Window opacity percentage (`100`, `80`, `55`), applied inside WebView2 via
/// CSS over a DWM per-pixel transparent window.
static PIP_OPACITY_PERCENT: AtomicU8 = AtomicU8::new(100);
pub(crate) static PIP_AUTO_FOLLOW: AtomicBool = AtomicBool::new(true);
static PIP_SAVED_SIZE: Mutex<Option<(f64, f64)>> = Mutex::new(None);
static PIP_SAVED_POS: Mutex<Option<(f64, f64)>> = Mutex::new(None);
pub(crate) static CURRENT_SERVICE: Mutex<String> = Mutex::new(String::new());
pub(crate) static CURRENT_VIDEO: Mutex<String> = Mutex::new(String::new());
pub(crate) static CURRENT_URL: Mutex<String> = Mutex::new(String::new());
pub(crate) static CURRENT_TITLE: Mutex<String> = Mutex::new(String::new());
/// Last PiP snapshot sent through the navigation bridge for hash-routed sites.
static PIP_STATE: Mutex<Option<String>> = Mutex::new(None);

pub(crate) fn clear_pip_state() {
    if let Ok(mut slot) = PIP_STATE.lock() {
        *slot = None;
    }
}

fn live_pip_fragment(app: &AppHandle) -> Option<PipFragment> {
    let from_url = app
        .get_webview(WINDOW_LABEL)
        .and_then(|view| view.url().ok())
        .and_then(|url| parse_pip_fragment(&url));
    from_url.or_else(|| {
        PIP_STATE
            .lock()
            .ok()
            .and_then(|slot| slot.as_deref().and_then(parse_pip_fragment_json))
    })
}
static PIP_LABELS: Mutex<PipLabels> = Mutex::new(PipLabels {
    unlock: None,
    opacity: None,
    click_through: None,
    auto_follow: None,
    close: None,
    browse: None,
    previous: None,
    play_pause: None,
    next: None,
});

#[derive(Clone, Default)]
struct PipLabels {
    unlock: Option<String>,
    opacity: Option<String>,
    click_through: Option<String>,
    auto_follow: Option<String>,
    close: Option<String>,
    browse: Option<String>,
    previous: Option<String>,
    play_pause: Option<String>,
    next: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipLabelsInput {
    pub unlock: Option<String>,
    pub opacity: Option<String>,
    pub click_through: Option<String>,
    pub auto_follow: Option<String>,
    pub close: Option<String>,
    pub browse: Option<String>,
    pub previous: Option<String>,
    pub play_pause: Option<String>,
    pub next: Option<String>,
}

pub(crate) fn apply_loaded_prefs(clean: PipPrefs) {
    PIP_OPACITY_PERCENT.store(clean.opacity_percent, Ordering::Relaxed);
    PIP_AUTO_FOLLOW.store(clean.auto_follow, Ordering::Relaxed);
    PIP_CORNER.store(clean.corner, Ordering::Relaxed);
    if let Ok(mut slot) = PIP_SAVED_SIZE.lock() {
        *slot = clean.saved_size;
    }
    if let Ok(mut slot) = PIP_SAVED_POS.lock() {
        *slot = clean.saved_pos;
    }
}

fn current_prefs() -> PipPrefs {
    PipPrefs {
        opacity_percent: PIP_OPACITY_PERCENT.load(Ordering::Relaxed),
        auto_follow: PIP_AUTO_FOLLOW.load(Ordering::Relaxed),
        corner: PIP_CORNER.load(Ordering::Relaxed),
        saved_size: PIP_SAVED_SIZE.lock().ok().and_then(|s| *s),
        saved_pos: PIP_SAVED_POS.lock().ok().and_then(|s| *s),
    }
}

fn persist_prefs(app: &AppHandle) {
    prefs::save_async(app, current_prefs());
}

fn ensure_pip_allowed() -> Result<(), String> {
    if crate::overlay::is_anti_cheat_blocked() {
        return Err("@t:pip.blockedAntiCheat".to_string());
    }
    Ok(())
}

/// Fast lock-free check used by the hotkey loop.
pub fn is_open_flag() -> bool {
    IS_OPEN.load(Ordering::Relaxed)
}

/// True while the floating PiP window is alive.
pub fn is_open(app: &AppHandle) -> bool {
    IS_OPEN.load(Ordering::Relaxed) && app.get_window(WINDOW_LABEL).is_some()
}

/// True when the open PiP window is currently hosting `service`.
pub(crate) fn owns_service(app: &AppHandle, service: &str) -> bool {
    if !is_open(app) {
        return false;
    }
    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        if let Ok(url) = view.url() {
            if let Some(live_service) = infer_service_from_url(&url) {
                return live_service == service;
            }
        }
    }
    CURRENT_SERVICE
        .lock()
        .map(|slot| slot.as_str() == service)
        .unwrap_or(false)
}

/// True when PiP should follow a selection/navigation for `service`.
pub(crate) fn should_follow_service(app: &AppHandle, service: &str) -> bool {
    is_open(app) && (owns_service(app, service) || PIP_AUTO_FOLLOW.load(Ordering::Relaxed))
}

/// Closes PiP only when it is currently hosting `service`.
pub fn close_if_service(app: &AppHandle, service: &str) {
    if owns_service(app, service) {
        close_window(app);
    }
}

/// Live YouTube / YouTube Music state read from the open PiP window.
pub(crate) fn live_media_now(
    app: &AppHandle,
    service: &str,
) -> Option<crate::youtube_host::MediaPageNow> {
    if !is_youtube_service(service) || !owns_service(app, service) {
        return None;
    }
    let view = app.get_webview(WINDOW_LABEL)?;
    let url = view.url().ok()?;
    let frag = live_pip_fragment(app)?;
    let audio = crate::webview_power::is_playing_audio(&view);
    let clean_url = if !frag.url.is_empty() {
        frag.url
    } else {
        clean_url_without_fragment(&url)
    };
    Some(crate::youtube_host::MediaPageNow {
        title: frag.title,
        artist: frag.artist,
        album: frag.album,
        art: frag.art,
        playing: frag.playing || audio,
        audio,
        position_ms: frag.position_ms,
        duration_ms: frag.duration_ms,
        video_id: frag.video_id,
        volume_percent: frag.volume_percent.min(100),
        muted: frag.muted,
        rate: if frag.rate.is_finite() && frag.rate > 0.0 {
            frag.rate
        } else {
            1.0
        },
        is_live: frag.is_live,
        is_ad: frag.is_ad,
        can_skip_ad: frag.can_skip_ad,
        url: clean_url,
    })
}

/// Live Twitch / Kick / Apple Music state read from the open PiP window.
pub(crate) fn live_web_app_now(
    app: &AppHandle,
    service: &str,
) -> Option<crate::web_apps::WebAppMediaNow> {
    if !is_web_app_service(service) || !owns_service(app, service) {
        return None;
    }
    let view = app.get_webview(WINDOW_LABEL)?;
    let url = view.url().ok()?;
    let frag = live_pip_fragment(app)?;
    if frag.title.trim().is_empty() {
        return None;
    }
    let audio = crate::webview_power::is_playing_audio(&view);
    let clean_url = if !frag.url.is_empty() {
        frag.url
    } else {
        clean_url_without_fragment(&url)
    };
    Some(crate::web_apps::WebAppMediaNow {
        title: frag.title,
        artist: frag.artist,
        album: frag.album,
        art: frag.art,
        playing: frag.playing || audio,
        audio,
        position_ms: frag.position_ms as f64,
        duration_ms: frag.duration_ms as f64,
        is_live: frag.is_live,
        volume_percent: (frag.volume_percent as f64).clamp(0.0, 100.0),
        muted: frag.muted,
        rate: if frag.rate.is_finite() && frag.rate > 0.0 {
            frag.rate.clamp(0.25, 4.0)
        } else {
            1.0
        },
        url: clean_url,
    })
}

/// Forwards a transport command from the overlay or miniplayer straight into PiP.
pub(crate) fn control_pip(app: &AppHandle, action: &str, value: Option<f64>) -> Result<(), String> {
    let view = app
        .get_webview(WINDOW_LABEL)
        .ok_or_else(|| "pip_not_open".to_string())?;
    let action_json = serde_json::to_string(action).unwrap_or_else(|_| "\"\"".to_string());
    let value_js = match value.filter(|v| v.is_finite()) {
        Some(v) => v.to_string(),
        None => "null".to_string(),
    };
    view.eval(&format!(
        "window.__efxlvePipControl && window.__efxlvePipControl({action_json}, {value_js})"
    ))
    .map_err(|error| error.to_string())
}

/// Seeks the live PiP window to a fraction (0–1) of its duration.
pub(crate) fn seek_pip(app: &AppHandle, ratio: f64) -> Result<(), String> {
    let view = app
        .get_webview(WINDOW_LABEL)
        .ok_or_else(|| "pip_not_open".to_string())?;
    let ratio = if ratio.is_finite() {
        ratio.clamp(0.0, 1.0)
    } else {
        0.0
    };
    view.eval(&format!(
        "window.__efxlvePipSeek && window.__efxlvePipSeek({ratio})"
    ))
    .map_err(|error| error.to_string())
}

/// Updates localized labels for the floating Unlock pill and PiP hover toolbar.
#[tauri::command]
pub fn youtube_pip_set_labels(app: AppHandle, labels: PipLabelsInput) {
    if let Some(unlock) = labels.unlock.as_deref() {
        crate::pip_unlock_pill::set_label(unlock);
    }
    if let Ok(mut slot) = PIP_LABELS.lock() {
        slot.unlock = labels.unlock.filter(|s| !s.trim().is_empty());
        slot.opacity = labels.opacity.filter(|s| !s.trim().is_empty());
        slot.click_through = labels.click_through.filter(|s| !s.trim().is_empty());
        slot.auto_follow = labels.auto_follow.filter(|s| !s.trim().is_empty());
        slot.close = labels.close.filter(|s| !s.trim().is_empty());
        slot.browse = labels.browse.filter(|s| !s.trim().is_empty());
        slot.previous = labels.previous.filter(|s| !s.trim().is_empty());
        slot.play_pause = labels.play_pause.filter(|s| !s.trim().is_empty());
        slot.next = labels.next.filter(|s| !s.trim().is_empty());
    }
    if IS_OPEN.load(Ordering::Relaxed) {
        sync_bar_badges(&app);
    }
}

/// Opens (or navigates) the floating PiP window for a YouTube / YT Music video.
#[tauri::command]
pub fn youtube_pip_open(
    app: AppHandle,
    service: String,
    video_id: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    prefs::ensure_loaded(&app);
    ensure_pip_allowed()?;
    let url = build_pip_url(&service, &video_id, None, position_ms)?;
    let trimmed_video = video_id.trim().to_string();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip_target(app, service, url, trimmed_video).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Opens (or navigates) the floating PiP window for any supported service URL.
#[tauri::command]
pub fn youtube_pip_open_url(
    app: AppHandle,
    service: String,
    url: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    prefs::ensure_loaded(&app);
    ensure_pip_allowed()?;
    let (resolved_url, video_id) = build_service_pip_url(&service, &url, position_ms)?;
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip_target(app, service, resolved_url, video_id).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Opens PiP for the active app's current video/stream.
#[tauri::command]
pub fn youtube_pip_current(app: AppHandle, service: String) -> Result<(), String> {
    prefs::ensure_loaded(&app);
    ensure_pip_allowed()?;
    if is_youtube_service(&service) {
        let (video_id, playlist_id, position_ms, service) =
            crate::youtube_host::media_url_and_position(&app, &service)
                .ok_or_else(|| "no_media_video".to_string())?;
        let url = build_pip_url(&service, &video_id, playlist_id.as_deref(), Some(position_ms))?;
        let trimmed_video = video_id.trim().to_string();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = open_pip_target(app, service, url, trimmed_video).await {
                eprintln!("[youtube-pip] {error}");
            }
        });
        return Ok(());
    }
    if is_web_app_service(&service) {
        let (raw_url, position_ms) = crate::web_apps::media_url_and_position(&app, &service)
            .ok_or_else(|| "no_media_video".to_string())?;
        let (resolved_url, video_id) = build_service_pip_url(&service, &raw_url, Some(position_ms))?;
        tauri::async_runtime::spawn(async move {
            if let Err(error) = open_pip_target(app, service, resolved_url, video_id).await {
                eprintln!("[youtube-pip] {error}");
            }
        });
        return Ok(());
    }
    Err("bad_service".to_string())
}

#[tauri::command]
pub fn youtube_pip_close(app: AppHandle) {
    close_window(&app);
}

#[tauri::command]
pub fn youtube_pip_close_service(app: AppHandle, service: String) {
    close_if_service(&app, &service);
}

#[tauri::command]
pub async fn youtube_pip_return(app: AppHandle) -> Result<(), String> {
    return_from_pip(app, None).await
}

#[tauri::command]
pub fn youtube_pip_cycle_corner(app: AppHandle) -> bool {
    cycle_corner(&app)
}

#[tauri::command]
pub fn youtube_pip_cycle_opacity(app: AppHandle) -> u8 {
    cycle_opacity(&app)
}

#[tauri::command]
pub fn youtube_pip_set_click_through(app: AppHandle, enabled: bool) -> bool {
    set_click_through(&app, enabled)
}

#[tauri::command]
pub fn youtube_pip_set_auto_follow(app: AppHandle, enabled: bool) -> bool {
    prefs::ensure_loaded(&app);
    PIP_AUTO_FOLLOW.store(enabled, Ordering::Relaxed);
    persist_prefs(&app);
    if IS_OPEN.load(Ordering::Relaxed) {
        sync_bar_badges(&app);
    }
    enabled
}

#[tauri::command]
pub fn youtube_pip_state(app: AppHandle) -> serde_json::Value {
    prefs::ensure_loaded(&app);
    let fallback_service = CURRENT_SERVICE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_else(|_| "youtube".to_string());
    let fallback_title = CURRENT_TITLE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();
    let fallback_url = CURRENT_URL
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();
    let live = live_pip_fragment(&app);
    let service = live
        .as_ref()
        .map(|f| f.service.as_str())
        .filter(|s| is_supported_service(s))
        .map(str::to_string)
        .unwrap_or(fallback_service);
    let title = live
        .as_ref()
        .map(|f| f.title.clone())
        .filter(|t| !t.is_empty())
        .unwrap_or(fallback_title);
    let url = live
        .map(|f| f.url)
        .filter(|u| !u.is_empty())
        .unwrap_or(fallback_url);
    serde_json::json!({
        "open": IS_OPEN.load(Ordering::Relaxed),
        "service": service,
        "title": title,
        "url": url,
        "clickThrough": PIP_CLICK_THROUGH.load(Ordering::Relaxed),
        "opacityPercent": PIP_OPACITY_PERCENT.load(Ordering::Relaxed),
        "autoFollow": PIP_AUTO_FOLLOW.load(Ordering::Relaxed),
        "canClickThrough": cfg!(windows),
    })
}

pub fn toggle_click_through(app: &AppHandle) -> bool {
    let next = !PIP_CLICK_THROUGH.load(Ordering::Relaxed);
    set_click_through(app, next)
}

pub fn set_click_through(app: &AppHandle, on: bool) -> bool {
    crate::pip_unlock_pill::hide();
    if !IS_OPEN.load(Ordering::Relaxed) || app.get_window(WINDOW_LABEL).is_none() {
        return false;
    }
    #[cfg(not(windows))]
    if on {
        return false;
    }
    let lock_gen = CLICK_THROUGH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    PIP_CLICK_THROUGH.store(on, Ordering::SeqCst);
    apply_pip_click_through_on_ui_thread(app, on);
    sync_bar_badges(app);
    #[cfg(windows)]
    if on {
        win32::watch_unlock_pill_hover(app.clone(), lock_gen);
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(35)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || PIP_CLICK_THROUGH.load(Ordering::SeqCst) {
                return;
            }
            let orig = handle
                .get_window(WINDOW_LABEL)
                .and_then(|w| w.inner_size().ok());
            if let Some(size) = orig {
                let ui1 = handle.clone();
                let nudged = tauri::PhysicalSize {
                    width: size.width,
                    height: size.height.saturating_sub(1).max(1),
                };
                let _ = handle.run_on_main_thread(move || {
                    if let Some(w) = ui1.get_window(WINDOW_LABEL) {
                        let _ = w.set_size(tauri::Size::Physical(nudged));
                    }
                    win32::rebind_webview2_visual(&ui1);
                });
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                if !IS_OPEN.load(Ordering::SeqCst) || PIP_CLICK_THROUGH.load(Ordering::SeqCst) {
                    return;
                }
                let ui2 = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    let allow_activate = launcher_is_foreground(&ui2);
                    if let Some(w) = ui2.get_window(WINDOW_LABEL) {
                        let _ = w.set_size(tauri::Size::Physical(size));
                        win32::raise_topmost_show(&w, allow_activate);
                    }
                });
            }
        });
    }
    #[cfg(not(windows))]
    let _ = lock_gen;
    true
}

fn cycle_opacity(app: &AppHandle) -> u8 {
    prefs::ensure_loaded(app);
    let current = PIP_OPACITY_PERCENT.load(Ordering::Relaxed);
    let next = next_opacity_percent(current);
    PIP_OPACITY_PERCENT.store(next, Ordering::Relaxed);
    persist_prefs(app);
    if IS_OPEN.load(Ordering::Relaxed) {
        sync_bar_badges(app);
    }
    next
}

pub(crate) fn sync_bar_badges(app: &AppHandle) {
    let click_through = PIP_CLICK_THROUGH.load(Ordering::Relaxed);
    let pct = PIP_OPACITY_PERCENT.load(Ordering::Relaxed);
    let auto_follow = PIP_AUTO_FOLLOW.load(Ordering::Relaxed);
    let can_click_through = cfg!(windows);
    let labels = PIP_LABELS.lock().map(|slot| slot.clone()).unwrap_or_default();
    let cfg_json = serde_json::json!({
        "canClickThrough": can_click_through,
        "autoFollow": auto_follow,
        "labels": {
            "opacity": labels.opacity,
            "clickThrough": labels.click_through,
            "autoFollow": labels.auto_follow,
            "close": labels.close,
            "browse": labels.browse,
            "previous": labels.previous,
            "playPause": labels.play_pause,
            "next": labels.next,
        },
    })
    .to_string();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(view) = handle.get_webview(WINDOW_LABEL) {
            let _ = view.eval(&format!(
                "window.__efxlvePipConfig && window.__efxlvePipConfig({cfg_json});\
                 window.__efxlvePipClickThrough && window.__efxlvePipClickThrough({click_through});\
                 window.__efxlvePipOpacity && window.__efxlvePipOpacity({pct});"
            ));
        }
    });
}

/// Re-asserts PiP topmost placement over the active game without discarding a
/// user-dragged position (only clamps onto the game monitor if out of bounds).
pub fn reassert_over_game(app: &AppHandle) {
    if !IS_OPEN.load(Ordering::Relaxed) {
        return;
    }
    let Some(window) = app.get_window(WINDOW_LABEL) else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.1);
    let (width, height) = window
        .inner_size()
        .map(|size| (size.width as f64 / scale, size.height as f64 / scale))
        .unwrap_or((480.0, 298.0));
    let (left, top, monitor_w, monitor_h) = active_monitor_logical(app, scale);
    let saved_pos = PIP_SAVED_POS.lock().ok().and_then(|slot| *slot);
    if let Some((sx, sy)) = saved_pos {
        let in_monitor = sx + width > left + 32.0
            && sx < left + monitor_w - 32.0
            && sy + height > top + 32.0
            && sy < top + monitor_h - 32.0;
        if !in_monitor {
            let cx = sx.clamp(left + 12.0, (left + monitor_w - width - 12.0).max(left + 12.0));
            let cy = sy.clamp(top + 12.0, (top + monitor_h - height - 12.0).max(top + 12.0));
            let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(cx, cy)));
        }
    } else {
        let (x, y) = corner_position(
            PIP_CORNER.load(Ordering::Relaxed),
            left,
            top,
            monitor_w,
            monitor_h,
            width,
            height,
            16.0,
        );
        let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
    }
    raise_topmost_noactivate(&window);
}

pub fn close_window(app: &AppHandle) {
    crate::pip_unlock_pill::hide();
    CLICK_THROUGH_GEN.fetch_add(1, Ordering::SeqCst);
    PIP_CLICK_THROUGH.store(false, Ordering::SeqCst);
    IS_OPEN.store(false, Ordering::SeqCst);
    clear_pip_state();
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        remember_window_size(&window);
        remember_window_pos(&window);
        persist_prefs(app);
    }
    let close_gen = WINDOW_GEN.load(Ordering::SeqCst);

    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        let _ = view.eval(
            "document.querySelectorAll('video,audio').forEach(m=>{try{m.pause();}catch(e){}});\
             try{const mk=window.MusicKit&&window.MusicKit.getInstance&&window.MusicKit.getInstance();if(mk)mk.pause();}catch(e){}",
        );
    }
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        hide_notopmost_immediately(&window);
        let _ = window.set_always_on_top(false);
        let _ = window.hide();
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        if WINDOW_GEN.load(Ordering::SeqCst) != close_gen || IS_OPEN.load(Ordering::SeqCst) {
            return;
        }
        if let Some(window) = handle.get_window(WINDOW_LABEL) {
            let _ = window.destroy();
        }
    });
}

fn remember_window_size(window: &tauri::Window) {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.1);
    if let Ok(size) = window.inner_size() {
        let w = (size.width as f64 / scale).round();
        let h = (size.height as f64 / scale).round();
        if w >= 280.0 && h >= 158.0 && w <= 1280.0 && h <= 800.0 {
            if let Ok(mut slot) = PIP_SAVED_SIZE.lock() {
                *slot = Some((w, h));
            }
        }
    }
}

fn remember_window_pos(window: &tauri::Window) {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.1);
    if let Ok(pos) = window.outer_position() {
        let x = (pos.x as f64 / scale).round();
        let y = (pos.y as f64 / scale).round();
        if x.is_finite() && y.is_finite() && x > -16_000.0 && y > -16_000.0 {
            if let Ok(mut slot) = PIP_SAVED_POS.lock() {
                *slot = Some((x, y));
            }
        }
    }
}

async fn open_pip_target(
    app: AppHandle,
    service: String,
    url: ::url::Url,
    video_id: String,
) -> Result<(), String> {
    let pip_gen = WINDOW_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let clean_url = clean_url_without_fragment(&url);
    clear_pip_state();

    pause_source_tab(&app, &service);

    if let Ok(mut slot) = CURRENT_SERVICE.lock() {
        *slot = service.clone();
    }
    if let Ok(mut slot) = CURRENT_VIDEO.lock() {
        *slot = video_id.clone();
    }
    if let Ok(mut slot) = CURRENT_URL.lock() {
        *slot = clean_url.clone();
    }
    if let Ok(mut slot) = CURRENT_TITLE.lock() {
        slot.clear();
    }

    let mut initial_keys: Vec<(String, String)> = [
        ("youtube", if service == "youtube" { video_id.clone() } else { watch_key_for_service(&app, "youtube") }),
        ("ytmusic", if service == "ytmusic" { video_id.clone() } else { watch_key_for_service(&app, "ytmusic") }),
        ("twitch", if service == "twitch" { clean_url.clone() } else { watch_key_for_service(&app, "twitch") }),
        ("kick", if service == "kick" { clean_url.clone() } else { watch_key_for_service(&app, "kick") }),
        ("applemusic", watch_key_for_service(&app, "applemusic")),
        ("netflix", if service == "netflix" { clean_url.clone() } else { watch_key_for_service(&app, "netflix") }),
        ("primevideo", if service == "primevideo" { clean_url.clone() } else { watch_key_for_service(&app, "primevideo") }),
        ("disneyplus", if service == "disneyplus" { clean_url.clone() } else { watch_key_for_service(&app, "disneyplus") }),
        ("hbomax", if service == "hbomax" { clean_url.clone() } else { watch_key_for_service(&app, "hbomax") }),
        ("crunchyroll", if service == "crunchyroll" { clean_url.clone() } else { watch_key_for_service(&app, "crunchyroll") }),
        ("appletv", if service == "appletv" { clean_url.clone() } else { watch_key_for_service(&app, "appletv") }),
        ("plex", if service == "plex" { clean_url.clone() } else { watch_key_for_service(&app, "plex") }),
        ("soundcloud", watch_key_for_service(&app, "soundcloud")),
        ("tidal", watch_key_for_service(&app, "tidal")),
        ("deezer", watch_key_for_service(&app, "deezer")),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v))
    .collect();
    for custom_id in crate::web_apps::alive_custom_ids(&app) {
        let key = if service == custom_id {
            clean_url.clone()
        } else {
            watch_key_for_service(&app, &custom_id)
        };
        initial_keys.push((custom_id, key));
    }
    if crate::web_apps::is_custom_app_id(&service)
        && !initial_keys.iter().any(|(k, _)| k == &service)
    {
        initial_keys.push((service.clone(), clean_url.clone()));
    }

    let handoff_key = if is_youtube_service(&service) {
        video_id.clone()
    } else {
        clean_url.clone()
    };

    if let Some(host) = app.get_window(WINDOW_LABEL) {
        IS_OPEN.store(true, Ordering::SeqCst);
        set_click_through(&app, false);
        if let Some(view) = app.get_webview(WINDOW_LABEL) {
            let _ = crate::webview_power::resume(&view);
            view.navigate(url).map_err(|error| error.to_string())?;
        }
        let allow_activate = launcher_is_foreground(&app);
        show_window_topmost(&host, allow_activate);
        let _ = host.unminimize();
        let _ = host.set_always_on_top(true);
        if allow_activate {
            let _ = host.show();
            let _ = host.set_focus();
        }
        schedule_handoff_pause(app.clone(), service, handoff_key, pip_gen);
        schedule_script(app.clone());
        watch_player_changes(app, pip_gen, initial_keys);
        return Ok(());
    }

    let (x, y, width, height) = pip_placement(&app);
    let nav_app = app.clone();
    let window = WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))
        .title("Efxlve PiP")
        .inner_size(width, height)
        .min_inner_size(280.0, 158.0)
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .initialization_script(PIP_SCRIPT)
        .on_navigation(move |target| handle_pip_navigation(&nav_app, target))
        .on_new_window(|target, _| {
            // Sign-in needs a real popup so the provider can hand the session
            // back through `window.opener`; keep every other popup denied.
            if crate::youtube_host::is_google_auth_url(&target)
                || crate::web_apps::is_oauth_popup_url(&target)
            {
                tauri::webview::NewWindowResponse::Allow
            } else {
                tauri::webview::NewWindowResponse::Deny
            }
        })
        .build()
        .map_err(|error| error.to_string())?;

    let allow_activate = launcher_is_foreground(&app);
    show_window_topmost(&window.as_ref().window(), allow_activate);
    let _ = window.set_always_on_top(true);
    if allow_activate {
        let _ = window.show();
        let _ = window.set_focus();
    }

    let event_window = window.clone();
    let persist_app = app.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(_) => remember_window_size(&event_window.as_ref().window()),
        tauri::WindowEvent::Moved(_) => remember_window_pos(&event_window.as_ref().window()),
        tauri::WindowEvent::Destroyed => {
            // The window is reused across opens, so the creation-time
            // generation is stale after the first reuse. Clean up whenever the
            // destroyed window is no longer the live PiP host.
            if persist_app.get_window(WINDOW_LABEL).is_none() {
                crate::pip_unlock_pill::hide();
                CLICK_THROUGH_GEN.fetch_add(1, Ordering::SeqCst);
                IS_OPEN.store(false, Ordering::SeqCst);
                PIP_CLICK_THROUGH.store(false, Ordering::SeqCst);
                clear_pip_state();
                reset_win32_hooks();
                persist_prefs(&persist_app);
            }
        }
        _ => {}
    });

    IS_OPEN.store(true, Ordering::SeqCst);
    schedule_handoff_pause(app.clone(), service, handoff_key, pip_gen);
    schedule_script(app.clone());
    watch_player_changes(app, pip_gen, initial_keys);
    Ok(())
}

fn handle_pip_navigation(app: &AppHandle, target: &::url::Url) -> bool {
    if target.host_str() != Some("efxlve.local") {
        if is_allowed_pip_navigation(target) {
            clear_pip_state();
            return true;
        }
        if matches!(target.scheme(), "http" | "https") {
            let _ = app.opener().open_url(target.as_str(), None::<&str>);
        }
        return false;
    }
    match target.path() {
        "/pip-close" => close_window(app),
        "/pip-corner" => {
            cycle_corner(app);
        }
        "/pip-opacity" => {
            cycle_opacity(app);
        }
        "/pip-click-through" => {
            toggle_click_through(app);
        }
        "/pip-auto-follow" => {
            let next = !PIP_AUTO_FOLLOW.load(Ordering::Relaxed);
            PIP_AUTO_FOLLOW.store(next, Ordering::Relaxed);
            persist_prefs(app);
            sync_bar_badges(app);
        }
        "/pip-unlock" => {
            set_click_through(app, false);
        }
        "/pip-return" => {
            let hint = parse_pip_return_query(target);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = return_from_pip(app, Some(hint)).await {
                    eprintln!("[youtube-pip] {error}");
                }
            });
        }
        "/pip-state" => {
            if let Some(raw) = target
                .query_pairs()
                .find(|(key, _)| key == "data")
                .map(|(_, value)| value.into_owned())
            {
                if parse_pip_fragment_json(&raw).is_some() {
                    if let Ok(mut slot) = PIP_STATE.lock() {
                        *slot = Some(raw);
                    }
                }
            }
        }
        "/pip-drag" => {
            if let Some(window) = app.get_window(WINDOW_LABEL) {
                let _ = window.start_dragging();
            }
        }
        _ => {}
    }
    false
}

fn cycle_corner(app: &AppHandle) -> bool {
    let next = (PIP_CORNER.load(Ordering::Relaxed) + 1) % 4;
    PIP_CORNER.store(next, Ordering::Relaxed);
    if let Ok(mut slot) = PIP_SAVED_POS.lock() {
        *slot = None;
    }
    persist_prefs(app);
    let Some(window) = app.get_window(WINDOW_LABEL) else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.1);
    let (width, height) = window
        .inner_size()
        .map(|size| (size.width as f64 / scale, size.height as f64 / scale))
        .unwrap_or((480.0, 298.0));
    let (left, top, monitor_w, monitor_h) = active_monitor_logical(app, scale);
    let (x, y) = corner_position(next, left, top, monitor_w, monitor_h, width, height, 16.0);
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
    true
}

pub(crate) fn active_game_hwnd() -> isize {
    crate::overlay::STATE
        .lock()
        .map(|state| state.game_hwnd)
        .unwrap_or(0)
}

fn active_monitor_logical(app: &AppHandle, fallback_scale: f64) -> (f64, f64, f64, f64) {
    let game_hwnd = active_game_hwnd();
    if game_hwnd != 0 {
        if let Some((mx, my, mw, mh)) = crate::overlay::hud::monitor_rect_for(game_hwnd) {
            let scale = scale_for_physical_monitor(app, mx, my)
                .unwrap_or(fallback_scale)
                .max(0.1);
            return (
                mx as f64 / scale,
                my as f64 / scale,
                mw as f64 / scale,
                mh as f64 / scale,
            );
        }
    }
    if let Some(main) = app.get_window("main") {
        if let Ok(Some(monitor)) = main.current_monitor() {
            let scale = monitor.scale_factor().max(0.1);
            let pos = monitor.position();
            let size = monitor.size();
            return (
                pos.x as f64 / scale,
                pos.y as f64 / scale,
                size.width as f64 / scale,
                size.height as f64 / scale,
            );
        }
    }
    if let Some((mx, my, mw, mh)) = crate::overlay::hud::monitor_rect_for(0) {
        let scale = fallback_scale.max(0.1);
        return (
            mx as f64 / scale,
            my as f64 / scale,
            mw as f64 / scale,
            mh as f64 / scale,
        );
    }
    (0.0, 0.0, 1920.0, 1080.0)
}

fn scale_for_physical_monitor(app: &AppHandle, mx: i32, my: i32) -> Option<f64> {
    let probe = app
        .get_window("main")
        .or_else(|| app.get_window(WINDOW_LABEL))?;
    let monitors = probe.available_monitors().ok()?;
    monitors
        .into_iter()
        .find(|monitor| monitor.position().x == mx && monitor.position().y == my)
        .map(|monitor| monitor.scale_factor())
}

fn pip_placement(app: &AppHandle) -> (f64, f64, f64, f64) {
    let fallback_scale = app
        .get_window("main")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0)
        .max(0.1);
    let (left, top, monitor_w, monitor_h) = active_monitor_logical(app, fallback_scale);
    let saved = PIP_SAVED_SIZE.lock().ok().and_then(|slot| *slot);
    let (width, height) = match saved {
        Some((w, h)) => (
            w.clamp(280.0, (monitor_w * 0.65).max(320.0)).round(),
            h.clamp(158.0, (monitor_h * 0.65).max(180.0)).round(),
        ),
        None => {
            let w = (monitor_w * 0.34).clamp(320.0, 500.0).round();
            let h = (w * 9.0 / 16.0).round();
            (w, h)
        }
    };
    let saved_pos = PIP_SAVED_POS.lock().ok().and_then(|slot| *slot);
    let (x, y) = match saved_pos {
        Some((sx, sy))
            if sx + width > left + 32.0
                && sx < left + monitor_w - 32.0
                && sy + height > top + 32.0
                && sy < top + monitor_h - 32.0 =>
        {
            (
                sx.clamp(left + 8.0, (left + monitor_w - width - 8.0).max(left + 8.0)),
                sy.clamp(top + 8.0, (top + monitor_h - height - 8.0).max(top + 8.0)),
            )
        }
        _ => corner_position(
            PIP_CORNER.load(Ordering::Relaxed),
            left,
            top,
            monitor_w,
            monitor_h,
            width,
            height,
            16.0,
        ),
    };
    (x, y, width, height)
}

#[cfg(test)]
mod tests {
    use super::follow::detect_player_video_change;
    use super::url::{
        build_pip_url, build_service_pip_url, clean_url_without_fragment, corner_position,
        infer_service_from_url, is_allowed_pip_navigation, next_opacity_percent, parse_pip_return,
        parse_pip_return_query,
    };
    use super::PIP_SCRIPT;

    #[test]
    fn pip_corners_step_clockwise() {
        assert_eq!(corner_position(0, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 16.0));
        assert_eq!(corner_position(1, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 766.0));
        assert_eq!(corner_position(2, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 766.0));
        assert_eq!(corner_position(3, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 16.0));
    }

    #[test]
    fn pip_url_validates_all_five_services_and_blocks_external_nav() {
        let yt = build_pip_url("youtube", "dQw4w9WgXcQ", Some("PL99"), Some(45_900)).unwrap();
        assert_eq!(
            yt.as_str(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL99&autoplay=1&t=45s"
        );
        let ytm = build_pip_url("ytmusic", "abc123", None, Some(0)).unwrap();
        assert_eq!(ytm.as_str(), "https://music.youtube.com/watch?v=abc123&autoplay=1");
        assert!(build_pip_url("spotify", "abc123", None, None).is_err());

        let (tw, _) =
            build_service_pip_url("twitch", "https://www.twitch.tv/elraenn#efxlve-webapp=1", None)
                .unwrap();
        assert_eq!(tw.as_str(), "https://www.twitch.tv/elraenn");

        let (kk, _) = build_service_pip_url("kick", "https://kick.com/xqc", None).unwrap();
        assert_eq!(kk.as_str(), "https://kick.com/xqc");

        let (am, _) =
            build_service_pip_url("applemusic", "https://music.apple.com/us/album/test", None)
                .unwrap();
        assert_eq!(am.as_str(), "https://music.apple.com/us/album/test");

        assert!(is_allowed_pip_navigation(&tw));
        assert!(is_allowed_pip_navigation(&::url::Url::parse("https://accounts.google.com/v3").unwrap()));
        assert!(!is_allowed_pip_navigation(&::url::Url::parse("https://sponsor.example.com/offer").unwrap()));
        assert!(!is_allowed_pip_navigation(&::url::Url::parse("data:text/html,<h1>x</h1>").unwrap()));
    }

    #[test]
    fn site_hash_routes_survive_pip_urls_and_launcher_state_is_stripped() {
        let site = "https://app.plex.tv/desktop/#!/server/abc/details?key=%2Flibrary";
        let parsed = ::url::Url::parse(site).unwrap();
        let (pip, _) = build_service_pip_url("plex", site, None).unwrap();
        assert_eq!(pip.as_str(), site);
        assert_eq!(clean_url_without_fragment(&parsed), site);

        let stateful = "https://www.twitch.tv/channel#efxlve-webapp=%7B%22a%22%3A1%7D";
        let (pip, _) = build_service_pip_url("twitch", stateful, None).unwrap();
        assert_eq!(pip.as_str(), "https://www.twitch.tv/channel");
        let clean = clean_url_without_fragment(&::url::Url::parse(stateful).unwrap());
        assert_eq!(clean, "https://www.twitch.tv/channel");
        assert!(PIP_SCRIPT.contains("pip-state"));
    }

    #[test]
    fn infer_service_recognizes_all_five_hosts() {
        let parse = |raw: &str| ::url::Url::parse(raw).unwrap();
        assert_eq!(infer_service_from_url(&parse("https://www.youtube.com/watch?v=1")), Some("youtube"));
        assert_eq!(infer_service_from_url(&parse("https://music.youtube.com/watch?v=1")), Some("ytmusic"));
        assert_eq!(infer_service_from_url(&parse("https://www.twitch.tv/ch")), Some("twitch"));
        assert_eq!(infer_service_from_url(&parse("https://kick.com/ch")), Some("kick"));
        assert_eq!(infer_service_from_url(&parse("https://music.apple.com/us/browse")), Some("applemusic"));
        assert_eq!(infer_service_from_url(&parse("https://example.com/")), None);
    }

    #[test]
    fn pip_follow_detects_new_videos_streams_and_tracks() {
        let mut yt = "vidA".to_string();
        assert_eq!(detect_player_video_change("youtube", &mut yt, "vidA", false, true), None);
        assert_eq!(detect_player_video_change("youtube", &mut yt, "", false, false), None);
        assert_eq!(
            detect_player_video_change("youtube", &mut yt, "vidB", false, true).as_deref(),
            Some("vidB")
        );
        assert_eq!(detect_player_video_change("youtube", &mut yt, "hover1", true, false), None);
    }

    #[test]
    fn pip_return_and_opacity_step_correctly() {
        let encoded = ::url::form_urlencoded::byte_serialize(
            br#"{"service":"ytmusic","videoId":"xyz789","positionMs":125400}"#,
        )
        .collect::<String>();
        let url = ::url::Url::parse(&format!(
            "https://music.youtube.com/watch?v=old111#efxlve={encoded}"
        ))
        .unwrap();
        assert_eq!(
            parse_pip_return(&url, "youtube", "fallback"),
            ("ytmusic".to_string(), "xyz789".to_string(), 125)
        );
        let hint = parse_pip_return_query(
            &::url::Url::parse(
                "https://efxlve.local/pip-return?service=twitch&url=https%3A%2F%2Fwww.twitch.tv%2Felraenn&positionMs=42900",
            )
            .unwrap(),
        );
        assert_eq!(hint.service.as_deref(), Some("twitch"));
        assert_eq!(next_opacity_percent(100), 80);
        assert_eq!(next_opacity_percent(80), 55);
        assert_eq!(next_opacity_percent(55), 100);
    }

    #[test]
    fn pip_script_is_trusted_types_safe_and_sizes_video_container() {
        for forbidden in [
            "innerHTML",
            "outerHTML",
            "insertAdjacentHTML",
            "document.write",
            "pip-meta",
        ] {
            assert!(
                !PIP_SCRIPT.contains(forbidden),
                "youtube_pip.js must not use `{forbidden}`"
            );
        }
        assert!(PIP_SCRIPT.contains(".html5-video-container"));
        assert!(PIP_SCRIPT.contains("data-efxlve-pip-stage"));
        assert!(PIP_SCRIPT.contains("data-efxlve-pip-main"));
        assert!(PIP_SCRIPT.contains("isSvodSite"));
        assert!(PIP_SCRIPT.contains("__efxlvePipControl"));
        assert!(PIP_SCRIPT.contains("__efxlvePipConfig"));
        assert!(PIP_SCRIPT.contains("--efxlve-pip-alpha"));
    }
}
