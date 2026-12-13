//! Native always-on-top floating "Unlock" capsule shown over a locked
//! (click-through) media PiP window when the cursor approaches its top edge.
//!
//! Hosting the Unlock button in its own tiny Win32 GDI window avoids mutating
//! the live PiP WebView2 host's `GWL_EXSTYLE` on hover (which triggers DWM
//! DirectComposition surface collapse on Windows 10/11). Clicking the pill
//! absorbs the mouse event without activating or stealing focus from a game
//! and unlocks the PiP window cleanly in one shot.

#![allow(clashing_extern_declarations)]

use std::sync::Mutex;
use tauri::AppHandle;

static LABEL: Mutex<String> = Mutex::new(String::new());

/// Updates the pill text to match the active launcher locale (e.g. "Kilidi Aç").
pub(crate) fn set_label(text: &str) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(mut slot) = LABEL.lock() {
        *slot = trimmed.chars().take(28).collect();
    }
    #[cfg(windows)]
    imp::invalidate();
}

fn current_label() -> String {
    LABEL
        .lock()
        .ok()
        .map(|s| s.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Unlock".to_string())
}

/// Estimates display columns for a localized label so full-width CJK and
/// non-ASCII scripts get enough horizontal room inside the Unlock pill.
fn label_width_units(text: &str) -> f64 {
    text.chars()
        .map(|ch| {
            let cp = ch as u32;
            let wide = matches!(
                cp,
                0x1100..=0x115F
                    | 0x2E80..=0x9FFF
                    | 0xAC00..=0xD7A3
                    | 0xF900..=0xFAFF
                    | 0xFE10..=0xFE6F
                    | 0xFF00..=0xFF60
                    | 0x20000..=0x2FFFD
            );
            if wide {
                1.75
            } else if ch.is_ascii() {
                1.0
            } else {
                1.15
            }
        })
        .sum()
}

/// Computes the physical screen rect `(x, y, width, height)` for the centered
/// top Unlock pill over a PiP window rect `(left, top, right, bottom)`.
pub(crate) fn pill_rect_for_pip(
    rect: (i32, i32, i32, i32),
    scale: f64,
) -> Option<(i32, i32, i32, i32)> {
    let (left, top, right, bottom) = rect;
    let width = right - left;
    let height = bottom - top;
    if width <= 0 || height <= 0 {
        return None;
    }
    let scale = scale.max(0.5);
    let units = label_width_units(&current_label());
    let logical_w = (50.0 + units * 7.2).clamp(94.0, 240.0);
    let pill_w = ((logical_w * scale).round() as i32).min(width.max(48));
    let pill_h = ((26.0 * scale).round() as i32).min(height.max(20));
    let x = left + (width - pill_w) / 2;
    let y = top + ((8.0 * scale).round() as i32).min((height - pill_h).max(0));
    Some((x, y, pill_w, pill_h))
}

/// True when the physical cursor is within the PiP window's top hover band.
pub(crate) fn cursor_in_top_band(
    cursor: (i32, i32),
    rect: (i32, i32, i32, i32),
    scale: f64,
) -> bool {
    let (cx, cy) = cursor;
    let (left, top, right, bottom) = rect;
    let width = right - left;
    let height = bottom - top;
    if width <= 0 || height <= 0 {
        return false;
    }
    if cx < left || cx > right || cy < top || cy > bottom {
        return false;
    }
    let band_h = ((56.0 * scale.max(0.5)).round() as i32).min(height);
    cy <= top + band_h
}

#[cfg(windows)]
pub(crate) fn show_at(app: &AppHandle, x: i32, y: i32, width: i32, height: i32, scale: f64) {
    imp::show_at(app, x, y, width, height, scale);
}

#[cfg(not(windows))]
pub(crate) fn show_at(_app: &AppHandle, _x: i32, _y: i32, _width: i32, _height: i32, _scale: f64) {}

#[cfg(windows)]
pub(crate) fn hide() {
    imp::hide();
}

#[cfg(not(windows))]
pub(crate) fn hide() {}

#[cfg(windows)]
pub(crate) fn is_cursor_inside(cx: i32, cy: i32) -> bool {
    imp::is_cursor_inside(cx, cy)
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub(crate) fn is_cursor_inside(_cx: i32, _cy: i32) -> bool {
    false
}

#[cfg(windows)]
pub(crate) fn is_visible() -> bool {
    imp::is_visible()
}

#[cfg(not(windows))]
pub(crate) fn is_visible() -> bool {
    false
}

/// Tears down the native Unlock pill window cleanly on application exit.
#[cfg(windows)]
pub(crate) fn shutdown() {
    imp::shutdown();
}

#[cfg(not(windows))]
pub(crate) fn shutdown() {}

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::Mutex;
    use tauri::AppHandle;

    #[derive(Clone, Copy, Default, PartialEq)]
    struct PillBounds {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        scale_centis: i32,
    }

    static STARTED: AtomicBool = AtomicBool::new(false);
    static VISIBLE: AtomicBool = AtomicBool::new(false);
    static HOVERED: AtomicBool = AtomicBool::new(false);
    static HWND: AtomicIsize = AtomicIsize::new(0);
    static BOUNDS: Mutex<PillBounds> = Mutex::new(PillBounds {
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        scale_centis: 100,
    });
    static APP_HANDLE: Mutex<Option<AppHandle>> = Mutex::new(None);

    const WM_APP: u32 = 0x8000;
    const WM_APP_SHOW: u32 = WM_APP + 1;
    const WM_APP_HIDE: u32 = WM_APP + 2;
    const WM_CLOSE: u32 = 0x0010;
    const WM_DESTROY: u32 = 0x0002;
    const WM_PAINT: u32 = 0x000F;
    const WM_ERASEBKGND: u32 = 0x0014;
    const WM_SETCURSOR: u32 = 0x0020;
    const WM_MOUSEACTIVATE: u32 = 0x0021;
    const WM_MOUSEMOVE: u32 = 0x0200;
    const WM_LBUTTONDOWN: u32 = 0x0201;
    const WM_MOUSELEAVE: u32 = 0x02A3;

    const MA_NOACTIVATE: isize = 3;
    const WS_POPUP: u32 = 0x8000_0000;
    const WS_EX_TOPMOST: u32 = 0x0000_0008;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const LWA_ALPHA: u32 = 0x0000_0002;
    const SW_HIDE: i32 = 0;
    const SW_SHOWNOACTIVATE: i32 = 4;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const TME_LEAVE: u32 = 0x0000_0002;
    const TRANSPARENT_BK: i32 = 1;
    const PS_SOLID: i32 = 0;
    const NULL_BRUSH: i32 = 5;
    const CLEARTYPE_QUALITY: u32 = 5;
    const DT_LEFT: u32 = 0x0000;
    const DT_VCENTER: u32 = 0x0004;
    const DT_SINGLELINE: u32 = 0x0020;
    const IDC_HAND: usize = 32649;

    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Msg {
        hwnd: isize,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt_x: i32,
        pt_y: i32,
        lprivate: u32,
    }

    #[repr(C)]
    struct WndClassW {
        style: u32,
        lpfn_wnd_proc: Option<unsafe extern "system" fn(isize, u32, usize, isize) -> isize>,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: isize,
        h_icon: isize,
        h_cursor: isize,
        hbr_background: isize,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
    }

    #[repr(C)]
    struct TrackMouseEventStruct {
        cb_size: u32,
        dw_flags: u32,
        hwnd_track: isize,
        dw_hover_time: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(class: *const WndClassW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class_name: *const u16,
            window_name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: isize,
            menu: isize,
            instance: isize,
            param: *mut c_void,
        ) -> isize;
        fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
        fn PostQuitMessage(code: i32);
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        fn SetWindowPos(
            hwnd: isize,
            insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn SetLayeredWindowAttributes(hwnd: isize, key: u32, alpha: u8, flags: u32) -> i32;
        fn SetWindowRgn(hwnd: isize, rgn: isize, redraw: i32) -> i32;
        fn BeginPaint(hwnd: isize, paint: *mut u8) -> isize;
        fn EndPaint(hwnd: isize, paint: *const u8) -> i32;
        fn GetClientRect(hwnd: isize, rect: *mut Rect) -> i32;
        fn InvalidateRect(hwnd: isize, rect: *const Rect, erase: i32) -> i32;
        fn DrawTextW(hdc: isize, text: *const u16, count: i32, rect: *mut Rect, format: u32)
            -> i32;
        fn LoadCursorW(instance: isize, name: usize) -> isize;
        fn SetCursor(cursor: isize) -> isize;
        fn TrackMouseEvent(tme: *mut TrackMouseEventStruct) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn CreateRoundRectRgn(
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            ellipse_w: i32,
            ellipse_h: i32,
        ) -> isize;
        fn CreateSolidBrush(color: u32) -> isize;
        fn CreatePen(style: i32, width: i32, color: u32) -> isize;
        fn GetStockObject(index: i32) -> isize;
        fn SelectObject(hdc: isize, obj: isize) -> isize;
        fn DeleteObject(obj: isize) -> i32;
        fn RoundRect(
            hdc: isize,
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            width: i32,
            height: i32,
        ) -> i32;
        fn Arc(
            hdc: isize,
            left: i32,
            top: i32,
            right: i32,
            bottom: i32,
            xr1: i32,
            yr1: i32,
            xr2: i32,
            yr2: i32,
        ) -> i32;
        fn SetBkMode(hdc: isize, mode: i32) -> i32;
        fn SetTextColor(hdc: isize, color: u32) -> u32;
        fn CreateFontW(
            height: i32,
            width: i32,
            escapement: i32,
            orientation: i32,
            weight: i32,
            italic: u32,
            underline: u32,
            strike_out: u32,
            charset: u32,
            out_precision: u32,
            clip_precision: u32,
            quality: u32,
            pitch_and_family: u32,
            face: *const u16,
        ) -> isize;
    }

    pub fn show_at(app: &AppHandle, x: i32, y: i32, w: i32, h: i32, scale: f64) {
        if let Ok(mut slot) = APP_HANDLE.lock() {
            *slot = Some(app.clone());
        }
        let next = PillBounds {
            x,
            y,
            w,
            h,
            scale_centis: (scale.clamp(0.5, 4.0) * 100.0).round() as i32,
        };
        let mut changed = false;
        if let Ok(mut slot) = BOUNDS.lock() {
            if *slot != next {
                *slot = next;
                changed = true;
            }
        }
        ensure_window();
        if VISIBLE.load(Ordering::Relaxed) && !changed {
            return;
        }
        let hwnd = HWND.load(Ordering::Relaxed);
        if hwnd != 0 {
            unsafe {
                PostMessageW(hwnd, WM_APP_SHOW, 0, 0);
            }
        }
    }

    pub fn hide() {
        if !VISIBLE.load(Ordering::Relaxed) {
            return;
        }
        VISIBLE.store(false, Ordering::Relaxed);
        HOVERED.store(false, Ordering::Relaxed);
        let hwnd = HWND.load(Ordering::Relaxed);
        if hwnd != 0 {
            unsafe {
                PostMessageW(hwnd, WM_APP_HIDE, 0, 0);
            }
        }
    }

    pub fn is_visible() -> bool {
        VISIBLE.load(Ordering::Relaxed)
    }

    pub fn invalidate() {
        let hwnd = HWND.load(Ordering::Relaxed);
        if hwnd != 0 && VISIBLE.load(Ordering::Relaxed) {
            unsafe {
                InvalidateRect(hwnd, std::ptr::null(), 0);
            }
        }
    }

    pub fn shutdown() {
        VISIBLE.store(false, Ordering::Relaxed);
        HOVERED.store(false, Ordering::Relaxed);
        let hwnd = HWND.swap(0, Ordering::SeqCst);
        if hwnd != 0 {
            unsafe {
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
        }
    }

    pub fn is_cursor_inside(cx: i32, cy: i32) -> bool {
        if !VISIBLE.load(Ordering::Relaxed) {
            return false;
        }
        if HOVERED.load(Ordering::Relaxed) {
            return true;
        }
        let Ok(b) = BOUNDS.lock() else {
            return false;
        };
        if b.w <= 0 || b.h <= 0 {
            return false;
        }
        let pad = 6;
        cx >= b.x - pad && cx <= b.x + b.w + pad && cy >= b.y - pad && cy <= b.y + b.h + pad
    }

    fn ensure_window() {
        if STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(|| unsafe {
            let class_name: Vec<u16> = "EfxlvePipUnlockPill\0".encode_utf16().collect();
            let instance = GetModuleHandleW(std::ptr::null());
            let class = WndClassW {
                style: 0,
                lpfn_wnd_proc: Some(wnd_proc),
                cb_cls_extra: 0,
                cb_wnd_extra: 0,
                h_instance: instance,
                h_icon: 0,
                h_cursor: LoadCursorW(0, IDC_HAND),
                hbr_background: 0,
                lpsz_menu_name: std::ptr::null(),
                lpsz_class_name: class_name.as_ptr(),
            };
            RegisterClassW(&class);
            let hwnd = CreateWindowExW(
                WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED,
                class_name.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                94,
                26,
                0,
                0,
                instance,
                std::ptr::null_mut(),
            );
            if hwnd == 0 {
                STARTED.store(false, Ordering::SeqCst);
                return;
            }
            SetLayeredWindowAttributes(hwnd, 0, 238, LWA_ALPHA);
            HWND.store(hwnd, Ordering::SeqCst);

            let mut msg = Msg::default();
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        for _ in 0..40 {
            if HWND.load(Ordering::SeqCst) != 0 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    use std::cell::RefCell;

    struct PillGdiCache {
        scale_centis: i32,
        hovered: bool,
        bg_brush: isize,
        border_pen: isize,
        icon_pen: isize,
        font: isize,
    }

    impl PillGdiCache {
        unsafe fn new(scale_centis: i32, hovered: bool) -> Self {
            let scale = (scale_centis as f64 / 100.0).max(0.5);
            // COLORREF is 0x00BBGGRR.
            let bg_color = if hovered { 0x00172532 } else { 0x001A1210 };
            let border_color = if hovered { 0x0065D2FF } else { 0x004BB6E6 };
            let fg_color = if hovered { 0x00FFFFFF } else { 0x0051C4F5 };

            let bg_brush = CreateSolidBrush(bg_color);
            let border_pen = CreatePen(PS_SOLID, (1.0 * scale).round().max(1.0) as i32, border_color);
            let icon_pen = CreatePen(PS_SOLID, (1.4 * scale).round().max(1.0) as i32, fg_color);
            let face: Vec<u16> = "Segoe UI\0".encode_utf16().collect();
            let font_h = -((12.0 * scale).round().max(10.0) as i32);
            let font = CreateFontW(
                font_h,
                0,
                0,
                0,
                600,
                0,
                0,
                0,
                1,
                0,
                0,
                CLEARTYPE_QUALITY,
                0,
                face.as_ptr(),
            );
            Self {
                scale_centis,
                hovered,
                bg_brush,
                border_pen,
                icon_pen,
                font,
            }
        }

        unsafe fn destroy(self) {
            if self.font != 0 {
                DeleteObject(self.font);
            }
            if self.icon_pen != 0 {
                DeleteObject(self.icon_pen);
            }
            if self.border_pen != 0 {
                DeleteObject(self.border_pen);
            }
            if self.bg_brush != 0 {
                DeleteObject(self.bg_brush);
            }
        }
    }

    thread_local! {
        static GDI_CACHE: RefCell<Option<PillGdiCache>> = const { RefCell::new(None) };
    }

    unsafe fn clear_gdi_cache() {
        GDI_CACHE.with(|cell| {
            if let Some(old) = cell.borrow_mut().take() {
                old.destroy();
            }
        });
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: isize,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        match msg {
            WM_APP_SHOW => {
                let b = BOUNDS.lock().map(|slot| *slot).unwrap_or_default();
                if b.w > 0 && b.h > 0 {
                    let rgn = CreateRoundRectRgn(0, 0, b.w + 1, b.h + 1, b.h, b.h);
                    if rgn != 0 {
                        // SetWindowRgn takes ownership of `rgn` when it succeeds.
                        if SetWindowRgn(hwnd, rgn, 1) == 0 {
                            DeleteObject(rgn);
                        }
                    }
                    SetWindowPos(
                        hwnd,
                        -1isize, // HWND_TOPMOST
                        b.x,
                        b.y,
                        b.w,
                        b.h,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                    ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                    VISIBLE.store(true, Ordering::Relaxed);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
                0
            }
            WM_APP_HIDE => {
                VISIBLE.store(false, Ordering::Relaxed);
                HOVERED.store(false, Ordering::Relaxed);
                ShowWindow(hwnd, SW_HIDE);
                0
            }
            WM_MOUSEACTIVATE => MA_NOACTIVATE,
            WM_SETCURSOR => {
                let hand = LoadCursorW(0, IDC_HAND);
                if hand != 0 {
                    SetCursor(hand);
                    return 1;
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            WM_MOUSEMOVE => {
                if !HOVERED.swap(true, Ordering::Relaxed) {
                    let mut tme = TrackMouseEventStruct {
                        cb_size: std::mem::size_of::<TrackMouseEventStruct>() as u32,
                        dw_flags: TME_LEAVE,
                        hwnd_track: hwnd,
                        dw_hover_time: 0,
                    };
                    TrackMouseEvent(&mut tme);
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
                0
            }
            WM_MOUSELEAVE => {
                if HOVERED.swap(false, Ordering::Relaxed) {
                    InvalidateRect(hwnd, std::ptr::null(), 0);
                }
                0
            }
            WM_LBUTTONDOWN => {
                VISIBLE.store(false, Ordering::Relaxed);
                HOVERED.store(false, Ordering::Relaxed);
                ShowWindow(hwnd, SW_HIDE);
                if let Ok(slot) = APP_HANDLE.lock() {
                    if let Some(app) = slot.clone() {
                        tauri::async_runtime::spawn(async move {
                            crate::youtube_pip::set_click_through(&app, false);
                        });
                    }
                }
                0
            }
            WM_ERASEBKGND => 1,
            WM_PAINT => {
                let mut paint = [0u8; 128];
                let hdc = BeginPaint(hwnd, paint.as_mut_ptr());
                let mut rect = Rect::default();
                GetClientRect(hwnd, &mut rect);
                paint_pill(hdc, &rect);
                EndPaint(hwnd, paint.as_ptr());
                0
            }
            WM_DESTROY => {
                clear_gdi_cache();
                HWND.store(0, Ordering::SeqCst);
                STARTED.store(false, Ordering::SeqCst);
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe fn paint_pill(hdc: isize, rect: &Rect) {
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w <= 0 || h <= 0 {
            return;
        }
        let scale_centis = BOUNDS
            .lock()
            .map(|b| b.scale_centis.max(50))
            .unwrap_or(100);
        let scale = (scale_centis as f64 / 100.0).max(0.5);
        let hovered = HOVERED.load(Ordering::Relaxed);
        let fg_color = if hovered { 0x00FFFFFF } else { 0x0051C4F5 };

        let (bg_brush, border_pen, icon_pen, font) = GDI_CACHE.with(|cell| {
            let mut slot = cell.borrow_mut();
            let stale = slot
                .as_ref()
                .map(|c| c.scale_centis != scale_centis || c.hovered != hovered)
                .unwrap_or(true);
            if stale {
                if let Some(old) = slot.take() {
                    old.destroy();
                }
                *slot = Some(PillGdiCache::new(scale_centis, hovered));
            }
            let c = slot.as_ref().unwrap();
            (c.bg_brush, c.border_pen, c.icon_pen, c.font)
        });

        let prev_brush = SelectObject(hdc, bg_brush);
        let prev_pen = SelectObject(hdc, border_pen);
        RoundRect(hdc, 0, 0, w, h, h, h);

        // Unlocked padlock glyph on the left of the pill.
        let null_brush = GetStockObject(NULL_BRUSH);
        SelectObject(hdc, icon_pen);
        SelectObject(hdc, null_brush);

        let ix = (14.0 * scale).round() as i32;
        let cy = h / 2;
        let body_w = (9.0 * scale).round().max(6.0) as i32;
        let body_h = (7.0 * scale).round().max(5.0) as i32;
        let body_top = cy - (1.0 * scale).round() as i32;
        let corner = (2.0 * scale).round().max(1.0) as i32;
        RoundRect(
            hdc,
            ix,
            body_top,
            ix + body_w,
            body_top + body_h,
            corner,
            corner,
        );
        // Open shackle arc above the lock body.
        let shackle_l = ix + (2.0 * scale).round() as i32;
        let shackle_r = ix + body_w - (1.0 * scale).round() as i32;
        let shackle_t = body_top - (5.0 * scale).round().max(4.0) as i32;
        let shackle_b = body_top + (3.0 * scale).round() as i32;
        Arc(
            hdc,
            shackle_l,
            shackle_t,
            shackle_r,
            shackle_b,
            shackle_r,
            shackle_t + (2.0 * scale).round() as i32,
            shackle_l,
            body_top,
        );

        // Crisp localized unlock label.
        let prev_font = if font != 0 { SelectObject(hdc, font) } else { 0 };
        SetBkMode(hdc, TRANSPARENT_BK);
        SetTextColor(hdc, fg_color);
        let label_text = super::current_label();
        let label: Vec<u16> = label_text.encode_utf16().collect();
        let mut text_rect = Rect {
            left: ix + body_w + (6.0 * scale).round() as i32,
            top: 0,
            right: w - (8.0 * scale).round() as i32,
            bottom: h,
        };
        DrawTextW(
            hdc,
            label.as_ptr(),
            label.len() as i32,
            &mut text_rect,
            DT_LEFT | DT_VCENTER | DT_SINGLELINE,
        );

        if prev_font != 0 {
            SelectObject(hdc, prev_font);
        }
        SelectObject(hdc, prev_pen);
        SelectObject(hdc, prev_brush);
    }
}

#[cfg(test)]
mod tests {
    use super::{cursor_in_top_band, pill_rect_for_pip};

    #[test]
    fn pill_centers_over_pip_and_scales_with_dpi() {
        let rect = (1000, 20, 1480, 290); // 480x270
        let (x, y, w, h) = pill_rect_for_pip(rect, 1.0).unwrap();
        assert_eq!((x, y, w, h), (1193, 28, 94, 26));

        let (x2, y2, w2, h2) = pill_rect_for_pip(rect, 1.5).unwrap();
        assert_eq!((w2, h2), (141, 39));
        assert_eq!(x2, 1000 + (480 - 141) / 2);
        assert_eq!(y2, 32);

        assert!(pill_rect_for_pip((10, 10, 10, 10), 1.0).is_none());
        assert!(super::label_width_units("ロック解除") > super::label_width_units("Unlock"));
    }

    #[test]
    fn top_band_only_triggers_near_top_of_pip() {
        let rect = (1000, 20, 1480, 290);
        assert!(!cursor_in_top_band((900, 30), rect, 1.0));
        assert!(!cursor_in_top_band((1240, 160), rect, 1.0));
        assert!(cursor_in_top_band((1040, 32), rect, 1.0));
        assert!(cursor_in_top_band((1240, 70), rect, 1.0));
        assert!(!cursor_in_top_band((1240, 80), rect, 1.0));
    }
}
