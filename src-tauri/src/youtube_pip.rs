//! Floating always-on-top Picture-in-Picture window for YouTube, YouTube Music,
//! Twitch, Kick and Apple Music.
//!
//! The window's main webview loads the service page directly; the 28 px
//! control bar is injected by `youtube_pip.js` using pure DOM APIs (no raw HTML
//! string assignment, so strict Trusted Types CSP never rejects it).
//!
//! While PiP is open:
//! - `youtube_host` and `web_apps` read live playback state from PiP's URL
//!   fragment (`#efxlve=<json>`) and forward transport commands straight to PiP,
//!   so the overlay, sidebar miniplayer and Discord presence stay in sync
//!   without unpausing the main tab.
//! - A lightweight watcher follows newly clicked videos/streams across all five
//!   services and keeps the window `HWND_TOPMOST` over borderless games without
//!   stealing focus.
//! - Bar actions (close, return, corner, click-through, opacity, drag) travel
//!   through cancelled `efxlve.local` navigations without exposing Tauri IPC to
//!   remote sites.

#![allow(clashing_extern_declarations)]

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

pub const WINDOW_LABEL: &str = "youtube-pip";
const PIP_SCRIPT: &str = include_str!("youtube_pip.js");

static IS_OPEN: AtomicBool = AtomicBool::new(false);
static WINDOW_GEN: AtomicU64 = AtomicU64::new(0);
/// 0 top-right, 1 bottom-right, 2 bottom-left, 3 top-left.
static PIP_CORNER: AtomicUsize = AtomicUsize::new(0);
static PIP_CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
static CLICK_THROUGH_GEN: AtomicU64 = AtomicU64::new(0);
/// Window opacity percentage (`100`, `80`, `55`), applied inside WebView2 via
/// CSS over a DWM per-pixel transparent window. Never use Win32
/// `SetLayeredWindowAttributes(..., LWA_ALPHA)` on a WebView2 host: GDI layered
/// alpha blanks WebView2's DirectComposition surface into a solid black box.
static PIP_OPACITY_PERCENT: AtomicU8 = AtomicU8::new(100);
static PIP_AUTO_FOLLOW: AtomicBool = AtomicBool::new(true);
static PIP_SAVED_SIZE: Mutex<Option<(f64, f64)>> = Mutex::new(None);
static PIP_SAVED_POS: Mutex<Option<(f64, f64)>> = Mutex::new(None);
static CURRENT_SERVICE: Mutex<String> = Mutex::new(String::new());
static CURRENT_VIDEO: Mutex<String> = Mutex::new(String::new());
static CURRENT_URL: Mutex<String> = Mutex::new(String::new());
static CURRENT_TITLE: Mutex<String> = Mutex::new(String::new());

const OPACITY_STEPS: [u8; 3] = [100, 80, 55];

#[cfg(windows)]
static PIP_OLD_PROC: AtomicIsize = AtomicIsize::new(0);
#[cfg(windows)]
static MARKED_CHILDREN: Mutex<Vec<isize>> = Mutex::new(Vec::new());
#[cfg(windows)]
const GWL_EXSTYLE: i32 = -20;
#[cfg(windows)]
const GWLP_WNDPROC: i32 = -4;
#[cfg(windows)]
const WS_EX_TRANSPARENT: isize = 0x0000_0020;
#[cfg(windows)]
const WS_EX_LAYERED: isize = 0x0008_0000;
#[cfg(windows)]
const WS_EX_NOACTIVATE: isize = 0x0800_0000;
#[cfg(windows)]
const WM_NCHITTEST: u32 = 0x0084;
#[cfg(windows)]
const HTTRANSPARENT: isize = -1;
#[cfg(windows)]
const VK_LBUTTON: i32 = 0x01;
#[cfg(windows)]
const VK_RBUTTON: i32 = 0x02;
#[cfg(windows)]
const SWP_TOPMOST_REFRESH: u32 = 0x0001 | 0x0002 | 0x0010 | 0x0020 | 0x0040;
#[cfg(windows)]
const RDW_REFRESH_ALL: u32 = 0x0001 | 0x0004 | 0x0080 | 0x0100 | 0x0400;
#[cfg(windows)]
const DWM_BB_ENABLE: u32 = 0x0000_0001;
#[cfg(windows)]
const DWM_BB_BLURREGION: u32 = 0x0000_0002;

#[cfg(windows)]
#[repr(C)]
struct DwmBlurBehind {
    dw_flags: u32,
    f_enable: i32,
    h_rgn_blur: isize,
    f_transition_on_maximized: i32,
}

#[cfg(windows)]
#[repr(C)]
struct WinPoint {
    x: i32,
    y: i32,
}

#[cfg(windows)]
#[repr(C)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn ShowWindow(hwnd: *mut core::ffi::c_void, cmd: i32) -> i32;
    fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
    fn CallWindowProcW(prev: isize, hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn GetCursorPos(point: *mut WinPoint) -> i32;
    fn GetForegroundWindow() -> isize;
    fn GetWindowRect(hwnd: isize, rect: *mut WinRect) -> i32;
    fn GetAsyncKeyState(v_key: i32) -> i16;
    fn EnumChildWindows(
        parent: isize,
        callback: Option<unsafe extern "system" fn(isize, isize) -> i32>,
        param: isize,
    ) -> i32;
    fn SetWindowPos(
        hwnd: *mut core::ffi::c_void,
        insert_after: *mut core::ffi::c_void,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
    fn RedrawWindow(
        hwnd: isize,
        rect: *const core::ffi::c_void,
        rgn: isize,
        flags: u32,
    ) -> i32;
}

#[cfg(windows)]
#[link(name = "gdi32")]
extern "system" {
    fn CreateRectRgn(left: i32, top: i32, right: i32, bottom: i32) -> isize;
    fn DeleteObject(obj: isize) -> i32;
}

#[cfg(windows)]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmEnableBlurBehindWindow(hwnd: isize, blur_behind: *const DwmBlurBehind) -> i32;
}

fn is_youtube_service(service: &str) -> bool {
    matches!(service, "youtube" | "ytmusic")
}

fn is_web_app_service(service: &str) -> bool {
    matches!(service, "twitch" | "kick" | "applemusic")
}

fn is_supported_service(service: &str) -> bool {
    is_youtube_service(service) || is_web_app_service(service)
}

fn ensure_pip_allowed() -> Result<(), String> {
    if crate::overlay::is_anti_cheat_blocked() {
        return Err("@t:pip.blockedAntiCheat".to_string());
    }
    Ok(())
}

/// True when the floating PiP window should follow a navigation/selection for
/// `service` (either already hosting `service`, or Auto-Follow is enabled).
pub(crate) fn should_follow_service(app: &AppHandle, service: &str) -> bool {
    is_open(app) && (owns_service(app, service) || PIP_AUTO_FOLLOW.load(Ordering::Relaxed))
}

/// Closes PiP only if it is currently hosting `service` (used when the user
/// disables that app in Settings).
pub fn close_if_service(app: &AppHandle, service: &str) {
    if owns_service(app, service) {
        close_window(app);
    }
}

/// True only when no tracked game is active AND the launcher (or PiP itself)
/// currently owns the foreground. When another app or an untracked game (e.g.
/// Minecraft via an external launcher) is in front, PiP must show/unlock with
/// `NOACTIVATE` so it never steals focus or minimizes the game.
fn launcher_is_foreground(app: &AppHandle) -> bool {
    if active_game_hwnd() != 0 {
        return false;
    }
    #[cfg(windows)]
    {
        let fg = unsafe { GetForegroundWindow() };
        if fg == 0 {
            return false;
        }
        let main_hwnd = app
            .get_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
            .unwrap_or(0);
        let pip_hwnd = app
            .get_window(WINDOW_LABEL)
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as isize)
            .unwrap_or(0);
        fg == main_hwnd || fg == pip_hwnd
    }
    #[cfg(not(windows))]
    {
        app.get_window("main")
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
    }
}

fn next_opacity_percent(current: u8) -> u8 {
    let idx = OPACITY_STEPS
        .iter()
        .position(|step| *step == current)
        .unwrap_or(0);
    OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.len()]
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

/// Live YouTube / YouTube Music state read from the open PiP window so the
/// overlay, sidebar miniplayer and Discord presence stay in sync while the main
/// Player tab is paused.
pub(crate) fn live_media_now(
    app: &AppHandle,
    service: &str,
) -> Option<crate::youtube_host::MediaPageNow> {
    if !is_youtube_service(service) || !owns_service(app, service) {
        return None;
    }
    let view = app.get_webview(WINDOW_LABEL)?;
    let url = view.url().ok()?;
    let frag = parse_pip_fragment(&url)?;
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
    let frag = parse_pip_fragment(&url)?;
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

/// Forwards a transport command from the overlay or miniplayer straight into
/// the live PiP window.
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

/// Opens (or navigates) the floating PiP window for a YouTube / YT Music video.
///
/// Window creation is blocking on Windows. The command returns immediately and
/// the builder runs on a worker thread, so the launcher event loop can service
/// the new window while it is created.
#[tauri::command]
pub fn youtube_pip_open(
    app: AppHandle,
    service: String,
    video_id: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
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

/// Opens (or navigates) the floating PiP window for any supported service URL
/// (YouTube, YouTube Music, Twitch, Kick, Apple Music).
#[tauri::command]
pub fn youtube_pip_open_url(
    app: AppHandle,
    service: String,
    url: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    ensure_pip_allowed()?;
    let (resolved_url, video_id) = build_service_pip_url(&service, &url, position_ms)?;
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip_target(app, service, resolved_url, video_id).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Opens the PiP for the active app's current video/stream (YouTube, YT Music,
/// Twitch, Kick or Apple Music).
#[tauri::command]
pub fn youtube_pip_current(app: AppHandle, service: String) -> Result<(), String> {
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

/// Navigates an already-open PiP window to a new YouTube / YT Music video
/// picked from the overlay, keeping its corner, size, focus and click-through.
pub(crate) async fn follow_media(
    app: &AppHandle,
    service: &str,
    video_id: &str,
    playlist_id: Option<&str>,
) -> Result<(), String> {
    if !is_open(app) {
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
    if !is_open(app) {
        return Err("pip_not_open".to_string());
    }
    let (url, video_id) = build_service_pip_url(service, raw_url, Some(0))?;
    let pip_gen = WINDOW_GEN.load(Ordering::SeqCst);
    follow_target(app.clone(), service.to_string(), url, video_id, false, pip_gen)
}

/// Closes the PiP window from the chrome bar or Escape key.
#[tauri::command]
pub fn youtube_pip_close(app: AppHandle) {
    close_window(&app);
}

/// Closes PiP if it is currently hosting `service` (called when disabling an app).
#[tauri::command]
pub fn youtube_pip_close_service(app: AppHandle, service: String) {
    close_if_service(&app, &service);
}

/// Enables or disables automatic following when new videos/streams open in tabs.
#[tauri::command]
pub fn youtube_pip_set_auto_follow(app: AppHandle, enabled: bool) -> bool {
    PIP_AUTO_FOLLOW.store(enabled, Ordering::Relaxed);
    if IS_OPEN.load(Ordering::Relaxed) {
        sync_bar_badges(&app);
    }
    enabled
}

/// Hands the current video/stream and second back to the launcher's app tab
/// and closes the floating PiP window.
#[tauri::command]
pub async fn youtube_pip_return(app: AppHandle) -> Result<(), String> {
    return_from_pip(app, None).await
}

/// Moves the PiP window to the next corner clockwise and remembers that corner.
#[tauri::command]
pub fn youtube_pip_cycle_corner(app: AppHandle) -> bool {
    cycle_corner(&app)
}

/// Cycles PiP window opacity (`100% -> 80% -> 55% -> 100%`) so streams can
/// float translucently over gameplay.
#[tauri::command]
pub fn youtube_pip_cycle_opacity(app: AppHandle) -> u8 {
    cycle_opacity(&app)
}

/// Enables or disables click-through on the floating PiP window.
#[tauri::command]
pub fn youtube_pip_set_click_through(app: AppHandle, enabled: bool) -> bool {
    set_click_through(&app, enabled)
}

/// Returns current PiP state (used by overlay, miniplayer and diagnostics).
#[tauri::command]
pub fn youtube_pip_state(app: AppHandle) -> serde_json::Value {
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
    let live = app
        .get_webview(WINDOW_LABEL)
        .and_then(|view| view.url().ok())
        .and_then(|url| parse_pip_fragment(&url));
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

/// Toggles click-through from the global `Ctrl+Shift+P` hotkey or bar lock.
pub fn toggle_click_through(app: &AppHandle) -> bool {
    let next = !PIP_CLICK_THROUGH.load(Ordering::Relaxed);
    set_click_through(app, next)
}

/// Applies or removes click-through styles and the Win32 `WM_NCHITTEST` hook.
pub fn set_click_through(app: &AppHandle, on: bool) -> bool {
    crate::pip_unlock_pill::hide();
    if !IS_OPEN.load(Ordering::Relaxed) {
        return false;
    }
    if app.get_window(WINDOW_LABEL).is_none() {
        return false;
    }
    // Linux and macOS have neither the floating Unlock pill nor the global
    // Ctrl+Shift+P hotkey, so enabling click-through there would permanently
    // strand the PiP window unclickable. Refuse to lock on non-Windows.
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
        watch_unlock_pill_hover(app.clone(), lock_gen);
    } else {
        // Two-stage async 1px bounds nudge after clearing WS_EX_LAYERED:
        // spacing the two set_size calls by a frame prevents Chromium from
        // coalescing them and forces WebView2's DirectComposition visual to
        // re-bind cleanly onto the restored non-layered HWND.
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
                    rebind_webview2_visual(&ui1);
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
                        raise_topmost_show(&w, allow_activate);
                    }
                });
            }
        });
    }
    #[cfg(not(windows))]
    let _ = lock_gen;
    true
}

fn apply_pip_click_through_on_ui_thread(app: &AppHandle, click_through: bool) {
    let handle = app.clone();
    let allow_activate = !click_through && launcher_is_foreground(app);
    let _ = app.run_on_main_thread(move || {
        if !IS_OPEN.load(Ordering::SeqCst) {
            return;
        }
        let Some(window) = handle.get_window(WINDOW_LABEL) else {
            return;
        };
        #[cfg(not(windows))]
        let _ = (window.set_ignore_cursor_events(click_through), allow_activate);
        #[cfg(windows)]
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                apply_pip_click_through_hwnd(hwnd.0 as isize, click_through, allow_activate);
            }
            rebind_webview2_visual(&handle);
        }
    });
}

#[cfg(windows)]
fn raise_topmost_show(window: &tauri::Window, allow_activate: bool) {
    if let Ok(raw) = window.hwnd() {
        let flags = if allow_activate {
            0x0001 | 0x0002 | 0x0040 // SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
        } else {
            0x0001 | 0x0002 | 0x0010 | 0x0040 // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        };
        unsafe {
            ShowWindow(
                raw.0 as *mut core::ffi::c_void,
                if allow_activate { 5 } else { 4 },
            );
            SetWindowPos(
                raw.0 as *mut core::ffi::c_void,
                -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                0,
                0,
                0,
                0,
                flags,
            );
            RedrawWindow(raw.0 as isize, std::ptr::null(), 0, RDW_REFRESH_ALL);
        }
    }
}

/// Detaches and immediately re-attaches WebView2's DirectComposition visual so
/// toggling `WS_EX_LAYERED` on the host HWND never leaves audio playing with
/// an invisible video surface.
#[cfg(windows)]
fn rebind_webview2_visual(app: &AppHandle) {
    let Some(view) = app.get_webview(WINDOW_LABEL) else {
        return;
    };
    let _ = view.with_webview(|platform| {
        let controller = platform.controller();
        unsafe {
            let _ = controller.SetIsVisible(false);
            let _ = controller.SetIsVisible(true);
            let _ = controller.NotifyParentWindowPositionChanged();
        }
    });
}

/// While PiP is locked (click-through), shows a dedicated native Win32 floating
/// "Unlock" pill over the top center whenever the unpressed cursor approaches
/// the top edge of the PiP window.
///
/// The PiP WebView2 host window itself is NEVER mutated during hover, so DWM
/// never collapses its video surface and clicks on the pill unlock PiP cleanly
/// without leaking input to the game underneath.
#[cfg(windows)]
fn watch_unlock_pill_hover(app: AppHandle, lock_gen: u64) {
    tauri::async_runtime::spawn(async move {
        let mut pill_shown = false;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            if !IS_OPEN.load(Ordering::SeqCst)
                || !PIP_CLICK_THROUGH.load(Ordering::SeqCst)
                || CLICK_THROUGH_GEN.load(Ordering::SeqCst) != lock_gen
            {
                crate::pip_unlock_pill::hide();
                return;
            }
            let Some(window) = app.get_window(WINDOW_LABEL) else {
                crate::pip_unlock_pill::hide();
                return;
            };
            let Ok(raw_hwnd) = window.hwnd() else {
                continue;
            };
            let hwnd = raw_hwnd.0 as isize;
            let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
            let (cursor, rect, btn_down) = unsafe {
                let mut pt = WinPoint { x: 0, y: 0 };
                let mut rc = WinRect {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetCursorPos(&mut pt) == 0 || GetWindowRect(hwnd, &mut rc) == 0 {
                    continue;
                }
                let down =
                    (GetAsyncKeyState(VK_LBUTTON) < 0) || (GetAsyncKeyState(VK_RBUTTON) < 0);
                ((pt.x, pt.y), (rc.left, rc.top, rc.right, rc.bottom), down)
            };
            let in_band = crate::pip_unlock_pill::cursor_in_top_band(cursor, rect, scale);
            let on_pill = pill_shown && crate::pip_unlock_pill::is_cursor_inside(cursor.0, cursor.1);
            let want_pill = (in_band && (!btn_down || pill_shown)) || on_pill;

            if want_pill {
                if let Some((px, py, pw, ph)) = crate::pip_unlock_pill::pill_rect_for_pip(rect, scale) {
                    crate::pip_unlock_pill::show_at(&app, px, py, pw, ph, scale);
                    pill_shown = true;
                }
            } else if pill_shown {
                crate::pip_unlock_pill::hide();
                pill_shown = false;
            }
        }
    });
}

fn cycle_opacity(app: &AppHandle) -> u8 {
    let current = PIP_OPACITY_PERCENT.load(Ordering::Relaxed);
    let next = next_opacity_percent(current);
    PIP_OPACITY_PERCENT.store(next, Ordering::Relaxed);
    if IS_OPEN.load(Ordering::Relaxed) {
        sync_bar_badges(app);
    }
    next
}

fn sync_bar_badges(app: &AppHandle) {
    let click_through = PIP_CLICK_THROUGH.load(Ordering::Relaxed);
    let pct = PIP_OPACITY_PERCENT.load(Ordering::Relaxed);
    let handle = app.clone();
    // Run asynchronously so calling from a cancelled `on_navigation` callback
    // never re-enters WebView2 while NavigationStarting is unwinding.
    tauri::async_runtime::spawn(async move {
        if let Some(view) = handle.get_webview(WINDOW_LABEL) {
            let _ = view.eval(&format!(
                "window.__efxlvePipClickThrough && window.__efxlvePipClickThrough({click_through});\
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

fn raise_topmost_noactivate(window: &tauri::Window) {
    #[cfg(windows)]
    if let Ok(raw) = window.hwnd() {
        unsafe {
            SetWindowPos(
                raw.0 as *mut core::ffi::c_void,
                -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                0,
                0,
                0,
                0,
                0x0001 | 0x0002 | 0x0010, // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
            );
        }
    }
    #[cfg(not(windows))]
    let _ = window.set_always_on_top(true);
}

/// Tears down the floating PiP window cleanly (close button, game exit,
/// anti-cheat teardown, Task Manager stop, app exit).
pub fn close_window(app: &AppHandle) {
    crate::pip_unlock_pill::hide();
    CLICK_THROUGH_GEN.fetch_add(1, Ordering::SeqCst);
    PIP_CLICK_THROUGH.store(false, Ordering::SeqCst);
    IS_OPEN.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        remember_window_size(&window);
        remember_window_pos(&window);
    }
    let close_gen = WINDOW_GEN.load(Ordering::SeqCst);

    // Silence audio immediately before the async window destroy runs.
    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        let _ = view.eval(
            "document.querySelectorAll('video,audio').forEach(m=>{try{m.pause();}catch(e){}});\
             try{const mk=window.MusicKit&&window.MusicKit.getInstance&&window.MusicKit.getInstance();if(mk)mk.pause();}catch(e){}",
        );
    }
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        #[cfg(windows)]
        if let Ok(raw) = window.hwnd() {
            unsafe {
                ShowWindow(raw.0 as *mut core::ffi::c_void, 0); // SW_HIDE
                SetWindowPos(
                    raw.0 as *mut core::ffi::c_void,
                    -2isize as *mut core::ffi::c_void, // HWND_NOTOPMOST
                    0,
                    0,
                    0,
                    0,
                    0x0001 | 0x0002 | 0x0010, // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
                );
            }
        }
        let _ = window.set_always_on_top(false);
        let _ = window.hide();
    }

    // `destroy` waits for the event loop; run it off-thread so callers inside
    // command handlers or navigation callbacks can never deadlock. The
    // generation check stops a stale close from tearing down a freshly reopened
    // window.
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

fn pause_source_tab(app: &AppHandle, service: &str) {
    if is_youtube_service(service) {
        crate::youtube_host::pause_if_alive(app, service);
    } else if is_web_app_service(service) {
        crate::web_apps::pause_if_alive(app, service);
    }
}

fn watch_key_for_service(app: &AppHandle, service: &str) -> String {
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

async fn open_pip_target(
    app: AppHandle,
    service: String,
    url: url::Url,
    video_id: String,
) -> Result<(), String> {
    let pip_gen = WINDOW_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let clean_url = clean_url_without_fragment(&url);

    // Stop the main tab first so opening PiP never doubles audio.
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

    let initial_keys = [
        ("youtube", if service == "youtube" { video_id.clone() } else { watch_key_for_service(&app, "youtube") }),
        ("ytmusic", if service == "ytmusic" { video_id.clone() } else { watch_key_for_service(&app, "ytmusic") }),
        ("twitch", if service == "twitch" { clean_url.clone() } else { watch_key_for_service(&app, "twitch") }),
        ("kick", if service == "kick" { clean_url.clone() } else { watch_key_for_service(&app, "kick") }),
        ("applemusic", watch_key_for_service(&app, "applemusic")),
    ];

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
        #[cfg(windows)]
        if let Ok(raw) = host.hwnd() {
            let flags = if allow_activate {
                0x0001 | 0x0002 | 0x0040
            } else {
                0x0001 | 0x0002 | 0x0010 | 0x0040 // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW
            };
            unsafe {
                ShowWindow(raw.0 as *mut core::ffi::c_void, if allow_activate { 5 } else { 4 });
                SetWindowPos(
                    raw.0 as *mut core::ffi::c_void,
                    -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                    0,
                    0,
                    0,
                    0,
                    flags,
                );
            }
        }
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
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|error| error.to_string())?;

    let allow_activate = launcher_is_foreground(&app);
    #[cfg(windows)]
    if let Ok(raw) = window.hwnd() {
        let flags = if allow_activate {
            0x0001 | 0x0002 | 0x0040
        } else {
            0x0001 | 0x0002 | 0x0010 | 0x0040 // SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW
        };
        unsafe {
            ShowWindow(raw.0 as *mut core::ffi::c_void, if allow_activate { 5 } else { 4 });
            SetWindowPos(
                raw.0 as *mut core::ffi::c_void,
                -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                0,
                0,
                0,
                0,
                flags,
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.show();
    }
    let _ = window.set_always_on_top(true);
    if allow_activate {
        let _ = window.show();
        let _ = window.set_focus();
    }

    // Keep state accurate if the window is moved, resized or closed externally.
    let event_window = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(_) => remember_window_size(&event_window.as_ref().window()),
        tauri::WindowEvent::Moved(_) => remember_window_pos(&event_window.as_ref().window()),
        tauri::WindowEvent::Destroyed => {
            crate::pip_unlock_pill::hide();
            CLICK_THROUGH_GEN.fetch_add(1, Ordering::SeqCst);
            IS_OPEN.store(false, Ordering::SeqCst);
            PIP_CLICK_THROUGH.store(false, Ordering::SeqCst);
            #[cfg(windows)]
            {
                PIP_OLD_PROC.store(0, Ordering::Relaxed);
                if let Ok(mut list) = MARKED_CHILDREN.lock() {
                    list.clear();
                }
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

/// Switches an already-open PiP window to a newly opened video/stream without
/// stealing focus or resetting click-through or opacity.
fn follow_target(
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

    // Always pause the Player tab (with a short follow-up guard for SPA
    // autoplay) so opening a video/stream there never doubles audio.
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
fn schedule_handoff_pause(app: AppHandle, service: String, key: String, pip_gen: u64) {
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
fn detect_player_video_change(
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
        "applemusic" => playing,
        _ => on_watch_url,
    };
    if !active {
        return None;
    }
    *last_seen = trimmed.to_string();
    Some(trimmed.to_string())
}

/// Watches all five embedded service tabs while PiP is open so clicking a new
/// video/stream switches PiP automatically, and periodically keeps PiP above
/// borderless games without stealing focus.
fn watch_player_changes(
    app: AppHandle,
    pip_gen: u64,
    initial: [(&'static str, String); 5],
) {
    let mut tracked: Vec<(&'static str, String)> = initial.into_iter().collect();
    tauri::async_runtime::spawn(async move {
        let mut tick: u64 = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || WINDOW_GEN.load(Ordering::SeqCst) != pip_gen {
                return;
            }
            tick = tick.wrapping_add(1);
            // Re-assert HWND_TOPMOST every ~1.5s while the interactive overlay
            // panel is closed so borderless games (tracked or untracked, e.g.
            // Minecraft via an external launcher) never bury PiP without
            // jumping over the Shift+Tab panel or the floating Unlock pill.
            if tick % 5 == 0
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
            for (service, last_seen) in &mut tracked {
                if is_youtube_service(service) {
                    let Some(snap) = crate::youtube_host::watch_snapshot(&app, service) else {
                        continue;
                    };
                    if let Some(next_video) = detect_player_video_change(
                        service,
                        last_seen,
                        &snap.video_id,
                        snap.playing,
                        snap.on_watch_url,
                    ) {
                        if let Ok(url) = build_pip_url(
                            service,
                            &next_video,
                            snap.playlist_id.as_deref(),
                            Some(snap.position_ms),
                        ) {
                            if let Err(error) = follow_target(
                                app.clone(),
                                (*service).to_string(),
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
                    let Some(snap) = crate::web_apps::watch_snapshot(&app, service) else {
                        continue;
                    };
                    if let Some(_) = detect_player_video_change(
                        service,
                        last_seen,
                        &snap.key,
                        snap.playing,
                        snap.on_watch_url,
                    ) {
                        if let Ok((url, video_id)) =
                            build_service_pip_url(service, &snap.url, Some(snap.position_ms))
                        {
                            if let Err(error) = follow_target(
                                app.clone(),
                                (*service).to_string(),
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

/// Hosts allowed to navigate inside the PiP window (the five supported
/// services plus their sign-in/consent/player domains). Clicking any unrelated
/// third-party link (sponsor/donation/social URL) opens in the default browser
/// instead of stranding the PiP window away from the stream.
fn is_allowed_pip_navigation(url: &url::Url) -> bool {
    if matches!(url.scheme(), "about" | "blob" | "data") {
        return true;
    }
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if infer_service_from_url(url).is_some() {
        return true;
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    host == "youtu.be"
        || host == "accounts.google.com"
        || host.ends_with(".accounts.google.com")
        || host == "consent.youtube.com"
        || host == "consent.google.com"
        || host == "appleid.apple.com"
        || host == "idmsa.apple.com"
        || host == "authorize.music.apple.com"
        || host == "challenges.cloudflare.com"
}

/// Handles the bar's cancelled `efxlve.local` navigations and blocks accidental
/// third-party link escapes out of the PiP player.
fn handle_pip_navigation(app: &AppHandle, target: &url::Url) -> bool {
    if target.host_str() != Some("efxlve.local") {
        if is_allowed_pip_navigation(target) {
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
        "/pip-drag" => {
            if let Some(window) = app.get_window(WINDOW_LABEL) {
                let _ = window.start_dragging();
            }
        }
        _ => {}
    }
    false
}

struct ReturnHint {
    service: Option<String>,
    video_id: Option<String>,
    url: Option<String>,
    position_ms: Option<u64>,
}

fn parse_pip_return_query(target: &url::Url) -> ReturnHint {
    let mut hint = ReturnHint {
        service: None,
        video_id: None,
        url: None,
        position_ms: None,
    };
    for (key, value) in target.query_pairs() {
        match key.as_ref() {
            "service" if is_supported_service(value.as_ref()) => {
                hint.service = Some(value.into_owned());
            }
            "videoId" if !value.trim().is_empty() => {
                hint.video_id = Some(value.trim().to_string());
            }
            "url" if !value.trim().is_empty() => {
                hint.url = Some(value.trim().to_string());
            }
            "positionMs" => {
                if let Ok(ms) = value.parse::<u64>() {
                    hint.position_ms = Some(ms);
                }
            }
            _ => {}
        }
    }
    hint
}

async fn return_from_pip(app: AppHandle, hint: Option<ReturnHint>) -> Result<(), String> {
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

fn cycle_corner(app: &AppHandle) -> bool {
    let next = (PIP_CORNER.load(Ordering::Relaxed) + 1) % 4;
    PIP_CORNER.store(next, Ordering::Relaxed);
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

/// Initialization scripts can beat a site's SPA boot; re-run the small
/// idempotent mount hook after the first paint and restore active badges /
/// CSS opacity right after each page load.
fn schedule_script(app: AppHandle) {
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

fn clean_url_without_fragment(url: &url::Url) -> String {
    let mut copy = url.clone();
    copy.set_fragment(None);
    copy.to_string()
}

fn infer_service_from_url(url: &url::Url) -> Option<&'static str> {
    let host = url.host_str()?.to_ascii_lowercase();
    if host == "music.youtube.com" {
        Some("ytmusic")
    } else if host == "youtube.com" || host.ends_with(".youtube.com") {
        Some("youtube")
    } else if host == "twitch.tv" || host.ends_with(".twitch.tv") {
        Some("twitch")
    } else if host == "kick.com" || host.ends_with(".kick.com") {
        Some("kick")
    } else if host == "music.apple.com" || host == "beta.music.apple.com" {
        Some("applemusic")
    } else {
        None
    }
}

fn build_pip_url(
    service: &str,
    video_id: &str,
    playlist_id: Option<&str>,
    position_ms: Option<u64>,
) -> Result<url::Url, String> {
    let music = service == "ytmusic";
    if !music && service != "youtube" {
        return Err("bad_service".to_string());
    }
    let video_id = video_id.trim();
    if video_id.is_empty() {
        return Err("bad_video".to_string());
    }
    let base = if music {
        "https://music.youtube.com/watch"
    } else {
        "https://www.youtube.com/watch"
    };
    let mut url = url::Url::parse(base).map_err(|_| "bad_url".to_string())?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("v", video_id);
        if let Some(list) = playlist_id.map(str::trim).filter(|list| !list.is_empty()) {
            query.append_pair("list", list);
        }
        // A fresh page has no user activation of its own; the hint lets
        // YouTube start instead of opening on a black frame.
        query.append_pair("autoplay", "1");
        if let Some(seconds) = position_ms.map(|value| value / 1000).filter(|value| *value > 0) {
            query.append_pair("t", &format!("{seconds}s"));
        }
    }
    Ok(url)
}

fn build_service_pip_url(
    service: &str,
    raw_url: &str,
    position_ms: Option<u64>,
) -> Result<(url::Url, String), String> {
    if !is_supported_service(service) {
        return Err("bad_service".to_string());
    }
    let mut parsed = url::Url::parse(raw_url.trim()).map_err(|_| "bad_url".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("bad_url".to_string());
    }
    parsed.set_fragment(None);

    if is_youtube_service(service) {
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        if host != "youtube.com" && !host.ends_with(".youtube.com") {
            return Err("bad_url".to_string());
        }
        let video_id = parsed
            .query_pairs()
            .find(|(k, _)| k == "v")
            .map(|(_, v)| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .or_else(|| {
                let p = parsed.path();
                ["/shorts/", "/live/"].into_iter().find_map(|prefix| {
                    p.strip_prefix(prefix)
                        .and_then(|rest| rest.split('/').next())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
            })
            .ok_or_else(|| "bad_video".to_string())?;
        let list = parsed
            .query_pairs()
            .find(|(k, _)| k == "list")
            .map(|(_, v)| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let url = build_pip_url(service, &video_id, list.as_deref(), position_ms)?;
        return Ok((url, video_id));
    }

    if !crate::web_apps::allows_service_url(service, &parsed) {
        return Err("bad_url".to_string());
    }
    Ok((parsed, String::new()))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PipFragment {
    #[serde(default)]
    service: String,
    #[serde(default)]
    video_id: String,
    #[serde(default)]
    position_ms: u64,
    #[serde(default)]
    duration_ms: u64,
    #[serde(default)]
    title: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album: String,
    #[serde(default)]
    art: String,
    #[serde(default)]
    playing: bool,
    #[serde(default = "default_vol")]
    volume_percent: u8,
    #[serde(default)]
    muted: bool,
    #[serde(default = "default_rate")]
    rate: f64,
    #[serde(default)]
    is_live: bool,
    #[serde(default)]
    is_ad: bool,
    #[serde(default)]
    can_skip_ad: bool,
    #[serde(default)]
    url: String,
}

fn default_vol() -> u8 {
    100
}

fn default_rate() -> f64 {
    1.0
}

fn parse_pip_fragment(url: &url::Url) -> Option<PipFragment> {
    let frag = url.fragment()?;
    url::form_urlencoded::parse(frag.as_bytes())
        .find(|(key, _)| key == "efxlve")
        .and_then(|(_, value)| serde_json::from_str::<PipFragment>(&value).ok())
}

fn parse_pip_return(
    url: &url::Url,
    fallback_service: &str,
    fallback_video: &str,
) -> (String, String, u64) {
    let fragment = parse_pip_fragment(url);

    let query_video = url
        .query_pairs()
        .find(|(key, _)| key == "v")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty());

    let host_service = infer_service_from_url(url).unwrap_or_else(|| {
        if is_supported_service(fallback_service) {
            fallback_service
        } else {
            "youtube"
        }
    });

    let service = fragment
        .as_ref()
        .map(|f| f.service.as_str())
        .filter(|s| is_supported_service(s))
        .unwrap_or(host_service)
        .to_string();

    let video_id = fragment
        .as_ref()
        .map(|f| f.video_id.clone())
        .filter(|v| !v.is_empty())
        .or(query_video)
        .unwrap_or_else(|| fallback_video.to_string());

    let seconds = fragment.map(|f| f.position_ms / 1000).unwrap_or(0);
    (service, video_id, seconds)
}

fn active_game_hwnd() -> isize {
    crate::overlay::STATE
        .lock()
        .map(|state| state.game_hwnd)
        .unwrap_or(0)
}

/// Logical monitor rect `(left, top, width, height)` for the active game
/// monitor when a game is running, or the launcher's monitor otherwise.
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

/// Maps a corner index (0 top-right, then clockwise) to a logical position.
fn corner_position(
    corner: usize,
    left: f64,
    top: f64,
    monitor_w: f64,
    monitor_h: f64,
    width: f64,
    height: f64,
    margin: f64,
) -> (f64, f64) {
    let x = if corner == 2 || corner == 3 {
        left + margin
    } else {
        left + monitor_w - width - margin
    };
    let y = if corner == 1 || corner == 2 {
        top + monitor_h - height - margin
    } else {
        top + margin
    };
    (x, y)
}

#[cfg(windows)]
unsafe fn reapply_dwm_transparency(hwnd: isize) {
    let region = CreateRectRgn(0, 0, -1, -1);
    if region != 0 {
        let bb = DwmBlurBehind {
            dw_flags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
            f_enable: 1,
            h_rgn_blur: region,
            f_transition_on_maximized: 0,
        };
        let _ = DwmEnableBlurBehindWindow(hwnd, &bb);
        DeleteObject(region);
    }
}

/// Applies or clears cross-process click-through on the PiP HWND.
///
/// Must run on the window's UI thread. Hides the host HWND before changing
/// `WS_EX_LAYERED` so Windows DWM allocates a fresh composition node when the
/// window re-shows instead of orphaning WebView2's DirectComposition surface,
/// and only clears `WS_EX_TRANSPARENT` on child windows that we marked.
#[cfg(windows)]
unsafe fn apply_pip_click_through_hwnd(hwnd: isize, click_through: bool, allow_activate: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let mut next = ex & !(WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE);
        if click_through {
            next |= WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE;
        }
        let style_changed = next != ex;
        if style_changed {
            ShowWindow(hwnd as *mut core::ffi::c_void, 0); // SW_HIDE
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            if !click_through {
                reapply_dwm_transparency(hwnd);
            }
        }
        if click_through {
            let proc = pip_click_proc as *const () as isize;
            if GetWindowLongPtrW(hwnd, GWLP_WNDPROC) != proc {
                PIP_OLD_PROC.store(GetWindowLongPtrW(hwnd, GWLP_WNDPROC), Ordering::Relaxed);
                SetWindowLongPtrW(hwnd, GWLP_WNDPROC, proc);
            }
            EnumChildWindows(hwnd, Some(mark_pip_child), 0);
        } else {
            let old = PIP_OLD_PROC.load(Ordering::Relaxed);
            if old != 0
                && GetWindowLongPtrW(hwnd, GWLP_WNDPROC) == pip_click_proc as *const () as isize
            {
                if SetWindowLongPtrW(hwnd, GWLP_WNDPROC, old) != 0 {
                    PIP_OLD_PROC.store(0, Ordering::Relaxed);
                }
            }
            let children: Vec<isize> = MARKED_CHILDREN
                .lock()
                .map(|mut list| std::mem::take(&mut *list))
                .unwrap_or_default();
            for child in children {
                let child_ex = GetWindowLongPtrW(child, GWL_EXSTYLE);
                SetWindowLongPtrW(child, GWL_EXSTYLE, child_ex & !WS_EX_TRANSPARENT);
            }
        }
        if style_changed {
            let show_cmd = if !click_through && allow_activate { 5 } else { 4 };
            ShowWindow(hwnd as *mut core::ffi::c_void, show_cmd);
            SetWindowPos(
                hwnd as *mut core::ffi::c_void,
                -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                0,
                0,
                0,
                0,
                SWP_TOPMOST_REFRESH,
            );
            RedrawWindow(hwnd, std::ptr::null(), 0, RDW_REFRESH_ALL);
        }
    }
}

#[cfg(windows)]
unsafe extern "system" fn pip_click_proc(
    hwnd: isize,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    if msg == WM_NCHITTEST {
        return HTTRANSPARENT;
    }
    let old = PIP_OLD_PROC.load(Ordering::Relaxed);
    if old != 0 {
        CallWindowProcW(old, hwnd, msg, wparam, lparam)
    } else {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

#[cfg(windows)]
unsafe extern "system" fn mark_pip_child(hwnd: isize, _param: isize) -> i32 {
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if ex & WS_EX_TRANSPARENT == 0 {
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_TRANSPARENT);
        if let Ok(mut list) = MARKED_CHILDREN.lock() {
            if !list.contains(&hwnd) {
                list.push(hwnd);
            }
        }
    }
    1
}

#[cfg(test)]
mod tests {
    use super::{
        build_pip_url, build_service_pip_url, corner_position, detect_player_video_change,
        infer_service_from_url, next_opacity_percent, parse_pip_return, parse_pip_return_query,
        PIP_SCRIPT,
    };

    #[test]
    fn pip_corners_step_clockwise() {
        assert_eq!(corner_position(0, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 16.0));
        assert_eq!(corner_position(1, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 766.0));
        assert_eq!(corner_position(2, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 766.0));
        assert_eq!(corner_position(3, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 16.0));
    }

    #[test]
    fn pip_url_validates_all_five_services() {
        let yt = build_pip_url("youtube", "dQw4w9WgXcQ", Some("PL99"), Some(45_900)).unwrap();
        assert_eq!(
            yt.as_str(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL99&autoplay=1&t=45s"
        );
        let ytm = build_pip_url("ytmusic", "abc123", None, Some(0)).unwrap();
        assert_eq!(
            ytm.as_str(),
            "https://music.youtube.com/watch?v=abc123&autoplay=1"
        );
        assert!(build_pip_url("spotify", "abc123", None, None).is_err());
        assert!(build_pip_url("youtube", "   ", None, None).is_err());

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

        let (shorts, id) = build_service_pip_url(
            "youtube",
            "https://www.youtube.com/shorts/short99",
            Some(12_000),
        )
        .unwrap();
        assert_eq!(id, "short99");
        assert_eq!(
            shorts.as_str(),
            "https://www.youtube.com/watch?v=short99&autoplay=1&t=12s"
        );

        assert!(build_service_pip_url("twitch", "https://evil.example/elraenn", None).is_err());
        assert!(build_service_pip_url("kick", "javascript:alert(1)", None).is_err());
        assert!(build_service_pip_url("spotify", "https://open.spotify.com/", None).is_err());
    }

    #[test]
    fn infer_service_recognizes_all_five_hosts() {
        let parse = |raw: &str| url::Url::parse(raw).unwrap();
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
        assert_eq!(yt, "");
        assert_eq!(
            detect_player_video_change("youtube", &mut yt, "vidB", false, true).as_deref(),
            Some("vidB")
        );
        assert_eq!(detect_player_video_change("youtube", &mut yt, "hover1", true, false), None);

        let mut ytm = "songA".to_string();
        assert_eq!(detect_player_video_change("ytmusic", &mut ytm, "songB", false, false), None);
        assert_eq!(ytm, "songA");
        assert_eq!(
            detect_player_video_change("ytmusic", &mut ytm, "songB", true, false).as_deref(),
            Some("songB")
        );

        let mut tw = "https://www.twitch.tv/ch1".to_string();
        assert_eq!(
            detect_player_video_change("twitch", &mut tw, "https://www.twitch.tv/ch2", false, true)
                .as_deref(),
            Some("https://www.twitch.tv/ch2")
        );
        let mut am = "Track 1|Artist".to_string();
        assert_eq!(detect_player_video_change("applemusic", &mut am, "Track 2|Artist", false, true), None);
        assert_eq!(
            detect_player_video_change("applemusic", &mut am, "Track 2|Artist", true, true)
                .as_deref(),
            Some("Track 2|Artist")
        );
    }

    #[test]
    fn pip_return_reads_fragment_and_falls_back_to_query() {
        let encoded = url::form_urlencoded::byte_serialize(
            br#"{"service":"ytmusic","videoId":"xyz789","positionMs":125400}"#,
        )
        .collect::<String>();
        let url = url::Url::parse(&format!(
            "https://music.youtube.com/watch?v=old111#efxlve={encoded}"
        ))
        .unwrap();
        assert_eq!(
            parse_pip_return(&url, "youtube", "fallback"),
            ("ytmusic".to_string(), "xyz789".to_string(), 125)
        );

        let plain = url::Url::parse("https://www.youtube.com/watch?v=onlyQuery").unwrap();
        assert_eq!(
            parse_pip_return(&plain, "ytmusic", "fallback"),
            ("youtube".to_string(), "onlyQuery".to_string(), 0)
        );

        let tw = url::Url::parse("https://www.twitch.tv/elraenn").unwrap();
        assert_eq!(
            parse_pip_return(&tw, "youtube", "fallback"),
            ("twitch".to_string(), "fallback".to_string(), 0)
        );
    }

    #[test]
    fn pip_return_query_reads_bar_handoff_params() {
        let url = url::Url::parse(
            "https://efxlve.local/pip-return?service=twitch&url=https%3A%2F%2Fwww.twitch.tv%2Felraenn&positionMs=42900",
        )
        .unwrap();
        let hint = parse_pip_return_query(&url);
        assert_eq!(hint.service.as_deref(), Some("twitch"));
        assert_eq!(hint.url.as_deref(), Some("https://www.twitch.tv/elraenn"));
        assert_eq!(hint.position_ms, Some(42_900));
        assert_eq!(next_opacity_percent(100), 80);
        assert_eq!(next_opacity_percent(80), 55);
        assert_eq!(next_opacity_percent(55), 100);
        assert_eq!(next_opacity_percent(42), 80);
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
        assert!(PIP_SCRIPT.contains("__efxlvePipControl"));
        assert!(PIP_SCRIPT.contains("--efxlve-pip-alpha"));
        assert!(PIP_SCRIPT.contains("background: transparent !important"));
        assert!(PIP_SCRIPT.contains("data-efxlve-pip-hover"));
        assert!(PIP_SCRIPT.contains("top: 0 !important"));
        assert!(PIP_SCRIPT.contains("left: 0 !important"));
    }
}
