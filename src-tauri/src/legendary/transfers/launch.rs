//! Start and stop an installed Epic game.
//!
//! The game process is detached. Stopping it kills only processes whose image
//! sits inside that game's install folder.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use tauri::{AppHandle, Emitter, Manager};

use super::parse::short_error;
use super::paths::resolve_bin;
use crate::legendary::cmd_error;
use crate::load_settings;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Launches the game: online first (with an ownership ticket), then, if the game
/// can run offline, retries with `--offline`.
/// The game process is spawned detached (it keeps running after the handle drops).
/// Returns an error if it crashes in the first seconds, otherwise counts it as "launched".
#[tauri::command]
pub async fn epic_launch_game(app: AppHandle, app_name: String) -> Result<String, String> {
    let bin = resolve_bin(&app)?;
    let installed: Vec<crate::legendary::models::InstalledGame> =
        crate::legendary::client::run_json(&bin, &["list-installed", "--json"])
            .await
            .map_err(cmd_error)?;
    if let Some(entry) = installed.iter().find(|g| g.app_name == app_name) {
        let title = if entry.title.is_empty() {
            app_name.clone()
        } else {
            entry.title.clone()
        };
        // legendary already appends `installed.json`'s launch_parameters to
        // its own launch command. The game settings keep the same arguments
        // for durability (an update rewrites installed.json), so only send
        // the ones that file no longer carries.
        let installed_args: Vec<&str> = entry.launch_parameters.split_whitespace().collect();
        let mut custom_args: Vec<String> = Vec::new();
        let settings_path = crate::legendary::skip::default_config_dir()
            .join("game_settings")
            .join(format!("{app_name}.json"));
        if let Ok(st_text) = std::fs::read_to_string(&settings_path) {
            if let Ok(st_val) = serde_json::from_str::<serde_json::Value>(&st_text) {
                if let Some(lp) = st_val.get("launchParameters").and_then(|v| v.as_str()) {
                    for arg in lp.split_whitespace() {
                        if !installed_args.contains(&arg)
                            && !custom_args.iter().any(|a| a == arg)
                        {
                            custom_args.push(arg.to_string());
                        }
                    }
                }
            }
        }
        let custom_refs: Vec<&str> = custom_args.iter().map(|s| s.as_str()).collect();
        let settings = load_settings(&app);
        let is_offline = settings.offline_mode.unwrap_or(false);

        if is_offline && entry.can_run_offline {
            let mut offline_args = vec!["--offline"];
            offline_args.extend(custom_refs.iter().copied());
            return spawn_launched(&app, &bin, &app_name, &offline_args)
                .await
                .map(|_| format!("@t:dl.launchedOffline\u{1f}{title}"));
        }

        match spawn_launched(&app, &bin, &app_name, &custom_refs).await {
            Ok(()) => Ok(format!("@t:dl.launched\u{1f}{title}")),
            Err(first) => {
                // A missing companion launcher is not an offline problem: the
                // start never reached the game, so the retry would only repeat
                // the same message.
                if first.starts_with("@t:dl.needsEpicLauncher") {
                    return Err(first);
                }
                if entry.can_run_offline {
                    let mut offline_args = vec!["--offline"];
                    offline_args.extend(custom_refs.iter().copied());
                    spawn_launched(&app, &bin, &app_name, &offline_args)
                        .await
                        .map(|_| format!("@t:dl.launchedOffline\u{1f}{title}"))
                        .map_err(|e| format!("{first}\n{e}"))
                } else {
                    Err(first)
                }
            }
        }
    } else {
        // Not installed: check for a third-party launcher (EA App / Origin or Ubisoft)
        let config = crate::legendary::skip::default_config_dir();
        let meta_path = config.join("metadata").join(format!("{app_name}.json"));
        if let Ok(text) = std::fs::read_to_string(&meta_path) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) {
                let title = json
                    .get("app_title")
                    .and_then(|t| t.as_str())
                    .unwrap_or(&app_name)
                    .to_string();
                let lower = text.to_lowercase();
                if lower.contains("origin")
                    || lower.contains("the ea app")
                    || lower.contains("ea games")
                    || lower.contains("respawn")
                {
                    return spawn_launched(&app, &bin, &app_name, &["--origin"])
                        .await
                        .map(|_| format!("@t:dl.launchedEa\u{1f}{title}"));
                } else if lower.contains("ubisoftconnect") || lower.contains("ubisoft") {
                    return spawn_launched(&app, &bin, &app_name, &["--ubisoft"])
                        .await
                        .map(|_| format!("@t:dl.launchedUbisoft\u{1f}{title}"));
                }
            }
        }
        Err("@t:dl.notInstalled".to_string())
    }
}

/// Ends the running game the way Steam's Stop does: kill the processes that
/// belong to this install, then tell the UI the session is over.
#[tauri::command]
pub async fn epic_stop_game(app: AppHandle, app_name: String) -> Result<String, String> {
    let config = crate::legendary::skip::default_config_dir();
    let installed_games = crate::legendary::cache::read_installed(&config);
    let installed_entry = installed_games.iter().find(|g| g.app_name == app_name);
    let install_path = installed_entry
        .map(|g| std::path::PathBuf::from(&g.install_path))
        .filter(|p| p.exists());
    let main_executable = installed_entry.map(|g| g.executable.as_str());
    let candidate_exes = if let Some(ref ip) = install_path {
        discover_game_executables(ip, main_executable)
    } else {
        Vec::new()
    };
    let pids = game_process_pids(install_path.as_deref(), &candidate_exes);
    if pids.is_empty() {
        crate::legendary::screenshots::clear_active_running_game(&app_name);
        let _ = app.emit(
            "game-status",
            serde_json::json!({ "id": app_name, "running": false }),
        );
        return Err("@t:dl.notRunning".to_string());
    }
    for pid in &pids {
        kill_process_tree(*pid).await;
    }
    crate::legendary::screenshots::clear_active_running_game(&app_name);
    refresh_main_window(&app);
    let _ = app.emit(
        "game-status",
        serde_json::json!({ "id": app_name, "running": false }),
    );
    Ok("@t:dl.stopped".to_string())
}

/// Ends a game the launcher did not start (Steam, EA/Ubisoft, …) by killing
/// the processes whose image sits inside its install folder. The store watcher
/// still receives the `game-status` event and closes the session normally.
#[tauri::command]
pub async fn stop_game_at_path(
    app: AppHandle,
    app_name: String,
    install_path: String,
) -> Result<String, String> {
    let root = PathBuf::from(install_path.trim());
    if !root.is_dir() {
        return Err("@t:dl.notInstalled".to_string());
    }
    let pids = game_process_pids(Some(&root), &[]);
    if pids.is_empty() {
        return Err("@t:dl.notRunning".to_string());
    }
    for pid in &pids {
        kill_process_tree(*pid).await;
    }
    crate::legendary::screenshots::clear_active_running_game(&app_name);
    refresh_main_window(&app);
    let _ = app.emit(
        "game-status",
        serde_json::json!({ "id": app_name, "running": false }),
    );
    Ok("@t:dl.stopped".to_string())
}

async fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output().await;
    }
    #[cfg(not(windows))]
    {
        let _ = tokio::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .output()
            .await;
    }
}

/// Detects executable (.exe) files in the game directory.
/// Shared-library and crash-reporter binaries are filtered out.
pub fn discover_game_executables(
    install_path: &Path,
    main_executable: Option<&str>,
) -> Vec<String> {
    let mut exes = Vec::new();
    if let Some(main) = main_executable {
        let name = Path::new(main)
            .file_name()
            .and_then(|f| f.to_str())
            .unwrap_or(main);
        if !name.is_empty() {
            exes.push(name.to_lowercase());
        }
    }

    if install_path.is_dir() {
        let ignored_keywords = [
            "vc_redist",
            "vcredist",
            "dxsetup",
            "crashreportclient",
            "epicgameslauncher",
            "rockstar-games-launcher",
            "rockstar-games-epic",
            "social-club-setup",
            "ue4prereqsetup",
            "legendary",
            "unrealcefsubprocess",
            "unitycrashhandler",
        ];
        scan_dir_for_exes(install_path, 0, 4, &ignored_keywords, &mut exes);
    }

    exes.sort();
    exes.dedup();
    exes
}

pub(super) fn scan_dir_for_exes(
    dir: &Path,
    depth: usize,
    max_depth: usize,
    ignored: &[&str],
    out: &mut Vec<String>,
) {
    if depth > max_depth {
        return;
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() {
                if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                    if ext.eq_ignore_ascii_case("exe") {
                        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                            let lower = name.to_lowercase();
                            let is_ignored = ignored.iter().any(|ign| lower.contains(ign));
                            if !is_ignored && !out.contains(&lower) {
                                out.push(lower);
                            }
                        }
                    }
                }
            } else if path.is_dir() {
                if let Some(dname) = path.file_name().and_then(|n| n.to_str()) {
                    let lower = dname.to_ascii_lowercase();
                    // Installers and prerequisites are not the game. A bundled
                    // Rockstar launcher left open used to keep the session alive
                    // because its name matched the copy under Redistributables.
                    let redist = matches!(
                        lower.as_str(),
                        "redistributables" | "redist" | "_commonredist" | "commonredist"
                    );
                    if !redist && !dname.starts_with('.') && !dname.starts_with('$') {
                        scan_dir_for_exes(&path, depth + 1, max_depth, ignored, out);
                    }
                }
            }
        }
    }
}

/// One spelling for a Windows path: forward slashes folded to backslashes,
/// lower-cased, and without the `\\?\` verbatim prefix `canonicalize` adds.
///
/// A Store title installed on another drive registers a `WindowsApps` folder
/// that is a junction to `<drive>:\XboxGames\...`; the process image is the
/// target, so the same folder arrives in both spellings.
fn plain_path(path: &str) -> String {
    const VERBATIM: &str = "\\\\?\\";
    const VERBATIM_UNC: &str = "\\\\?\\unc\\";
    let lower = path.replace('/', "\\").to_lowercase();
    let plain = match lower.strip_prefix(VERBATIM_UNC) {
        Some(rest) => format!("\\\\{rest}"),
        None => lower.strip_prefix(VERBATIM).unwrap_or(&lower).to_string(),
    };
    plain.trim_end_matches('\\').to_string()
}

/// Install roots to match a process image against: the registered folder and,
/// when it is a junction or symlink, the real target behind it.
fn install_roots(install_path: Option<&Path>) -> Vec<String> {
    let Some(path) = install_path else {
        return Vec::new();
    };
    let raw = path.to_string_lossy().to_string();
    let mut roots = vec![raw.clone()];
    if let Ok(target) = std::fs::canonicalize(path) {
        let target = target.to_string_lossy().to_string();
        if plain_path(&target) != plain_path(&raw) {
            roots.push(target);
        }
    }
    roots
}

/// True when `image` is the install directory itself or a file inside it.
/// A drive root (`C:\`) is rejected so a bad path cannot match every process.
pub fn image_inside_install(image: &str, install: &str) -> bool {
    let image = plain_path(image);
    let install = plain_path(install);
    if install.len() < 4 || !install.contains('\\') {
        return false;
    }
    image == install || image.starts_with(&(install + "\\"))
}

/// Host processes that must never be stopped just because a game folder
/// happens to contain a file with the same name.
pub(super) fn shared_host_exe(name: &str) -> bool {
    matches!(
        name,
        "msedgewebview2.exe"
            | "msedge.exe"
            | "chrome.exe"
            | "conhost.exe"
            | "cmd.exe"
            | "powershell.exe"
            | "pwsh.exe"
            | "runtimebroker.exe"
            | "dllhost.exe"
            | "svchost.exe"
            | "explorer.exe"
            | "efxlve-launcher.exe"
            | "legendary.exe"
            | "eadesktop.exe"
            | "eabackgroundservice.exe"
            | "origin.exe"
            | "upc.exe"
            | "ubisoftconnect.exe"
            | "battle.net.exe"
            | "riotclientservices.exe"
            | "riotclient.exe"
            | "epicgameslauncher.exe"
            | "galaxyclient.exe"
            | "amazon games.exe"
            | "amazongames.exe"
            | "steam.exe"
            | "rockstar-games-launcher.exe"
            | "rockstar-games-epic.exe"
            | "social-club-setup.exe"
            | "ue4prereqsetup_x64.exe"
            | "crashpad_handler.exe"
            | "wwahost.exe"
    )
}

/// WebView2 goes blank after a fullscreen game is killed. Nudging the window
/// size forces the surface to composite again. Closing a game must not pull the
/// launcher forward: a minimized or hidden window stays where the player left
/// it, and a background window is nudged without being shown or focused.
pub fn refresh_main_window(app: &AppHandle) {
    let Some(window) = app.get_window("main") else {
        return;
    };
    if !should_refresh_main_window(
        window.is_visible().unwrap_or(false),
        window.is_minimized().unwrap_or(false),
        window.is_fullscreen().unwrap_or(false),
        window.is_maximized().unwrap_or(false),
    ) {
        return;
    }
    let Ok(size) = window.inner_size() else {
        return;
    };
    let nudged = tauri::PhysicalSize {
        width: size.width,
        height: size.height.saturating_sub(1).max(1),
    };
    let _ = window.set_size(tauri::Size::Physical(nudged));
    let _ = window.set_size(tauri::Size::Physical(size));
}

/// Only a visible, restored window has a surface worth nudging. Minimized,
/// hidden, fullscreen and maximized windows are left alone.
fn should_refresh_main_window(
    visible: bool,
    minimized: bool,
    fullscreen: bool,
    maximized: bool,
) -> bool {
    visible && !minimized && !fullscreen && !maximized
}

#[cfg(target_os = "windows")]
mod win_process {
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    type HANDLE = *mut std::ffi::c_void;
    type BOOL = i32;
    type DWORD = u32;
    type WCHAR = u16;

    const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
    const TH32CS_SNAPPROCESS: DWORD = 0x00000002;
    const PROCESS_QUERY_LIMITED_INFORMATION: DWORD = 0x1000;
    const SYNCHRONIZE: DWORD = 0x0010_0000;
    const WAIT_TIMEOUT: DWORD = 0x0000_0102;
    /// How long a matched PID list is trusted before it is rebuilt. PID reuse is
    /// the only way a stale entry can lie, and Windows does not recycle a PID
    /// that fast on a normal desktop.
    const LIVE_CACHE_TTL: Duration = Duration::from_secs(30);

    /// One toolhelp row: pid, image name, image path (when it can be read) and
    /// the pid of its parent. The parent link is what follows a store entry
    /// point into the client it starts from another folder.
    type ProcessRow = (u32, String, Option<String>, u32);

    #[repr(C)]
    struct PROCESSENTRY32W {
        dw_size: DWORD,
        cnt_usage: DWORD,
        th32_process_id: DWORD,
        th32_default_heap_id: usize,
        th32_module_id: DWORD,
        cnt_threads: DWORD,
        th32_parent_process_id: DWORD,
        pc_pri_class_base: i32,
        dw_flags: DWORD,
        sz_exe_file: [WCHAR; 260],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(dwFlags: DWORD, th32ProcessID: DWORD) -> HANDLE;
        fn Process32FirstW(hSnapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
        fn Process32NextW(hSnapshot: HANDLE, lppe: *mut PROCESSENTRY32W) -> BOOL;
        fn CloseHandle(hObject: HANDLE) -> BOOL;
        fn OpenProcess(dwDesiredAccess: DWORD, bInheritHandle: BOOL, dwProcessId: DWORD) -> HANDLE;
        fn WaitForSingleObject(hHandle: HANDLE, dwMilliseconds: DWORD) -> DWORD;
        fn QueryFullProcessImageNameW(
            hProcess: HANDLE,
            dwFlags: DWORD,
            lpExeName: *mut WCHAR,
            lpdwSize: *mut DWORD,
        ) -> BOOL;
    }

    /// True while the process object is still signalled as running. Only one
    /// handle is opened, instead of walking the whole process table.
    fn process_alive(pid: u32) -> bool {
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                return false;
            }
            let alive = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
            CloseHandle(handle);
            alive
        }
    }

    fn live_cache() -> &'static Mutex<HashMap<String, (Vec<u32>, Instant)>> {
        static CACHE: OnceLock<Mutex<HashMap<String, (Vec<u32>, Instant)>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn live_cache_key(install_path: Option<&Path>, candidate_exes: &[String]) -> String {
        let root = install_path
            .map(|path| path.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let mut key = root;
        for exe in candidate_exes {
            key.push('\u{1f}');
            key.push_str(&exe.to_lowercase());
        }
        key
    }

    /// The live PIDs from the previous scan, if any are still running. A hit
    /// turns a tick into a handful of handle waits instead of a full snapshot.
    fn cached_live_pids(key: &str) -> Option<Vec<u32>> {
        let mut cache = live_cache().lock().ok()?;
        let expired = cache
            .get(key)
            .map(|(_, at)| at.elapsed() >= LIVE_CACHE_TTL)
            .unwrap_or(true);
        if expired {
            cache.remove(key);
            return None;
        }
        let live = {
            let (pids, at) = cache.get_mut(key)?;
            pids.retain(|pid| process_alive(*pid));
            *at = Instant::now();
            pids.clone()
        };
        if live.is_empty() {
            cache.remove(key);
            None
        } else {
            Some(live)
        }
    }

    fn remember_live_pids(key: String, pids: &[u32]) {
        if let Ok(mut cache) = live_cache().lock() {
            // A watcher only handles a few games; cap the map so a long session
            // cannot collect an entry for every path ever opened.
            if cache.len() >= 64 {
                cache.clear();
            }
            cache.insert(key, (pids.to_vec(), Instant::now()));
        }
    }

    fn forget_live_pids(key: &str) {
        if let Ok(mut cache) = live_cache().lock() {
            cache.remove(key);
        }
    }

    pub fn is_game_process_running(install_path: Option<&Path>, candidate_exes: &[String]) -> bool {
        let key = live_cache_key(install_path, candidate_exes);
        if cached_live_pids(&key).is_some() {
            return true;
        }
        let pids = game_process_pids(install_path, candidate_exes);
        if pids.is_empty() {
            forget_live_pids(&key);
            false
        } else {
            remember_live_pids(key, &pids);
            true
        }
    }

    /// Exe names only. This is the cheap first pass: it walks the same toolhelp
    /// snapshot but never opens a process, so an idle launcher pays a few
    /// milliseconds instead of reading every image path.
    fn process_names() -> std::sync::Arc<Vec<String>> {
        use std::sync::{Arc, Mutex, OnceLock};
        use std::time::{Duration, Instant};

        static CACHE: OnceLock<Mutex<Option<(Instant, Arc<Vec<String>>)>>> = OnceLock::new();
        const TTL: Duration = Duration::from_secs(1);

        let cache = CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some((at, list)) = guard.as_ref() {
                if at.elapsed() < TTL {
                    return list.clone();
                }
            }
        }
        let list = Arc::new(walk_process_names());
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((Instant::now(), list.clone()));
        }
        list
    }

    fn walk_process_names() -> Vec<String> {
        let mut rows = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return rows;
            }
            let mut entry = std::mem::zeroed::<PROCESSENTRY32W>();
            entry.dw_size = std::mem::size_of::<PROCESSENTRY32W>() as DWORD;
            if Process32FirstW(snapshot, &mut entry) == 0 {
                CloseHandle(snapshot);
                return rows;
            }
            loop {
                let len = entry
                    .sz_exe_file
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.sz_exe_file.len());
                rows.push(
                    String::from_utf16_lossy(&entry.sz_exe_file[..len]).to_lowercase(),
                );
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
            CloseHandle(snapshot);
        }
        rows
    }

    /// One snapshot of the process list, cached for a second.
    ///
    /// Every session watcher (Epic 1.5 s, GOG 1 s, companion 5 s) and the
    /// screenshot hotkey call `game_process_pids`, and each call used to open
    /// every process to read its image path: hundreds of handles a second. The
    /// list does not change meaningfully inside a second, so one snapshot
    /// serves them all. Rows are `(pid, exe name, image path, parent pid)`; the
    /// path is `None` when the process refuses to open.
    fn process_snapshot() -> std::sync::Arc<Vec<ProcessRow>> {
        use std::sync::{Arc, Mutex, OnceLock};
        use std::time::{Duration, Instant};

        static CACHE: OnceLock<Mutex<Option<(Instant, Arc<Vec<ProcessRow>>)>>> = OnceLock::new();
        const TTL: Duration = Duration::from_secs(1);

        let cache = CACHE.get_or_init(|| Mutex::new(None));
        if let Ok(guard) = cache.lock() {
            if let Some((at, list)) = guard.as_ref() {
                if at.elapsed() < TTL {
                    return list.clone();
                }
            }
        }

        let list = Arc::new(walk_processes());
        if let Ok(mut guard) = cache.lock() {
            *guard = Some((Instant::now(), list.clone()));
        }
        list
    }

    /// Reads the process list once, path included.
    fn walk_processes() -> Vec<ProcessRow> {
        let mut rows = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return rows;
            }

            let mut entry = std::mem::zeroed::<PROCESSENTRY32W>();
            entry.dw_size = std::mem::size_of::<PROCESSENTRY32W>() as DWORD;

            if Process32FirstW(snapshot, &mut entry) == 0 {
                CloseHandle(snapshot);
                return rows;
            }

            loop {
                let len = entry
                    .sz_exe_file
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.sz_exe_file.len());
                let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..len]).to_lowercase();
                let mut full_path: Option<String> = None;
                let h_proc =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32_process_id);
                if !h_proc.is_null() {
                    let mut buf = [0u16; 1024];
                    let mut size = buf.len() as DWORD;
                    if QueryFullProcessImageNameW(h_proc, 0, buf.as_mut_ptr(), &mut size) != 0 {
                        full_path = Some(
                            String::from_utf16_lossy(&buf[..size as usize])
                                .replace('/', "\\")
                                .to_lowercase(),
                        );
                    }
                    CloseHandle(h_proc);
                }
                rows.push((
                    entry.th32_process_id,
                    exe_name,
                    full_path,
                    entry.th32_parent_process_id,
                ));

                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }

            CloseHandle(snapshot);
        }
        rows
    }

    /// PIDs whose image name matches a candidate exe, or whose full path sits
    /// inside the install folder, plus every process those started. Used both
    /// to detect a running game and to stop it (Steam-style) without killing
    /// unrelated processes.
    pub fn process_name_snapshot() -> std::sync::Arc<Vec<String>> {
        process_names()
    }

    /// Uncached snapshot for callers that must see a process started/closed in
    /// the last second (direct-transfer guards).
    pub fn process_name_snapshot_uncached() -> std::sync::Arc<Vec<String>> {
        std::sync::Arc::new(walk_process_names())
    }

    pub fn game_process_pids(install_path: Option<&Path>, candidate_exes: &[String]) -> Vec<u32> {
        if candidate_exes.is_empty() && install_path.is_none() {
            return Vec::new();
        }

        // Idle machines should not pay for a path read of every process. The
        // exec names are known, so when none of them exists there is nothing
        // to match and the expensive snapshot is skipped.
        let wanted: std::collections::HashSet<&str> =
            candidate_exes.iter().map(String::as_str).collect();
        if !wanted.is_empty() {
            let names = process_names();
            if !names.iter().any(|name| wanted.contains(name.as_str())) {
                return Vec::new();
            }
        }

        let install_dirs = super::install_roots(install_path);

        let self_pid = std::process::id();
        let self_exe = std::env::current_exe().ok().and_then(|p| {
            p.to_str()
                .map(|s| s.replace('/', "\\").trim_end_matches('\\').to_lowercase())
        });

        let snapshot = process_snapshot();
        let mut pids = Vec::new();
        for (pid, exe_name, full_path, _parent) in snapshot.iter() {
            let is_self = *pid == self_pid
                || full_path
                    .as_ref()
                    .is_some_and(|p| self_exe.as_ref() == Some(p));
            let inside = full_path.as_deref().is_some_and(|p| {
                install_dirs
                    .iter()
                    .any(|inst| super::image_inside_install(p, inst))
            });
            let ignored = full_path.as_deref().is_some_and(|p| {
                p.contains("crashreportclient")
                    || p.contains("vc_redist")
                    || p.contains("vcredist")
                    || p.contains("dxsetup")
                    || p.contains("unrealcefsubprocess")
                    || p.contains("msedgewebview2.exe")
                    || p.contains("\\redistributables\\")
                    || p.contains("\\redist\\")
                    || p.contains("rockstar-games-launcher")
                    || p.contains("social-club-setup")
                    || p.contains("ue4prereqsetup")
            });
            let name_hit =
                !candidate_exes.is_empty() && candidate_exes.iter().any(|c| c == exe_name);
            // A readable path outside the install folder is never the game.
            // Matching on the file name alone used to kill WebView2 (and blank
            // this window) when the game shipped a helper with the same name.
            let matched = !is_self
                && if !install_dirs.is_empty() && full_path.is_some() {
                    inside && !ignored
                } else {
                    name_hit && !super::shared_host_exe(exe_name)
                };

            if matched {
                pids.push(*pid);
            }
        }
        include_descendants(&mut pids, &snapshot, self_pid);
        pids
    }

    /// Adds the process tree under every matched PID.
    ///
    /// A store entry point is often a launcher of its own: an Epic build boots
    /// the publisher's launcher, the player picks an install folder, and that
    /// launcher starts the real client from there. The client's image sits
    /// outside the registered folder, but it is still this session, so the
    /// screenshot hotkey, the overlay and Stop follow the parent link instead
    /// of losing the game the moment it leaves the folder on disk.
    ///
    /// Host processes the launcher may start (a browser for its support page)
    /// are skipped, so an unrelated window can never be taken for the game.
    fn include_descendants(pids: &mut Vec<u32>, rows: &[ProcessRow], self_pid: u32) {
        if pids.is_empty() {
            return;
        }
        let mut children: HashMap<u32, Vec<(u32, &str)>> = HashMap::new();
        for (pid, exe_name, _path, parent) in rows {
            children
                .entry(*parent)
                .or_default()
                .push((*pid, exe_name.as_str()));
        }
        let mut seen: std::collections::HashSet<u32> = pids.iter().copied().collect();
        let mut pending = pids.clone();
        while let Some(parent) = pending.pop() {
            let Some(list) = children.get(&parent) else {
                continue;
            };
            for (child, exe_name) in list {
                if *child == self_pid || !seen.insert(*child) || super::shared_host_exe(exe_name) {
                    continue;
                }
                pids.push(*child);
                pending.push(*child);
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::{
            cached_live_pids, forget_live_pids, include_descendants, live_cache_key,
            remember_live_pids, ProcessRow,
        };

        #[test]
        fn a_client_started_by_a_matched_launcher_joins_the_session() {
            // An Epic wrapper boots the publisher's launcher, which starts the
            // real client from a folder of its own (Silver Palace is one).
            let rows: Vec<ProcessRow> = vec![
                (
                    10,
                    "elementalauncher.exe".to_string(),
                    Some("c:\\epic\\silverpalace\\elementalauncher.exe".to_string()),
                    4,
                ),
                (
                    11,
                    "silverpalace-win64-shipping.exe".to_string(),
                    Some("d:\\silverpalace\\game\\silverpalace-win64-shipping.exe".to_string()),
                    10,
                ),
                (
                    12,
                    "silverpalace-helper.exe".to_string(),
                    Some("d:\\silverpalace\\game\\helper\\silverpalace-helper.exe".to_string()),
                    11,
                ),
                // The launcher's support page is not part of the game.
                (
                    13,
                    "chrome.exe".to_string(),
                    Some("c:\\program files\\chrome\\chrome.exe".to_string()),
                    11,
                ),
                // A store client started by the launcher is not the game and
                // must not keep it running after the game exits.
                (
                    15,
                    "upc.exe".to_string(),
                    Some("c:\\program files\\ubisoft\\upc.exe".to_string()),
                    11,
                ),
                // An unrelated process keeps its own tree.
                (
                    14,
                    "notepad.exe".to_string(),
                    Some("c:\\windows\\notepad.exe".to_string()),
                    4,
                ),
            ];
            let mut pids = vec![10];
            include_descendants(&mut pids, &rows, 999);
            assert_eq!(pids, vec![10, 11, 12]);
        }

        #[test]
        fn a_process_whose_parent_is_gone_is_not_invented() {
            let rows: Vec<ProcessRow> = vec![(
                21,
                "game.exe".to_string(),
                Some("d:\\game\\game.exe".to_string()),
                20,
            )];
            let mut pids = Vec::new();
            include_descendants(&mut pids, &rows, 999);
            assert!(pids.is_empty());
            let mut pids = vec![21];
            include_descendants(&mut pids, &rows, 999);
            assert_eq!(pids, vec![21]);
        }

        #[test]
        fn a_live_pid_is_answered_without_a_process_walk() {
            let key = live_cache_key(None, &["efxlve-cache-test.exe".to_string()]);
            let pids = vec![std::process::id()];
            remember_live_pids(key.clone(), &pids);
            assert_eq!(cached_live_pids(&key), Some(pids));
            forget_live_pids(&key);
            assert_eq!(cached_live_pids(&key), None);
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_process {
    use std::path::Path;

    /// The Windows implementation walks a toolhelp snapshot. On Linux/macOS the
    /// same information comes from `sysinfo`; matching the executable path
    /// inside the install folder is the reliable signal, with the file name as
    /// a fallback when the launcher only knows the exe.
    pub fn game_process_pids(install_path: Option<&Path>, candidate_exes: &[String]) -> Vec<u32> {
        if candidate_exes.is_empty() && install_path.is_none() {
            return Vec::new();
        }
        use sysinfo::{ProcessesToUpdate, System};

        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::All, true);
        let self_pid = std::process::id();
        let mut pids = Vec::new();
        for (pid, process) in system.processes() {
            if pid.as_u32() == self_pid {
                continue;
            }
            let exe = process.exe();
            let inside = match (exe, install_path) {
                (Some(exe), Some(install)) => exe.starts_with(install),
                _ => false,
            };
            let name = process.name().to_string_lossy().to_lowercase();
            let name_hit = candidate_exes
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(&name));
            let ignored = name.contains("crashreportclient")
                || name.contains("vc_redist")
                || name.contains("vcredist")
                || name.contains("dxsetup")
                || name.contains("unrealcefsubprocess");
            if !ignored && (inside || (install_path.is_none() && name_hit)) {
                pids.push(pid.as_u32());
            }
        }
        pids
    }

    pub fn is_game_process_running(install_path: Option<&Path>, candidate_exes: &[String]) -> bool {
        !game_process_pids(install_path, candidate_exes).is_empty()
    }

    /// One process-name snapshot for callers that test many install folders in
    /// the same tick. The Windows path above already caches this for a second;
    /// this Unix implementation deliberately refreshes once per caller instead
    /// of once per game.
    pub fn process_name_snapshot() -> std::sync::Arc<Vec<String>> {
        use sysinfo::{ProcessesToUpdate, System};
        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::All, true);
        std::sync::Arc::new(
            system
                .processes()
                .values()
                .map(|process| process.name().to_string_lossy().to_lowercase())
                .collect(),
        )
    }

    pub fn process_name_snapshot_uncached() -> std::sync::Arc<Vec<String>> {
        process_name_snapshot()
    }
}

pub use win_process::{
    game_process_pids,
    is_game_process_running,
    process_name_snapshot,
    process_name_snapshot_uncached,
};

/// Epic ships some titles behind a small `PlayTitle.exe`. Rockstar then
/// refuses to start unless Epic Games Launcher is the parent process, so
/// these titles are handed to Epic instead of the raw game binary
/// (`PlayRDR2.exe` next to `RDR2.exe`).
pub(super) fn direct_game_exe(install_path: &Path, executable: &str) -> Option<String> {
    let file_name = Path::new(executable).file_name()?.to_str()?;
    if file_name.len() <= 8 || !file_name[file_name.len() - 4..].eq_ignore_ascii_case(".exe") {
        return None;
    }
    let stem = &file_name[..file_name.len() - 4];
    if !stem[..4].eq_ignore_ascii_case("play") {
        return None;
    }
    let real_name = format!("{}.exe", &stem[4..]);
    let stub = install_path.join(file_name);
    let real = install_path.join(&real_name);
    if !real.is_file() {
        return None;
    }
    let stub_len = std::fs::metadata(&stub).ok()?.len();
    let real_len = std::fs::metadata(&real).ok()?.len();
    if stub_len < 8 * 1024 * 1024 && real_len > stub_len {
        Some(real_name)
    } else {
        None
    }
}

/// Epic's Rockstar stubs (`PlayGTA3.exe`, `PlayRDR2.exe`): a small launcher that
/// only continues when the Epic Games Launcher is the parent process. The real
/// binary is not always a sibling of the stub (GTA III ships `PlayGTA3.exe`
/// above `Engine/`), so the known stub names are matched explicitly.
const ROCKSTAR_STUBS: [&str; 5] = [
    "playgta3.exe",
    "playgtavc.exe",
    "playgtasa.exe",
    "playgtav.exe",
    "playrdr2.exe",
];

pub(super) fn is_rockstar_stub(install_path: &Path, executable: &str) -> bool {
    let Some(name) = Path::new(executable).file_name().and_then(|f| f.to_str()) else {
        return false;
    };
    if !ROCKSTAR_STUBS.contains(&name.to_ascii_lowercase().as_str()) {
        return false;
    }
    std::fs::metadata(install_path.join(name))
        .map(|meta| meta.len() < 8 * 1024 * 1024)
        .unwrap_or(false)
}

/// True when the title can only start through the Epic Games Launcher: Rockstar
/// refuses to continue without it being the parent process.
pub(super) fn needs_epic_handoff(entry: &crate::legendary::models::InstalledGame) -> bool {
    let install = Path::new(&entry.install_path);
    direct_game_exe(install, &entry.executable).is_some()
        || is_rockstar_stub(install, &entry.executable)
}

/// What the UI needs to know before a Play press. Rockstar's stubs cannot
/// finish without the Epic Games Launcher, so the launcher says so instead of
/// starting a chain that ends in Rockstar's "please try reinstalling" error.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpicLaunchSupport {
    /// This title needs the Epic Games Launcher to start.
    pub needs_epic_launcher: bool,
    /// The Epic Games Launcher was found on this PC (only meaningful with
    /// `needs_epic_launcher`).
    pub epic_launcher_installed: bool,
}

#[tauri::command]
pub fn epic_launch_support(app_name: String) -> EpicLaunchSupport {
    let config = crate::legendary::skip::default_config_dir();
    let needs = crate::legendary::cache::read_installed(&config)
        .iter()
        .find(|g| g.app_name == app_name)
        .is_some_and(needs_epic_handoff);
    EpicLaunchSupport {
        needs_epic_launcher: needs,
        epic_launcher_installed: needs
            && crate::legendary::import_installed::epic_launcher_executable().is_some(),
    }
}

/// The Epic Games Launcher starts the manual `EpicOnlineServices` service
/// before a title. A direct legendary launch must do the same: with the service
/// stopped, Fortnite's social/party interfaces fail on the first session and
/// only recover after the game or a later launch brings the service up.
async fn ensure_eos_service() {
    #[cfg(windows)]
    {
        let _ = tokio::task::spawn_blocking(ensure_eos_service_blocking).await;
    }
}

#[cfg(windows)]
fn ensure_eos_service_blocking() {
    use windows::core::PCWSTR;
    use windows::Win32::System::Services::{
        CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, StartServiceW,
        SC_MANAGER_CONNECT, SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_START,
        SERVICE_START_PENDING, SERVICE_STATUS, SERVICE_STOPPED,
    };

    let name: Vec<u16> = "EpicOnlineServices\0".encode_utf16().collect();
    unsafe {
        let Ok(manager) = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT) else {
            return;
        };
        let service = OpenServiceW(
            manager,
            PCWSTR(name.as_ptr()),
            SERVICE_QUERY_STATUS | SERVICE_START,
        );
        let Ok(service) = service else {
            let _ = CloseServiceHandle(manager);
            return;
        };
        let mut status = SERVICE_STATUS::default();
        if QueryServiceStatus(service, &mut status).is_err() {
            let _ = CloseServiceHandle(service);
            let _ = CloseServiceHandle(manager);
            return;
        }
        if status.dwCurrentState == SERVICE_STOPPED {
            let _ = StartServiceW(service, None);
        }
        if status.dwCurrentState != SERVICE_RUNNING {
            // A cold start took under two seconds on the field machine; the
            // cap keeps a broken service from blocking the game forever.
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
            while std::time::Instant::now() < deadline {
                std::thread::sleep(std::time::Duration::from_millis(150));
                if QueryServiceStatus(service, &mut status).is_err() {
                    break;
                }
                if status.dwCurrentState == SERVICE_RUNNING {
                    break;
                }
                if status.dwCurrentState != SERVICE_START_PENDING {
                    break;
                }
            }
            // The host reports RUNNING just before the per-user helper is
            // ready; give that helper a moment so the game's first social
            // request does not race it.
            if status.dwCurrentState == SERVICE_RUNNING {
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
        }
        let _ = CloseServiceHandle(service);
        let _ = CloseServiceHandle(manager);
    }
}

/// Whether the automatic run may call legendary `sync-saves` for this title.
///
/// A partner cloud owns the saves of EA App, Ubisoft Connect and Rockstar
/// titles, and legendary refuses an app it did not install with "Game not
/// installed", so the run would only report a failure the player cannot fix.
pub(super) fn epic_cloud_sync_allowed(
    installed_by_legendary: bool,
    catalog: Option<&serde_json::Value>,
) -> bool {
    installed_by_legendary
        && !catalog.is_some_and(crate::legendary::import_installed::is_companion_launcher_game)
}

pub(super) async fn spawn_launched(
    app: &AppHandle,
    bin: &PathBuf,
    app_name: &str,
    extra_args: &[&str],
) -> Result<(), String> {
    let config = crate::legendary::skip::default_config_dir();
    let installed_games = crate::legendary::cache::read_installed(&config);
    let installed_entry = installed_games.iter().find(|g| g.app_name == app_name);

    let meta_path = config.join("metadata").join(format!("{app_name}.json"));
    let catalog = std::fs::read_to_string(&meta_path)
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
    let game_title = installed_entry
        .map(|g| g.title.clone())
        .filter(|t| !t.trim().is_empty())
        .or_else(|| {
            catalog
                .as_ref()
                .and_then(|v| v.get("app_title").and_then(|t| t.as_str()))
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| app_name.to_string());

    // Rockstar closes the game when its parent is not Epic. With the Epic Games
    // Launcher installed, Epic starts the existing install; without it, the
    // relay copy of this binary does the same job (see `epic_shim`). Only when
    // neither is possible does the launcher say what is missing.
    let needs_epic = installed_entry.is_some_and(needs_epic_handoff);
    let epic_handoff = if needs_epic {
        crate::legendary::import_installed::epic_launcher_executable()
    } else {
        None
    };
    let relay = if needs_epic && epic_handoff.is_none() {
        crate::epic_shim::ensure_wrapper_copy(&crate::legendary::paths::bin_dir(app))
    } else {
        None
    };
    if needs_epic && epic_handoff.is_none() && relay.is_none() {
        return Err(format!("@t:dl.needsEpicLauncher\u{1f}{game_title}"));
    }

    if let Some(epic_exe) = epic_handoff.as_ref() {
        if let Some(entry) = installed_entry {
            crate::legendary::import_installed::bind_existing_install(
                app_name,
                Path::new(&entry.install_path),
            );
        }
        let uri = format!("com.epicgames.launcher://apps/{app_name}?action=launch&silent=true");
        let _ = tokio::process::Command::new(epic_exe).arg(uri).spawn();
    }

    let mut cmd = if epic_handoff.is_some() {
        // Epic stays open after the game exits, so it is not the process we wait on.
        let mut cmd = tokio::process::Command::new("cmd");
        cmd.args(["/C", "exit", "0"]);
        cmd
    } else {
        let mut cmd = tokio::process::Command::new(bin);
        cmd.arg("launch").arg(app_name);
        cmd
    };

    // Linux/macOS: the compatibility manager picks the Wine/Proton wrapper and
    // prefix. On Windows this is an empty spec and the old path is untouched.
    // With layers enabled, create the prefix first so the first launch already
    // gets DXVK/VKD3D instead of waiting for the second.
    crate::compat::prepare_prefix_for_launch(app, app_name).await;
    let compat = crate::compat::launch_spec(app, app_name);

    // Per-game wrapper + environment variables (applied to legendary so the
    // launched game inherits them).
    let cfgs = crate::legendary::commands::load_all_game_custom_configs();
    if epic_handoff.is_none() {
        let cfg = cfgs.get(app_name);
        let custom_wrapper = cfg
            .and_then(|c| c.wrapper.as_deref())
            .map(str::trim)
            .filter(|w| !w.is_empty());
        if let Some(wrapper) = custom_wrapper {
            cmd.arg("--wrapper").arg(wrapper);
        } else if let Some(wrapper) = compat.wrapper_command() {
            cmd.arg("--wrapper").arg(wrapper);
        } else if let Some(relay_exe) = relay.as_ref() {
            // No wrapper of the user's own: the relay copy stands in for the
            // Epic Games Launcher, which Rockstar wants in the parent chain.
            // legendary passes the wrapper through `shlex`, which eats the
            // backslashes of a bare Windows path ("C:UsersEfe..."), so it has
            // to arrive quoted.
            cmd.arg("--wrapper")
                .arg(format!("\"{}\"", relay_exe.display()));
        }
        // Compatibility env first, then the game's own vars: an explicit
        // per-game override must win over the runner default.
        for (key, value) in &compat.env {
            cmd.env(key, value);
        }
        if let Some(envs) = cfg.and_then(|c| c.env_vars.as_ref()) {
            for (key, value) in envs {
                if !key.trim().is_empty() {
                    cmd.env(key.trim(), value);
                }
            }
        }

        for arg in extra_args {
            cmd.arg(arg);
        }
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    if epic_handoff.is_none() && !extra_args.contains(&"--offline") {
        ensure_eos_service().await;
    }
    crate::companion::note_client_launch("epic");
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;

    let install_path: Option<PathBuf> = installed_entry
        .map(|g| PathBuf::from(&g.install_path))
        .filter(|p| p.exists());

    let main_executable = installed_entry.map(|g| g.executable.as_str());

    let candidate_exes = if let Some(ref ip) = install_path {
        discover_game_executables(ip, main_executable)
    } else {
        let mut v = Vec::new();
        if let Some(me) = main_executable {
            let name = Path::new(me)
                .file_name()
                .and_then(|f| f.to_str())
                .unwrap_or(me);
            if !name.is_empty() {
                v.push(name.to_lowercase());
            }
        }
        v
    };

    crate::legendary::screenshots::set_active_running_game(
        app_name,
        &game_title,
        install_path.clone(),
        candidate_exes.clone(),
    );

    // Early-crash check in the first 2.5 seconds (only errors on a non-zero exit with no running process)
    let early_failure =
        match tokio::time::timeout(std::time::Duration::from_millis(2500), child.wait()).await {
            Ok(Ok(st)) if !st.success() => {
                if !is_game_process_running(install_path.as_deref(), &candidate_exes) {
                    Some(format!("@t:dl.launchFailedCode\u{1f}{:?}", st.code()))
                } else {
                    None
                }
            }
            Ok(Err(e)) => {
                if !is_game_process_running(install_path.as_deref(), &candidate_exes) {
                    Some(e.to_string())
                } else {
                    None
                }
            }
            _ => None,
        };

    if let Some(err) = early_failure {
        crate::legendary::screenshots::clear_active_running_game(app_name);
        let _ = app.emit(
            "game-status",
            serde_json::json!({
                "id": app_name,
                "running": false,
            }),
        );
        return Err(err);
    }

    // Game launched! Move the UI into the "Playing..." state
    let _ = app.emit(
        "game-status",
        serde_json::json!({
            "id": app_name,
            "running": true,
        }),
    );

    let app_bg = app.clone();
    let app_name_bg = app_name.to_string();
    let bin_bg = bin.clone();
    let install_path_bg = install_path;
    let candidate_exes_bg = candidate_exes;
    // Decided before the monitor starts so the exit path does not launch a CLI
    // run that can only fail for a title another client owns.
    let epic_cloud = epic_cloud_sync_allowed(installed_entry.is_some(), catalog.as_ref());
    let start_time = std::time::Instant::now();
    let start_system_time = std::time::SystemTime::now();

    tokio::spawn(async move {
        let mut child = child;
        let mut child_finished = false;
        let mut game_detected = false;
        let mut consecutive_not_found = 0;
        let mut last_heartbeat = std::time::Instant::now();

        loop {
            tokio::time::sleep(std::time::Duration::from_millis(1500)).await;

            if !child_finished {
                match child.try_wait() {
                    Ok(Some(_)) => {
                        child_finished = true;
                    }
                    Ok(None) => {}
                    Err(_) => {
                        child_finished = true;
                    }
                }
            }

            let proc_running =
                is_game_process_running(install_path_bg.as_deref(), &candidate_exes_bg);

            if proc_running || (!child_finished) {
                if !game_detected {
                    // Crash-safe session: keep a marker so a launcher restart
                    // can still recover this playtime.
                    crate::legendary::playtime_session::begin(&app_name_bg);
                }
                game_detected = true;
                if last_heartbeat.elapsed() >= std::time::Duration::from_secs(15) {
                    crate::legendary::playtime_session::heartbeat();
                    last_heartbeat = std::time::Instant::now();
                }
                consecutive_not_found = 0;
                continue;
            }

            // Neither the child nor the game process is visible
            if !game_detected {
                // Grace period: allow 20s for the EAC/splash screen or engine loading at startup
                if start_time.elapsed() < std::time::Duration::from_secs(20) {
                    continue;
                }
                // No process was caught within 20s and the child has exited
                break;
            } else {
                // The game was active before; to avoid false alarms during transitions,
                // wait for 3 consecutive checks (~4.5s) with no process found
                consecutive_not_found += 1;
                if consecutive_not_found >= 3 {
                    break;
                }
            }
        }

        // --- OYUN SONLANDI ---
        crate::legendary::screenshots::clear_active_running_game(&app_name_bg);
        // Opt-in: quit the Epic Games Launcher now that its session ended.
        if game_detected {
            crate::companion::close_client_if_enabled("epic");
        }
        let elapsed = start_time.elapsed().as_secs();
        let rec = if game_detected && elapsed >= 5 {
            match crate::legendary::playtime::record_session(&app_name_bg, elapsed) {
                Ok(record) => {
                    // The marker is only dropped once the live record exists;
                    // on a write failure the next start recovers the session.
                    crate::legendary::playtime_session::finish();
                    record
                }
                Err(_) => crate::legendary::playtime::get_game_playtime(&app_name_bg),
            }
        } else {
            crate::legendary::playtime::get_game_playtime(&app_name_bg)
        };

        // Automatically scan and organize new screenshots taken during play
        let clean_t = crate::legendary::screenshots::clean_folder_name(&app_name_bg);
        let new_shots =
            crate::legendary::screenshots::scan_new_captures_for_game(&clean_t, start_system_time);
        if !new_shots.is_empty() {
            let _ = app_bg.emit(
                "screenshots-updated",
                serde_json::json!({
                    "id": app_name_bg,
                    "count": new_shots.len(),
                }),
            );
        }

        refresh_main_window(&app_bg);
        let _ = app_bg.emit(
            "game-status",
            serde_json::json!({
                "id": app_name_bg,
                "running": false,
                "sessionSeconds": elapsed,
                "totalSeconds": rec.total_seconds,
                "sessionCount": rec.session_count,
                "lastPlayed": rec.last_played,
                "lastPlayedTimestamp": rec.last_played_timestamp,
            }),
        );

        // Auto Cloud Backup (WebDAV/Google Drive) if enabled in settings
        crate::cloud_backup::manager::trigger_auto_sync_on_exit(
            app_bg.clone(),
            app_name_bg.clone(),
        );

        // Cloud sync defaults on. The toggle lives in efxlve_game_settings.json
        // (camelCase). An older path looked at a file that was never written, so
        // legendary sync-saves never ran.
        let should_sync = crate::legendary::commands::load_all_game_custom_configs()
            .get(&app_name_bg)
            .and_then(|c| c.cloud_saves_enabled)
            .unwrap_or(true);

        // EA App, Ubisoft Connect and Rockstar titles sync through their own
        // cloud, and legendary only knows games it installed. Either case would
        // end in "Game not installed" instead of a real upload.
        if should_sync && epic_cloud {
            let save_path = crate::legendary::commands::resolve_save_path(&app_name_bg);
            // A title that only reached its menu may have created an empty save
            // folder. There is nothing to upload, and downloading here (after the
            // game closed) would be too late: stay quiet instead of reporting a
            // failed upload for an empty tree.
            let local_saves = save_path
                .as_deref()
                .is_some_and(|path| crate::legendary::backup::tree_has_save_files(Path::new(path)));
            if local_saves {
                let (success, message) = match crate::legendary::commands::run_cloud_sync(
                    &bin_bg,
                    &app_bg,
                    &app_name_bg,
                    save_path.as_deref(),
                )
                .await
                {
                    // The helper already folds the silent `-y` skip into `false`.
                    Ok((true, _)) => (true, String::new()),
                    Ok((false, text)) if crate::legendary::commands::sync_skipped(&text) => {
                        (false, "@t:manage.syncNoSavePath".to_string())
                    }
                    Ok((false, text)) => (false, short_error(&text)),
                    Err(e) => (false, e),
                };
                // The manual button records the time; without the same record here the
                // Manage panel keeps an old "Last synced" and the automatic upload
                // looks like it never ran.
                let synced_at = if success {
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis().to_string())
                        .unwrap_or_default();
                    crate::legendary::commands::update_game_last_cloud_sync(&app_name_bg, &now);
                    now
                } else {
                    String::new()
                };
                let _ = app_bg.emit(
                    "cloud-sync-complete",
                    serde_json::json!({
                        "id": app_name_bg,
                        "success": success,
                        "message": message,
                        "syncedAt": synced_at
                    }),
                );
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stub_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("efxlve-launch-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[cfg(windows)]
    #[test]
    fn rockstar_stubs_are_recognised_by_name_and_size() {
        let dir = stub_dir("rockstar");
        std::fs::write(dir.join("PlayGTA3.exe"), vec![0u8; 64]).expect("stub");
        assert!(is_rockstar_stub(&dir, "PlayGTA3.exe"));
        assert!(is_rockstar_stub(&dir, "playgta3.exe"));
        // The real binary, a stub that is not on disk, and huge files are not stubs.
        assert!(!is_rockstar_stub(&dir, "GTA3.exe"));
        assert!(!is_rockstar_stub(&dir, "PlayGTAV.exe"));
        let big = std::fs::File::create(dir.join("PlayGTASA.exe")).expect("big file");
        big.set_len(16 * 1024 * 1024).expect("sparse file");
        assert!(!is_rockstar_stub(&dir, "PlayGTASA.exe"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn redistributable_installers_are_not_game_executables() {
        let dir = stub_dir("redist");
        std::fs::create_dir_all(dir.join("Gameface").join("Binaries").join("Win64"))
            .expect("game bin");
        std::fs::create_dir_all(dir.join("Redistributables")).expect("redist");
        std::fs::create_dir_all(
            dir.join("Engine")
                .join("Extras")
                .join("Redist")
                .join("en-us"),
        )
        .expect("ue redist");
        std::fs::write(dir.join("PlayGTA3.exe"), vec![0u8; 64]).expect("stub");
        std::fs::write(
            dir.join("Gameface")
                .join("Binaries")
                .join("Win64")
                .join("LibertyCity.exe"),
            vec![0u8; 64],
        )
        .expect("game");
        std::fs::write(
            dir.join("Redistributables")
                .join("Rockstar-Games-Launcher.exe"),
            vec![0u8; 64],
        )
        .expect("launcher");
        std::fs::write(
            dir.join("Redistributables")
                .join("Social-Club-Setup.exe"),
            vec![0u8; 64],
        )
        .expect("setup");
        std::fs::write(
            dir.join("Engine")
                .join("Extras")
                .join("Redist")
                .join("en-us")
                .join("UE4PrereqSetup_x64.exe"),
            vec![0u8; 64],
        )
        .expect("ue");

        let exes = discover_game_executables(&dir, Some("PlayGTA3.exe"));
        assert!(exes.contains(&"playgta3.exe".to_string()));
        assert!(exes.contains(&"libertycity.exe".to_string()));
        assert!(!exes.contains(&"rockstar-games-launcher.exe".to_string()));
        assert!(!exes.contains(&"social-club-setup.exe".to_string()));
        assert!(!exes.contains(&"ue4prereqsetup_x64.exe".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bundled_launchers_never_match_by_name() {
        assert!(shared_host_exe("rockstar-games-launcher.exe"));
        assert!(shared_host_exe("social-club-setup.exe"));
    }

    #[test]
    fn the_sibling_stub_check_still_finds_the_real_binary() {
        let dir = stub_dir("sibling");
        std::fs::write(dir.join("PlayRDR2.exe"), vec![0u8; 64]).expect("stub");
        std::fs::write(dir.join("RDR2.exe"), vec![0u8; 4096]).expect("real");
        assert_eq!(
            direct_game_exe(&dir, "PlayRDR2.exe"),
            Some("RDR2.exe".to_string())
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn installed_game(
        app_name: &str,
        install_path: &Path,
        executable: &str,
    ) -> crate::legendary::models::InstalledGame {
        serde_json::from_value(serde_json::json!({
            "app_name": app_name,
            "install_path": install_path.to_string_lossy(),
            "title": "Test Title",
            "executable": executable,
        }))
        .expect("installed game")
    }

    #[test]
    fn a_closed_game_never_refreshes_a_minimized_or_hidden_launcher() {
        assert!(should_refresh_main_window(true, false, false, false));
        assert!(!should_refresh_main_window(false, false, false, false));
        assert!(!should_refresh_main_window(true, true, false, false));
        assert!(!should_refresh_main_window(true, false, true, false));
        assert!(!should_refresh_main_window(true, false, false, true));
    }

    #[test]
    fn rockstar_stub_titles_are_flagged_for_the_epic_handoff() {
        let dir = stub_dir("handoff");
        std::fs::write(dir.join("PlayGTA3.exe"), vec![0u8; 64]).expect("stub");
        assert!(needs_epic_handoff(&installed_game(
            "Sugar",
            &dir,
            "PlayGTA3.exe"
        )));
        // A title that starts its own binary never needs the handoff.
        std::fs::write(dir.join("Game.exe"), vec![0u8; 64]).expect("exe");
        assert!(!needs_epic_handoff(&installed_game(
            "Other", &dir, "Game.exe"
        )));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
