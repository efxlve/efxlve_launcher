//! Small always-on-top YouTube / YouTube Music picture-in-picture window.
//!
//! The window's main webview is the YouTube watch page itself; the 28 px
//! control bar is injected by `youtube_pip.js` into that page. There is no
//! host-webview/child-webview pair, so the video cannot be hidden behind a
//! chrome layer (the old layout left the picture black).
//!
//! Bar actions travel through cancelled `efxlve.local` navigations: close,
//! return, corner and drag are all handled here without exposing Tauri IPC to
//! the remote page.

#![allow(clashing_extern_declarations)]

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const WINDOW_LABEL: &str = "youtube-pip";
const PIP_SCRIPT: &str = include_str!("youtube_pip.js");

static IS_OPEN: AtomicBool = AtomicBool::new(false);
static WINDOW_GEN: AtomicU64 = AtomicU64::new(0);
/// 0 top-right, 1 bottom-right, 2 bottom-left, 3 top-left.
static PIP_CORNER: AtomicUsize = AtomicUsize::new(0);
static PIP_CLICK_THROUGH: AtomicBool = AtomicBool::new(false);
static CURRENT_SERVICE: Mutex<String> = Mutex::new(String::new());
static CURRENT_VIDEO: Mutex<String> = Mutex::new(String::new());
static CURRENT_TITLE: Mutex<String> = Mutex::new(String::new());

#[cfg(windows)]
static PIP_OLD_PROC: AtomicIsize = AtomicIsize::new(0);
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
const LWA_ALPHA: u32 = 0x0000_0002;
#[cfg(windows)]
const SWP_FRAMECHANGED_NOACTIVATE: u32 = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn ShowWindow(hwnd: *mut core::ffi::c_void, cmd: i32) -> i32;
    fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
    fn SetLayeredWindowAttributes(hwnd: isize, key: u32, alpha: u8, flags: u32) -> i32;
    fn CallWindowProcW(prev: isize, hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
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
}

/// Fast lock-free check used by the hotkey loop.
pub fn is_open_flag() -> bool {
    IS_OPEN.load(Ordering::Relaxed)
}

/// True while the floating YouTube PiP window is alive.
pub fn is_open(app: &AppHandle) -> bool {
    IS_OPEN.load(Ordering::Relaxed) && app.get_window(WINDOW_LABEL).is_some()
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
    let _ = build_pip_url(&service, &video_id, None, position_ms)?;
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip(app, service, video_id, None, position_ms).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Opens the PiP for the Player page's current video (Player header / overlay button).
#[tauri::command]
pub fn youtube_pip_current(app: AppHandle, service: String) -> Result<(), String> {
    let (video_id, playlist_id, position_ms, service) =
        crate::youtube_host::media_url_and_position(&app, &service)
            .ok_or_else(|| "no_media_video".to_string())?;
    let _ = build_pip_url(&service, &video_id, playlist_id.as_deref(), Some(position_ms))?;
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip(app, service, video_id, playlist_id, Some(position_ms)).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Navigates an already-open PiP window to a new video picked from the overlay
/// or Player tab, keeping its current corner, size, focus and click-through.
pub(crate) async fn follow_media(
    app: &AppHandle,
    service: &str,
    video_id: &str,
    playlist_id: Option<&str>,
) -> Result<(), String> {
    if !is_open(app) {
        return Err("pip_not_open".to_string());
    }
    let pip_gen = WINDOW_GEN.load(Ordering::SeqCst);
    follow_pip(
        app.clone(),
        service.to_string(),
        video_id.to_string(),
        playlist_id.map(str::to_string),
        Some(0),
        pip_gen,
    )
}

/// Closes the PiP window from the chrome bar or Escape key.
#[tauri::command]
pub fn youtube_pip_close(app: AppHandle) {
    close_window(&app);
}

/// Hands the current video and second back to the launcher's Player page and
/// closes the floating PiP window.
#[tauri::command]
pub async fn youtube_pip_return(app: AppHandle) -> Result<(), String> {
    return_from_pip(app, None).await
}

/// Moves the PiP window to the next corner clockwise and remembers that corner.
#[tauri::command]
pub fn youtube_pip_cycle_corner(app: AppHandle) -> bool {
    cycle_corner(&app)
}

/// Enables or disables click-through on the floating PiP window.
#[tauri::command]
pub fn youtube_pip_set_click_through(app: AppHandle, enabled: bool) -> bool {
    set_click_through(&app, enabled)
}

/// Returns current PiP state (kept for diagnostics and older clients).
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
    let live = app
        .get_webview(WINDOW_LABEL)
        .and_then(|view| view.url().ok())
        .and_then(|url| parse_pip_fragment(&url));
    let service = live
        .as_ref()
        .map(|f| f.service.as_str())
        .filter(|s| *s == "youtube" || *s == "ytmusic")
        .map(str::to_string)
        .unwrap_or(fallback_service);
    let title = live
        .map(|f| f.title)
        .filter(|t| !t.is_empty())
        .unwrap_or(fallback_title);
    serde_json::json!({
        "open": IS_OPEN.load(Ordering::Relaxed),
        "service": service,
        "title": title,
        "clickThrough": PIP_CLICK_THROUGH.load(Ordering::Relaxed),
    })
}

/// Toggles click-through from the global `Ctrl+Shift+P` hotkey.
pub fn toggle_click_through(app: &AppHandle) -> bool {
    let next = !PIP_CLICK_THROUGH.load(Ordering::Relaxed);
    set_click_through(app, next)
}

/// Applies or removes click-through styles and the Win32 `WM_NCHITTEST` hook.
pub fn set_click_through(app: &AppHandle, on: bool) -> bool {
    if !IS_OPEN.load(Ordering::Relaxed) {
        return false;
    }
    let Some(window) = app.get_window(WINDOW_LABEL) else {
        return false;
    };
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            set_pip_click_through_hwnd(hwnd.0 as isize, on);
        }
    }
    #[cfg(not(windows))]
    let _ = &window;
    PIP_CLICK_THROUGH.store(on, Ordering::Relaxed);
    // The bar paints a short Ctrl+Shift+P hint; the whole page is click-through,
    // so the shortcut is the way back.
    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        let _ = view.eval(&format!(
            "window.__efxlvePipClickThrough && window.__efxlvePipClickThrough({on})"
        ));
    }
    true
}

/// Tears down the floating PiP window cleanly (close button, game exit,
/// anti-cheat teardown, Task Manager stop, app exit).
pub fn close_window(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        if let Ok(raw) = window.hwnd() {
            unsafe {
                set_pip_click_through_hwnd(raw.0 as isize, false);
            }
        }
    }
    PIP_CLICK_THROUGH.store(false, Ordering::Relaxed);
    IS_OPEN.store(false, Ordering::SeqCst);
    let close_gen = WINDOW_GEN.load(Ordering::SeqCst);

    // Silence audio immediately before the async window destroy runs.
    if let Some(view) = app.get_webview(WINDOW_LABEL) {
        let _ = view.eval("document.querySelectorAll('video,audio').forEach(m=>{try{m.pause();}catch(e){}})");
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

async fn open_pip(
    app: AppHandle,
    service: String,
    video_id: String,
    playlist_id: Option<String>,
    position_ms: Option<u64>,
) -> Result<(), String> {
    let url = build_pip_url(&service, &video_id, playlist_id.as_deref(), position_ms)?;
    let pip_gen = WINDOW_GEN.fetch_add(1, Ordering::SeqCst) + 1;

    // Stop the main Player tab first so opening PiP never doubles audio.
    crate::youtube_host::pause_if_alive(&app, &service);

    if let Ok(mut slot) = CURRENT_SERVICE.lock() {
        *slot = service.clone();
    }
    if let Ok(mut slot) = CURRENT_VIDEO.lock() {
        *slot = video_id.trim().to_string();
    }
    if let Ok(mut slot) = CURRENT_TITLE.lock() {
        slot.clear();
    }

    let initial_yt = if service == "youtube" {
        video_id.trim().to_string()
    } else {
        crate::youtube_host::watch_snapshot(&app, "youtube")
            .map(|s| s.video_id)
            .unwrap_or_default()
    };
    let initial_ytm = if service == "ytmusic" {
        video_id.trim().to_string()
    } else {
        crate::youtube_host::watch_snapshot(&app, "ytmusic")
            .map(|s| s.video_id)
            .unwrap_or_default()
    };

    if let Some(host) = app.get_window(WINDOW_LABEL) {
        IS_OPEN.store(true, Ordering::SeqCst);
        set_click_through(&app, false);
        if let Some(view) = app.get_webview(WINDOW_LABEL) {
            let _ = crate::webview_power::resume(&view);
            view.navigate(url).map_err(|error| error.to_string())?;
            let _ = view.eval(PIP_SCRIPT);
        }
        #[cfg(windows)]
        if let Ok(raw) = host.hwnd() {
            unsafe {
                ShowWindow(raw.0 as *mut core::ffi::c_void, 5); // SW_SHOW
                SetWindowPos(
                    raw.0 as *mut core::ffi::c_void,
                    -1isize as *mut core::ffi::c_void, // HWND_TOPMOST
                    0,
                    0,
                    0,
                    0,
                    0x0001 | 0x0002 | 0x0040, // SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
                );
            }
        }
        let _ = host.unminimize();
        let _ = host.show();
        let _ = host.set_always_on_top(true);
        let _ = host.set_focus();
        if let Some(view) = app.get_webview(WINDOW_LABEL) {
            let _ = view.eval(PIP_SCRIPT);
            let _ = view.eval("window.__efxlvePipClickThrough && window.__efxlvePipClickThrough(false)");
        }
        schedule_handoff_pause(app.clone(), service, video_id.trim().to_string(), pip_gen);
        schedule_script(app.clone());
        watch_player_changes(app, pip_gen, initial_yt, initial_ytm);
        return Ok(());
    }

    let (x, y, width, height) = pip_placement(&app);
    let nav_app = app.clone();
    let window = WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::External(url))
        .title("Efxlve PiP")
        .inner_size(width, height)
        .min_inner_size(280.0, 186.0)
        .position(x, y)
        .decorations(false)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .background_color(tauri::webview::Color(0, 0, 0, 255))
        .initialization_script(PIP_SCRIPT)
        .on_navigation(move |target| handle_pip_navigation(&nav_app, target))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|error| error.to_string())?;

    // Keep state accurate if the window is closed externally (e.g. Alt+F4).
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            IS_OPEN.store(false, Ordering::SeqCst);
            PIP_CLICK_THROUGH.store(false, Ordering::Relaxed);
            #[cfg(windows)]
            PIP_OLD_PROC.store(0, Ordering::Relaxed);
        }
    });

    IS_OPEN.store(true, Ordering::SeqCst);
    schedule_handoff_pause(app.clone(), service, video_id.trim().to_string(), pip_gen);
    schedule_script(app.clone());
    watch_player_changes(app, pip_gen, initial_yt, initial_ytm);
    Ok(())
}

/// Switches an already-open PiP window to a newly opened video without stealing
/// focus or resetting click-through.
fn follow_pip(
    app: AppHandle,
    service: String,
    video_id: String,
    playlist_id: Option<String>,
    position_ms: Option<u64>,
    pip_gen: u64,
) -> Result<(), String> {
    let trimmed = video_id.trim().to_string();
    let url = build_pip_url(&service, &trimmed, playlist_id.as_deref(), position_ms)?;

    // Always pause the Player tab (with a short follow-up guard for YouTube's
    // async SPA autoplay) so opening a video there never doubles audio.
    schedule_handoff_pause(app.clone(), service.clone(), trimmed.clone(), pip_gen);

    let fallback_service = CURRENT_SERVICE
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    let fallback_video = CURRENT_VIDEO
        .lock()
        .map(|v| v.clone())
        .unwrap_or_default();
    let (live_service, live_video, _) = app
        .get_webview(WINDOW_LABEL)
        .and_then(|view| view.url().ok())
        .map(|u| parse_pip_return(&u, &fallback_service, &fallback_video))
        .unwrap_or((fallback_service, fallback_video, 0));
    if live_service == service && live_video == trimmed && playlist_id.is_none() {
        return Ok(());
    }

    if let Ok(mut slot) = CURRENT_SERVICE.lock() {
        *slot = service;
    }
    if let Ok(mut slot) = CURRENT_VIDEO.lock() {
        *slot = trimmed;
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

/// Pauses the Player tab immediately and re-checks briefly while YouTube's SPA
/// finishes buffering the newly clicked video so its autoplay cannot leak audio.
fn schedule_handoff_pause(app: AppHandle, service: String, video_id: String, pip_gen: u64) {
    crate::youtube_host::pause_if_alive(&app, &service);
    tauri::async_runtime::spawn(async move {
        for delay in [350u64, 550, 800, 1_100] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || WINDOW_GEN.load(Ordering::SeqCst) != pip_gen {
                return;
            }
            let Some(snap) = crate::youtube_host::watch_snapshot(&app, &service) else {
                continue;
            };
            if snap.video_id != video_id {
                return;
            }
            if snap.playing {
                crate::youtube_host::pause_if_alive(&app, &service);
            }
        }
    });
}

/// Decides whether a Player tab's latest snapshot represents a newly opened
/// video that an active PiP window should follow. Updates `last_seen` in place.
fn detect_player_video_change(
    service: &str,
    last_seen: &mut String,
    video_id: &str,
    playing: bool,
    on_watch_url: bool,
) -> Option<String> {
    let trimmed = video_id.trim();
    if trimmed.is_empty() {
        last_seen.clear();
        return None;
    }
    if trimmed == last_seen.as_str() {
        return None;
    }
    let active = if service == "ytmusic" {
        on_watch_url || playing
    } else {
        on_watch_url
    };
    if !active {
        // On YouTube Music, the fragment can report a newly clicked track id
        // one tick before `playing` turns true; keep `last_seen` unchanged so
        // the next tick still triggers the hand-off.
        return None;
    }
    *last_seen = trimmed.to_string();
    Some(trimmed.to_string())
}

/// Watches the embedded YouTube / YouTube Music Player tabs while PiP is open
/// and switches PiP automatically when the user opens another video.
fn watch_player_changes(
    app: AppHandle,
    pip_gen: u64,
    mut last_yt: String,
    mut last_ytm: String,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            if !IS_OPEN.load(Ordering::SeqCst) || WINDOW_GEN.load(Ordering::SeqCst) != pip_gen {
                return;
            }
            for (service, last_seen) in [("youtube", &mut last_yt), ("ytmusic", &mut last_ytm)] {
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
                    if let Err(error) = follow_pip(
                        app.clone(),
                        service.to_string(),
                        next_video,
                        snap.playlist_id,
                        Some(snap.position_ms),
                        pip_gen,
                    ) {
                        eprintln!("[youtube-pip] {error}");
                    }
                }
            }
        }
    });
}

/// Handles the bar's cancelled `efxlve.local` navigations.
fn handle_pip_navigation(app: &AppHandle, target: &url::Url) -> bool {
    if target.host_str() != Some("efxlve.local") {
        return true;
    }
    match target.path() {
        "/pip-close" => close_window(app),
        "/pip-corner" => {
            cycle_corner(app);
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
        "/pip-meta" => {
            let mut service = String::new();
            let mut video_id = String::new();
            let mut title = String::new();
            for (key, value) in target.query_pairs() {
                match key.as_ref() {
                    "service" => service = value.into_owned(),
                    "videoId" => video_id = value.trim().to_string(),
                    "title" => title = value.into_owned(),
                    _ => {}
                }
            }
            if service == "youtube" || service == "ytmusic" {
                if let Ok(mut slot) = CURRENT_SERVICE.lock() {
                    *slot = service;
                }
            }
            if !video_id.is_empty() {
                if let Ok(mut slot) = CURRENT_VIDEO.lock() {
                    *slot = video_id;
                }
            }
            if !title.is_empty() {
                if let Ok(mut slot) = CURRENT_TITLE.lock() {
                    *slot = title;
                }
            }
        }
        _ => {}
    }
    false
}

type ReturnHint = (Option<String>, Option<String>, Option<u64>);

fn parse_pip_return_query(target: &url::Url) -> ReturnHint {
    let mut service = None;
    let mut video_id = None;
    let mut position_ms = None;
    for (key, value) in target.query_pairs() {
        match key.as_ref() {
            "service" if value == "youtube" || value == "ytmusic" => {
                service = Some(value.into_owned());
            }
            "videoId" if !value.trim().is_empty() => {
                video_id = Some(value.trim().to_string());
            }
            "positionMs" => {
                if let Ok(ms) = value.parse::<u64>() {
                    position_ms = Some(ms);
                }
            }
            _ => {}
        }
    }
    (service, video_id, position_ms)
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

    let (page_service, page_video, page_seconds) = app
        .get_webview(WINDOW_LABEL)
        .and_then(|page| page.url().ok())
        .map(|url| parse_pip_return(&url, &fallback_service, &fallback_video))
        .unwrap_or((fallback_service, fallback_video, 0));

    let (service, video_id, seconds) = match hint {
        Some((h_service, h_video, h_pos_ms)) => (
            h_service.unwrap_or(page_service),
            h_video.unwrap_or(page_video),
            h_pos_ms.map(|ms| ms / 1000).unwrap_or(page_seconds),
        ),
        None => (page_service, page_video, page_seconds),
    };

    close_window(&app);

    if !video_id.is_empty() {
        crate::youtube_host::resume_media_at(&app, &service, &video_id, seconds).await?;
        let game_active = crate::overlay::STATE
            .lock()
            .map(|state| state.game_hwnd != 0)
            .unwrap_or(false);
        if !game_active {
            let _ = app.emit_to("main", "media-open", service.as_str());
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

/// Initialization scripts can beat YouTube's SPA boot; re-run the small
/// idempotent mount hook after the first paint and restore any active
/// click-through hint after an in-place video change.
fn schedule_script(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        for delay in [1_200u64, 2_500, 6_000] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::Relaxed) {
                return;
            }
            if let Some(view) = app.get_webview(WINDOW_LABEL) {
                let _ = view.eval(PIP_SCRIPT);
                if PIP_CLICK_THROUGH.load(Ordering::Relaxed) {
                    let _ = view.eval(
                        "window.__efxlvePipClickThrough && window.__efxlvePipClickThrough(true)",
                    );
                }
            }
        }
    });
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
    title: String,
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

    let host_service = if url.host_str() == Some("music.youtube.com") {
        "ytmusic"
    } else if url.host_str().map(|h| h.ends_with("youtube.com")).unwrap_or(false) {
        "youtube"
    } else if fallback_service == "ytmusic" {
        "ytmusic"
    } else {
        "youtube"
    };

    let service = fragment
        .as_ref()
        .map(|f| f.service.as_str())
        .filter(|s| *s == "youtube" || *s == "ytmusic")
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

/// Logical monitor rect `(left, top, width, height)` for the active game
/// monitor when a game is running, or the launcher's monitor otherwise.
fn active_monitor_logical(app: &AppHandle, fallback_scale: f64) -> (f64, f64, f64, f64) {
    let game_hwnd = crate::overlay::STATE
        .lock()
        .map(|state| state.game_hwnd)
        .unwrap_or(0);

    if game_hwnd != 0 {
        if let Some((mx, my, mw, mh)) = crate::overlay::hud::monitor_rect_for(game_hwnd) {
            let scale = scale_for_physical_monitor(app, mx, my).unwrap_or(fallback_scale).max(0.1);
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
    let width = (monitor_w * 0.36).clamp(320.0, 520.0).round();
    let height = (width * 9.0 / 16.0 + 28.0).round();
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
unsafe fn set_pip_click_through_hwnd(hwnd: isize, on: bool) {
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        // Cross-process click-through on Windows requires WS_EX_LAYERED with
        // WS_EX_TRANSPARENT. Setting LWA_ALPHA = 255 keeps the opaque page
        // visible instead of blanking it out.
        let next = if on {
            ex | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE
        } else {
            ex & !(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_LAYERED)
        };
        if next != ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            if on {
                SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
            }
            SetWindowPos(
                hwnd as *mut core::ffi::c_void,
                core::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED_NOACTIVATE,
            );
        }
        if on {
            let proc = pip_click_proc as *const () as isize;
            if GetWindowLongPtrW(hwnd, GWLP_WNDPROC) != proc {
                PIP_OLD_PROC.store(GetWindowLongPtrW(hwnd, GWLP_WNDPROC), Ordering::Relaxed);
                SetWindowLongPtrW(hwnd, GWLP_WNDPROC, proc);
            }
            EnumChildWindows(hwnd, Some(mark_pip_child), 0);
        } else {
            let old = PIP_OLD_PROC.swap(0, Ordering::Relaxed);
            if old != 0
                && GetWindowLongPtrW(hwnd, GWLP_WNDPROC) == pip_click_proc as *const () as isize
            {
                SetWindowLongPtrW(hwnd, GWLP_WNDPROC, old);
            }
            EnumChildWindows(hwnd, Some(unmark_pip_child), 0);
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
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_TRANSPARENT);
    1
}

#[cfg(windows)]
unsafe extern "system" fn unmark_pip_child(hwnd: isize, _param: isize) -> i32 {
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & !WS_EX_TRANSPARENT);
    1
}

#[cfg(test)]
mod tests {
    use super::{
        build_pip_url, corner_position, detect_player_video_change, parse_pip_return,
        parse_pip_return_query, PIP_SCRIPT,
    };

    #[test]
    fn pip_corners_step_clockwise() {
        assert_eq!(corner_position(0, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 16.0));
        assert_eq!(corner_position(1, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 766.0));
        assert_eq!(corner_position(2, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 766.0));
        assert_eq!(corner_position(3, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 16.0));
    }

    #[test]
    fn pip_url_validates_service_and_video() {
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
    }

    #[test]
    fn pip_follow_detects_new_videos_and_ignores_home_and_stale_music() {
        // YouTube: same video stays quiet; home clears baseline; next click follows.
        let mut yt = "vidA".to_string();
        assert_eq!(detect_player_video_change("youtube", &mut yt, "vidA", false, true), None);
        assert_eq!(detect_player_video_change("youtube", &mut yt, "", false, false), None);
        assert_eq!(yt, "");
        assert_eq!(
            detect_player_video_change("youtube", &mut yt, "vidB", false, true).as_deref(),
            Some("vidB")
        );
        assert_eq!(yt, "vidB");
        // Non-watch hover preview on YouTube is ignored.
        assert_eq!(detect_player_video_change("youtube", &mut yt, "hover1", true, false), None);
        assert_eq!(yt, "vidB");

        // YouTube Music: buffering tick before playing=true does not swallow the change.
        let mut ytm = "songA".to_string();
        assert_eq!(detect_player_video_change("ytmusic", &mut ytm, "songB", false, false), None);
        assert_eq!(ytm, "songA");
        assert_eq!(
            detect_player_video_change("ytmusic", &mut ytm, "songB", true, false).as_deref(),
            Some("songB")
        );
        assert_eq!(ytm, "songB");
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
    }

    #[test]
    fn pip_return_query_reads_bar_handoff_params() {
        let url = url::Url::parse(
            "https://efxlve.local/pip-return?service=youtube&videoId=abc123&positionMs=42900",
        )
        .unwrap();
        assert_eq!(
            parse_pip_return_query(&url),
            (Some("youtube".to_string()), Some("abc123".to_string()), Some(42_900))
        );

        let empty = url::Url::parse("https://efxlve.local/pip-return?service=other&videoId=").unwrap();
        assert_eq!(parse_pip_return_query(&empty), (None, None, None));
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
        assert!(PIP_SCRIPT.contains("top: 0 !important"));
        assert!(PIP_SCRIPT.contains("left: 0 !important"));
    }
}
