//! Which store clients a launch found already running, and window control for
//! clients that `uplay://launch` opens in front of a game.
//!
//! Quitting a store client after the game exits must never close a client the
//! player opened themselves. The launch path notes whether the client was
//! running (and whether it had a visible window) before the hand-off, so the
//! exit watcher only closes a client the launch started and only minimizes a
//! window the launch opened. A store with no note keeps the older close
//! behaviour, while minimizing requires an explicit noted launch.

use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct LaunchState {
    was_running: bool,
    had_visible_window: bool,
}

static LAUNCH_STATE: Mutex<Option<HashMap<String, LaunchState>>> = Mutex::new(None);

/// The process images each store client runs under.
pub(crate) fn client_images(store: &str) -> &'static [&'static str] {
    match store {
        "ea" => &["EADesktop.exe"],
        "ubisoft" => &["upc.exe", "UbisoftConnect.exe"],
        "battlenet" => &["Battle.net.exe"],
        "riot" => &["RiotClientServices.exe", "RiotClient.exe"],
        "rockstar" => &["Launcher.exe", "LauncherPatcher.exe"],
        "epic" => &["EpicGamesLauncher.exe"],
        "gog" => &["GalaxyClient.exe"],
        "amazon" => &["Amazon Games.exe", "AmazonGames.exe"],
        _ => &[],
    }
}

fn client_pids(store: &str) -> Vec<u32> {
    let images = client_images(store);
    if images.is_empty() {
        return Vec::new();
    }
    use sysinfo::{ProcessesToUpdate, System};
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    system
        .processes()
        .iter()
        .filter_map(|(pid, process)| {
            let name = process.name().to_string_lossy();
            images
                .iter()
                .any(|image| name.eq_ignore_ascii_case(image))
                .then(|| pid.as_u32())
        })
        .collect()
}

/// Whether this store's client is running right now.
pub(crate) fn client_running(store: &str) -> bool {
    !client_pids(store).is_empty()
}

/// Which of `stores` have a running client right now, using a single process
/// snapshot instead of scanning the OS process table once per store.
pub(crate) fn running_clients(stores: &[&str]) -> Vec<String> {
    if stores.is_empty() {
        return Vec::new();
    }
    use sysinfo::{ProcessesToUpdate, System};
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    let names: Vec<String> = system
        .processes()
        .values()
        .map(|process| process.name().to_string_lossy().into_owned())
        .collect();
    stores
        .iter()
        .filter(|store| {
            let images = client_images(store);
            !images.is_empty()
                && names
                    .iter()
                    .any(|name| images.iter().any(|image| name.eq_ignore_ascii_case(image)))
        })
        .map(|store| (*store).to_string())
        .collect()
}

/// Remember whether this store's client was already running (and already had a
/// visible, non-minimized window) before the launch. The newest launch wins.
pub(crate) fn note_launch(store: &str) -> bool {
    let pids = client_pids(store);
    let was_running = !pids.is_empty();
    let had_visible_window = was_running && !visible_windows_for_pids(&pids).is_empty();
    if let Ok(mut guard) = LAUNCH_STATE.lock() {
        guard.get_or_insert_with(HashMap::new).insert(
            store.to_string(),
            LaunchState {
                was_running,
                had_visible_window,
            },
        );
    }
    was_running
}

/// `Some(true)` when the launch started the client, `Some(false)` when it was
/// already running, `None` when no launch was noted for this store.
pub(crate) fn started_by_launch(store: &str) -> Option<bool> {
    LAUNCH_STATE
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref()?.get(store).map(|state| !state.was_running))
}

fn should_minimize_state(state: Option<LaunchState>) -> bool {
    // Only minimize when our launch initiated the hand-off AND the client was
    // either closed or parked in the tray/minimized beforehand.
    matches!(
        state,
        Some(LaunchState {
            had_visible_window: false,
            ..
        })
    )
}

/// True when our launch opened (or surfaced from tray) this store client, so
/// its window can be minimized once the game process appears.
pub(crate) fn should_minimize_on_game_start(store: &str) -> bool {
    let state = LAUNCH_STATE
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref()?.get(store).copied());
    should_minimize_state(state)
}

/// Minimize visible, unowned top-level windows belonging to `store`'s client
/// without activating them (so the launching game keeps focus). Returns how
/// many windows were minimized.
pub(crate) fn minimize_client_windows(store: &str) -> usize {
    let pids = client_pids(store);
    if pids.is_empty() {
        return 0;
    }
    minimize_windows_for_pids(&pids)
}

/// Ignore tiny 0x0 / helper / message windows that CEF/Qt clients keep hidden
/// or off-screen.
#[cfg(any(windows, test))]
fn is_app_window_size(width: i32, height: i32) -> bool {
    width >= 100 && height >= 100
}

#[cfg(windows)]
fn visible_windows_for_pids(pids: &[u32]) -> Vec<isize> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, GWL_EXSTYLE, GW_OWNER, WS_EX_TOOLWINDOW,
    };

    if pids.is_empty() {
        return Vec::new();
    }

    struct Collect<'a> {
        pids: &'a [u32],
        found: Vec<isize>,
    }

    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut Collect<'_>);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if !state.pids.contains(&pid) {
            return BOOL(1);
        }
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        if let Ok(owner) = GetWindow(hwnd, GW_OWNER) {
            if !owner.0.is_null() {
                return BOOL(1);
            }
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE);
        if (ex_style & WS_EX_TOOLWINDOW.0 as i32) != 0 {
            return BOOL(1);
        }
        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_ok() {
            let width = rect.right - rect.left;
            let height = rect.bottom - rect.top;
            if is_app_window_size(width, height) {
                state.found.push(hwnd.0 as isize);
            }
        }
        BOOL(1)
    }

    let mut state = Collect {
        pids,
        found: Vec::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(callback), LPARAM(&mut state as *mut Collect<'_> as isize));
    }
    state.found
}

#[cfg(windows)]
fn minimize_windows_for_pids(pids: &[u32]) -> usize {
    use core::ffi::c_void;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindowAsync, SW_SHOWMINNOACTIVE};

    let handles = visible_windows_for_pids(pids);
    let mut count = 0usize;
    for raw in handles {
        let hwnd = HWND(raw as *mut c_void);
        // Async + NOACTIVATE avoids deadlocking on another process's UI thread
        // and never steals focus away from the launching game.
        let _ = unsafe { ShowWindowAsync(hwnd, SW_SHOWMINNOACTIVE) };
        count += 1;
    }
    count
}

#[cfg(not(windows))]
fn visible_windows_for_pids(_pids: &[u32]) -> Vec<isize> {
    Vec::new()
}

#[cfg(not(windows))]
fn minimize_windows_for_pids(_pids: &[u32]) -> usize {
    0
}

#[cfg(test)]
mod tests {
    use super::{
        client_images, is_app_window_size, should_minimize_state, started_by_launch, LaunchState,
    };

    #[test]
    fn every_closeable_store_names_its_images() {
        for store in ["ea", "ubisoft", "battlenet", "riot", "rockstar", "epic", "gog", "amazon"] {
            assert!(!client_images(store).is_empty(), "{store} has no image");
        }
        assert!(client_images("ubisoft").contains(&"upc.exe"));
        assert!(client_images("steam").is_empty());
    }

    #[test]
    fn a_store_without_a_noted_launch_is_unknown() {
        assert_eq!(started_by_launch("no-such-store"), None);
    }

    #[test]
    fn running_clients_ignores_unknown_and_empty_store_lists() {
        assert!(super::running_clients(&[]).is_empty());
        assert!(super::running_clients(&["steam", "no-such-store"]).is_empty());
    }

    #[test]
    fn minimize_runs_only_when_our_launch_opened_or_surfaced_the_client() {
        assert!(!should_minimize_state(None));
        assert!(should_minimize_state(Some(LaunchState {
            was_running: false,
            had_visible_window: false,
        })));
        assert!(should_minimize_state(Some(LaunchState {
            was_running: true,
            had_visible_window: false,
        })));
        assert!(!should_minimize_state(Some(LaunchState {
            was_running: true,
            had_visible_window: true,
        })));
    }

    #[test]
    fn tiny_helper_windows_are_not_treated_as_the_client_window() {
        assert!(!is_app_window_size(0, 0));
        assert!(!is_app_window_size(1, 1));
        assert!(!is_app_window_size(800, 40));
        assert!(is_app_window_size(1024, 700));
    }

    #[cfg(windows)]
    #[test]
    fn minimizes_a_real_visible_top_level_window_without_activating_it() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, DispatchMessageW, IsIconic, PeekMessageW, ShowWindow,
            TranslateMessage, MSG, PM_REMOVE, SW_SHOWNOACTIVATE, WINDOW_EX_STYLE,
            WS_OVERLAPPEDWINDOW,
        };

        let pid = [std::process::id()];
        let hwnd = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!("efxlve-ubi-minimize-test"),
                WS_OVERLAPPEDWINDOW,
                100,
                100,
                400,
                300,
                None,
                None,
                None,
                None,
            )
            .expect("test window")
        };
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        let pump = || unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        };
        pump();

        let before = super::visible_windows_for_pids(&pid);
        assert!(
            before.contains(&(hwnd.0 as isize)),
            "visible test window should be found before minimize"
        );
        let minimized = super::minimize_windows_for_pids(&pid);
        assert!(minimized >= 1);
        for _ in 0..10 {
            pump();
            if unsafe { IsIconic(hwnd).as_bool() } {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        assert!(
            unsafe { IsIconic(hwnd).as_bool() },
            "ShowWindowAsync(SW_SHOWMINNOACTIVE) must minimize the window"
        );
        let after = super::visible_windows_for_pids(&pid);
        assert!(
            !after.contains(&(hwnd.0 as isize)),
            "minimized window must no longer count as visible"
        );
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
    }
}
