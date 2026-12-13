//! Platform windowing helpers for media PiP (Win32 click-through, DWM
//! transparency re-binding, focus-safe topmost placement and Unlock pill hover).

#![allow(clashing_extern_declarations)]

use tauri::{AppHandle, Manager};

use super::{active_game_hwnd, CLICK_THROUGH_GEN, IS_OPEN, PIP_CLICK_THROUGH, WINDOW_LABEL};

#[cfg(windows)]
use std::sync::atomic::{AtomicIsize, Ordering};
#[cfg(windows)]
use std::sync::Mutex;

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
    fn IsWindow(hwnd: isize) -> i32;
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

/// True only when no tracked game is active AND the launcher (or PiP itself)
/// currently owns the foreground. Keeps PiP from stealing focus from untracked
/// fullscreen/borderless games (e.g. Minecraft via an external launcher).
pub(crate) fn launcher_is_foreground(app: &AppHandle) -> bool {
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

pub(crate) fn reset_win32_hooks() {
    #[cfg(windows)]
    {
        PIP_OLD_PROC.store(0, Ordering::Relaxed);
        if let Ok(mut list) = MARKED_CHILDREN.lock() {
            list.clear();
        }
    }
}

pub(crate) fn hide_notopmost_immediately(window: &tauri::Window) {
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
    #[cfg(not(windows))]
    let _ = window;
}

pub(crate) fn show_window_topmost(window: &tauri::Window, allow_activate: bool) {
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
        let _ = allow_activate;
    }
}

pub(crate) fn raise_topmost_noactivate(window: &tauri::Window) {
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

#[cfg(windows)]
pub(crate) fn raise_topmost_show(window: &tauri::Window, allow_activate: bool) {
    if let Ok(raw) = window.hwnd() {
        let flags = if allow_activate {
            0x0001 | 0x0002 | 0x0040
        } else {
            0x0001 | 0x0002 | 0x0010 | 0x0040
        };
        unsafe {
            ShowWindow(raw.0 as *mut core::ffi::c_void, if allow_activate { 5 } else { 4 });
            SetWindowPos(
                raw.0 as *mut core::ffi::c_void,
                -1isize as *mut core::ffi::c_void,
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
pub(crate) fn rebind_webview2_visual(app: &AppHandle) {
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

pub(crate) fn apply_pip_click_through_on_ui_thread(app: &AppHandle, click_through: bool) {
    let handle = app.clone();
    let allow_activate = !click_through && launcher_is_foreground(app);
    let _ = app.run_on_main_thread(move || {
        if !IS_OPEN.load(std::sync::atomic::Ordering::SeqCst) {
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

/// While PiP is locked (click-through), shows a dedicated native Win32 floating
/// "Unlock" pill over the top center whenever the unpressed cursor approaches
/// the top edge of the PiP window. Uses adaptive cadence and cursor-change
/// short-circuiting so an idle cursor costs near-zero CPU.
#[cfg(windows)]
pub(crate) fn watch_unlock_pill_hover(app: AppHandle, lock_gen: u64) {
    tauri::async_runtime::spawn(async move {
        let mut pill_shown = false;
        let mut last_cursor: Option<(i32, i32)> = None;
        let mut idle_ticks: u32 = 0;
        loop {
            let delay_ms = if pill_shown {
                60
            } else if idle_ticks > 6 {
                180
            } else {
                80
            };
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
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
            let cursor = unsafe {
                let mut pt = WinPoint { x: 0, y: 0 };
                if GetCursorPos(&mut pt) == 0 {
                    continue;
                }
                (pt.x, pt.y)
            };
            if last_cursor == Some(cursor) && !pill_shown {
                idle_ticks = idle_ticks.saturating_add(1);
                continue;
            }
            last_cursor = Some(cursor);
            idle_ticks = 0;

            let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
            let rect = unsafe {
                let mut rc = WinRect {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetWindowRect(hwnd, &mut rc) == 0 {
                    continue;
                }
                (rc.left, rc.top, rc.right, rc.bottom)
            };
            let in_band = crate::pip_unlock_pill::cursor_in_top_band(cursor, rect, scale);
            let on_pill = pill_shown && crate::pip_unlock_pill::is_cursor_inside(cursor.0, cursor.1);
            let want_pill = in_band || on_pill;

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

#[cfg(windows)]
unsafe fn apply_pip_click_through_hwnd(hwnd: isize, click_through: bool, allow_activate: bool) {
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
        if old != 0 && GetWindowLongPtrW(hwnd, GWLP_WNDPROC) == pip_click_proc as *const () as isize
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
            if IsWindow(child) == 0 {
                continue;
            }
            let child_ex = GetWindowLongPtrW(child, GWL_EXSTYLE);
            SetWindowLongPtrW(child, GWL_EXSTYLE, child_ex & !WS_EX_TRANSPARENT);
        }
        // WebView2 can recreate child HWNDs while locked; sweep current children too.
        EnumChildWindows(hwnd, Some(unmark_pip_child), 0);
    }
    if style_changed {
        let show_cmd = if !click_through && allow_activate { 5 } else { 4 };
        ShowWindow(hwnd as *mut core::ffi::c_void, show_cmd);
        SetWindowPos(
            hwnd as *mut core::ffi::c_void,
            -1isize as *mut core::ffi::c_void,
            0,
            0,
            0,
            0,
            SWP_TOPMOST_REFRESH,
        );
        RedrawWindow(hwnd, std::ptr::null(), 0, RDW_REFRESH_ALL);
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

#[cfg(windows)]
unsafe extern "system" fn unmark_pip_child(hwnd: isize, _param: isize) -> i32 {
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if ex & WS_EX_TRANSPARENT != 0 {
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex & !WS_EX_TRANSPARENT);
    }
    1
}
