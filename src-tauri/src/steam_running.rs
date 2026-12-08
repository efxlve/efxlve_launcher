//! Watches Steam's own per-app `Running` flag.
//!
//! Steam writes `HKCU\Software\Valve\Steam\Apps\<appid>\Running` while a game is
//! open, no matter who started it. Polling that flag lets the launcher show the
//! Running badge (and Recently played) for games started from the Steam client
//! or a desktop shortcut, and gives the screenshot hotkey and the overlay a
//! target without a launcher-owned session.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

/// The registry read is a few microseconds; three seconds keeps the badge
/// responsive without waking the app for long.
const POLL: Duration = Duration::from_secs(3);

#[cfg(windows)]
const APPS_SUBKEY: &str = r"Software\Valve\Steam\Apps";

static STARTED: AtomicBool = AtomicBool::new(false);

/// App ids whose `Running` value is `0x1`.
///
/// One direct registry walk instead of spawning `reg query` every poll: the
/// helper process was visible as a recurring CPU/process spike in the task
/// manager while the launcher sat in the background.
#[cfg(windows)]
fn running_app_ids() -> HashSet<String> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{ERROR_NO_MORE_ITEMS, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_QUERY_VALUE, KEY_READ, REG_VALUE_TYPE,
    };

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let mut out = HashSet::new();
    let apps = wide(APPS_SUBKEY);
    unsafe {
        let mut apps_key = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(apps.as_ptr()),
            None,
            KEY_READ,
            &mut apps_key,
        ) != ERROR_SUCCESS
        {
            return out;
        }

        let mut index = 0u32;
        loop {
            let mut name = [0u16; 64];
            let mut name_len = name.len() as u32;
            let status = RegEnumKeyExW(
                apps_key,
                index,
                Some(PWSTR(name.as_mut_ptr())),
                &mut name_len,
                None,
                None,
                None,
                None,
            );
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status != ERROR_SUCCESS {
                break;
            }
            index += 1;
            let app_id = String::from_utf16_lossy(&name[..name_len as usize]);
            if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }

            let subkey = wide(&app_id);
            let mut app_key = HKEY::default();
            if RegOpenKeyExW(
                apps_key,
                PCWSTR(subkey.as_ptr()),
                None,
                KEY_QUERY_VALUE,
                &mut app_key,
            ) != ERROR_SUCCESS
            {
                continue;
            }
            let value_name = wide("Running");
            let mut kind = REG_VALUE_TYPE::default();
            let mut value = 0u32;
            let mut size = std::mem::size_of::<u32>() as u32;
            let status = RegQueryValueExW(
                app_key,
                PCWSTR(value_name.as_ptr()),
                None,
                Some(&mut kind),
                Some(&mut value as *mut u32 as *mut u8),
                Some(&mut size),
            );
            let _ = RegCloseKey(app_key);
            if status == ERROR_SUCCESS && is_running_value(kind.0, value) {
                out.insert(app_id);
            }
        }
        let _ = RegCloseKey(apps_key);
    }
    out
}

#[cfg(not(windows))]
fn running_app_ids() -> HashSet<String> {
    HashSet::new()
}

/// `REG_DWORD` from the Windows registry API.
const REG_DWORD_KIND: u32 = 4;

/// Steam writes `Running` as a DWORD; only `1` means the app is open.
fn is_running_value(kind: u32, value: u32) -> bool {
    kind == REG_DWORD_KIND && value == 1
}

fn emit_status(app: &AppHandle, app_id: &str, running: bool) {
    let _ = app.emit(
        "game-status",
        serde_json::json!({
            "id": format!("steam::{app_id}"),
            "running": running,
        }),
    );
}

/// Title and install folder for one running app.
///
/// The registry flag is the only signal every Steam launch produces, whichever
/// client or shortcut started the game. A title the launcher handed to Steam is
/// covered too; its session watcher only hides the client and shuts it down.
/// A missing or unreadable manifest only leaves the hotkey without a target;
/// the Running badge still updates on its own.
fn installed_app(app_id: &str) -> Option<(String, PathBuf)> {
    let steam = crate::steam::steam_install_path()?;
    let game = crate::steam::installed_game(&steam, app_id)?;
    if game.install_dir.trim().is_empty() {
        return None;
    }
    Some((
        game.name,
        PathBuf::from(&game.library)
            .join("common")
            .join(&game.install_dir),
    ))
}

/// Apps Steam runs in the background or as a tool. They must never become a
/// screenshot target or take the panel's game identity away from a real title.
///
/// Wallpaper Engine, Lossless Scaling, Soundpad and SteamVR all set the same
/// `Running` flag a game does.
fn is_hotkey_utility(app_id: &str) -> bool {
    matches!(
        app_id,
        "431960" // Wallpaper Engine
            | "993090" // Lossless Scaling
            | "629520" // Soundpad
            | "250820" // SteamVR
    )
}

/// Makes a running app a target for the screenshot hotkey and the overlay.
///
/// The executable names matter: a game protected by a kernel anti-cheat may
/// refuse `OpenProcess`, so the PID match falls back to the image name.
fn observe_steam_game(app_id: &str) {
    if is_hotkey_utility(app_id) {
        return;
    }
    let Some((title, install)) = installed_app(app_id) else {
        return;
    };
    let exes = crate::legendary::transfers::discover_game_executables(&install, None);
    crate::legendary::screenshots::observe_running_game(
        &format!("steam::{app_id}"),
        &title,
        Some(install),
        exes,
    );
}

fn release_steam_game(app_id: &str) {
    crate::legendary::screenshots::release_observed_running_game(&format!("steam::{app_id}"));
}

/// Emits the badge events and moves the hotkey target with them.
fn announce_running_changes(app: &AppHandle, before: &HashSet<String>, after: &HashSet<String>) {
    for id in after.difference(before) {
        observe_steam_game(id);
        emit_status(app, id, true);
    }
    for id in before.difference(after) {
        release_steam_game(id);
        emit_status(app, id, false);
    }
}

#[cfg(windows)]
fn watch_registry_events(
    app: &AppHandle,
    baseline: HashSet<String>,
) -> Option<HashSet<String>> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS, WAIT_OBJECT_0};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
        KEY_READ, REG_NOTIFY_CHANGE_LAST_SET,
    };
    use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let apps = wide(APPS_SUBKEY);
    let mut key = HKEY::default();
    if unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(apps.as_ptr()),
            None,
            KEY_READ | KEY_NOTIFY,
            &mut key,
        )
    } != ERROR_SUCCESS
    {
        return None;
    }
    let event = match unsafe { CreateEventW(None, false, false, PCWSTR::null()) } {
        Ok(event) => event,
        Err(_) => {
            let _ = unsafe { RegCloseKey(key) };
            return None;
        }
    };

    crate::perf::write_line_global("steam: registry event watcher");
    let mut last = baseline;
    loop {
        // Register before reading so a change between the read and the wait
        // wakes the thread; the read then catches everything that landed while
        // the previous notification was being handled.
        if unsafe {
            RegNotifyChangeKeyValue(
                key,
                true,
                REG_NOTIFY_CHANGE_LAST_SET,
                Some(event),
                true,
            )
        } != ERROR_SUCCESS
        {
            break;
        }
        let now = running_app_ids();
        announce_running_changes(app, &last, &now);
        last = now;
        if unsafe { WaitForSingleObject(event, u32::MAX) } != WAIT_OBJECT_0 {
            break;
        }
    }

    let _ = unsafe { CloseHandle(event) };
    let _ = unsafe { RegCloseKey(key) };
    Some(last)
}

fn poll_loop(app: &AppHandle, mut last: HashSet<String>) {
    loop {
        thread::sleep(POLL);
        let now = running_app_ids();
        announce_running_changes(app, &last, &now);
        last = now;
    }
}

fn watch_loop(app: AppHandle, baseline: HashSet<String>) {
    // A game already open when the watcher starts still needs the screenshot
    // hotkey and the overlay; no change event will arrive for it.
    for id in &baseline {
        observe_steam_game(id);
    }
    #[cfg(windows)]
    {
        if let Some(last) = watch_registry_events(&app, baseline.clone()) {
            crate::perf::write_line_global("steam: registry event watcher stopped; polling");
            poll_loop(&app, last);
            return;
        }
    }
    crate::perf::write_line_global("steam: registry poll fallback");
    poll_loop(&app, baseline);
}

/// Starts the running watcher once. Boot calls this so a Steam game that is
/// already open gets its hotkey target even before the webview loads; the
/// command below only reuses it.
pub fn start(app: AppHandle) {
    // Only Steam's Windows registry flag proves a game is running. Elsewhere this
    // thread would wake every three seconds to read an always-empty set.
    if !cfg!(windows) || STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let baseline = running_app_ids();
    let handle = app.clone();
    let _ = thread::Builder::new()
        .name("steam-running".into())
        .spawn(move || watch_loop(handle, baseline));
}

/// Starts the Steam running watcher and returns the ids running right now, so
/// the UI can seed its state before the first change event arrives.
#[tauri::command]
pub fn steam_watch_running(app: AppHandle) -> Vec<String> {
    let current = running_app_ids();
    start(app);
    let mut ids: Vec<String> = current.into_iter().collect();
    ids.sort();
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_running_dword_is_active() {
        assert!(is_running_value(4, 1));
        assert!(!is_running_value(4, 0));
        assert!(!is_running_value(1, 1));
    }

    #[test]
    fn background_tools_never_take_the_hotkey() {
        assert!(is_hotkey_utility("431960")); // Wallpaper Engine
        assert!(is_hotkey_utility("993090")); // Lossless Scaling
        assert!(!is_hotkey_utility("730")); // Counter-Strike 2
        assert!(!is_hotkey_utility(""));
    }
}
