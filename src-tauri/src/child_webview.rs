//! Cross-platform placement and visibility for native child webviews.
//!
//! Windows (`WebView2`) and macOS (`WKWebView`) honor `add_child` coordinates
//! and `Webview::set_bounds` directly. On Linux, `tauri-runtime-wry` packs every
//! child `WebKitWebView` into the window's vertical `default_vbox` (`GtkBox`),
//! so `set_bounds` is a no-op and each child splits the window height instead of
//! sitting inside its frontend slot.
//!
//! On Linux this module wraps the window's primary webview in a `GtkOverlay`
//! inside `default_vbox` and moves every child webview into that overlay. A
//! `get-child-position` handler places each child at its exact logical slot
//! rectangle, `no_show_all` prevents `window.show()` (`gtk_widget_show_all`)
//! from revealing hidden children, and parking hides the widget instead of
//! feeding negative coordinates into GTK/Wayland.

#[cfg(target_os = "linux")]
use tauri::Manager;
#[cfg(not(target_os = "linux"))]
use tauri::Rect;
use tauri::{LogicalPosition, LogicalSize, Position, Size, Webview, WebviewBuilder, Window};

/// True for the schemes a remote child page may navigate to.
///
/// A child webview belongs to the main window, so navigating it to the app's
/// own origin (`tauri://localhost`) would put it inside the launcher's IPC
/// trust boundary. `file:`/`asset:` would expose local files for the same
/// reason. Only web content and the in-page blob/data forms stay allowed.
pub fn is_allowed_child_scheme(scheme: &str) -> bool {
    matches!(scheme, "http" | "https" | "about" | "blob" | "data")
}

/// Builds a logical `tauri::Rect`, enforcing positive minimum dimensions.
#[cfg(not(target_os = "linux"))]
fn rect_of(x: f64, y: f64, width: f64, height: f64, min_w: f64, min_h: f64) -> Rect {
    Rect {
        position: Position::Logical(LogicalPosition::new(x, y)),
        size: Size::Logical(LogicalSize::new(width.max(min_w), height.max(min_h))),
    }
}

/// Logical pixel rectangle clamped for GTK `GdkRectangle` allocation.
#[cfg(any(target_os = "linux", test))]
fn logical_bounds(x: f64, y: f64, width: f64, height: f64) -> (i32, i32, i32, i32) {
    let x = if x.is_finite() { x.round() as i32 } else { 0 };
    let y = if y.is_finite() { y.round() as i32 } else { 0 };
    let w = if width.is_finite() {
        width.round().max(1.0) as i32
    } else {
        1
    };
    let h = if height.is_finite() {
        height.round().max(1.0) as i32
    } else {
        1
    };
    (x.max(0), y.max(0), w, h)
}

/// Wraps a window's primary webview in the Linux `GtkOverlay` during startup so
/// it does not have to be reparented after the user has started interacting,
/// and enables persistent SQLite cookie storage on the shared WebKitGTK context
/// (wry only configures cookie storage when a custom `data_directory` is set).
#[cfg(target_os = "linux")]
pub fn prepare_main(webview: &Webview) {
    let cookie_dir = webview.app_handle().path().app_data_dir().ok();
    let _ = webview.with_webview(move |platform| {
        let main_wv = platform.inner();
        if let Some(dir) = cookie_dir.as_deref() {
            linux::enable_persistent_cookies(&main_wv, dir);
        }
        linux::ensure_overlay_for_main(&main_wv);
    });
}

#[cfg(not(target_os = "linux"))]
pub fn prepare_main(_webview: &Webview) {}

/// Creates a child webview on `window` and attaches it with the requested
/// initial bounds and visibility.
pub async fn add_child(
    window: &Window,
    builder: WebviewBuilder<tauri::Wry>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<Webview, String> {
    let target = window.clone();
    let pos = Position::Logical(LogicalPosition::new(x, y));
    let size = Size::Logical(LogicalSize::new(width.max(1.0), height.max(1.0)));
    let handle = tokio::task::spawn_blocking(move || target.add_child(builder, pos, size));
    let child = tokio::time::timeout(std::time::Duration::from_secs(20), handle)
        .await
        .map_err(|_| "@t:store.viewTimeout".to_string())?
        .map_err(|_| "@t:store.viewCreateFailed".to_string())?
        .map_err(|error| error.to_string())?;
    attach_async(&child, x, y, width, height, visible).await;
    Ok(child)
}

/// Moves a newly created child into the Linux `GtkOverlay` and waits until the
/// GTK main thread has applied its initial bounds and visibility.
async fn attach_async(view: &Webview, x: f64, y: f64, width: f64, height: f64, visible: bool) {
    #[cfg(target_os = "linux")]
    {
        let (rx, ry, rw, rh) = logical_bounds(x, y, width, height);
        let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
        let dispatched = view.with_webview(move |platform| {
            linux::attach_child(&platform.inner(), rx, ry, rw, rh, visible);
            let _ = done_tx.send(());
        });
        if dispatched.is_ok() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), done_rx).await;
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (x, y, width, height);
        if !visible {
            let _ = view.hide();
        }
    }
}

/// Updates a child webview's logical bounds without changing visibility.
pub fn place(view: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let (rx, ry, rw, rh) = logical_bounds(x, y, width, height);
        view.with_webview(move |platform| {
            linux::set_child_bounds(&platform.inner(), rx, ry, rw, rh);
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        view.set_bounds(rect_of(x, y, width, height, 1.0, 1.0))
            .map_err(|error| error.to_string())
    }
}

/// Shows a child webview.
///
/// On Linux, `wry`'s `Webview::show()` calls `gtk_widget_show_all()`, which is
/// a no-op when `no_show_all` is set; calling `gtk_widget_show()` directly shows
/// only this child while keeping other hidden siblings protected.
pub fn show(view: &Webview) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        view.with_webview(|platform| {
            linux::show_child(&platform.inner());
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        view.show().map_err(|error| error.to_string())
    }
}

/// Updates a child webview's bounds and shows it.
pub fn show_at(view: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let (rx, ry, rw, rh) = logical_bounds(x, y, width, height);
        view.with_webview(move |platform| {
            let wv = platform.inner();
            linux::set_child_bounds(&wv, rx, ry, rw, rh);
            linux::show_child(&wv);
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        view.set_bounds(rect_of(x, y, width, height, 1.0, 1.0))
            .map_err(|error| error.to_string())?;
        view.show().map_err(|error| error.to_string())?;
        #[cfg(windows)]
        raise_child(view);
        Ok(())
    }
}

/// Raises the child above its sibling host webview. A child added to a
/// `WebviewWindow` can otherwise sit behind the chrome and paint black.
#[cfg(windows)]
fn raise_child(view: &Webview) {
    use windows::Win32::Foundation::HWND;

    #[link(name = "user32")]
    extern "system" {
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

    let _ = view.with_webview(|platform| {
        let controller = platform.controller();
        let mut host = HWND::default();
        if unsafe { controller.ParentWindow(&mut host) }.is_ok() && !host.0.is_null() {
            unsafe {
                SetWindowPos(
                    host.0 as *mut core::ffi::c_void,
                    core::ptr::null_mut(), // HWND_TOP
                    0,
                    0,
                    0,
                    0,
                    0x0001 | 0x0002 | 0x0010, // NOSIZE | NOMOVE | NOACTIVATE
                );
            }
        }
    });
}

/// Hides a child webview.
pub fn hide(view: &Webview) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        view.with_webview(|platform| {
            linux::hide_child(&platform.inner());
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        view.hide().map_err(|error| error.to_string())
    }
}

/// Parks a child webview off-screen while keeping its renderer alive.
///
/// On Windows/macOS this moves the child outside the client area and keeps it
/// visible (WebView2 throttles or suspends hidden renderers). On Linux the
/// widget is hidden inside the `GtkOverlay` so negative coordinates are never
/// fed to GTK/Wayland while `WebKitWebProcess` stays alive.
pub fn park(view: &Webview, x: f64, y: f64, width: f64, height: f64) {
    #[cfg(target_os = "linux")]
    {
        let _ = (x, y, width, height);
        let _ = hide(view);
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = view.set_bounds(rect_of(x, y, width, height, 1.0, 1.0));
        let _ = view.show();
    }
}

/// Parks a child webview off-screen and hides it.
///
/// The hide is attempted even when the move fails: a visible child left at its
/// old rectangle is a click trap, and that is worse than a hidden page at the
/// wrong offset.
pub fn park_hidden(view: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        let _ = (x, y, width, height);
        hide(view)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let moved = view
            .set_bounds(rect_of(x, y, width, height, 1.0, 1.0))
            .map_err(|error| error.to_string());
        let hidden = view.hide().map_err(|error| error.to_string());
        moved.and(hidden)
    }
}

/// Moves a child webview to the top of its sibling overlay stack on Linux.
#[cfg(target_os = "linux")]
pub fn raise(view: &Webview) {
    let _ = view.with_webview(|platform| {
        linux::raise_child(&platform.inner());
    });
}

#[cfg(target_os = "linux")]
mod linux {
    use gtk::gdk::Rectangle;
    use gtk::prelude::*;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};

    const OVERLAY_NAME: &str = "efxlve-child-overlay";

    /// Guards one-time cookie storage setup on the shared default WebKitGTK context.
    static COOKIE_STORAGE_SET: AtomicBool = AtomicBool::new(false);

    /// Persists cookies on disk for WebKitGTK's shared default context.
    ///
    /// `wry` only calls `set_persistent_storage` when a webview sets a custom
    /// `data_directory`; without this, logins in embedded stores, Discord and
    /// Spotify live in memory only and are dropped on every launcher restart.
    pub fn enable_persistent_cookies(main_wv: &webkit2gtk::WebView, app_data_dir: &Path) {
        use webkit2gtk::{
            CookieManagerExt, CookiePersistentStorage, WebViewExt, WebsiteDataManagerExt,
        };

        if COOKIE_STORAGE_SET.swap(true, Ordering::SeqCst) {
            return;
        }
        let Some(data_manager) = WebViewExt::website_data_manager(main_wv) else {
            return;
        };
        if data_manager.is_ephemeral() {
            return;
        }
        let Some(cookie_manager) = data_manager.cookie_manager() else {
            return;
        };
        let _ = std::fs::create_dir_all(app_data_dir);
        let cookie_file = app_data_dir.join("webkit-cookies.sqlite");
        cookie_manager.set_persistent_storage(
            &cookie_file.to_string_lossy(),
            CookiePersistentStorage::Sqlite,
        );
    }

    thread_local! {
        /// Desired logical slot rectangle `(x, y, width, height)` per overlay
        /// child (`GtkWidget*` addr). Only accessed on the GTK main thread.
        static CHILD_RECTS: RefCell<HashMap<usize, (i32, i32, i32, i32)>> =
            RefCell::new(HashMap::new());
    }

    fn widget_key(widget: &impl IsA<gtk::Widget>) -> usize {
        widget.as_ref().as_ptr() as usize
    }

    fn find_overlay(vbox: &gtk::Box) -> Option<gtk::Overlay> {
        for child in vbox.children() {
            if child.widget_name().as_str() == OVERLAY_NAME {
                if let Ok(overlay) = child.downcast::<gtk::Overlay>() {
                    return Some(overlay);
                }
            }
        }
        None
    }

    fn build_overlay(main_wv: &gtk::Widget, vbox: &gtk::Box) -> gtk::Overlay {
        // Holding `main_wv` keeps its refcount above zero across `remove`.
        let owned_main = main_wv.clone();
        vbox.remove(&owned_main);

        let overlay = gtk::Overlay::new();
        overlay.set_widget_name(OVERLAY_NAME);
        overlay.add(&owned_main);
        overlay.connect_get_child_position(|_overlay, widget| {
            let key = widget_key(widget);
            CHILD_RECTS
                .with(|map| map.borrow().get(&key).copied())
                .map(|(x, y, w, h)| Rectangle::new(x, y, w, h))
        });

        vbox.pack_start(&overlay, true, true, 0);
        // `wry` packs every new child `WebKitWebView` into `default_vbox` and
        // immediately calls `show_all()`. Marking any future `WebKitWebView`
        // child `no_show_all` + hidden on `add` stops it from flashing in a
        // 50/50 split before `attach_child` moves it into `overlay`.
        vbox.connect_add(|_vbox, widget| {
            if widget.is::<webkit2gtk::WebView>() {
                widget.set_no_show_all(true);
                widget.hide();
            }
        });
        owned_main.show();
        overlay.show();
        overlay.queue_resize();
        overlay
    }

    /// Called during window setup while only the primary webview sits in
    /// `default_vbox`.
    pub fn ensure_overlay_for_main(main_wv: &webkit2gtk::WebView) {
        let Some(parent) = main_wv.parent() else {
            return;
        };
        if parent.widget_name().as_str() == OVERLAY_NAME && parent.is::<gtk::Overlay>() {
            return;
        }
        let Ok(vbox) = parent.downcast::<gtk::Box>() else {
            return;
        };
        if find_overlay(&vbox).is_some() {
            return;
        }
        let main_widget: gtk::Widget = main_wv.clone().upcast();
        let _ = build_overlay(&main_widget, &vbox);
    }

    /// Finds or builds the `GtkOverlay` hosting child webviews in `child_wv`'s
    /// window, moving `child_wv` out of `default_vbox` and into the overlay.
    pub fn attach_child(
        child_wv: &webkit2gtk::WebView,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        visible: bool,
    ) {
        let key = widget_key(child_wv);
        let rect = (x, y, width, height);

        let overlay = match child_wv.parent() {
            Some(parent)
                if parent.widget_name().as_str() == OVERLAY_NAME
                    && parent.is::<gtk::Overlay>() =>
            {
                parent.downcast::<gtk::Overlay>().ok()
            }
            Some(parent) => {
                if let Ok(vbox) = parent.downcast::<gtk::Box>() {
                    let owned_child = child_wv.clone();
                    vbox.remove(&owned_child);

                    let overlay = match find_overlay(&vbox) {
                        Some(existing) => existing,
                        None => {
                            let main_wv = vbox
                                .children()
                                .into_iter()
                                .find(|w| w.is::<webkit2gtk::WebView>());
                            match main_wv {
                                Some(main_wv) => build_overlay(&main_wv, &vbox),
                                None => {
                                    // Window has no primary webview: put the child back so we
                                    // never drop it on the floor.
                                    vbox.pack_start(&owned_child, true, true, 0);
                                    return;
                                }
                            }
                        }
                    };

                    // Prevent `window.show()` (`gtk_widget_show_all`) from
                    // revealing hidden child webviews.
                    owned_child.set_no_show_all(true);
                    let had_entry = CHILD_RECTS.with(|map| {
                        let mut guard = map.borrow_mut();
                        let existed = guard.contains_key(&key);
                        guard.insert(key, rect);
                        existed
                    });
                    if !had_entry {
                        owned_child.connect_destroy(|widget| {
                            let dead = widget_key(widget);
                            CHILD_RECTS.with(|map| {
                                map.borrow_mut().remove(&dead);
                            });
                        });
                    }
                    overlay.add_overlay(&owned_child);
                    Some(overlay)
                } else {
                    None
                }
            }
            None => None,
        };

        CHILD_RECTS.with(|map| {
            map.borrow_mut().insert(key, rect);
        });
        if visible {
            child_wv.show();
            child_wv.queue_resize();
            if let Some(overlay) = overlay {
                overlay.queue_resize();
            }
        } else {
            child_wv.hide();
        }
    }

    pub fn set_child_bounds(
        child_wv: &webkit2gtk::WebView,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    ) {
        let key = widget_key(child_wv);
        CHILD_RECTS.with(|map| {
            map.borrow_mut().insert(key, (x, y, width, height));
        });
        child_wv.queue_resize();
        if let Some(parent) = child_wv.parent() {
            parent.queue_resize();
        }
    }

    pub fn show_child(child_wv: &webkit2gtk::WebView) {
        child_wv.show();
        child_wv.queue_resize();
        if let Some(parent) = child_wv.parent() {
            parent.queue_resize();
        }
    }

    pub fn hide_child(child_wv: &webkit2gtk::WebView) {
        child_wv.hide();
    }

    pub fn raise_child(child_wv: &webkit2gtk::WebView) {
        if let Some(parent) = child_wv.parent() {
            if let Ok(overlay) = parent.downcast::<gtk::Overlay>() {
                overlay.reorder_overlay(child_wv, -1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_child_scheme, logical_bounds};

    #[test]
    fn child_pages_cannot_navigate_into_the_launcher_origin() {
        for allowed in ["http", "https", "about", "blob", "data"] {
            assert!(is_allowed_child_scheme(allowed), "{allowed}");
        }
        for denied in ["tauri", "asset", "file", "javascript", "mailto"] {
            assert!(!is_allowed_child_scheme(denied), "{denied}");
        }
    }

    #[test]
    fn logical_bounds_clamps_negative_origins_and_tiny_sizes() {
        assert_eq!(logical_bounds(-10_000.0, -400.0, 0.0, -5.0), (0, 0, 1, 1));
        assert_eq!(logical_bounds(220.4, 48.6, 1060.2, 671.8), (220, 49, 1060, 672));
        assert_eq!(logical_bounds(f64::NAN, f64::INFINITY, f64::NAN, 100.0), (0, 0, 1, 100));
    }
}
