//! Native Windows frosted-glass backdrop driven by `Windows.UI.Composition`.
//!
//! Windows 11's built-in `DWMSBT_TRANSIENTWINDOW` system Acrylic forces a heavy
//! grey luminosity clamp (`~#2c2c2c`) that washes out OLED black and turns flat
//! grey when unfocused, while legacy `SetWindowCompositionAttribute` stutters
//! during window drag/resize. Attaching a `Compositor::CreateHostBackdropBrush`
//! wrapped in a single fast D2D1 Gaussian blur to the parent `HWND` behind the
//! WebView2 child (`isTopmost = false`) keeps true `#000000` blacks and runs
//! entirely inside DWM with zero per-frame CSS `backdrop-filter` cost.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowBackdropMode {
    None,
    Acrylic,
}

pub(crate) fn parse_mode(mode: &str) -> WindowBackdropMode {
    let trimmed = mode.trim();
    if trimmed.eq_ignore_ascii_case("acrylic") || trimmed.eq_ignore_ascii_case("hyperglass") {
        WindowBackdropMode::Acrylic
    } else {
        WindowBackdropMode::None
    }
}

#[cfg(windows)]
mod imp {
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    use windows_core::{implement, Error, Interface, Result, GUID, HSTRING, PCWSTR};
    use windows_numerics::Vector2;
    use windows::Foundation::{IPropertyValue, PropertyValue};
    use windows::Graphics::Effects::{
        IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectSource_Impl, IGraphicsEffect_Impl,
    };
    use windows::System::{DispatcherQueue, DispatcherQueueController};
    use windows::UI::Composition::Desktop::DesktopWindowTarget;
    use windows::UI::Composition::{
        CompositionBrush, CompositionEffectSourceParameter, Compositor, SpriteVisual, Visual,
    };
    use windows::Win32::Foundation::{E_INVALIDARG, HWND};
    use windows::Win32::Graphics::Direct2D::{
        CLSID_D2D1GaussianBlur, D2D1_GAUSSIANBLUR_OPTIMIZATION_SPEED,
        D2D1_GAUSSIANBLUR_PROP_BORDER_MODE, D2D1_GAUSSIANBLUR_PROP_OPTIMIZATION,
        D2D1_GAUSSIANBLUR_PROP_STANDARD_DEVIATION,
    };
    use windows::Win32::Graphics::Dwm::{
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMSBT_NONE,
        DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_USE_HOSTBACKDROPBRUSH, DWMWA_USE_IMMERSIVE_DARK_MODE,
    };
    use windows::Win32::System::WinRT::Composition::ICompositorDesktopInterop;
    use windows::Win32::System::WinRT::Graphics::Direct2D::{
        IGraphicsEffectD2D1Interop, IGraphicsEffectD2D1Interop_Impl,
        GRAPHICS_EFFECT_PROPERTY_MAPPING, GRAPHICS_EFFECT_PROPERTY_MAPPING_DIRECT,
    };
    use windows::Win32::System::WinRT::{
        CreateDispatcherQueueController, DispatcherQueueOptions, DQTAT_COM_NONE,
        DQTYPE_THREAD_CURRENT,
    };
    use windows::Win32::UI::Controls::MARGINS;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    };

    const D2D1_BORDER_MODE_HARD: u32 = 1;
    const BLUR_STD_DEV: f32 = 18.0;

    static ACTIVE: AtomicBool = AtomicBool::new(false);

    struct BackdropState {
        hwnd: isize,
        compositor: Compositor,
        target: DesktopWindowTarget,
        visual: SpriteVisual,
    }

    thread_local! {
        static DISPATCHER: RefCell<Option<DispatcherQueueController>> = const { RefCell::new(None) };
        static STATE: RefCell<Option<BackdropState>> = const { RefCell::new(None) };
    }

    #[implement(IGraphicsEffect, IGraphicsEffectSource, IGraphicsEffectD2D1Interop)]
    struct GaussianBlurEffect {
        name: Mutex<HSTRING>,
        std_dev: f32,
        source: IGraphicsEffectSource,
    }

    impl IGraphicsEffectSource_Impl for GaussianBlurEffect_Impl {}

    impl IGraphicsEffect_Impl for GaussianBlurEffect_Impl {
        fn Name(&self) -> Result<HSTRING> {
            Ok(self
                .name
                .lock()
                .map(|guard| guard.clone())
                .unwrap_or_default())
        }

        fn SetName(&self, name: &HSTRING) -> Result<()> {
            if let Ok(mut guard) = self.name.lock() {
                *guard = name.clone();
            }
            Ok(())
        }
    }

    impl IGraphicsEffectD2D1Interop_Impl for GaussianBlurEffect_Impl {
        fn GetEffectId(&self) -> Result<GUID> {
            Ok(CLSID_D2D1GaussianBlur)
        }

        fn GetNamedPropertyMapping(
            &self,
            name: &PCWSTR,
            index: *mut u32,
            mapping: *mut GRAPHICS_EFFECT_PROPERTY_MAPPING,
        ) -> Result<()> {
            let prop = unsafe { name.to_string() }.map_err(|_| Error::from(E_INVALIDARG))?;
            if prop.eq_ignore_ascii_case("BlurAmount") {
                unsafe {
                    *index = D2D1_GAUSSIANBLUR_PROP_STANDARD_DEVIATION.0 as u32;
                    *mapping = GRAPHICS_EFFECT_PROPERTY_MAPPING_DIRECT;
                }
                Ok(())
            } else {
                Err(Error::from(E_INVALIDARG))
            }
        }

        fn GetPropertyCount(&self) -> Result<u32> {
            Ok(3)
        }

        fn GetProperty(&self, index: u32) -> Result<IPropertyValue> {
            let value = match index as i32 {
                x if x == D2D1_GAUSSIANBLUR_PROP_STANDARD_DEVIATION.0 => {
                    PropertyValue::CreateSingle(self.std_dev)?
                }
                x if x == D2D1_GAUSSIANBLUR_PROP_OPTIMIZATION.0 => {
                    PropertyValue::CreateUInt32(D2D1_GAUSSIANBLUR_OPTIMIZATION_SPEED.0 as u32)?
                }
                x if x == D2D1_GAUSSIANBLUR_PROP_BORDER_MODE.0 => {
                    PropertyValue::CreateUInt32(D2D1_BORDER_MODE_HARD)?
                }
                _ => return Err(Error::from(E_INVALIDARG)),
            };
            value.cast()
        }

        fn GetSource(&self, index: u32) -> Result<IGraphicsEffectSource> {
            if index == 0 {
                Ok(self.source.clone())
            } else {
                Err(Error::from(E_INVALIDARG))
            }
        }

        fn GetSourceCount(&self) -> Result<u32> {
            Ok(1)
        }
    }

    fn ensure_dispatcher_queue() -> Result<()> {
        if DispatcherQueue::GetForCurrentThread().is_ok() {
            return Ok(());
        }
        DISPATCHER.with(|slot| {
            let mut slot = slot.borrow_mut();
            if slot.is_some() {
                return Ok(());
            }
            let options = DispatcherQueueOptions {
                dwSize: std::mem::size_of::<DispatcherQueueOptions>() as u32,
                threadType: DQTYPE_THREAD_CURRENT,
                apartmentType: DQTAT_COM_NONE,
            };
            let controller = unsafe { CreateDispatcherQueueController(options)? };
            *slot = Some(controller);
            Ok(())
        })
    }

    fn build_blur_brush(compositor: &Compositor) -> Result<CompositionBrush> {
        let host = compositor.CreateHostBackdropBrush()?;
        let source_name = HSTRING::from("source");
        let source_param: IGraphicsEffectSource =
            CompositionEffectSourceParameter::Create(&source_name)?.cast()?;
        let effect: IGraphicsEffect = GaussianBlurEffect {
            name: Mutex::new(HSTRING::from("HyperGlassBlur")),
            std_dev: BLUR_STD_DEV,
            source: source_param,
        }
        .into();
        let factory = compositor.CreateEffectFactory(&effect)?;
        let brush = factory.CreateBrush()?;
        brush.SetSourceParameter(&source_name, &host)?;
        brush.cast()
    }

    fn configure_dwm(hwnd: HWND, enabled: bool) {
        let margins = if enabled {
            MARGINS {
                cxLeftWidth: -1,
                cxRightWidth: -1,
                cyTopHeight: -1,
                cyBottomHeight: -1,
            }
        } else {
            MARGINS::default()
        };
        unsafe {
            // Clear Windows 11's system backdrop so its grey luminosity ramp never
            // fights our custom Composition HostBackdropBrush.
            let none = DWMSBT_NONE;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                &none as *const _ as *const _,
                std::mem::size_of_val(&none) as u32,
            );
            if enabled {
                let dark: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    &dark as *const _ as *const _,
                    std::mem::size_of_val(&dark) as u32,
                );
            }
            let use_host: i32 = i32::from(enabled);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_HOSTBACKDROPBRUSH,
                &use_host as *const _ as *const _,
                std::mem::size_of_val(&use_host) as u32,
            );
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    /// Must be called on the thread that owns `hwnd` (the Tauri main UI thread).
    pub(super) fn enable_hwnd(hwnd: HWND) -> Result<()> {
        ensure_dispatcher_queue()?;
        configure_dwm(hwnd, true);
        let key = hwnd.0 as isize;
        let result = STATE.with(|slot| -> Result<()> {
            let mut slot = slot.borrow_mut();
            let needs_new = slot.as_ref().is_none_or(|state| state.hwnd != key);
            if needs_new {
                if let Some(old) = slot.take() {
                    let _ = old.target.SetRoot(None::<&Visual>);
                    let _ = old.target.Close();
                }
                let compositor = Compositor::new()?;
                let interop: ICompositorDesktopInterop = compositor.cast()?;
                // `istopmost = false` layers the blur behind WebView2's child HWND.
                let target = unsafe { interop.CreateDesktopWindowTarget(hwnd, false)? };
                let visual = compositor.CreateSpriteVisual()?;
                visual.SetRelativeSizeAdjustment(Vector2 { X: 1.0, Y: 1.0 })?;
                *slot = Some(BackdropState {
                    hwnd: key,
                    compositor,
                    target,
                    visual,
                });
            }
            if let Some(state) = slot.as_ref() {
                let brush = build_blur_brush(&state.compositor)?;
                state.visual.SetBrush(&brush)?;
                state.target.SetRoot(&state.visual)?;
            }
            Ok(())
        });
        if result.is_err() {
            configure_dwm(hwnd, false);
            ACTIVE.store(false, Ordering::SeqCst);
        } else {
            ACTIVE.store(true, Ordering::SeqCst);
        }
        result
    }

    /// Must be called on the thread that owns `hwnd`. Releases the host backdrop
    /// brush so opaque themes pay zero DWM sampling overhead.
    pub(super) fn disable_hwnd(hwnd: HWND, force: bool) {
        let was_active = ACTIVE.swap(false, Ordering::SeqCst);
        if !was_active && !force {
            return;
        }
        let key = hwnd.0 as isize;
        STATE.with(|slot| {
            if let Some(state) = slot.borrow().as_ref() {
                if state.hwnd == key {
                    let _ = state.visual.SetBrush(None::<&CompositionBrush>);
                    let _ = state.target.SetRoot(None::<&Visual>);
                }
            }
        });
        configure_dwm(hwnd, false);
    }

    pub(super) fn enable(window: &tauri::Window) -> bool {
        let Ok(raw) = window.hwnd() else {
            return false;
        };
        match enable_hwnd(HWND(raw.0)) {
            Ok(()) => true,
            Err(error) => {
                crate::perf::write_line_global(&format!(
                    "backdrop: host backdrop blur unavailable: {error}"
                ));
                false
            }
        }
    }

    pub(super) fn disable(window: &tauri::Window) -> bool {
        let was_active = ACTIVE.load(Ordering::SeqCst);
        if !was_active {
            return false;
        }
        let _ = window.set_effects(None);
        if let Ok(raw) = window.hwnd() {
            disable_hwnd(HWND(raw.0), true);
        } else {
            ACTIVE.store(false, Ordering::SeqCst);
        }
        true
    }

    pub(super) fn is_active() -> bool {
        ACTIVE.load(Ordering::Relaxed)
    }

    #[cfg(test)]
    mod tests {
        use super::{disable_hwnd, enable_hwnd, STATE};
        use windows::core::w;
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WINDOW_EX_STYLE, WS_OVERLAPPEDWINDOW,
        };

        #[test]
        fn builds_and_toggles_host_backdrop_blur_on_win32_hwnd() {
            use windows::Win32::System::Com::{
                CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED,
            };
            let com_ok = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
            let hwnd = unsafe {
                CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    w!("STATIC"),
                    w!("efxlve-backdrop-test"),
                    WS_OVERLAPPEDWINDOW,
                    0,
                    0,
                    320,
                    200,
                    None,
                    None,
                    None,
                    None,
                )
            }
            .expect("create dummy hwnd");
            assert_ne!(hwnd, HWND::default());

            enable_hwnd(hwnd).expect("initial host backdrop enable");
            disable_hwnd(hwnd, true);
            enable_hwnd(hwnd).expect("re-enable host backdrop without ALREADY_COMPOSED");
            disable_hwnd(hwnd, true);

            STATE.with(|slot| {
                if let Some(state) = slot.borrow_mut().take() {
                    let _ = state.target.Close();
                }
            });
            unsafe {
                let _ = DestroyWindow(hwnd);
                if com_ok {
                    CoUninitialize();
                }
            }
        }
    }
}

#[cfg(windows)]
pub(crate) fn enable(window: &tauri::Window) -> bool {
    imp::enable(window)
}

#[cfg(windows)]
pub(crate) fn disable(window: &tauri::Window) -> bool {
    imp::disable(window)
}

#[cfg(windows)]
pub(crate) fn reapply(window: &tauri::Window) {
    if !imp::is_active() {
        return;
    }
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        if imp::is_active() {
            let _ = imp::enable(&win);
        }
    });
}

#[cfg(not(windows))]
pub(crate) fn reapply(_window: &tauri::Window) {}

#[cfg(test)]
mod tests {
    use super::{parse_mode, WindowBackdropMode};

    #[test]
    fn parses_window_backdrop_modes() {
        assert_eq!(parse_mode("acrylic"), WindowBackdropMode::Acrylic);
        assert_eq!(parse_mode(" Acrylic "), WindowBackdropMode::Acrylic);
        assert_eq!(parse_mode("hyperglass"), WindowBackdropMode::Acrylic);
        assert_eq!(parse_mode("none"), WindowBackdropMode::None);
        assert_eq!(parse_mode(""), WindowBackdropMode::None);
    }
}
