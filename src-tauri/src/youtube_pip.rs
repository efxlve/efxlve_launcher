//! Small always-on-top YouTube / YouTube Music picture-in-picture window.
//!
//! Uses the same host-chrome + native-child-webview architecture as
//! `overlay/browser.rs`: the outer borderless window runs `pip.html` (a slim
//! 28 px drag bar with click-through, 4-corner cycle, return-to-Player and
//! close buttons), while the YouTube / YouTube Music watch page lives in a
//! child webview sized to `#pip-frame`. That gives real OS window dragging,
//! Win32 click-through (`Ctrl+Shift+P` to restore), game-monitor placement,
//! and clean teardown on anti-cheat or game exit.

#![allow(clashing_extern_declarations)]

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewBuilder, WebviewUrl, WebviewWindowBuilder};

pub const WINDOW_LABEL: &str = "youtube-pip";
const PAGE_LABEL: &str = "youtube-pip-page";
const PIP_SCRIPT: &str = include_str!("youtube_pip.js");
const BAR_HEIGHT: f64 = 28.0;

static IS_OPEN: AtomicBool = AtomicBool::new(false);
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
#[link(name = "user32")]
extern "system" {
    fn ShowWindow(hwnd: *mut core::ffi::c_void, cmd: i32) -> i32;
    fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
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
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_pip(app, service, video_id, position_ms).await {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
}

/// Opens the PiP for the Player page's current video (Player header / overlay button).
#[tauri::command]
pub fn youtube_pip_current(app: AppHandle, service: String) -> Result<(), String> {
    tauri::async_runtime::spawn(async move {
        let result = async {
            let (video_id, position_ms, service) =
                crate::youtube_host::media_url_and_position(&app, &service)
                    .ok_or_else(|| "no_media_video".to_string())?;
            open_pip(app, service, video_id, Some(position_ms)).await
        }
        .await;
        if let Err(error) = result {
            eprintln!("[youtube-pip] {error}");
        }
    });
    Ok(())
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
    let fallback_service = CURRENT_SERVICE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_else(|_| "youtube".to_string());
    let fallback_video = CURRENT_VIDEO
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();

    let (service, video_id, seconds) = app
        .get_webview(PAGE_LABEL)
        .and_then(|page| page.url().ok())
        .map(|url| parse_pip_return(&url, &fallback_service, &fallback_video))
        .unwrap_or((fallback_service, fallback_video, 0));

    close_window(&app);

    if !video_id.is_empty() {
        crate::youtube_host::resume_media_at(&app, &service, &video_id, seconds).await?;
    }
    Ok(())
}

/// Resizes/places the inner YouTube child webview inside `#pip-frame`.
#[tauri::command]
pub fn youtube_pip_place(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !IS_OPEN.load(Ordering::Relaxed) {
        return Ok(());
    }
    if let Some(page) = app.get_webview(PAGE_LABEL) {
        let _ = crate::child_webview::show_at(&page, x, y, width.max(100.0), height.max(100.0));
    }
    Ok(())
}

/// Moves the PiP window to the next corner clockwise and remembers that corner.
#[tauri::command]
pub fn youtube_pip_cycle_corner(app: AppHandle) -> bool {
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
    let (left, top, monitor_w, monitor_h) = active_monitor_logical(&app, scale);
    let (x, y) = corner_position(next, left, top, monitor_w, monitor_h, width, height, 16.0);
    let _ = window.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
    true
}

/// Enables or disables click-through on the floating PiP window.
#[tauri::command]
pub fn youtube_pip_set_click_through(app: AppHandle, enabled: bool) -> bool {
    set_click_through(&app, enabled)
}

/// Moves the PiP window in physical pixels during chrome drag fallback.
#[tauri::command]
pub fn youtube_pip_set_position(app: AppHandle, x: i32, y: i32) {
    if let Some(window) = app.get_window(WINDOW_LABEL) {
        #[cfg(windows)]
        if let Ok(raw) = window.hwnd() {
            unsafe {
                SetWindowPos(
                    raw.0 as *mut core::ffi::c_void,
                    core::ptr::null_mut(),
                    x,
                    y,
                    0,
                    0,
                    0x0001 | 0x0010, // SWP_NOSIZE | SWP_NOACTIVATE
                );
            }
        }
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// Initiates native window drag from the chrome bar.
#[tauri::command]
pub fn youtube_pip_start_drag(app: AppHandle) -> Result<(), String> {
    let Some(window) = app.get_window(WINDOW_LABEL) else {
        return Ok(());
    };
    window.start_dragging().map_err(|error| error.to_string())
}

/// Returns current PiP state for `pip.html` on boot.
#[tauri::command]
pub fn youtube_pip_state() -> serde_json::Value {
    let service = CURRENT_SERVICE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_else(|_| "youtube".to_string());
    let title = CURRENT_TITLE
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default();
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
    let _ = app.emit_to(
        WINDOW_LABEL,
        "youtube-pip-click-through",
        serde_json::json!({ "enabled": on }),
    );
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

    // Silence audio immediately before the async window destroy runs.
    if let Some(page) = app.get_webview(PAGE_LABEL) {
        let _ = page.eval("document.querySelectorAll('video,audio').forEach(m=>{try{m.pause();}catch(e){}})");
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
    // command handlers or navigation callbacks can never deadlock.
    let handle = app.clone();
    std::thread::spawn(move || {
        if let Some(window) = handle.get_window(WINDOW_LABEL) {
            let _ = window.destroy();
        }
    });
}

async fn open_pip(
    app: AppHandle,
    service: String,
    video_id: String,
    position_ms: Option<u64>,
) -> Result<(), String> {
    let url = build_pip_url(&service, &video_id, position_ms)?;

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

    if let Some(host) = app.get_window(WINDOW_LABEL) {
        IS_OPEN.store(true, Ordering::SeqCst);
        set_click_through(&app, false);
        if let Some(page) = app.get_webview(PAGE_LABEL) {
            let _ = crate::webview_power::resume(&page);
            page.navigate(url).map_err(|error| error.to_string())?;
            let _ = page.eval(PIP_SCRIPT);
        } else {
            let scale = host.scale_factor().unwrap_or(1.0).max(0.1);
            let (width, height) = host
                .inner_size()
                .map(|size| (size.width as f64 / scale, size.height as f64 / scale))
                .unwrap_or((480.0, 298.0));
            create_pip_child(&app, &host, url, width, (height - BAR_HEIGHT).max(100.0)).await?;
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
        // A hidden window that was not fully destroyed can still have a child
        // parked or behind the host chrome; place it again after the host shows.
        if let Some(page) = app.get_webview(PAGE_LABEL) {
            let scale = host.scale_factor().unwrap_or(1.0).max(0.1);
            let (width, height) = host
                .inner_size()
                .map(|size| (size.width as f64 / scale, size.height as f64 / scale))
                .unwrap_or((480.0, 298.0));
            let _ = crate::child_webview::show_at(
                &page,
                0.0,
                BAR_HEIGHT,
                width,
                (height - BAR_HEIGHT).max(100.0),
            );
        }
        emit_meta(&app, &service, "");
        schedule_script(app);
        return Ok(());
    }

    let (x, y, width, height) = pip_placement(&app);
    let window = WebviewWindowBuilder::new(&app, WINDOW_LABEL, WebviewUrl::App("pip.html".into()))
        .title("Efxlve PiP")
        .inner_size(width, height)
        .min_inner_size(280.0, 186.0)
        .position(x, y)
        .decorations(false)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .background_color(tauri::webview::Color(13, 14, 20, 255))
        .build()
        .map_err(|error| error.to_string())?;

    if let Some(host_webview) = app.get_webview(WINDOW_LABEL) {
        crate::child_webview::prepare_main(&host_webview);
    }

    // Keep state accurate if the window is closed externally (e.g. Alt+F4).
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            IS_OPEN.store(false, Ordering::SeqCst);
            PIP_CLICK_THROUGH.store(false, Ordering::Relaxed);
            #[cfg(windows)]
            PIP_OLD_PROC.store(0, Ordering::Relaxed);
        }
    });

    let host = app
        .get_window(WINDOW_LABEL)
        .ok_or_else(|| "pip_window_missing".to_string())?;
    create_pip_child(&app, &host, url, width, (height - BAR_HEIGHT).max(100.0)).await?;
    // The host webview can be painted above a freshly added child; place it
    // once more after creation so the video surface is visible, not black.
    if let Some(page) = app.get_webview(PAGE_LABEL) {
        let _ = crate::child_webview::show_at(
            &page,
            0.0,
            BAR_HEIGHT,
            width.max(100.0),
            (height - BAR_HEIGHT).max(100.0),
        );
    }
    IS_OPEN.store(true, Ordering::SeqCst);
    emit_meta(&app, &service, "");
    schedule_script(app);
    Ok(())
}

async fn create_pip_child(
    app: &AppHandle,
    host: &tauri::Window,
    url: url::Url,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let nav_app = app.clone();
    // Never pass `additional_browser_args` to a child webview builder: it
    // silently breaks child webview rendering on WebView2.
    let builder = WebviewBuilder::new(PAGE_LABEL, WebviewUrl::External(url))
        .background_color(tauri::webview::Color(0, 0, 0, 255))
        .initialization_script(PIP_SCRIPT)
        .on_navigation(move |target| {
            if target.host_str() != Some("efxlve.local") {
                return true;
            }
            if target.path() == "/pip-close" {
                close_window(&nav_app);
                return false;
            }
            if target.path() == "/pip-meta" {
                let mut svc = String::new();
                let mut title = String::new();
                for (key, value) in target.query_pairs() {
                    match key.as_ref() {
                        "service" => svc = value.into_owned(),
                        "title" => title = value.into_owned(),
                        _ => {}
                    }
                }
                if svc == "youtube" || svc == "ytmusic" {
                    if let Ok(mut slot) = CURRENT_SERVICE.lock() {
                        *slot = svc.clone();
                    }
                } else {
                    svc = CURRENT_SERVICE
                        .lock()
                        .map(|slot| slot.clone())
                        .unwrap_or_else(|_| "youtube".to_string());
                }
                if let Ok(mut slot) = CURRENT_TITLE.lock() {
                    *slot = title.clone();
                }
                emit_meta(&nav_app, &svc, &title);
                return false;
            }
            false
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);

    crate::child_webview::add_child(
        host,
        builder,
        0.0,
        BAR_HEIGHT,
        width.max(100.0),
        height.max(100.0),
        true,
    )
    .await
    .map(|_| ())
}

fn emit_meta(app: &AppHandle, service: &str, title: &str) {
    let _ = app.emit_to(
        WINDOW_LABEL,
        "youtube-pip-meta",
        serde_json::json!({ "service": service, "title": title }),
    );
}

/// Initialization scripts can beat YouTube's SPA boot; re-run the small
/// idempotent mount hook after the first paint.
fn schedule_script(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        for delay in [2_500u64, 6_000] {
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
            if !IS_OPEN.load(Ordering::Relaxed) {
                return;
            }
            if let Some(page) = app.get_webview(PAGE_LABEL) {
                let _ = page.eval(PIP_SCRIPT);
            }
        }
    });
}

fn build_pip_url(
    service: &str,
    video_id: &str,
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
        // A fresh child page has no user activation of its own; the hint lets
        // YouTube start the watch page instead of opening on a black frame.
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
}

fn parse_pip_return(
    url: &url::Url,
    fallback_service: &str,
    fallback_video: &str,
) -> (String, String, u64) {
    let fragment = url.fragment().and_then(|frag| {
        url::form_urlencoded::parse(frag.as_bytes())
            .find(|(key, _)| key == "efxlve")
            .and_then(|(_, value)| serde_json::from_str::<PipFragment>(&value).ok())
    });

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
    let height = (width * 9.0 / 16.0 + BAR_HEIGHT).round();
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
        // The PiP is an opaque window. A layered style without per-pixel
        // attributes is unnecessary here and can black out the child webview,
        // so click-through only adds the transparent/no-activate bits.
        let next = if on {
            (ex & !WS_EX_LAYERED) | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE
        } else {
            ex & !(WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_LAYERED)
        };
        if next != ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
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
    use super::{build_pip_url, corner_position, parse_pip_return};

    #[test]
    fn pip_corners_step_clockwise() {
        assert_eq!(corner_position(0, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 16.0));
        assert_eq!(corner_position(1, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (1424.0, 766.0));
        assert_eq!(corner_position(2, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 766.0));
        assert_eq!(corner_position(3, 0.0, 0.0, 1920.0, 1080.0, 480.0, 298.0, 16.0), (16.0, 16.0));
    }

    #[test]
    fn pip_url_validates_service_and_video() {
        let yt = build_pip_url("youtube", "dQw4w9WgXcQ", Some(45_900)).unwrap();
        assert_eq!(
            yt.as_str(),
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&autoplay=1&t=45s"
        );
        let ytm = build_pip_url("ytmusic", "abc123", Some(0)).unwrap();
        assert_eq!(
            ytm.as_str(),
            "https://music.youtube.com/watch?v=abc123&autoplay=1"
        );
        assert!(build_pip_url("spotify", "abc123", None).is_err());
        assert!(build_pip_url("youtube", "   ", None).is_err());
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
}
