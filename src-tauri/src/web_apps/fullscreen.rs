//! Host-side fullscreen for an embedded web app's own player.
//!
//! A site that calls the Fullscreen API (the Netflix, Prime Video, Disney+ and
//! YouTube fullscreen buttons all do) only fills the child webview; WebView2
//! reports the change through `ContainsFullScreenElementChanged` and leaves it
//! to the host to grow the window. This module takes the launcher window full
//! screen and covers its whole client area with the page, then puts the page
//! back in its slot when the site leaves full screen (Escape included).
//!
//! Only Windows reports the page state. Linux/macOS keep the old behaviour: the
//! element fills the child control and the launcher stays as it is.

use std::sync::atomic::Ordering;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::child_webview;

use super::registry::{web_app_target, ServiceTarget};

/// One page that owns the window.
struct PageFullscreen {
    service: String,
    /// The launcher was already full screen when the page asked (Full Screen
    /// Mode), so leaving the page must not leave that mode.
    app_fullscreen: bool,
}

static PAGE_FULLSCREEN: std::sync::Mutex<Option<PageFullscreen>> = std::sync::Mutex::new(None);
/// Pages that asked for full screen while hidden; `web_app_show` honours the
/// request once the page is actually on screen.
static PENDING_FULLSCREEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn active() -> Option<String> {
    PAGE_FULLSCREEN
        .lock()
        .ok()
        .and_then(|slot| slot.as_ref().map(|record| record.service.clone()))
}

/// True while `service`'s own page keeps an element in full screen.
pub(super) fn is_page_fullscreen(service: &str) -> bool {
    active().as_deref() == Some(service)
}

/// Logical size of the main window's client area, never below 100 px.
fn client_size(app: &AppHandle) -> Option<(f64, f64)> {
    let window = app.get_window("main")?;
    let scale = window.scale_factor().ok()?;
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some((size.width.max(100.0), size.height.max(100.0)))
}

/// Covers the window with the page. The fullscreen element lives inside the
/// child control, so the control itself has to grow with the window.
fn fill_window(app: &AppHandle, service: &str) {
    let Some((width, height)) = client_size(app) else {
        return;
    };
    let Ok(target) = ServiceTarget::resolve(service) else {
        return;
    };
    if let Some(view) = web_app_target(app, &target) {
        let _ = child_webview::show_at(&view, 0.0, 0.0, width, height);
    }
}

fn enter(app: &AppHandle, service: &str) -> bool {
    if is_page_fullscreen(service) {
        return true;
    }
    let Some(window) = app.get_window("main") else {
        return false;
    };
    if !window.is_visible().unwrap_or(true) || window.is_minimized().unwrap_or(false) {
        return false;
    }
    let already = window.is_fullscreen().unwrap_or(false);
    {
        let Ok(mut slot) = PAGE_FULLSCREEN.lock() else {
            return false;
        };
        *slot = Some(PageFullscreen {
            service: service.to_string(),
            app_fullscreen: already,
        });
    }
    if !already {
        let _ = crate::set_fullscreen_mode(app, true);
    }
    fill_window(app, service);
    let _ = app.emit(
        "webapp-page-fullscreen",
        json!({ "service": service, "active": true }),
    );
    // The OS applies the new frame asynchronously; the client area is only
    // final a frame or two later, so the page is sized again while it settles.
    let retry_app = app.clone();
    let retry_service = service.to_string();
    tauri::async_runtime::spawn(async move {
        for _ in 0..2 {
            tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            if !is_page_fullscreen(&retry_service) {
                return;
            }
            fill_window(&retry_app, &retry_service);
        }
    });
    true
}

/// Leaves the page's full screen: the window goes back to the shell's own
/// state and the page returns to the rectangle the slot last reported.
pub(super) fn leave(app: &AppHandle) {
    let Some(record) = PAGE_FULLSCREEN.lock().ok().and_then(|mut slot| slot.take()) else {
        return;
    };
    if !record.app_fullscreen {
        let _ = crate::set_fullscreen_mode(app, false);
    }
    if let Ok(target) = ServiceTarget::resolve(&record.service) {
        let state = target.state();
        if state.want_visible.load(Ordering::SeqCst) && !state.parked.load(Ordering::SeqCst) {
            if let Some(view) = web_app_target(app, &target) {
                let (x, y, width, height) = state.last();
                let _ = child_webview::show_at(&view, x, y, width.max(100.0), height.max(100.0));
            }
        }
    }
    let _ = app.emit(
        "webapp-page-fullscreen",
        json!({ "service": record.service, "active": false }),
    );
}

/// Takes a page that is leaving the screen out of its own full screen first, so
/// the window it made full screen comes back with it.
pub(super) fn leave_for(app: &AppHandle, service: &str) {
    if !is_page_fullscreen(service) {
        return;
    }
    let Ok(target) = ServiceTarget::resolve(service) else {
        return;
    };
    let view = web_app_target(app, &target);
    leave(app);
    if let Some(view) = view {
        let _ = view.eval(
            "if (document.fullscreenElement) document.exitFullscreen().catch(function () {});",
        );
    }
}

/// Closes every page-owned full screen (a shell restart or a bulk unload).
pub(crate) fn leave_all(app: &AppHandle) {
    if let Ok(mut list) = PENDING_FULLSCREEN.lock() {
        list.clear();
    }
    if active().is_some() {
        leave(app);
    }
}

/// A hidden page keeps its request until it is shown again; a visible page
/// takes the window right away.
pub(super) fn requested(app: &AppHandle, service: &str) {
    let on_screen = ServiceTarget::resolve(service)
        .map(|target| {
            let state = target.state();
            state.want_visible.load(Ordering::SeqCst) && !state.parked.load(Ordering::SeqCst)
        })
        .unwrap_or(false);
    if on_screen {
        if active().is_some() && !is_page_fullscreen(service) {
            leave(app);
        }
        if enter(app, service) {
            forget(service);
            return;
        }
    }
    if let Ok(mut list) = PENDING_FULLSCREEN.lock() {
        if !list.iter().any(|entry| entry == service) {
            list.push(service.to_string());
        }
    }
}

/// Called when `web_app_show` puts a page on screen: a request that arrived
/// while the page was hidden takes effect now.
pub(super) fn flush_pending(app: &AppHandle, service: &str) {
    let pending = PENDING_FULLSCREEN
        .lock()
        .map(|mut list| {
            let found = list.iter().any(|entry| entry == service);
            list.retain(|entry| entry != service);
            found
        })
        .unwrap_or(false);
    if pending {
        requested(app, service);
    }
}

/// Called when the page reports a change; `on` is the new
/// `ContainsFullScreenElement` value.
pub(super) fn changed(app: &AppHandle, service: &str, on: bool) {
    // Any queued request is stale: this change is newer.
    if let Ok(mut list) = PENDING_FULLSCREEN.lock() {
        list.retain(|entry| entry != service);
    }
    if on {
        requested(app, service);
    } else if is_page_fullscreen(service) {
        leave(app);
    }
}

/// Drops a page's queued request when the page is closed for good.
pub(super) fn forget(service: &str) {
    if let Ok(mut list) = PENDING_FULLSCREEN.lock() {
        list.retain(|entry| entry != service);
    }
}

#[cfg(windows)]
mod imp {
    use tauri::{AppHandle, Webview};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2Controller,
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    };
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, ContainsFullScreenElementChangedEventHandler,
    };
    use windows::core::{IUnknown, BOOL};

    const VK_ESCAPE: u32 = 0x1B;

    /// Follows one child page's Fullscreen API state for the life of the
    /// webview. The COM handlers keep themselves alive through the events.
    pub fn attach(view: &Webview, service: &str, app: &AppHandle) {
        let change_app = app.clone();
        let change_service = service.to_string();
        let escape_app = app.clone();
        let escape_service = service.to_string();
        let result = view.with_webview(move |platform| {
            let controller = platform.controller();
            let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
                return;
            };
            let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(
                move |sender: Option<ICoreWebView2>, _args: Option<IUnknown>| {
                    let mut value = BOOL(0);
                    let on = sender
                        .map(|core| unsafe { core.ContainsFullScreenElement(&mut value) }.is_ok())
                        .unwrap_or(false)
                        && value.as_bool();
                    super::changed(&change_app, &change_service, on);
                    Ok(())
                },
            ));
            let mut token = 0i64;
            if let Err(error) =
                unsafe { core.add_ContainsFullScreenElementChanged(&handler, &mut token) }
            {
                eprintln!("[web-apps] fullscreen listener failed: {error}");
            }
            // Escape is the way out of a page that filled the screen, even when
            // the site's own player hides its exit button.
            let escape = AcceleratorKeyPressedEventHandler::create(Box::new(
                move |_sender: Option<ICoreWebView2Controller>,
                      args: Option<ICoreWebView2AcceleratorKeyPressedEventArgs>| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    if !super::is_page_fullscreen(&escape_service) {
                        return Ok(());
                    }
                    let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                    let mut key = 0u32;
                    unsafe { args.KeyEventKind(&mut kind) }.ok();
                    unsafe { args.VirtualKey(&mut key) }.ok();
                    if key != VK_ESCAPE
                        || !matches!(
                            kind,
                            COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                                | COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                        )
                    {
                        return Ok(());
                    }
                    // The page never sees it: the exit below is the same one the
                    // site's own button performs.
                    unsafe { args.SetHandled(true) }.ok();
                    super::leave_for(&escape_app, &escape_service);
                    Ok(())
                },
            ));
            let mut token = 0i64;
            if let Err(error) = unsafe { controller.add_AcceleratorKeyPressed(&escape, &mut token) }
            {
                eprintln!("[web-apps] fullscreen escape listener failed: {error}");
            }
        });
        if let Err(error) = &result {
            eprintln!("[web-apps] fullscreen bridge failed: {error}");
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use tauri::{AppHandle, Webview};

    /// No page-level fullscreen report on this platform.
    pub fn attach(_view: &Webview, _service: &str, _app: &AppHandle) {}
}

pub(super) use imp::attach;
