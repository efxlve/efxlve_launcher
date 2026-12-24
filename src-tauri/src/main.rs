// Prevents an extra console window from opening on Windows.
#![windows_subsystem = "windows"]

mod child_webview;
mod cloud_backup;
mod clock;
mod comet;
mod custom_games;
mod compat;
mod companion;
mod controller;
mod controller_bridge;
mod couch_pointer;
mod discord_access;
mod discord_host;
mod webview_power;
mod web_apps;
#[cfg_attr(not(debug_assertions), allow(dead_code))]
mod discord_rpc;
mod discord_sdk;
mod download_limit;
mod download_log;
mod eos;
mod egl_removal;
mod exophase;
mod file_dialog;
mod epic_shim;
mod feedback;
mod gogdl;
mod guides;
mod heartbeat;
mod launchers;
mod launch_args;
mod legendary;
mod lookup_cache;
mod ludusavi;
mod media_archive;
mod nile;
mod notes;
mod net_diag;
mod igdb;
mod image_cache;
mod itch;
mod keep_awake;
mod perf;
mod pc_check;
mod power;
mod release_calendar;
#[cfg(test)]
mod restore_cli;
#[cfg(windows)]
mod portable;
mod task_manager;
mod game_running;
mod game_match;
mod presence;
mod profile_screenshot;
mod retroachievements;
mod shared_library;
mod slug;
mod steam;
mod store_label;
mod steam_art;
mod steam_auth;
mod taskbar_badge;
mod steam_running;
mod steam_session;
mod steam_watch;
mod storage_usage;
mod upscalers;
mod notif_overlay;
mod overlay;
mod spotify;
mod spotify_host;
mod store_host;
mod youtube_host;
mod pip_unlock_pill;
mod youtube_pip;
mod media_bus;
mod store_theme;
mod system_media;
mod vault_id;
mod wallpaper_glass;
mod window_state;
mod winreg;

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub struct AppState {
    pub epic_dl: Mutex<legendary::transfers::EpicDlState>,
}

/// Game requested on the command line (`--launch <app>`), consumed once by the UI.
pub struct PendingLaunch(pub Mutex<Option<String>>);

/// Reads `--launch <app>` / `--launch=<app>` from the process arguments.
fn parse_launch_arg(args: impl Iterator<Item = String>) -> Option<String> {
    let mut args = args.peekable();
    while let Some(arg) = args.next() {
        if arg == "--launch" {
            return args.next().filter(|v| !v.trim().is_empty());
        }
        if let Some(value) = arg.strip_prefix("--launch=") {
            let value = value.trim().trim_matches('"');
            if !value.is_empty() {
                return Some(value.to_string());
            }
        }
    }
    None
}

/// Returns the pending `--launch` game once, then clears it.
#[tauri::command]
fn epic_take_pending_launch(state: tauri::State<'_, PendingLaunch>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

#[cfg(test)]
mod launch_arg_tests {
    use super::parse_launch_arg;

    fn parse(args: &[&str]) -> Option<String> {
        parse_launch_arg(args.iter().map(|s| s.to_string()))
    }

    #[test]
    fn reads_launch_argument_in_both_forms() {
        assert_eq!(parse(&["--launch", "Sugar"]), Some("Sugar".into()));
        assert_eq!(parse(&["--launch=Sugar"]), Some("Sugar".into()));
        assert_eq!(parse(&["--launch=\"Sugar\""]), Some("Sugar".into()));
        assert_eq!(
            parse(&["--other", "--launch", "Sugar", "--x"]),
            Some("Sugar".into())
        );
    }

    #[test]
    fn ignores_missing_or_empty_values() {
        assert_eq!(parse(&[]), None);
        assert_eq!(parse(&["--launch"]), None);
        assert_eq!(parse(&["--launch", "  "]), None);
        assert_eq!(parse(&["--launch="]), None);
        assert_eq!(parse(&["--launcher", "x"]), None);
    }
}

#[cfg(test)]
mod run_marker_tests {
    use super::{parse_run_marker, restarted_by_update, PreviousRun};

    #[test]
    fn reads_a_versioned_marker() {
        let previous = parse_run_marker("0.1.42\n1720000000\n");
        assert_eq!(previous.version.as_deref(), Some("0.1.42"));
        assert_eq!(previous.started, Some(1_720_000_000));
    }

    #[test]
    fn reads_a_marker_written_before_the_version_line() {
        let previous = parse_run_marker(" 1720000000 ");
        assert_eq!(previous.version, None);
        assert_eq!(previous.started, Some(1_720_000_000));
    }

    #[test]
    fn a_version_change_is_an_update_restart() {
        let previous = parse_run_marker("0.0.1\n10");
        assert!(restarted_by_update(&previous, false));
    }

    #[test]
    fn a_reinstall_counts_as_an_update_restart() {
        let previous = PreviousRun {
            version: Some(env!("CARGO_PKG_VERSION").into()),
            started: Some(10),
        };
        assert!(!restarted_by_update(&previous, false));
        assert!(restarted_by_update(&previous, true));
    }
}

#[cfg(test)]
mod webview_recovery_tests {
    use super::{clear_cache_dirs, WEBVIEW_CACHE_DIRS};

    #[test]
    fn cache_recovery_keeps_cookies_and_local_storage() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-webview-recovery-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_nanos())
                .unwrap_or(0)
        ));
        let profile = root.join("EBWebView");
        let cache = profile.join("Default").join("Cache");
        let cookies = profile.join("Default").join("Network").join("Cookies");
        let storage = profile
            .join("Default")
            .join("Local Storage")
            .join("leveldb");
        std::fs::create_dir_all(&cache).unwrap();
        std::fs::create_dir_all(&storage).unwrap();
        std::fs::create_dir_all(cookies.parent().unwrap()).unwrap();
        std::fs::write(cache.join("data_0"), b"cache").unwrap();
        std::fs::write(&cookies, b"cookies").unwrap();
        std::fs::write(storage.join("CURRENT"), b"storage").unwrap();

        assert!(clear_cache_dirs(&profile) >= 1);
        assert!(!cache.exists(), "the broken cache must be removed");
        assert!(cookies.is_file(), "cookie recovery must keep store sign-ins");
        assert!(
            storage.join("CURRENT").is_file(),
            "localStorage must survive the recovery"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn recovery_never_targets_a_session_database() {
        for path in WEBVIEW_CACHE_DIRS {
            let lower = path.to_ascii_lowercase();
            assert!(!lower.contains("cookies"), "cookie database in {path}");
            assert!(!lower.contains("local storage"), "localStorage in {path}");
            assert!(!lower.contains("indexeddb"), "IndexedDB in {path}");
            assert!(!lower.contains("session storage"), "sessionStorage in {path}");
        }
    }
}

/// When set, closing the window hides it to the system tray instead of quitting
/// so downloads keep running in the background. On by default; the frontend
/// applies the stored preference once it boots.
pub struct TrayPref {
    pub minimize_to_tray: std::sync::atomic::AtomicBool,
}

impl Default for TrayPref {
    fn default() -> Self {
        Self {
            minimize_to_tray: std::sync::atomic::AtomicBool::new(true),
        }
    }
}

/// Path of the current-run marker, plus whether the previous run left one.
pub struct RunMarker {
    pub path: Option<std::path::PathBuf>,
    pub recovery: bool,
    /// Offer the feedback dialog only for a crash in the first seconds. A
    /// force-kill or an updater restart after a long session leaves the marker
    /// too, but it is not a crash worth interrupting the next launch for.
    pub prompt: bool,
}

/// What the previous launch recorded in `run.marker`.
///
/// The first line is the version that wrote it, the second the start time in
/// seconds. A marker from before the version line is only the start time.
#[derive(Debug, Default, PartialEq, Eq)]
struct PreviousRun {
    version: Option<String>,
    started: Option<u64>,
}

fn parse_run_marker(text: &str) -> PreviousRun {
    let text = text.trim();
    if let Ok(started) = text.parse::<u64>() {
        return PreviousRun {
            version: None,
            started: Some(started),
        };
    }
    let mut lines = text.lines();
    let version = lines.next().map(str::trim).filter(|line| !line.is_empty());
    let started = lines.next().and_then(|line| line.trim().parse().ok());
    PreviousRun {
        version: version.map(str::to_string),
        started,
    }
}

/// Whether the previous run ended because the launcher was replaced.
///
/// The Windows updater exits with `std::process::exit`, so `RunEvent::Exit`
/// never clears the run marker; reading it as a crash made every update grow
/// the crash streak and eventually quarantined the WebView2 profile, which
/// also holds the localStorage settings. A version change identifies the
/// update, and `installer_newer` covers the first update to a build that
/// writes the version line plus a reinstall of the same version.
fn restarted_by_update(previous: &PreviousRun, installer_newer: bool) -> bool {
    let version_changed = previous
        .version
        .as_deref()
        .is_some_and(|version| version != env!("CARGO_PKG_VERSION"));
    version_changed || installer_newer
}

/// True when the installer wrote its files after the previous run started.
/// NSIS writes `uninstall.exe` on every install, including a silent update.
#[cfg(windows)]
fn installer_wrote_since(started: u64) -> bool {
    let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::Path::to_path_buf))
    else {
        return false;
    };
    let Ok(modified) = std::fs::metadata(dir.join("uninstall.exe"))
        .and_then(|meta| meta.modified())
    else {
        return false;
    };
    modified
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() > started)
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn installer_wrote_since(_started: u64) -> bool {
    false
}

#[tauri::command]
fn app_set_minimize_to_tray(enabled: bool, state: tauri::State<'_, TrayPref>) {
    state
        .minimize_to_tray
        .store(enabled, std::sync::atomic::Ordering::Relaxed);
}

/// Epic/Legendary settings (`<app_data>/settings.json`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EpicSettings {
    #[serde(default)]
    pub install_dir: Option<String>,
    /// A legendary.exe the user picked in Settings. `None` uses the copy the
    /// launcher downloads, or a legendary already installed on the system.
    #[serde(default)]
    pub legendary_path: Option<String>,
    /// Default folder for GOG installs (empty = `%USERPROFILE%\Games\GOG`).
    #[serde(default)]
    pub gog_install_dir: Option<String>,
    #[serde(default)]
    pub network_profile: Option<String>,
    /// Epic download bandwidth cap in Mbit/s; absent or 0 means unlimited.
    /// Enforced by the loopback proxy in `download_limit`.
    #[serde(default)]
    pub download_limit_mbps: Option<f64>,
    #[serde(default)]
    pub offline_mode: Option<bool>,
    #[serde(default)]
    pub steamgrid_api_key: Option<String>,
    /// Steam Web API key (opt-in): unlocks achievement reading for Steam games.
    #[serde(default)]
    pub steam_api_key: Option<String>,
    #[serde(default)]
    pub presence_enabled: Option<bool>,
    #[serde(default)]
    pub presence_client_id: Option<String>,
    /// Preferred Epic CDN hostname for downloads (`--preferred-cdn`).
    #[serde(default)]
    pub preferred_cdn: Option<String>,
    /// Root folder for in-game screenshots (`None` = Pictures\Efxlve Screenshots).
    #[serde(default)]
    pub screenshot_dir: Option<String>,
    /// Games the user turned screenshot capture off for (F12 does nothing).
    #[serde(default)]
    pub screenshot_disabled_games: Vec<String>,
    /// When false the gallery skips the automatic store folders; the chosen
    /// folder and the user-added folders are still read.
    #[serde(default = "default_true")]
    pub screenshot_scan_all: bool,
    /// User-added folders the gallery should also read.
    #[serde(default)]
    pub screenshot_extra_roots: Vec<String>,
    /// Walk every subfolder of the chosen and added folders, not only the game
    /// folder one level down. On by default: a Steam backup keeps its captures
    /// several folders deep.
    #[serde(default = "default_true")]
    pub screenshot_scan_subfolders: bool,
    /// Automatic folders (`Videos\Captures`, Steam userdata, …) the user
    /// removed from the gallery's read list.
    #[serde(default)]
    pub screenshot_hidden_roots: Vec<String>,
    /// Run Comet (the GOG Communication Service) while a GOG game plays so
    /// in-game achievements unlock without the Galaxy client. On by default.
    #[serde(default)]
    pub gog_comet_enabled: Option<bool>,
    /// Start, install and update eligible EA games directly with the account
    /// token instead of handing them to the EA app. Experimental and off by
    /// default; the EA app remains the fallback for anti-cheat and legacy
    /// titles. `None` means the default was never changed.
    #[serde(default)]
    pub ea_direct_launch: Option<bool>,
    /// Base folder for EA installs (empty = `<home>/Games/EA`).
    #[serde(default)]
    pub ea_install_dir: Option<String>,
    /// Experimental Rockstar Games CDN downloads. Off by default; the normal
    /// install path hands the game to the Rockstar Games Launcher.
    #[serde(default)]
    pub rockstar_direct_enabled: Option<bool>,
    /// Base folder for experimental Rockstar direct installs.
    #[serde(default)]
    pub rockstar_install_dir: Option<String>,
    /// Experimental Battle.net CDN downloads. Off by default; the normal install
    /// path hands the game to the Battle.net client.
    #[serde(default)]
    pub battlenet_direct_enabled: Option<bool>,
    /// Base folder for experimental Battle.net direct installs.
    #[serde(default)]
    pub battlenet_install_dir: Option<String>,
    /// Experimental Xbox package downloads from Microsoft's CDN. Off by
    /// default; installing still goes through the Microsoft Store.
    #[serde(default)]
    pub xbox_direct_enabled: Option<bool>,
    /// Base folder for experimental Xbox package downloads.
    #[serde(default)]
    pub xbox_download_dir: Option<String>,
    /// Install eligible Ubisoft games from Ubisoft's CDN while handing launch
    /// to Ubisoft Connect (A2, on by default). Turning this off delegates
    /// installs to Ubisoft Connect and disables Demux calls (A1).
    #[serde(default)]
    pub ubi_direct_enabled: Option<bool>,
    /// Base folder for Ubisoft direct installs (empty = `<home>/Games/Ubisoft`).
    #[serde(default)]
    pub ubi_install_dir: Option<String>,
    /// Base folder for Amazon Games installs (empty = Nile's default).
    #[serde(default)]
    pub amazon_install_dir: Option<String>,
    /// Base folder for itch.io installs (empty = `<home>/Games/itch.io`).
    #[serde(default)]
    pub itch_install_dir: Option<String>,
    /// Install, update, verify and uninstall Steam games from the launcher
    /// (experimental). `None` follows readiness: Windows, Steam installed and a
    /// signed-in Accounts session; an explicit off keeps the `steam://`
    /// hand-off.
    #[serde(default)]
    pub steam_direct_enabled: Option<bool>,
    /// Linux/macOS compatibility manager: the runner used for new launches.
    #[serde(default)]
    pub compat_runner: Option<String>,
    /// Specific installed runner tag (empty = newest installed).
    #[serde(default)]
    pub compat_runner_tag: Option<String>,
    /// A runner outside the launcher's folder (Steam compatibilitytools.d,
    /// Lutris, a system Wine build). Empty = use the managed copy.
    #[serde(default)]
    pub compat_runner_path: Option<String>,
    /// False is the explicit "start like Windows" choice. `None` means the
    /// setting was never touched, so the first installed runner may be used.
    #[serde(default)]
    pub compat_runner_enabled: Option<bool>,
    /// Translation layers copied into a game's prefix before launch.
    /// Empty by default: enabling this changes how games render.
    #[serde(default)]
    pub compat_layers: Vec<String>,
    /// Root for per-game Wine/Proton prefixes.
    #[serde(default)]
    pub compat_prefix_dir: Option<String>,
    /// Prefer umu-launcher when it is installed (Linux).
    #[serde(default)]
    pub compat_umu_enabled: Option<bool>,
    #[serde(default = "default_true")]
    pub auto_desktop_shortcut: bool,
    /// Achievement notification preferences (`None` = on).
    #[serde(default)]
    pub achievement_notifications_enabled: Option<bool>,
    #[serde(default)]
    pub achievement_notifications_sound: Option<bool>,
    #[serde(default)]
    pub achievement_notifications_overlay: Option<bool>,
    /// Custom notification sound copied into the app data folder.
    #[serde(default)]
    pub achievement_notifications_sound_path: Option<String>,
    /// Original file name shown in Settings.
    #[serde(default)]
    pub achievement_notifications_sound_name: Option<String>,
    /// 0-100; applied to the custom sound in the launcher webview.
    #[serde(default)]
    pub achievement_notifications_volume: Option<u8>,
    /// How long the in-game notification card stays visible.
    #[serde(default)]
    pub achievement_notifications_duration_ms: Option<u64>,
    /// top-left, center-top, top-right, bottom-left, center-bottom or
    /// bottom-right.
    #[serde(default)]
    pub achievement_notifications_position: Option<String>,
    pub achievement_notifications_size: Option<String>,
    /// "rarity" colours the card by trophy tier; "gold" keeps the classic card;
    /// "launcher" follows the active theme.
    pub achievement_notifications_card_theme: Option<String>,
    /// One animation for the whole card: "minimal", "slide", "soft" or "pop".
    #[serde(default)]
    pub achievement_notifications_anim_style: Option<String>,
    /// Store keys ("steam", "epic", "gog", "ubisoft", "ea", "xbox", "custom")
    /// whose achievement notifications are muted.
    #[serde(default)]
    pub achievement_notifications_disabled_stores: Vec<String>,
    /// 0 = every unlock; 5/10/25 = only achievements at or below that global
    /// unlock rate. Stores without a rarity figure are never filtered out.
    #[serde(default)]
    pub achievement_notifications_min_rarity: Option<u8>,
    /// Capture the screen when a burst of achievements unlocks and save it to
    /// the game's screenshot folder. Off by default: it is a screen capture.
    #[serde(default)]
    pub achievement_unlock_screenshots: Option<bool>,
    /// Card opacity in percent (50-100, default 100).
    #[serde(default)]
    pub achievement_notifications_opacity: Option<u8>,
    /// Custom accent color hex (e.g. "#00f0ff") when card_theme is "custom".
    #[serde(default)]
    pub achievement_notifications_custom_accent: Option<String>,
    /// Screen padding/inset offset in px (0-100, default 18).
    #[serde(default)]
    pub achievement_notifications_offset: Option<u32>,
    /// When true, hides the top rarity/count tag line on the card.
    #[serde(default)]
    pub achievement_notifications_hide_tag: Option<bool>,
    /// When true, hides the achievement description text (spoiler/minimalist).
    #[serde(default)]
    pub achievement_notifications_hide_desc: Option<bool>,
    /// Optional separate sound path for Rare (Tier 3) / Platinum (Tier 4) unlocks.
    #[serde(default)]
    pub achievement_notifications_rare_sound_path: Option<String>,
    #[serde(default)]
    pub achievement_notifications_rare_sound_name: Option<String>,
    /// When true, renders an animated set progress bar across the bottom of the card.
    #[serde(default)]
    pub achievement_notifications_show_progress: Option<bool>,
    /// RetroAchievements username; paired with the web API key below. The key
    /// is write-only: the frontend only ever learns whether one is stored.
    #[serde(default)]
    pub ra_username: Option<String>,
    #[serde(default)]
    pub ra_api_key: Option<String>,
    /// Public Exophase username, profile URL or numeric player id. The profile
    /// is read-only and public; no token is stored.
    #[serde(default)]
    pub exophase_username: Option<String>,
    /// Whether the Profile > Exophase tab is shown. `None` keeps it visible for
    /// settings written before the switch existed.
    #[serde(default)]
    pub exophase_enabled: Option<bool>,
    /// Route the embedded Discord page through the on-demand ByeDPI relay on
    /// Windows when the network blocks Discord (poisoned DNS + SNI DPI). Off by
    /// default; WebView2 proxy switches are read at startup, so a change takes
    /// effect on the next launcher start.
    #[serde(default)]
    pub discord_access_enabled: Option<bool>,
    /// Selected ByeDPI desync strategy profile id (allowlisted in `discord_access::byedpi`).
    #[serde(default)]
    pub discord_access_profile: Option<String>,
}

fn default_true() -> bool {
    true
}

/// Concurrent download workers for a network profile. Epic passes the count to
/// legendary, GOG to gogdl, so both stores share one meaning.
pub fn profile_workers(profile: Option<&str>) -> Option<&'static str> {
    match profile {
        Some("max") => Some("32"),
        Some("low") => Some("2"),
        Some("balanced") => Some("8"),
        _ => None,
    }
}

fn settings_file(app: &AppHandle) -> std::path::PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("settings.json")
}

pub fn load_settings(app: &AppHandle) -> EpicSettings {
    std::fs::read_to_string(settings_file(app))
        .ok()
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_default()
}

pub fn save_settings(app: &AppHandle, s: &EpicSettings) {
    let path = settings_file(app);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(data) = serde_json::to_string_pretty(s) else {
        return;
    };
    // Write aside, then replace, so a crash mid-write cannot leave a truncated file.
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, &data).is_err() {
        return;
    }
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::write(&path, data);
        let _ = std::fs::remove_file(&tmp);
    }
}

#[tauri::command]
fn library_dir(app: AppHandle) -> String {
    app.path()
        .app_data_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "unknown".into())
}

/// Opens a folder in the file manager.
/// Note: Rust is used directly instead of the opener plugin, so no capability
/// scope issues occur and every drive is supported.
#[tauri::command]
fn open_folder(path: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(path.trim());
    if !p.is_dir() {
        return Err("@t:win.folderNotFound".to_string());
    }
    open_in_file_manager(&p)?;
    Ok("@t:win.folderOpened".to_string())
}

/// Spawns the platform file manager for an existing folder. Shared by the
/// generic command and the Cloud settings "open folder" button.
pub(crate) fn open_in_file_manager(path: &std::path::Path) -> Result<(), String> {
    #[cfg(windows)]
    let res = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg(path).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let res = std::process::Command::new("xdg-open").arg(path).spawn();
    res.map(|_| ())
        .map_err(|e| format!("@t:win.folderOpenFailed\u{1f}{e}"))
}

/// Best-effort scan of a game's install directory for the EOS SDK runtime.
/// Only called when a game detail view opens; the frontend caches the result.
/// Runs on a blocking thread so a slow HDD walk never stalls the UI.
#[tauri::command]
async fn epic_detect_eos(install_path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || detect_eos_blocking(&install_path))
        .await
        .unwrap_or(false)
}

fn detect_eos_blocking(install_path: &str) -> bool {
    fn scan(dir: &std::path::Path, depth: u32, budget: &mut u32) -> bool {
        if depth == 0 || *budget == 0 {
            return false;
        }
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        let mut subdirs = Vec::new();
        for entry in entries.flatten() {
            *budget = budget.saturating_sub(1);
            if *budget == 0 {
                return false;
            }
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                if name == "epiconlineservices" {
                    return true;
                }
                subdirs.push(entry.path());
            } else if name.starts_with("eossdk") && name.ends_with(".dll") {
                return true;
            }
        }
        for d in subdirs {
            if scan(&d, depth - 1, budget) {
                return true;
            }
        }
        false
    }

    let root = std::path::Path::new(install_path.trim());
    if !root.is_dir() {
        return false;
    }
    // Fast path for the common Unreal layouts before the bounded walk.
    for rel in [
        "Engine/Binaries/ThirdParty/EOSSDK/Win64/EOSSDK-Win64-Shipping.dll",
        "Engine/Binaries/ThirdParty/EOSSDK/Win32/EOSSDK-Win32-Shipping.dll",
    ] {
        if root.join(rel).is_file() {
            return true;
        }
    }
    let mut budget = 6000u32;
    scan(root, 5, &mut budget)
}

#[tauri::command]
fn app_minimize(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    // "The window closed by itself" was a minimize the user did not ask for;
    // name the caller in the log so the next report says which feature did it.
    USER_HIDDEN_OR_MINIMIZED.store(true, std::sync::atomic::Ordering::Relaxed);
    perf::write_line_global("win: minimize requested by the interface");
    window.minimize().map_err(|e| e.to_string())
}

/// Opt-in "bring launcher to front when a game closes" action from the UI.
#[tauri::command]
fn app_restore_window(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    let _ = window.unminimize();
    let _ = window.show();
    window.set_focus().map_err(|e| e.to_string())
}

/// Set when the UI asks for an explicit restart; `RunEvent::Exit` spawns the
/// fresh instance after cleanup completes and the single-instance lock closes.
static RESTART_ON_EXIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Cleanly exits the launcher and launches a fresh instance once shutdown
/// finishes (removing `run.marker`, stopping helpers and releasing the
/// single-instance mutex so the new process is never rejected as a duplicate).
#[tauri::command]
fn app_restart(app: AppHandle) -> Result<(), String> {
    tauri::process::current_binary(&app.env())
        .or_else(|_| std::env::current_exe())
        .map_err(|error| error.to_string())?;
    if RESTART_ON_EXIT.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return Ok(());
    }
    window_state::flush(&app);
    perf::write_line_global("boot: restart requested");
    app.exit(0);
    Ok(())
}

/// Starts the native window drag from the HTML window bar. The bar does not
/// use `data-tauri-drag-region`; on Windows that becomes a caption click whose
/// state can outlive a modal or an HMR reload and swallow the top strip.
#[tauri::command]
fn app_start_drag(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    window.start_dragging().map_err(|e| e.to_string())
}

/// HKCU Run entry that opens the launcher at sign-in.
const AUTOSTART_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_VALUE: &str = "EfxlveLauncher";

#[tauri::command]
fn app_get_autostart() -> bool {
    winreg::query(AUTOSTART_KEY, Some(AUTOSTART_VALUE)).is_some()
}

#[tauri::command]
fn app_set_autostart(enabled: bool) -> Result<(), String> {
    if !enabled {
        let _ = winreg::delete_value(AUTOSTART_KEY, AUTOSTART_VALUE);
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Quoted so a path with spaces stays one argument for Windows.
    let data = format!("\"{}\"", exe.to_string_lossy());
    if winreg::set_string(AUTOSTART_KEY, AUTOSTART_VALUE, &data) {
        Ok(())
    } else {
        Err("@t:settings.autostartFailed".into())
    }
}

#[tauri::command]
fn app_toggle_maximize(app: AppHandle) -> Result<bool, String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn app_is_maximized(app: AppHandle) -> Result<bool, String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    window.is_maximized().map_err(|e| e.to_string())
}

/// Parses the theme's `--bg` value. Invalid input is ignored rather than
/// failing a theme switch: the webview already painted the right surface.
fn parse_hex_color(value: &str) -> Option<tauri::window::Color> {
    let hex = value.trim().trim_start_matches('#');
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |range: std::ops::Range<usize>| u8::from_str_radix(&hex[range], 16).ok();
    Some(tauri::window::Color(
        channel(0..2)?,
        channel(2..4)?,
        channel(4..6)?,
        255,
    ))
}

/// Keeps the native window surface in step with light, OLED and custom themes
/// so resizing never reveals the startup colour around the webview.
#[tauri::command]
fn app_set_background_color(app: AppHandle, color: String) -> Result<(), String> {
    if let Some(color) = parse_hex_color(&color) {
        let window = app
            .get_webview_window("main")
            .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
        window
            .set_background_color(Some(color))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod background_color_tests {
    use super::parse_hex_color;

    #[test]
    fn parses_theme_hex_colours() {
        let color = parse_hex_color("#0a141e").expect("valid colour");
        assert_eq!((color.0, color.1, color.2, color.3), (10, 20, 30, 255));
    }

    #[test]
    fn ignores_malformed_colours() {
        assert!(parse_hex_color("").is_none());
        assert!(parse_hex_color("#12345").is_none());
        assert!(parse_hex_color("#gggggg").is_none());
    }
}

/// Windows 11 draws a 1 px border on borderless windows. Painting it black
/// only hid it on a pure-black edge; over full-screen cover art it became a
/// visible black line along the top of the screen. Ask DWM to remove the border.
#[cfg(windows)]
fn hide_accent_border(window: &tauri::Window) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut core::ffi::c_void,
            dw_attribute: u32,
            pv_attribute: *const core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    const DWMWA_BORDER_COLOR: u32 = 34;
    // DWMWA_COLOR_NONE (0xFFFFFFFE) removes the border instead of painting it.
    let color: u32 = 0xFFFF_FFFE;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd.0,
            DWMWA_BORDER_COLOR,
            &color as *const u32 as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

#[cfg(not(windows))]
fn hide_accent_border(_window: &tauri::Window) {}

#[cfg(windows)]
static WAS_MAXIMIZED_BEFORE_FULLSCREEN: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
fn set_fullscreen_native(window: &tauri::Window, enabled: bool) {
    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = raw_hwnd.0;
    let hwnd_isize = hwnd as isize;

    #[repr(C)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct MONITORINFO {
        cb_size: u32,
        rc_monitor: RECT,
        rc_work: RECT,
        flags: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn MonitorFromWindow(hwnd: isize, flags: u32) -> isize;
        fn GetMonitorInfoW(monitor: isize, info: *mut MONITORINFO) -> i32;
        fn SetWindowPos(
            hwnd: *mut core::ffi::c_void,
            insert_after: *mut core::ffi::c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn SetForegroundWindow(hwnd: *mut core::ffi::c_void) -> i32;
        fn BringWindowToTop(hwnd: *mut core::ffi::c_void) -> i32;
        fn GetWindowLongW(hwnd: *mut core::ffi::c_void, index: i32) -> i32;
        fn SetWindowLongW(hwnd: *mut core::ffi::c_void, index: i32, new_long: i32) -> i32;
    }

    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const HWND_TOPMOST: *mut core::ffi::c_void = -1isize as *mut core::ffi::c_void;
    const HWND_NOTOPMOST: *mut core::ffi::c_void = -2isize as *mut core::ffi::c_void;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    const GWL_STYLE: i32 = -16;
    const WS_MAXIMIZE: i32 = 0x01000000;
    const WS_THICKFRAME: i32 = 0x00040000;
    const WS_POPUP: i32 = -2147483648; // 0x80000000 as i32

    unsafe {
        if enabled {
            // Strip WS_MAXIMIZE and WS_THICKFRAME so DWM / DefWindowProc cannot clamp to rc_work.
            let mut style = GetWindowLongW(hwnd, GWL_STYLE);
            if (style & WS_MAXIMIZE) != 0 || (style & WS_THICKFRAME) != 0 {
                style &= !WS_MAXIMIZE;
                style &= !WS_THICKFRAME;
                style |= WS_POPUP;
                SetWindowLongW(hwnd, GWL_STYLE, style);
            }

            let hmon = MonitorFromWindow(hwnd_isize, MONITOR_DEFAULTTONEAREST);
            if hmon != 0 {
                let mut mi = MONITORINFO {
                    cb_size: std::mem::size_of::<MONITORINFO>() as u32,
                    rc_monitor: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    rc_work: RECT {
                        left: 0,
                        top: 0,
                        right: 0,
                        bottom: 0,
                    },
                    flags: 0,
                };
                if GetMonitorInfoW(hmon, &mut mi) != 0 {
                    let x = mi.rc_monitor.left;
                    let y = mi.rc_monitor.top;
                    let w = mi.rc_monitor.right - mi.rc_monitor.left;
                    let h = mi.rc_monitor.bottom - mi.rc_monitor.top;
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        x,
                        y,
                        w,
                        h,
                        SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                    );
                    SetForegroundWindow(hwnd);
                    BringWindowToTop(hwnd);
                }
            }
        } else {
            let mut style = GetWindowLongW(hwnd, GWL_STYLE);
            style |= WS_THICKFRAME;
            SetWindowLongW(hwnd, GWL_STYLE, style);

            let _ = SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );
        }
    }
}

#[cfg(not(windows))]
fn set_fullscreen_native(_window: &tauri::Window, _enabled: bool) {}

#[tauri::command]
fn app_set_fullscreen(app: AppHandle, enabled: bool) -> Result<bool, String> {
    // Controller auto-fullscreen calls this soon after boot. A panic here used
    // to unwind through Tauri's IPC callback and abort the whole process, which
    // looked like the launcher closing by itself. Keep the failure local.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        set_fullscreen_mode(&app, enabled)
    }))
    .unwrap_or_else(|_| Err("fullscreen failed".to_string()))
}

/// Applies the launcher's own full screen state to the main window. Shared with
/// an embedded page that takes the window full screen for its own player.
pub(crate) fn set_fullscreen_mode(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;

    if enabled {
        #[cfg(windows)]
        {
            let is_max = window.is_maximized().unwrap_or(false);
            WAS_MAXIMIZED_BEFORE_FULLSCREEN.store(is_max, std::sync::atomic::Ordering::Relaxed);
            if is_max {
                let _ = window.unmaximize();
            }
        }

        window.set_fullscreen(true).map_err(|e| e.to_string())?;
        hide_accent_border(&window);
        set_fullscreen_native(&window, true);
        let win = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            set_fullscreen_native(&win, true);
            tokio::time::sleep(std::time::Duration::from_millis(140)).await;
            set_fullscreen_native(&win, true);
        });
    } else {
        set_fullscreen_native(&window, false);
        window.set_fullscreen(false).map_err(|e| e.to_string())?;
        hide_accent_border(&window);

        #[cfg(windows)]
        {
            if WAS_MAXIMIZED_BEFORE_FULLSCREEN.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = window.maximize();
            }
        }

        let win = window.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
            set_fullscreen_native(&win, false);
        });
    }

    Ok(enabled)
}

#[tauri::command]
fn app_close(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    window.close().map_err(|e| e.to_string())
}

fn has_active_download(app: &AppHandle) -> bool {
    let epic = app
        .state::<AppState>()
        .epic_dl
        .lock()
        .map(|state| state.active.is_some())
        .unwrap_or(false)
        || legendary::transfers::exclusive_active();
    let gog = gogdl::transfers::GOG_DL_STATE
        .lock()
        .map(|state| {
            state
                .as_ref()
                .and_then(|download| download.active_game_id.as_deref())
                .is_some()
        })
        .unwrap_or(false);
    let nile = nile::transfers::download_active();
    // A butlerd install/update/repair keeps `current_task` set for its lifetime.
    // A held lock is momentary; treat it as busy so a close cannot race it.
    let itch = match app
        .state::<itch::daemon::ItchState>()
        .current_task
        .try_lock()
    {
        Ok(task) => task.is_some(),
        Err(_) => true,
    };
    let ubisoft = companion::ubi_direct_downloading();
    let companion_direct = companion::companion_direct_downloads_active();
    let steam_direct = steam::direct_downloading();
    epic || gog || nile || itch || ubisoft || companion_direct || steam_direct
}

/// True while any game is running. Closing the window must keep the screenshot
/// hotkey and the overlay alive for it.
fn has_running_game() -> bool {
    legendary::screenshots::has_running_game()
}

/// True while a session this launcher started is still running. An explicit
/// tray quit keeps the window alive only for it, not for a Steam client launch.
fn has_launcher_session() -> bool {
    legendary::screenshots::has_launcher_session()
}

#[tauri::command]
fn app_set_decorations(app: AppHandle, decorations: bool) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    window
        .set_decorations(decorations)
        .map_err(|e| e.to_string())
}

/// Tray menu item handles so the frontend can localize their labels.
pub struct TrayItems {
    pub show: tauri::menu::MenuItem<tauri::Wry>,
    pub overlay: tauri::menu::MenuItem<tauri::Wry>,
    pub quit: tauri::menu::MenuItem<tauri::Wry>,
}

/// Sets the tray menu labels from the frontend (translated strings).
#[tauri::command]
fn app_set_tray_labels(
    show: String,
    overlay: String,
    quit: String,
    items: tauri::State<'_, TrayItems>,
) -> Result<(), String> {
    items.show.set_text(show).map_err(|e| e.to_string())?;
    items.overlay.set_text(overlay).map_err(|e| e.to_string())?;
    items.quit.set_text(quit).map_err(|e| e.to_string())?;
    Ok(())
}

/// Builds the system tray icon with a Show / Quit menu. Left click restores the
/// window; the tray keeps the app (and its downloads) alive while hidden.
fn build_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = MenuItem::with_id(app, "show", "Show", true, None::<&str>)?;
    let overlay = MenuItem::with_id(app, "overlay", "Overlay", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &overlay, &quit])?;
    app.manage(TrayItems {
        show: show.clone(),
        overlay: overlay.clone(),
        quit: quit.clone(),
    });

    TrayIconBuilder::new()
        .icon(app.default_window_icon().cloned().ok_or("no window icon")?)
        .tooltip("Efxlve Launcher")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(w) = app.get_window("main") {
                    USER_HIDDEN_OR_MINIMIZED.store(false, std::sync::atomic::Ordering::Relaxed);
                    perf::write_line_global("win: shown from the tray");
                    let _ = w.show();
                    let _ = w.set_focus();
                    set_main_view_suspended(app, false);
                }
            }
            "overlay" => crate::overlay::overlay_show(app.clone()),
            "quit" => {
                if has_active_download(app)
                    || has_launcher_session()
                    || cloud_backup::manager::is_sync_in_progress()
                {
                    // Keep the backend monitor, downloads, a launcher-started
                    // game session and an in-flight save transfer alive while
                    // hidden. A game the launcher only observed (Steam) does not
                    // block an explicit quit.
                    if let Some(w) = app.get_window("main") {
                        USER_HIDDEN_OR_MINIMIZED
                            .store(true, std::sync::atomic::Ordering::Relaxed);
                        perf::write_line_global(
                            "win: tray quit kept the app hidden for a download, game or save transfer",
                        );
                        let _ = w.hide();
                        set_main_view_suspended(app, true);
                    }
                } else {
                    perf::write_line_global("win: quit from the tray");
                    // A tray quit is clean even if the exit event is delayed.
                    if let Some(marker) = app.try_state::<RunMarker>() {
                        if let Some(path) = &marker.path {
                            let _ = std::fs::remove_file(path);
                        }
                    }
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_window("main") {
                    perf::write_line_global("win: shown from a tray click");
                    let _ = w.show();
                    let _ = w.set_focus();
                    set_main_view_suspended(app, false);
                }
            }
        })
        .build(app)?;
    Ok(())
}

/// Set once the app starts shutting down, so a deliberate close during the first
/// seconds is not mistaken for a failed webview.
static EXITING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// The last exit request is waiting for an in-flight save transfer. Once the
/// transfer finishes, this lets the programmatic exit through without asking
/// the guard again.
static EXIT_AFTER_SYNC: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static WAITING_FOR_SYNC: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
/// The longest an exit request may be delayed for a save transfer. A provider
/// that stops making progress must not trap the process.
const EXIT_SYNC_WAIT: std::time::Duration = std::time::Duration::from_secs(60);
/// The user minimized or sent the window to the tray during boot. The 5-second
/// boot watcher must not undo that deliberate action.
static USER_HIDDEN_OR_MINIMIZED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
/// True while the main shell's memory target is lowered.
static MAIN_MEMORY_LOW: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Parks or wakes the child storefront renderers with the window. The main
/// shell itself stays awake: WebView2 can recover a suspended controller that
/// owns child webviews by reloading the page, which resets the whole view. It
/// only lowers its memory target, which does not touch visibility or timers.
fn set_main_view_suspended(app: &tauri::AppHandle, suspended: bool) {
    if let Some(window) = app.get_window("main") {
        crate::store_host::set_store_views_suspended(&window, suspended);
    }
    crate::youtube_host::set_idle_suspended(app, suspended);
    crate::spotify_host::set_idle_suspended(app, suspended);
    crate::web_apps::set_idle_suspended(app, suspended);
    crate::discord_host::set_idle_suspended(app, suspended);
    if let Some(view) = app.get_webview("main") {
        if MAIN_MEMORY_LOW.swap(suspended, std::sync::atomic::Ordering::Relaxed) != suspended {
            if suspended {
                webview_power::lower_memory(&view);
                perf::write_line_global("win: shell memory target low");
            } else {
                webview_power::normal_memory(&view);
                perf::write_line_global("win: shell memory target normal");
            }
        }
    }
}
/// First instance's show-request event, so a second launch can reveal it even
/// when the window title lookup fails.
#[cfg(windows)]
static SHOW_EVENT: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
/// Set once this instance has its main window on screen. A second launch waits
/// on it to tell "still booting" from "alive with no window".
#[cfg(windows)]
static WINDOW_READY: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// Handle to `Local\EfxlveLauncherSingleInstanceMutex` so an explicit restart
/// can release the lock right before spawning the replacement process.
#[cfg(windows)]
static INSTANCE_MUTEX: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Creates one window declared in `tauri.conf.json`.
///
/// The config windows are built here rather than by the framework so a webview
/// that cannot start has somewhere to be reported; the manifest marks them
/// `"create": false` for that.
fn create_config_window(app: &tauri::App, label: &str) -> Result<(), String> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == label)
        .ok_or_else(|| format!("no `{label}` window in tauri.conf.json"))?
        .clone();
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)
        .map_err(|error| error.to_string())?
        .build()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Cache folders inside the WebView2 profile. Clearing these recovers a wedged
/// renderer while leaving the cookie and localStorage databases in place, so a
/// store sign-in is not lost when the launcher has to recover from a crash.
const WEBVIEW_CACHE_DIRS: &[&str] = &[
    "Default/Cache",
    "Default/Code Cache",
    "Default/GPUCache",
    "Default/DawnGraphiteCache",
    "Default/DawnWebGPUCache",
    "Default/Network/Cache",
    "Default/Service Worker/CacheStorage",
    "Default/Service Worker/ScriptCache",
    "Default/Shared Dictionary",
    "Default/optimization_guide_hint_cache_store",
    "GPUPersistentCache",
    "GrShaderCache",
    "ShaderCache",
];

/// Removes the cache folders under one WebView2 profile. Cookies, localStorage,
/// IndexedDB and the session databases are deliberately kept.
fn clear_cache_dirs(profile: &std::path::Path) -> usize {
    let mut cleared = 0;
    for relative in WEBVIEW_CACHE_DIRS {
        let path = profile.join(relative);
        if std::fs::remove_dir_all(&path).is_ok() {
            cleared += 1;
        }
    }
    cleared
}

fn clear_webview_caches(app: &tauri::App) -> usize {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| clear_cache_dirs(&dir.join("EBWebView")))
        .unwrap_or(0)
}

/// Moves the launcher's WebView2 profile aside so the next attempt starts clean.
///
/// This is the last resort: it also drops every store sign-in and the shell's
/// localStorage. Callers must exhaust the cache-clearing retries first. The old
/// profile is renamed, not deleted, so a user can put it back.
fn quarantine_webview_profile(app: &tauri::App) -> Option<std::path::PathBuf> {
    let dir = app.path().app_local_data_dir().ok()?.join("EBWebView");
    if !dir.is_dir() {
        return None;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    let target = dir.with_file_name(format!("EBWebView.bak-{stamp}"));
    std::fs::rename(&dir, &target).ok().map(|_| target)
}

/// Counts consecutive runs that never reached a clean exit. Two in a row is
/// treated as a broken renderer: its cache is cleared and the next boot runs
/// with software rendering. The profile itself stays, so store sign-ins and
/// the shell's localStorage survive the recovery.
fn boot_state_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("boot_recovery.txt"))
}

/// Consecutive runs that never reached a clean exit. The feedback report quotes
/// it, so it is readable from outside this file.
pub(crate) fn read_crash_streak(app: &AppHandle) -> u32 {
    boot_state_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0)
}

fn write_crash_streak(app: &AppHandle, streak: u32) {
    if let Some(path) = boot_state_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(path, streak.to_string());
    }
}

fn reset_crash_streak(app: &AppHandle) {
    write_crash_streak(app, 0);
}

fn recover_broken_webview(app: &tauri::App, recovery: bool, early_crash: bool) {
    // `tauri dev` restarts the child process on every Rust edit. Those are not
    // WebView2 crashes; quarantining the profile on each one loses the store
    // sessions (and flips the app to software rendering) during development.
    if cfg!(debug_assertions) {
        write_crash_streak(app.handle(), 0);
        return;
    }
    let handle = app.handle();
    let mut streak = read_crash_streak(handle);
    if recovery {
        streak = streak.saturating_add(1);
    } else {
        streak = 0;
    }
    // A crash in the first seconds is the WebView2 profile/GPU failure this
    // recovery exists for; reset on the very next launch instead of making the
    // user relaunch three times. A force-kill after a long session only counts
    // toward the slower two-strike path. Clear the caches, never the profile:
    // moving EBWebView aside also removes every store cookie and localStorage.
    if early_crash || streak >= 2 {
        let cleared = clear_webview_caches(app);
        // A GPU driver crash also survives a cache clear; software rendering is
        // slower but gets the user back into the launcher.
        if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu");
        }
        perf::write_line_global(&format!(
            "boot: repeated crash; cleared {cleared} webview cache folders; profile and store sessions kept; software rendering enabled"
        ));
        streak = 0;
    }
    write_crash_streak(handle, streak);
}

/// Builds the main window, giving the current WebView2 profile three attempts.
///
/// A previous launcher or its WebView2 processes can still hold the profile for
/// a moment during an update, a restart or a Windows shutdown. Moving the
/// profile aside on that first failure is what used to drop every store
/// sign-in, so the first retry waits for the lock instead. Only a profile that
/// keeps failing has its caches cleared, and the whole profile is moved aside
/// as a last resort after all three attempts. The old profile is kept next to
/// the new one under an `EBWebView.bak-*` name.
fn create_main_window(app: &tauri::App) -> Result<(), String> {
    let mut first_error = String::new();
    for attempt in 0..3 {
        match create_config_window(app, "main") {
            Ok(()) => return Ok(()),
            Err(error) => {
                if attempt == 0 {
                    // The profile is usually released within a second.
                    first_error = error;
                    perf::write_line_global(&format!(
                        "boot: main window failed: {first_error}; waiting for the webview profile"
                    ));
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                } else if attempt == 1 {
                    let cleared = clear_webview_caches(app);
                    perf::write_line_global(&format!(
                        "boot: main window retry failed: {error}; cleared {cleared} cache folders; profile kept"
                    ));
                } else {
                    perf::write_line_global(&format!(
                        "boot: main window failed three times: {error}; resetting the webview profile"
                    ));
                }
            }
        }
    }
    let moved = quarantine_webview_profile(app)
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| "nothing to move".into());
    perf::write_line_global(&format!("boot: webview profile moved to {moved}"));
    create_config_window(app, "main")
        .map_err(|error| format!("{first_error} / profile reset: {error}"))
}

/// A launcher without a webview must not keep running: the tray icon stays, the
/// taskbar entry goes, and the user is left with a process that does nothing.
/// Say what happened, log it, and exit so the next start can try again.
fn report_boot_failure(app: &tauri::AppHandle, detail: &str) -> ! {
    perf::write_line_global(&format!("boot: failed: {detail}"));
    if let Some(marker) = app.try_state::<RunMarker>() {
        if let Some(path) = &marker.path {
            let _ = std::fs::remove_file(path);
        }
    }
    let log = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("perf.log").display().to_string())
        .unwrap_or_else(|_| "perf.log".into());
    let message = format!(
        "Efxlve Launcher web görünümünü başlatamadı.\r\n\
         Microsoft Edge WebView2 Runtime'ı onarın ve antivirüsünüzün uygulamayı engellemediğinden emin olun.\r\n\r\n\
         The launcher could not start its web view. Repair the Microsoft Edge WebView2 Runtime, \
         or check that antivirus software is not blocking the app.\r\n\r\n\
         {detail}\r\n\r\n{log}"
    );
    show_boot_error(&message);
    std::process::exit(1);
}

#[cfg(windows)]
fn show_boot_error(message: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            kind: u32,
        ) -> i32;
    }
    const MB_ICONERROR: u32 = 0x0000_0010;
    const MB_SETFOREGROUND: u32 = 0x0001_0000;
    const MB_TOPMOST: u32 = 0x0004_0000;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let text = wide(message);
    let caption = wide("Efxlve Launcher");
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            caption.as_ptr(),
            MB_ICONERROR | MB_SETFOREGROUND | MB_TOPMOST,
        );
    }
}

#[cfg(not(windows))]
fn show_boot_error(_message: &str) {}

/// A webview can also die a moment after its window is built: WebView2 kills the
/// browser process, the window goes with it, and the event loop keeps running
/// with nothing to draw. Check once the boot work is done so that state is
/// reported instead of leaving a silent process behind.
fn watch_boot_window(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        if EXITING.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        // A modal box cannot help here: the window it would belong to is gone,
        // so the box can sit unseen behind other windows and hold the process,
        // the tray and the single-instance lock for as long as it is up.
        let Some(window) = app.get_window("main") else {
            perf::write_line_global("boot: main window gone during boot; exiting");
            std::process::exit(1);
        };
        if USER_HIDDEN_OR_MINIMIZED.load(std::sync::atomic::Ordering::Relaxed) {
            perf::write_line_global(
                "boot: window hidden or minimized by the user; leaving it alone",
            );
            return;
        }
        match window.is_visible() {
            Ok(true) => {}
            Ok(false) => {
                // A hidden main window is the "process alive, no taskbar" bug:
                // show it instead of leaving the user with an invisible app.
                perf::write_line_global("boot: main window was hidden; showing it");
                let _ = window.set_skip_taskbar(false);
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                set_main_view_suspended(&app, false);
            }
            Err(error) => {
                report_boot_failure(&app, &format!("main window visibility check failed: {error}"));
            }
        }
        if window.is_minimized().unwrap_or(false) {
            perf::write_line_global("boot: main window was minimized; restoring it");
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        if matches!(window.current_monitor(), Ok(None)) {
            perf::write_line_global("boot: main window is off-screen; centering it");
            let _ = window.center();
        }
        if let Ok(position) = window.outer_position() {
            perf::write_line_global(&format!(
                "boot: window position {},{} visible={:?} minimized={:?}",
                position.x,
                position.y,
                window.is_visible(),
                window.is_minimized()
            ));
        }
    });
}

/// A launcher with nothing on screen must not keep running. When its webview
/// dies the window goes with it, but the event loop stays alive: the process
/// sits in Task Manager at a few megabytes with no tray icon, and because it
/// still owns the single-instance lock every later launch exits without a
/// window. Close that process so the next click starts clean.
fn watch_main_window_life(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut missing = 0u8;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            if EXITING.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
            if app.get_window("main").is_some() {
                missing = 0;
                continue;
            }
            missing += 1;
            if missing >= 2 {
                perf::write_line_global("boot: main window gone; exiting instead of idling");
                std::process::exit(0);
            }
        }
    });
}

/// One line with the desktop layout. A window restored onto a monitor that is
/// no longer connected is the other way a launcher "closes" without crashing.
/// The feedback report quotes it, so it is readable from outside this file.
pub(crate) fn display_line(window: &tauri::Window) -> String {
    let count = window
        .available_monitors()
        .map(|list| list.len().to_string())
        .unwrap_or_else(|_| "?".into());
    let current = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| {
            let size = monitor.size();
            let position = monitor.position();
            format!(
                "{}x{} at {},{}",
                size.width, size.height, position.x, position.y
            )
        })
        .unwrap_or_else(|| "unknown".into());
    let scale = window
        .scale_factor()
        .map(|value| format!("{value:.2}"))
        .unwrap_or_else(|_| "?".into());
    format!("Display: {count} monitors; current {current}; scale {scale}")
}

/// Records what the main window does right after boot. "It opened, then
/// vanished, but the process is still there" leaves no crash and no log line on
/// its own, so the state changes themselves become the evidence: a hide or a
/// minimize names itself here, and the first line carries the monitor layout.
fn trace_window_state(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let mut last = String::new();
        while started.elapsed() < std::time::Duration::from_secs(20) {
            if EXITING.load(std::sync::atomic::Ordering::Relaxed) {
                return;
            }
            let Some(window) = app.get_window("main") else {
                perf::write_line_global(&format!(
                    "win: main window is gone at +{} ms",
                    started.elapsed().as_millis()
                ));
                return;
            };
            let visible = window.is_visible().unwrap_or(false);
            let minimized = window.is_minimized().unwrap_or(false);
            let state = format!("visible={visible} minimized={minimized}");
            if state != last {
                if last.is_empty() {
                    perf::write_line_global(&format!("win: {state}; {}", display_line(&window)));
                } else {
                    perf::write_line_global(&format!(
                        "win: {state} at +{} ms",
                        started.elapsed().as_millis()
                    ));
                }
                last = state;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
    });
}

/// Waits for a second launch and reveals the existing window. The old path
/// relied on FindWindowW with the exact title, which can miss a borderless or
/// hidden window; this event works for every window state.
#[cfg(windows)]
fn listen_for_show_requests(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let Some(&event) = SHOW_EVENT.get() else {
        return;
    };
    std::thread::Builder::new()
        .name("show-request".into())
        .spawn(move || loop {
            #[link(name = "kernel32")]
            extern "system" {
                fn WaitForSingleObject(handle: *mut core::ffi::c_void, millis: u32) -> u32;
            }
            let result = unsafe { WaitForSingleObject(event as *mut core::ffi::c_void, u32::MAX) };
            if result != 0 || EXITING.load(Ordering::Relaxed) {
                return;
            }
            if let Some(window) = app.get_window("main") {
                USER_HIDDEN_OR_MINIMIZED.store(false, Ordering::Relaxed);
                let _ = window.set_skip_taskbar(false);
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
                set_main_view_suspended(&app, false);
            }
        })
        .ok();
}

#[cfg(not(windows))]
fn listen_for_show_requests(_app: tauri::AppHandle) {}

/// A GUI build starts with no console: stdout/stderr are null handles and any
/// print panics. Rodio prints when its output stream drops, so an achievement
/// sound would abort the release build. Point a missing stream at NUL once.
#[cfg(windows)]
fn ensure_std_streams() {
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(kind: u32) -> *mut core::ffi::c_void;
        fn SetStdHandle(kind: u32, handle: *mut core::ffi::c_void) -> i32;
    }
    const STD_OUTPUT_HANDLE: u32 = (-11i32) as u32;
    const STD_ERROR_HANDLE: u32 = (-12i32) as u32;
    for kind in [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        let current = unsafe { GetStdHandle(kind) };
        if current.is_null() || current == (-1isize) as *mut core::ffi::c_void {
            if let Ok(file) = std::fs::OpenOptions::new().write(true).open("NUL") {
                unsafe {
                    SetStdHandle(kind, file.as_raw_handle() as *mut core::ffi::c_void);
                }
                std::mem::forget(file);
            }
        }
    }
}

#[cfg(not(windows))]
fn ensure_std_streams() {}

/// A panic in a release build leaves no trace: the window simply disappears and
/// the user has nothing to send. This writes the message, the location and a
/// backtrace next to the other logs, so a crash report is actionable.
///
/// It cannot catch a hard fault (an access violation ends the process without
/// unwinding); for those the Windows Event Log is the only source.
fn install_crash_logger(app: &tauri::App) {
    use std::io::Write;
    use tauri::Manager;

    let dir = app.path().app_data_dir().ok().map(|dir| dir.join("logs"));
    std::panic::set_hook(Box::new(move |info| {
        // A `cargo run` console that closes leaves a broken stderr pipe. The
        // next `println!` panics with this exact message; it is not an app
        // crash and must not fill crash.log or trigger the recovery prompt.
        let payload = info.payload();
        let message = payload
            .downcast_ref::<String>()
            .map(String::as_str)
            .or_else(|| payload.downcast_ref::<&str>().copied())
            .unwrap_or_default();
        if message.contains("failed printing to stderr")
            || message.contains("failed printing to stdout")
        {
            return;
        }
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let text = format!(
            "[{stamp}] panic: {info}\nbacktrace:\n{}\n\n",
            std::backtrace::Backtrace::force_capture()
        );
        if let Some(dir) = dir.as_ref() {
            let _ = std::fs::create_dir_all(dir);
            if let Ok(mut file) = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(dir.join("crash.log"))
            {
                let _ = file.write_all(text.as_bytes());
            }
        }
        // A GUI launch and a closed console both leave stderr unwritable.
        // `eprintln!` panics on a failed write, and a panic inside the panic
        // hook aborts the process, so this write must ignore errors.
        let _ = std::io::stderr().write_all(text.as_bytes());
    }));
}

/// `tauri dev` rebuilds by killing the `cargo run` process. On Windows that
/// does not stop this process, so `efxlve-launcher.exe` stays locked, the next
/// link fails, and the dev session exits. Leave as soon as that cargo parent
/// dies so the new build can replace the exe and start again.
///
/// A release install is started by `explorer.exe`, so this returns immediately:
/// only a direct `cargo.exe` parent starts the watch. (Checked when a user
/// reported the window closing by itself; it was not this.)
#[cfg(windows)]
fn exit_when_cargo_parent_dies() {
    use std::mem::size_of;

    type Handle = *mut core::ffi::c_void;
    type Dword = u32;

    const INVALID_HANDLE: Handle = -1isize as Handle;
    const SNAPPROCESS: Dword = 0x00000002;
    const SYNCHRONIZE: Dword = 0x00100000;

    #[repr(C)]
    struct ProcessEntry {
        size: Dword,
        cnt_usage: Dword,
        pid: Dword,
        heap: usize,
        module: Dword,
        threads: Dword,
        parent_pid: Dword,
        pri: i32,
        flags: Dword,
        exe: [u16; 260],
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcessId() -> Dword;
        fn CreateToolhelp32Snapshot(flags: Dword, pid: Dword) -> Handle;
        fn Process32FirstW(snap: Handle, entry: *mut ProcessEntry) -> i32;
        fn Process32NextW(snap: Handle, entry: *mut ProcessEntry) -> i32;
        fn OpenProcess(access: Dword, inherit: i32, pid: Dword) -> Handle;
        fn WaitForSingleObject(handle: Handle, millis: Dword) -> Dword;
        fn CloseHandle(handle: Handle) -> i32;
    }

    fn exe_name(wide: &[u16]) -> String {
        let end = wide.iter().position(|c| *c == 0).unwrap_or(wide.len());
        String::from_utf16_lossy(&wide[..end])
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    }

    struct Parent {
        pid: Dword,
        exe: String,
    }

    let parent = unsafe {
        let snap = CreateToolhelp32Snapshot(SNAPPROCESS, 0);
        if snap.is_null() || snap == INVALID_HANDLE {
            return;
        }
        let mut entry = std::mem::zeroed::<ProcessEntry>();
        entry.size = size_of::<ProcessEntry>() as Dword;
        let mut self_parent: Option<Dword> = None;
        let mut names: Vec<(Dword, String)> = Vec::new();
        if Process32FirstW(snap, &mut entry) != 0 {
            let self_pid = GetCurrentProcessId();
            loop {
                if entry.pid == self_pid {
                    self_parent = Some(entry.parent_pid);
                }
                names.push((entry.pid, exe_name(&entry.exe)));
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
        let Some(pid) = self_parent else {
            return;
        };
        let Some(exe) = names.into_iter().find_map(|(id, name)| (id == pid).then_some(name)) else {
            return;
        };
        Parent { pid, exe }
    };
    if parent.exe != "cargo.exe" {
        return;
    }

    let handle = unsafe { OpenProcess(SYNCHRONIZE, 0, parent.pid) };
    if handle.is_null() {
        return;
    }
    // Raw handles are not Send. The watch thread is the only remaining user.
    let handle = handle as usize;
    std::thread::Builder::new()
        .name("dev-parent-watch".into())
        .spawn(move || {
            let handle = handle as Handle;
            // 0 is WAIT_OBJECT_0: the parent process handle was signaled.
            let signaled = unsafe { WaitForSingleObject(handle, u32::MAX) } == 0;
            unsafe { CloseHandle(handle) };
            if signaled {
                std::process::exit(0);
            }
        })
        .ok();
}

#[cfg(not(windows))]
fn exit_when_cargo_parent_dies() {}

/// Ensures only one instance of the launcher runs at a time. If another instance
/// is already running, it brings that instance's window to foreground and exits.
#[cfg(windows)]
fn acquire_single_instance_mutex() -> Option<*mut core::ffi::c_void> {
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(
            lpMutexAttributes: *mut core::ffi::c_void,
            bInitialOwner: i32,
            lpName: *const u16,
        ) -> *mut core::ffi::c_void;
        fn CreateEventW(
            lpEventAttributes: *mut core::ffi::c_void,
            bManualReset: i32,
            bInitialState: i32,
            lpName: *const u16,
        ) -> *mut core::ffi::c_void;
        fn OpenEventW(
            dwDesiredAccess: u32,
            bInheritHandle: i32,
            lpName: *const u16,
        ) -> *mut core::ffi::c_void;
        fn SetEvent(handle: *mut core::ffi::c_void) -> i32;
        fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
        fn GetLastError() -> u32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(lpClassName: *const u16, lpWindowName: *const u16) -> *mut core::ffi::c_void;
        fn SetForegroundWindow(hWnd: *mut core::ffi::c_void) -> i32;
    }

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const EVENT_MODIFY_STATE: u32 = 0x0002;

    let mutex_name: Vec<u16> = "Local\\EfxlveLauncherSingleInstanceMutex\0"
        .encode_utf16()
        .collect();
    let event_name: Vec<u16> = "Local\\EfxlveLauncherShowEvent\0"
        .encode_utf16()
        .collect();
    let title_name: Vec<u16> = "Efxlve Launcher\0".encode_utf16().collect();
    let ready_name: Vec<u16> = "Local\\EfxlveLauncherWindowReady\0"
        .encode_utf16()
        .collect();
    let handle = unsafe { CreateMutexW(std::ptr::null_mut(), 1, mutex_name.as_ptr()) };
    if handle.is_null() {
        return None;
    }
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        // Ask the running instance to reveal its window. This works even when
        // the window is hidden, minimized or has a non-matching title.
        let event = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, event_name.as_ptr()) };
        if !event.is_null() {
            unsafe {
                SetEvent(event);
                CloseHandle(event);
            }
        }
        // A process can own the lock with no window at all: its webview died,
        // or its exit never finished. Exiting here made a click do nothing.
        // Wait for the other instance to put a window on screen, then start
        // anyway instead of dying quietly.
        if wait_for_other_window(&title_name, &ready_name) {
            let hwnd = unsafe { FindWindowW(std::ptr::null(), title_name.as_ptr()) };
            if !hwnd.is_null() {
                // The running instance reveals its own window through the event
                // above, and that path keeps a maximized window maximized.
                // Calling ShowWindow from this second process can drop a
                // maximized launcher to its normal rectangle, which made it
                // reopen windowed, so only raise it here.
                unsafe {
                    SetForegroundWindow(hwnd);
                }
            }
            std::process::exit(0);
        }
    }
    INSTANCE_MUTEX.store(handle as usize, std::sync::atomic::Ordering::SeqCst);
    let event = unsafe { CreateEventW(std::ptr::null_mut(), 0, 0, event_name.as_ptr()) };
    if !event.is_null() {
        let _ = SHOW_EVENT.set(event as usize);
    }
    let ready = unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, ready_name.as_ptr()) };
    if !ready.is_null() {
        WINDOW_READY.store(ready as usize, std::sync::atomic::Ordering::SeqCst);
    }
    Some(handle)
}

/// True when the other instance has a window on screen within the budget. The
/// ready event says which case this is: unsignalled means the build is still
/// booting (worth waiting for), signalled with no window means the process is
/// stale (its webview died), and a missing event means an older build.
#[cfg(windows)]
fn wait_for_other_window(title: &[u16], ready_name: &[u16]) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenEventW(access: u32, inherit: i32, name: *const u16) -> *mut core::ffi::c_void;
        fn WaitForSingleObject(handle: *mut core::ffi::c_void, millis: u32) -> u32;
        fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> *mut core::ffi::c_void;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;

    let mut budget = std::time::Duration::from_millis(1_500);
    let ready = unsafe { OpenEventW(SYNCHRONIZE, 0, ready_name.as_ptr()) };
    if !ready.is_null() {
        let signalled = unsafe { WaitForSingleObject(ready, 0) } == 0;
        unsafe { CloseHandle(ready) };
        budget = if signalled {
            std::time::Duration::ZERO
        } else {
            std::time::Duration::from_secs(8)
        };
    }
    let deadline = std::time::Instant::now() + budget;
    loop {
        if !unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) }.is_null() {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Tells a second launch that this instance has a window on screen.
#[cfg(windows)]
fn signal_window_ready() {
    #[link(name = "kernel32")]
    extern "system" {
        fn SetEvent(handle: *mut core::ffi::c_void) -> i32;
    }
    let handle = WINDOW_READY.load(std::sync::atomic::Ordering::SeqCst);
    if handle != 0 {
        unsafe {
            SetEvent(handle as *mut core::ffi::c_void);
        }
    }
}

/// Closes the single-instance handles right before spawning a restarted
/// launcher so the new process acquires the lock cleanly instead of exiting.
#[cfg(windows)]
fn release_single_instance_mutex() {
    use std::sync::atomic::Ordering;
    #[link(name = "kernel32")]
    extern "system" {
        fn CloseHandle(handle: *mut core::ffi::c_void) -> i32;
        fn ResetEvent(handle: *mut core::ffi::c_void) -> i32;
    }
    let ready = WINDOW_READY.swap(0, Ordering::SeqCst);
    if ready != 0 {
        unsafe {
            ResetEvent(ready as *mut core::ffi::c_void);
            CloseHandle(ready as *mut core::ffi::c_void);
        }
    }
    let mutex = INSTANCE_MUTEX.swap(0, Ordering::SeqCst);
    if mutex != 0 {
        unsafe {
            CloseHandle(mutex as *mut core::ffi::c_void);
        }
    }
}

fn relaunch_after_exit(app_handle: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        release_single_instance_mutex();
        discord_access::clear_loopback_pac_env();
    }
    let binary = tauri::process::current_binary(&app_handle.env())
        .or_else(|_| std::env::current_exe());
    match binary {
        Ok(path) => {
            // Start cleanly without forwarding one-shot CLI arguments such as
            // `--launch <app>` from the original shortcut.
            if let Err(error) = std::process::Command::new(&path).spawn() {
                perf::write_line_global(&format!("boot: restart spawn failed: {error}"));
            }
        }
        Err(error) => {
            perf::write_line_global(&format!("boot: restart binary lookup failed: {error}"));
        }
    }
}

#[cfg(not(windows))]
fn acquire_single_instance_mutex() -> Option<*mut core::ffi::c_void> {
    None
}

/// A Windows zip with `portable.txt` next to the exe keeps the launcher's
/// roaming/local data and legendary config inside `portable-data`. Everything
/// else (game installs, saves, Steam library) stays where it normally lives.
#[cfg(windows)]
fn init_portable_mode() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(dir) = exe.parent() else {
        return;
    };
    if !dir.join("portable.txt").is_file() {
        return;
    }
    let root = dir.join("portable-data");
    let roaming = root.join("Roaming");
    let local = root.join("Local");
    let config = root.join("config").join("legendary");
    for path in [&roaming, &local, &config] {
        let _ = std::fs::create_dir_all(path);
    }
    std::env::set_var("APPDATA", &roaming);
    std::env::set_var("LOCALAPPDATA", &local);
    std::env::set_var("EFXLVE_CONFIG_DIR", &config);
    // Earlier portable releases wrote to the normal Legendary folder; carry
    // that account and those install records over once before Legendary is
    // pointed at the portable path below.
    if let Some(legacy) = portable::legacy_config_dir() {
        let _ = portable::migrate_legendary_config(&legacy, &config);
    }
    // Legendary does not know EFXLVE_CONFIG_DIR; without this it keeps using
    // `~/.config/legendary` and the portable build reads a different
    // installed.json than the one its installs write.
    std::env::set_var("LEGENDARY_CONFIG_PATH", &config);
}

#[cfg(not(windows))]
fn init_portable_mode() {}

/// Unpackaged (dev) builds show the launching shell's name in Windows toasts
/// ("Windows PowerShell"); the packaged build takes the launcher's name from
/// its Start-menu shortcut. An explicit app id here would make Windows drop
/// the toasts entirely, because that id has no shortcut to resolve against.
fn main() {
    ensure_std_streams();
    // Both ring and aws-lc-rs are linked through dependencies, so rustls has
    // no automatic process default. Install the launcher's ring provider
    // before any TLS client (updater, Steam, network requests) can build a
    // ClientConfig, including early worker entry points below.
    let _ = rustls::crypto::ring::default_provider().install_default();
    init_portable_mode();
    // One-shot elevated EA worker. It must return before the single-instance
    // lock and the Tauri window: the parent launcher is already running.
    if let Some((job_id, game_id, locale, limit)) =
        companion::ea_worker_args(std::env::args().skip(1))
    {
        download_limit::set_rate(limit);
        std::process::exit(companion::ea_worker_run(&job_id, &game_id, &locale));
    }
    // Headless EA LSX capture used by the field-test script; it must run
    // before the single-instance lock and the Tauri window.
    if std::env::args().any(|arg| arg == "--ea-lsx-test") {
        companion::ea_lsx_test();
        return;
    }
    // Rockstar's launcher only continues when a process named
    // `EpicGamesLauncher.exe` is in its ancestor chain. This binary runs as
    // that relay copy when `legendary launch --wrapper` starts it, so Rockstar
    // titles work without the Epic Games Launcher. It has to run before the
    // single-instance lock: the launcher itself is already running by design.
    if let Some(args) = epic_shim::relay_arguments() {
        std::process::exit(epic_shim::relay(&args));
    }
    let _instance_mutex = acquire_single_instance_mutex();
    exit_when_cargo_parent_dies();
    // Desktop shortcuts start the launcher with `--launch <app>`; the app name is
    // picked up by the UI after boot and routed through the normal play path.
    let pending_launch = parse_launch_arg(std::env::args().skip(1));

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState {
            epic_dl: Mutex::new(legendary::transfers::EpicDlState::default()),
        })
        .manage(TrayPref::default())
        .manage(PendingLaunch(Mutex::new(pending_launch)))
        .setup(|app| {
            // Boot timing: capture the log path before anything slow runs, so
            // every module can write a line without an AppHandle.
            if let Ok(dir) = app.path().app_data_dir() {
                perf::init(dir.clone());
                heartbeat::init(dir);
                perf::start_session();
            }
            media_bus::start_idle_reaper(app.handle().clone());
            // A crash during a GOG transfer can leave a gogdl process still
            // writing into the game folder and a plaintext token file behind.
            // Sweep this installation's own binary first, then the token file,
            // so the next resume cannot start a second writer on the files.
            if let Ok(gogdl_bin) = gogdl::paths::resolve_binary(app.handle()) {
                let stale = legendary::transfers::kill_stale_transfers(&gogdl_bin);
                if stale > 0 {
                    perf::write_line_global(&format!(
                        "boot: ended {stale} gogdl process(es) left by an earlier run"
                    ));
                }
            }
            gogdl::paths::cleanup_runtime_auth(app.handle());
            // A legendary transfer cannot be adopted by a new launcher
            // process: it still holds installed.json.lock and would fail every
            // update. Only this installation's own binary is matched, so
            // Heroic's or a system legendary is never touched.
            let legendary_bin = legendary::paths::downloaded_binary(app.handle());
            let stale = legendary::transfers::kill_stale_transfers(&legendary_bin);
            if stale > 0 {
                perf::write_line_global(&format!(
                    "boot: ended {stale} legendary process(es) left by an earlier run"
                ));
            }
            // Bind the download cap listener once; it stays idle at 0 Mbit/s.
            let limit_settings = load_settings(app.handle());
            download_limit::init(limit_settings.download_limit_mbps.unwrap_or(0.0));
            let marker_path = app
                .path()
                .app_data_dir()
                .ok()
                .map(|dir| dir.join("run.marker"));
            let marker_exists = !cfg!(debug_assertions)
                && marker_path
                    .as_ref()
                    .map(|path| path.is_file())
                    .unwrap_or(false);
            let previous = marker_path
                .as_ref()
                .and_then(|path| std::fs::read_to_string(path).ok())
                .map(|text| parse_run_marker(&text))
                .unwrap_or_default();
            // Must read the old beat before `start` overwrites it. This is the
            // only timestamp a process the OS killed from outside leaves.
            if let Some(line) = heartbeat::previous_line(previous.started) {
                perf::write_line_global(&line);
            }
            heartbeat::start();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_secs())
                .unwrap_or(0);
            let installer_newer = previous
                .started
                .map(installer_wrote_since)
                .unwrap_or(false);
            // An update restart left the marker behind too. It is not a crash:
            // counting it grew the streak until the WebView2 profile was
            // quarantined, which resets every localStorage preference.
            let updated = marker_exists && restarted_by_update(&previous, installer_newer);
            let recovery = marker_exists && !updated;
            let early_crash = recovery
                && previous
                    .started
                    .map(|started| now.saturating_sub(started) < 20)
                    .unwrap_or(false);
            // One boot can still see a marker from a build without the version
            // line. Its streak may include earlier updater restarts, so start
            // that boot from zero; the early-crash rule still recovers a
            // profile that fails in the first seconds.
            if recovery && previous.version.is_none() && previous.started.is_some() {
                write_crash_streak(app.handle(), 0);
            }
            if updated {
                perf::write_line_global(&format!(
                    "boot: restart after update; marker from v{}",
                    previous.version.as_deref().unwrap_or("legacy")
                ));
            }
            recover_broken_webview(app, recovery, early_crash);
            if let Some(path) = marker_path.as_ref() {
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let _ = std::fs::write(
                    path,
                    format!("{}\n{}", env!("CARGO_PKG_VERSION"), now),
                );
            }
            app.manage(RunMarker {
                path: marker_path,
                recovery,
                prompt: recovery && early_crash,
            });
            app.manage(itch::daemon::ItchState::default());
            // Before the main window builds its WebView2 environment: an enabled
            // Discord access relay writes its PAC URL into the browser arguments
            // and starts the bundled ByeDPI proxy for this run.
            discord_access::apply_startup(app.handle());
            // A window whose webview cannot start used to die silently and take
            // the whole interface with it; create the main one here. The overlay
            // panel is built lazily: a hidden WebView2 renderer is a whole
            // process tree parked in the background just to wait for Shift+Tab.
            if let Err(error) = create_main_window(app) {
                report_boot_failure(app.handle(), &error);
            }
            if let Some(main_webview) = app.get_webview("main") {
                child_webview::prepare_main(&main_webview);
            }
            if let Some(win) = app.get_window("main") {
                let _ = win.set_decorations(false);
                hide_accent_border(&win);
                // Before the window is shown: restoring afterwards would flash
                // the factory size and jump to the remembered one.
                window_state::restore(&win);
                window_state::start(app.handle().clone());
                // A borderless window must still be a taskbar window. Some
                // Windows/driver combinations start it hidden or minimized;
                // force the declared state before the user sees a missing UI.
                let _ = win.set_skip_taskbar(false);
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
                #[cfg(windows)]
                signal_window_ready();
                if let Ok(position) = win.outer_position() {
                    perf::write_line_global(&format!(
                        "boot: main window created at {},{} visible={:?} minimized={:?}",
                        position.x,
                        position.y,
                        win.is_visible(),
                        win.is_minimized()
                    ));
                }
            }
            // A marker left behind by a killed/restarted launcher becomes real
            // playtime before anything else reads the store.
            legendary::playtime_session::recover_stale();
            // A staged cross-drive move finishes its record or drops its
            // partial copy before the storage manager can show a stale path.
            legendary::move_game::recover_interrupted_moves(
                &legendary::skip::default_config_dir(),
            );
            // GOG records live in their own folder, so a journal written there
            // needs the same recovery pass.
            legendary::move_game::recover_interrupted_moves(&gogdl::paths::gog_config_dir(
                app.handle(),
            ));
            // The hotkey listener must already know the configured folder.
            let screenshot_settings = load_settings(app.handle());
            legendary::screenshots::set_screenshot_root(screenshot_settings.screenshot_dir);
            legendary::screenshots::set_screenshot_scan_all(
                screenshot_settings.screenshot_scan_all,
            );
            legendary::screenshots::set_screenshot_subfolders(
                screenshot_settings.screenshot_scan_subfolders,
            );
            legendary::screenshots::set_screenshot_extra_roots(
                screenshot_settings.screenshot_extra_roots,
            );
            legendary::screenshots::set_screenshot_hidden_roots(
                screenshot_settings.screenshot_hidden_roots,
            );
            legendary::screenshots::set_disabled_games(
                screenshot_settings.screenshot_disabled_games,
            );
            legendary::screenshots::start_f12_listener(app.handle().clone());
            // The running watcher gives Steam launches a hotkey target without
            // waiting for the webview to boot.
            steam_running::start(app.handle().clone());
            // Shift+Tab overlay panel over the running game.
            overlay::start(app.handle().clone());
            // Keeps the GOG account visible as online while the launcher runs.
            gogdl::presence::spawn(app.handle().clone());
            // A linked GOG account needs gogdl for installs and launches.
            // Prepare it in the background instead of making the first GOG
            // transfer wait for a 12 MB download. Offline boot must not reach
            // GitHub; a transfer prepared later still fetches it on demand.
            let offline = crate::load_settings(app.handle()).offline_mode.unwrap_or(false);
            if !offline && gogdl::cache::load_auth_tokens(app.handle()).is_some() {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = gogdl::paths::ensure_binary(&handle).await;
                });
            }
            // Refreshes linked companion accounts (today: Ubisoft) on a timer.
            companion::start_ubi_sync(app.handle().clone());
            // Linux desktops without a tray host (a bare GNOME session) fail to
            // build the indicator; the launcher still has the header controls,
            // so a missing tray must not abort boot.
            #[cfg(windows)]
            build_tray(app)?;
            #[cfg(not(windows))]
            if let Err(error) = build_tray(app) {
                perf::write_line_global(&format!("boot: tray icon unavailable: {error}"));
            }
            listen_for_show_requests(app.handle().clone());
            watch_boot_window(app.handle().clone());
            watch_main_window_life(app.handle().clone());
            trace_window_state(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Only the main launcher window owns tray-minimize, store layout
            // and suspend lifecycle; secondary windows (`youtube-pip`,
            // `overlay`, `overlay-browser`, `toast`) manage their own close.
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // The debounced writer may still be waiting out the last drag;
                // a close that hides to the tray or exits must keep it.
                window_state::flush(&window.app_handle());
                let pref = window.app_handle().state::<TrayPref>();
                if pref
                    .minimize_to_tray
                    .load(std::sync::atomic::Ordering::Relaxed)
                    || has_active_download(&window.app_handle())
                    || has_running_game()
                    || cloud_backup::manager::is_sync_in_progress()
                {
                    USER_HIDDEN_OR_MINIMIZED
                        .store(true, std::sync::atomic::Ordering::Relaxed);
                    perf::write_line_global("win: close requested; hidden to the tray");
                    api.prevent_close();
                    let _ = window.hide();
                    set_main_view_suspended(window.app_handle(), true);
                } else {
                    perf::write_line_global("win: close requested; exiting");
                    // The event loop removes this on RunEvent::Exit, but a
                    // normal window close must never look like a crash on the
                    // next launch if the exit handler loses the race.
                    if let Some(marker) = window.app_handle().try_state::<RunMarker>() {
                        if let Some(path) = &marker.path {
                            let _ = std::fs::remove_file(path);
                        }
                    }
                }
            }
            if let tauri::WindowEvent::Resized(physical_size) = event {
                store_host::on_main_window_resized(window, *physical_size);
                let minimized = window.is_minimized().unwrap_or(false);
                let hidden = !window.is_visible().unwrap_or(true);
                set_main_view_suspended(window.app_handle(), minimized || hidden);
            }
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)
                )
            {
                window_state::remember();
            }
            if let tauri::WindowEvent::Focused(focused) = event {
                if *focused {
                    set_main_view_suspended(window.app_handle(), false);
                }
                #[cfg(windows)]
                if let Ok(is_fs) = window.is_fullscreen() {
                    if is_fs {
                        if let Ok(raw_hwnd) = window.hwnd() {
                            let hwnd = raw_hwnd.0;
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
                            const HWND_TOPMOST: *mut core::ffi::c_void =
                                -1isize as *mut core::ffi::c_void;
                            const HWND_NOTOPMOST: *mut core::ffi::c_void =
                                -2isize as *mut core::ffi::c_void;
                            const SWP_NOSIZE: u32 = 0x0001;
                            const SWP_NOMOVE: u32 = 0x0002;
                            const SWP_FRAMECHANGED: u32 = 0x0020;
                            const SWP_SHOWWINDOW: u32 = 0x0040;

                            let target_z = if *focused { HWND_TOPMOST } else { HWND_NOTOPMOST };
                            unsafe {
                                let _ = SetWindowPos(
                                    hwnd,
                                    target_z,
                                    0,
                                    0,
                                    0,
                                    0,
                                    SWP_NOMOVE | SWP_NOSIZE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                                );
                            }
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            library_dir,
            steam::steam_news,
            image_cache::cache_images,
            image_cache::cached_images,
            image_cache::image_cache_size,
            image_cache::clear_image_cache,
            app_minimize,
            app_restore_window,
            app_restart,
            app_start_drag,
            app_get_autostart,
            perf::perf_mark,
            app_set_autostart,
            launchers::launchers_status,
            launchers::launcher_delegate,
            launchers::launcher_client_open,
            app_toggle_maximize,
            app_is_maximized,
            app_set_background_color,
            wallpaper_glass::app_blurred_wallpaper,
            app_set_fullscreen,
            app_close,
            app_set_decorations,
            app_set_minimize_to_tray,
            power::app_power_action,
            release_calendar::epic_upcoming_releases,
            app_set_tray_labels,
            feedback::feedback_create_report,
            feedback::feedback_has_crash,
            pc_check::pc_check_system,
            feedback::feedback_recovery_pending,
            legendary::commands::epic_setup_status,
            legendary::commands::epic_ensure_binary,
            legendary::commands::epic_list_games,
            legendary::commands::epic_list_installed,
            legendary::commands::epic_list_skipped,
            legendary::commands::epic_cached_library,
            legendary::commands::epic_get_achievements,
            legendary::commands::epic_get_achievements_summary,
            legendary::commands::epic_eos_log_unlocks,
            legendary::commands::epic_get_system_requirements,
            legendary::commands::epic_get_hltb,
            legendary::commands::epic_cached_hltb_times,
            legendary::commands::epic_search_hltb,
            legendary::commands::epic_set_hltb_match,
            legendary::commands::epic_clear_hltb_match,
            legendary::commands::epic_get_critic,
            legendary::commands::epic_cached_critic_scores,
            legendary::wiki::epic_get_wiki_about,
            legendary::commands::epic_detect_egl_games,
            legendary::commands::epic_sync_egl_installed,
            egl_removal::egl_removal_plan,
            egl_removal::egl_launcher_present,
            egl_removal::egl_remove,
            legendary::commands::epic_import_installed_folder,
            legendary::commands::epic_verify_game,
            legendary::commands::epic_get_game_settings,
            legendary::commands::epic_save_game_settings,
            legendary::commands::epic_set_custom_save_path,
            legendary::commands::epic_sync_saves,
            legendary::commands::epic_create_desktop_shortcut,
            legendary::commands::epic_get_game_dlcs,
            legendary::commands::epic_get_install_options,
            legendary::commands::epic_check_updates,
            legendary::commands::epic_get_playtimes,
            legendary::commands::epic_set_playtime,
            legendary::library_playtime::epic_sync_epic_playtimes,
            legendary::commands::epic_get_network_profile,
            legendary::commands::epic_set_network_profile,
            legendary::commands::epic_set_download_limit,
            legendary::commands::epic_get_offline_mode,
            legendary::commands::epic_set_offline_mode,
            legendary::commands::epic_get_auto_desktop_shortcut,
            legendary::commands::epic_set_auto_desktop_shortcut,
            media_archive::commands::archive_profiles,
            media_archive::commands::archive_plan,
            media_archive::commands::archive_estimate,
            media_archive::commands::archive_xtool_install,
            media_archive::commands::archive_start,
            media_archive::commands::archive_cancel,
            media_archive::commands::archive_scan_folder,
            media_archive::commands::archive_inspect,
            media_archive::commands::archive_locate,
            media_archive::commands::archive_discs,
            media_archive::commands::archive_default_target,
            media_archive::commands::archive_removable_drives,
            media_archive::commands::archive_restore,
            media_archive::commands::archive_verify,
            media_archive::commands::disc_list_recorders,
            media_archive::commands::disc_burn_folder,
            media_archive::commands::disc_erase,
            legendary::commands::epic_backup_save,
            legendary::commands::epic_list_backups,
            legendary::commands::epic_export_backup,
            legendary::commands::epic_import_backup,
            legendary::commands::epic_backup_archive_encrypted,
            legendary::commands::epic_backup_save_if_changed,
            legendary::commands::epic_list_all_backups,
            legendary::commands::epic_set_backup_label,
            legendary::commands::epic_backup_excluded,
            legendary::commands::epic_auto_update_disabled,
            legendary::commands::epic_preview_backup,
            legendary::commands::epic_restore_backup,
            legendary::commands::epic_delete_backup,
            legendary::commands::epic_open_backup_folder,
            legendary::commands::epic_open_local_backups_root,
            legendary::commands::epic_get_local_backup_root,
            legendary::commands::epic_set_local_backup_dir,
            legendary::commands::epic_get_collections,
            legendary::commands::epic_save_collection,
            legendary::commands::epic_reorder_collections,
            legendary::commands::epic_delete_collection,
            legendary::commands::epic_set_game_collections,
            legendary::commands::epic_import_egl_collections,
            legendary::commands::epic_login_open,
            legendary::commands::epic_login_with_code,
            legendary::commands::epic_import_egl,
            legendary::commands::epic_logout,
            legendary::commands::epic_get_saved_accounts,
            legendary::commands::epic_switch_account,
            legendary::commands::epic_remove_saved_account,
            legendary::commands::epic_get_settings,
            legendary::commands::epic_set_legendary_path,
            legendary::commands::epic_measure_cdns,
            legendary::commands::epic_set_preferred_cdn,
            legendary::commands::epic_cleanup_cache,
            presence::epic_presence_configure,
            presence::epic_presence_update,
            presence::epic_presence_clear,
            legendary::transfers::epic_install_game,
            legendary::transfers::epic_install_with_options,
            legendary::transfers::epic_repair_game,
            legendary::transfers::epic_pending_install_dir,
            legendary::transfers::epic_resumable_downloads,
            legendary::transfers::epic_resume_pending_download,
            legendary::transfers::epic_pause_download,
            legendary::transfers::epic_resume_download,
            legendary::transfers::epic_reorder_queue,
            legendary::transfers::epic_get_queue,
            legendary::transfers::epic_cancel_download,
            legendary::transfers::epic_uninstall_game,
            legendary::transfers::epic_default_install_dir,
            legendary::transfers::epic_set_install_dir,
            legendary::transfers::epic_launch_game,
            legendary::transfers::epic_launch_support,
            legendary::transfers::epic_stop_game,
            legendary::transfers::stop_game_at_path,
            store_host::show_store_view,
            store_host::resize_store_view,
            store_host::hide_store_view,
            store_host::set_store_palette_hold,
            store_host::destroy_store_view,
            store_host::set_store_warm_limit,
            store_host::prewarm_store_view,
            store_host::get_store_extensions_state,
            store_host::download_store_extension,
            store_host::set_store_extension_enabled,
            store_host::uninstall_store_extension,
            discord_host::discord_view_show,
            discord_host::discord_view_hide,
            discord_host::discord_view_reload,
            discord_host::discord_view_destroy,
            discord_host::discord_open_devtools,
            discord_host::discord_web_voice_state,
            discord_host::discord_open_conversation,
            discord_host::discord_view_prewarm,
            discord_host::discord_view_alive,
            discord_access::discord_access_status,
            discord_access::discord_access_set,
            taskbar_badge::app_set_taskbar_badge,
            discord_sdk::discord_sdk_start,
            discord_sdk::discord_sdk_state,
            discord_sdk::discord_sdk_friends,
            discord_sdk::discord_sdk_send_dm,
            discord_sdk::discord_sdk_delete_dm,
            discord_sdk::discord_sdk_edit_dm,
            discord_sdk::discord_sdk_friend_request,
            discord_sdk::discord_sdk_history,
            discord_sdk::discord_sdk_search_users,
            discord_sdk::discord_sdk_add_friend,
            discord_sdk::discord_sdk_channels,
            discord_sdk::discord_sdk_set_status,
            discord_sdk::discord_sdk_call,
            discord_sdk::discord_sdk_hangup,
            discord_sdk::discord_sdk_call_mute,
            discord_rpc::discord_voice_watch_start,
            discord_rpc::discord_voice_watch_stop,
            discord_rpc::discord_relationships_probe,
            notif_overlay::show_notif_overlay,
            notif_overlay::move_notif_overlay,
            notif_overlay::hide_notif_overlay,
            notif_overlay::notif_overlay_act,
            open_folder,
            eos::eos_overlay_status,
            eos::eos_check_update,
            eos::eos_apply_update,
            eos::eos_install_redistributable,
            epic_take_pending_launch,
            shared_library::shared_library_index,
            controller::controller_support_status,
            controller::controller_connected_pads,
            controller_bridge::controller_bridge_start,
            controller_bridge::controller_bridge_stop,
            steam::steam_status,
            steam::steam_open_client,
            steam::steam_open_downloads,
            steam::steam_list_installed,
            steam::steam_app_metadata,
            steam::steam_protondb_summary,
            steam::steam_anticheat_status,
            steam::epic_anticheat_status,
            steam::steam_deck_status,
            companion::companion_installed_games,
            companion::companion_library,
            companion::companion_store_status,
            companion::companion_link,
            companion::companion_sync,
            companion::companion_bnet_needs_import,
            companion::companion_unlink,
            companion::companion_resolve_covers,
            companion::companion_show_login,
            companion::companion_hide_login,
            companion::ubi_store_signin,
            companion::ea_login_open,
            companion::ea_login_hide,
            companion::xbox_login_open,
            companion::xbox_login_hide,
            companion::rockstar_login_open,
            companion::rockstar_login_hide,
            companion::rockstar_direct_status,
            companion::rockstar_direct_set_enabled,
            companion::rockstar_direct_default_install_dir,
            companion::rockstar_direct_install_dir,
            companion::rockstar_direct_set_install_dir,
            companion::rockstar_direct_plan,
            companion::rockstar_direct_install,
            companion::rockstar_direct_cancel,
            companion::rockstar_direct_uninstall,
            companion::battlenet_direct_status,
            companion::battlenet_direct_set_enabled,
            companion::battlenet_direct_default_install_dir,
            companion::battlenet_direct_install_dir,
            companion::battlenet_direct_set_install_dir,
            companion::battlenet_direct_plan,
            companion::battlenet_direct_install,
            companion::battlenet_direct_cancel,
            companion::battlenet_direct_uninstall,
            companion::xbox_direct_status,
            companion::xbox_direct_set_enabled,
            companion::xbox_direct_default_install_dir,
            companion::xbox_direct_install_dir,
            companion::xbox_direct_set_install_dir,
            companion::xbox_direct_plan,
            companion::xbox_direct_download,
            companion::xbox_direct_cancel,
            companion::xbox_direct_downloaded,
            companion::companion_open_client,
            companion::companion_running_clients,
            companion::ubi_close_client,
            companion::companion_launch,
            companion::ubi_direct_probe,
            companion::ubi_direct_status,
            companion::ubi_direct_set_enabled,
            companion::ubi_default_install_dir,
            companion::ubi_install_dir,
            companion::ubi_set_install_dir,
            companion::ubi_direct_plan,
            companion::ubi_direct_install,
            companion::ubi_direct_launch,
            companion::ubi_direct_forget,
            companion::ubi_direct_uninstall,
            companion::ubi_direct_cancel,
            companion::ubi_direct_verify,
            companion::ubi_direct_launch_mode,
            companion::ubi_save_path,
            companion::ubi_open_saves,
            companion::ubi_direct_update_check,
            companion::ubi_direct_check_updates,
            companion::ubi_direct_adopt,
            companion::ubi_direct_release,
            companion::ubi_direct_import_saves,
            companion::ubi_direct_cloud_saves,
            companion::ubi_direct_move,
            companion::ubi_client_downloads,
            companion::ubi_direct_set_client_launch,
            companion::xbox_install,
            companion::xbox_install_cancel,
            companion::xbox_uninstall,
            companion::xbox_gamepass_catalog,
            companion::xbox_gamepass_detail,
            companion::xbox_open_store,
            companion::xbox_open_game_pass,
            companion::xbox_service_status,
            companion::xbox_open_services,
            companion::ea_cloud_status,
            companion::ea_cloud_restore,
            companion::ea_cloud_upload,
            companion::ea_dlc_list,
            companion::ea_content_cancel,
            companion::ea_content_check_updates,
            companion::ea_content_install,
            companion::ea_content_plan,
            companion::ea_content_uninstall,
            companion::ea_content_verify,
            companion::ea_default_install_dir,
            companion::ea_direct_probe,
            companion::ea_direct_status,
            companion::ea_direct_set_enabled,
            companion::ea_install_dir,
            companion::ea_set_install_dir,
            companion::companion_game_action,
            companion::companion_get_client_settings,
            companion::companion_set_close_after_play,
            companion::companion_playtimes,
            companion::companion_achievements,
            companion::companion_achievements_summary,
            steam::steam_download_live,
            steam::steam_direct_status,
            steam::steam_direct_set_enabled,
            steam::steam_direct_libraries,
            steam::steam_direct_register_library,
            steam::steam_direct_move,
            steam::steam_direct_plan,
            steam::steam_direct_install,
            steam::steam_direct_cancel,
            steam::steam_direct_verify,
            steam::steam_direct_uninstall,
            steam::steam_direct_cleanup_partial,
            steam::steam_direct_check_update,
            steam::steam_direct_check_updates,
            steam_watch::steam_watch_library,
            steam_running::steam_watch_running,
            game_running::game_watch_installed,
            steam::steam_game_action,
            steam::steam_login_accounts,
            steam::steam_launch_prefs,
            steam::steam_set_launch_pref,
            steam::steam_launch_game,
            steam_session::steam_watch_session,
            storage_usage::storage_path_size,
            net_diag::net_mtu_probe,
            net_diag::net_mtu_fix,
            steam::steam_sync_playtime,
            steam::steam_cloud_status,
            steam::steam_get_game_details,
            steam::steam_find_store_app,
            steam::steam_get_api_key,
            steam::steam_set_api_key,
            steam::steam_import_collections,
            steam_art::steam_library_art,
            steam::steam_get_achievements,
            steam::steam_get_achievements_summary,
            steam::steam_get_achievement_community,
            steam::achievement_capture_souvenir,
            retroachievements::ra_status,
            retroachievements::ra_set_credentials,
            retroachievements::ra_test,
            retroachievements::ra_game_progress,
            retroachievements::ra_recent_games,
            exophase::exophase_status,
            exophase::exophase_set_username,
            exophase::exophase_set_enabled,
            exophase::exophase_get,
            guides::powerpyx::powerpyx_game_guide,
            steam::steam_get_achievement_source,
            steam::steam_set_achievement_source,
            steam::steam_detect_achievement_path,
            steam::steam_get_emulator_achievements,
            steam::steam_achievement_probe,
            steam::steam_write_emulator_achievements,
            steam::achievement_get_notification_options,
            steam::achievement_set_notification_options,
            steam::achievement_pick_custom_sound,
            steam::achievement_clear_custom_sound,
            steam::achievement_pick_rare_custom_sound,
            steam::achievement_clear_rare_custom_sound,
            steam::achievement_test_notification,
            steam::achievement_audition_sound,
            steam::achievement_announce_store_unlocks,
            steam::achievement_set_notification_colors,
            steam::steam_start_emulator_watcher,
            steam::steam_start_achievement_watcher,
            steam::steam_stop_achievement_watcher,
            steam::steam_set_achievement_notifications,
            custom_games::custom_games_list,
            custom_games::custom_games_add,
            custom_games::custom_games_edit,
            custom_games::custom_games_remove,
            custom_games::custom_games_launch,
            custom_games::custom_games_stop,
            custom_games::custom_games_import_folder,
            custom_games::custom_games_pick_folder,
            file_dialog::pick_file_dialog,
            custom_games::custom_games_search_steam,
            custom_games::custom_games_steam_details,
            upscalers::upscalers_scan_game,
            upscalers::upscalers_list_imported,
            upscalers::upscalers_import_dll,
            upscalers::upscalers_catalog,
            upscalers::upscalers_download_latest,
            upscalers::upscalers_download_swap,
            upscalers::upscalers_swap,
            upscalers::upscalers_restore,
            upscalers::upscalers_discard_backup,
            upscalers::upscalers_pick_dll,
            steam::steam_get_game_screenshots,
            steam::steam_get_screenshot_full_data,
            steam_auth::steam_login_begin,
            steam_auth::steam_login_qr_begin,
            steam_auth::steam_login_code,
            steam_auth::steam_login_status,
            steam_auth::steam_logout,
            steam_auth::steam_get_saved_accounts,
            steam_auth::steam_switch_account,
            steam_auth::steam_remove_saved_account,
            steam_auth::steam_owned_games,
            steam_auth::steam_family_shared_apps,
            epic_detect_eos,
            legendary::steamgrid::epic_get_steamgrid_key,
            legendary::steamgrid::epic_set_steamgrid_key,
            legendary::steamgrid::epic_test_steamgrid_key,
            legendary::steamgrid::epic_search_steamgrid,
            legendary::steamgrid::epic_get_steamgrid_covers,
            legendary::commands::epic_get_player_profile,
            legendary::screenshots::epic_get_game_screenshots,
            legendary::screenshots::epic_get_all_screenshots,
            legendary::screenshots::epic_get_screenshot_full_data,
            legendary::screenshots::epic_save_screenshot_preview,
            legendary::screenshots::epic_delete_game_screenshot,
            legendary::screenshots::epic_save_edited_screenshot,
            profile_screenshot::capture_profile_screenshot,
            profile_screenshot::get_profile_screenshots_dir,
            profile_screenshot::open_profile_screenshots_folder,
            legendary::screenshots::screenshot_share_discord,
            legendary::screenshots::screenshot_webhook_info,
            legendary::screenshots::screenshot_scan_roots,
            legendary::screenshots::epic_add_screenshot_root,
            legendary::screenshots::epic_remove_screenshot_root,
            legendary::clip_recorder::clip_status,
            legendary::clip_recorder::clip_start,
            legendary::clip_recorder::clip_stop,
            legendary::clip_recorder::clip_set_options,
            legendary::clip_recorder::clip_set_hotkey,
            legendary::clip_recorder::clip_list,
            legendary::clip_recorder::clip_thumbnail,
            legendary::clip_recorder::clip_frame,
            legendary::clip_recorder::clip_trim,
            legendary::clip_recorder::clip_join,
            legendary::clip_recorder::clip_share_discord,
            legendary::clip_recorder::clip_folder_path,
            legendary::clip_recorder::clip_delete,
            legendary::screenshots::epic_open_game_screenshots_folder,
            legendary::screenshots::epic_set_screenshot_hotkey,
            legendary::screenshots::epic_get_screenshot_dir,
            legendary::screenshots::epic_set_screenshot_dir,
            legendary::screenshots::epic_get_screenshot_move_info,
            legendary::screenshots::epic_open_screenshot_dir,
            legendary::screenshots::epic_replace_screenshot_with_compressed,
            legendary::screenshots::epic_set_screenshot_disabled_games,
            legendary::screenshots::epic_get_screenshot_disabled_games,
            legendary::screenshots::epic_set_screenshot_scan_all,
            legendary::screenshots::epic_get_screenshot_scan_all,
            legendary::screenshots::epic_set_screenshot_subfolders,
            legendary::screenshots::epic_get_screenshot_subfolders,
            overlay::overlay_get_state,
            overlay::audio::overlay_audio_state,
            overlay::audio::overlay_audio_set_volume,
            overlay::audio::overlay_audio_set_mute,
            overlay::audio::overlay_audio_set_master,
            overlay::audio::overlay_audio_set_device,
            overlay::audio::overlay_audio_set_master_mute,
            overlay::crosshair::overlay_crosshair_configure,
            overlay::crosshair::overlay_crosshair_set_visible,
            overlay::overlay_set_enabled,
            overlay::overlay_set_hotkey,
            overlay::overlay_set_hotkey_capture,
            overlay::overlay_set_hud,
            overlay::hud::overlay_set_hud_config,
            overlay::overlay_set_pinned,
            overlay::overlay_flash_hint,
            overlay::overlay_enable_fps,
            overlay::overlay_set_active_game,
            overlay::overlay_set_anti_cheat_notifications,
            overlay::overlay_clear_active_game,
            overlay::overlay_hide,
            overlay::overlay_show,
            overlay::overlay_show_launcher,
            overlay::overlay_page_ready,
            overlay::overlay_raise,
            overlay::toast::toast_ready,
            overlay::toast::toast_done,
            overlay::browser::overlay_browser_open,
            overlay::browser::overlay_browser_is_open,
            overlay::browser::overlay_browser_set_pip,
            overlay::browser::overlay_browser_set_pip_click_through,
            overlay::browser::overlay_browser_cycle_pip_corner,
            overlay::browser::overlay_browser_is_pip,
            overlay::browser::overlay_browser_show,
            overlay::browser::overlay_browser_tabs,
            overlay::browser::overlay_browser_navigate,
            overlay::browser::overlay_browser_action,
            overlay::browser::overlay_browser_new_tab,
            overlay::browser::overlay_browser_close_tab,
            overlay::browser::overlay_browser_activate_tab,
            overlay::browser::overlay_browser_pip_tab,
            overlay::browser::overlay_browser_close,
            overlay::browser::overlay_browser_set_position,
            overlay::browser::overlay_browser_raise,
            spotify::playback::spotify_playback_status,
            spotify::playback::spotify_playback_start,
            spotify::playback::spotify_playback_now,
            spotify_host::spotify_page_control,
            spotify_host::spotify_page_now,
            spotify_host::spotify_page_seek,
            spotify::playback::spotify_playback_control,
            spotify::playback::spotify_playback_playlists,
            spotify::playback::spotify_playback_playlist_tracks,
            spotify::playback::spotify_playback_play,
            spotify_host::spotify_player_show,
            spotify_host::spotify_player_hide,
            spotify_host::spotify_player_reload,
            spotify_host::spotify_player_back,
            spotify_host::spotify_current_url,
            spotify_host::spotify_signed_in,
            spotify_host::spotify_open_in_launcher,
            youtube_host::youtube_player_show,
            youtube_host::youtube_player_hide,
            youtube_host::youtube_player_reload,
            youtube_host::youtube_player_back,
            youtube_host::youtube_player_destroy,
            youtube_host::youtube_current_url,
            youtube_host::youtube_page_now,
            youtube_host::youtube_page_control,
            youtube_host::youtube_page_seek,
            youtube_host::media_open_in_launcher,
            youtube_host::youtube_library,
            youtube_host::youtube_search,
            youtube_host::youtube_library_items,
            youtube_host::youtube_play_media,
            couch_pointer::couch_pointer_action,
            web_apps::web_app_show,
            web_apps::web_app_hide,
            web_apps::web_app_destroy_all,
            web_apps::web_app_destroy,
            web_apps::web_app_current_url,
            web_apps::web_app_open_in_launcher,
            web_apps::web_app_media_snapshot,
            web_apps::web_app_media_control,
            web_apps::web_app_reload,
            web_apps::web_app_back,
            web_apps::web_app_navigate,
            web_apps::web_app_browse_items,
            web_apps::web_app_sync_custom,
            youtube_pip::youtube_pip_open,
            youtube_pip::youtube_pip_open_url,
            youtube_pip::youtube_pip_current,
            youtube_pip::youtube_pip_close,
            youtube_pip::youtube_pip_close_service,
            youtube_pip::youtube_pip_return,
            youtube_pip::youtube_pip_cycle_corner,
            youtube_pip::youtube_pip_cycle_opacity,
            youtube_pip::youtube_pip_set_click_through,
            youtube_pip::youtube_pip_set_auto_follow,
            youtube_pip::youtube_pip_set_labels,
            youtube_pip::youtube_pip_state,
            media_bus::media_all_snapshot,
            media_bus::apps_runtime_status,
            media_bus::media_pause_others,
            media_bus::apps_set_idle_discard_mins,
            media_bus::apps_get_idle_discard_mins,
            media_bus::apps_set_game_automation,
            media_bus::apps_get_game_automation,
            system_media::system_media_now,
            system_media::system_media_control,
            legendary::commands::epic_get_system_drives,
            legendary::commands::check_install_path_state,
            legendary::commands::epic_select_folder_dialog,
            legendary::commands::epic_move_game,
            legendary::commands::epic_cancel_move_game,
            gogdl::commands::gog_auth_status,
            gogdl::commands::gog_auth_code,
            gogdl::commands::gog_logout,
            gogdl::commands::gog_cached_library,
            gogdl::commands::gog_list_games,
            gogdl::commands::gog_get_game_details,
            gogdl::commands::gog_install_size,
            gogdl::commands::gog_get_game_dlcs,
            gogdl::commands::gog_cloud_saves,
            gogdl::commands::gog_cloud_restore,
            gogdl::commands::gog_cloud_upload,
            gogdl::commands::gog_save_path,
            gogdl::commands::gog_get_achievements,
            gogdl::commands::gog_get_achievements_summary,
            gogdl::commands::gog_sync_achievements,
            gogdl::commands::gog_get_system_requirements,
            gogdl::transfers::gog_install_game,
            gogdl::transfers::gog_cancel_download,
            gogdl::transfers::gog_pause_download,
            gogdl::transfers::gog_resume_download,
            gogdl::transfers::gog_resumable_downloads,
            gogdl::transfers::gog_resume_install,
            gogdl::transfers::gog_clear_resumable,
            gogdl::transfers::gog_uninstall_game,
            gogdl::transfers::gog_import_game,
            gogdl::transfers::gog_move_game,
            gogdl::transfers::gog_verify_game,
            gogdl::launcher::gog_launch_game,
            gogdl::launcher::gog_stop_game,
            gogdl::commands::gog_get_saved_accounts,
            gogdl::commands::gog_switch_account,
            gogdl::commands::gog_remove_saved_account,
            gogdl::commands::gog_detect_galaxy_games,
            gogdl::commands::gog_sync_galaxy_installed,
            gogdl::commands::gog_check_updates,
            gogdl::commands::gog_sync_playtime,
            gogdl::commands::gog_get_install_dir,
            gogdl::commands::gog_set_install_dir,
            gogdl::commands::gog_default_install_dir,
            gogdl::commands::gog_import_galaxy_tags,
            comet::epic_set_gog_comet,
            comet::comet_prepare,
            compat::install::compat_catalog,
            compat::install::compat_install,
            compat::install::compat_remove,
            compat::install::compat_cancel,
            compat::install::compat_tools_dir,
            compat::install::compat_disk_usage,
            compat::install::compat_clear_partials,
            compat::games::compat_get_game_config,
            compat::games::compat_set_game_config,
            compat::launch::compat_get_launch_config,
            compat::launch::compat_set_launch_config,
            compat::launch::compat_prepare_prefix,
            compat::launch::compat_open_prefix_root,
            compat::launch::compat_open_game_prefix,
            compat::launch::compat_game_prefix_state,
            compat::launch::compat_game_diagnostics,
            compat::launch::compat_diagnostics,
            nile::auth::nile_auth_status,
            nile::auth::nile_login_begin,
            nile::auth::nile_login_finish,
            nile::auth::nile_logout,
            nile::accounts::amazon_saved_accounts,
            nile::accounts::amazon_switch_account,
            nile::accounts::amazon_remove_saved_account,
            nile::library::nile_library,
            nile::transfers::nile_install,
            nile::transfers::nile_cancel_download,
            nile::transfers::nile_resumable_download,
            nile::transfers::nile_clear_resumable,
            nile::transfers::nile_install_info,
            nile::transfers::nile_uninstall,
            nile::transfers::nile_launch,
            nile::transfers::nile_stop,
            nile::transfers::nile_check_updates,
            nile::manage::nile_verify,
            nile::manage::nile_move_game,
            nile::manage::nile_import,
            nile::manage::nile_create_desktop_shortcut,
            nile::manage::nile_game_settings,
            nile::amazon_get_install_dir,
            nile::amazon_set_install_dir,
            nile::amazon_default_install_dir,
            itch::itch_status,
            itch::itch_login_api_key,
            itch::itch_logout,
            itch::itch_switch_account,
            itch::itch_remove_account,
            itch::itch_library,
            itch::itch_cached_library,
            itch::itch_butler_version,
            itch::itch_get_install_dir,
            itch::itch_set_install_dir,
            itch::itch_default_install_dir,
            itch::itch_install,
            itch::itch_update,
            itch::itch_repair,
            itch::itch_uninstall,
            itch::itch_cancel,
            itch::itch_import_scan,
            itch::itch_check_updates,
            itch::itch_launch,
            itch::itch_stop,
            cloud_backup::commands::cloud_backup_get_settings,
            cloud_backup::commands::cloud_backup_save_settings,
            cloud_backup::commands::cloud_backup_test_connection,
            cloud_backup::commands::cloud_backup_start_gdrive_auth,
            cloud_backup::commands::cloud_backup_disconnect_gdrive,
            cloud_backup::commands::cloud_backup_upload_game,
            cloud_backup::commands::cloud_backup_list_game,
            cloud_backup::commands::cloud_backup_download_game,
            cloud_backup::commands::cloud_backup_preview_game,
            cloud_backup::commands::cloud_backup_apply_restore,
            cloud_backup::commands::cloud_backup_cancel_restore,
            cloud_backup::commands::cloud_backup_delete_remote,
            cloud_backup::commands::cloud_backup_open_folder,
            cloud_backup::commands::cloud_backup_export_migration,
            cloud_backup::commands::cloud_backup_import_migration,
            cloud_backup::commands::cloud_backup_suggest_folders,
            cloud_backup::commands::cloud_backup_rclone_remotes,
            cloud_backup::commands::cloud_backup_remote_hash,
            cloud_backup::commands::cloud_backup_verify_archive,
            cloud_backup::commands::profile_export,
            cloud_backup::commands::profile_import,
            cloud_backup::commands::profile_archive_encrypted,
            cloud_backup::commands::profile_cloud_upload,
            cloud_backup::commands::profile_cloud_list,
            cloud_backup::commands::profile_cloud_restore,
            notes::notes_list,
            notes::notes_save,
            notes::notes_store_image,
            notes::notes_delete,
            notes::notes_restore_last,
            notes::notes_import,
            notes::notes_import_text,
            notes::notes_export,
            task_manager::task_manager_snapshot,
            task_manager::task_manager_stop,
            task_manager::task_manager_end_process,
            task_manager::task_manager_close_game,
            spotify_host::spotify_player_destroy,
            igdb::igdb_status,
            igdb::igdb_set_credentials,
            igdb::igdb_set_proxy_url,
            igdb::igdb_clear_credentials,
            igdb::igdb_test,
            igdb::igdb_probe_proxy,
            igdb::igdb_search,
            igdb::igdb_game,
            igdb::igdb_covers,
            igdb::igdb_enrich,
            igdb::igdb_choose_match,
            igdb::igdb_clear_match,
            game_match::game_match_get,
            igdb::igdb_cached_library,
            igdb::igdb_enrich_external_batch,
        ])
        .build(tauri::generate_context!())
        .expect("Tauri application failed to build");

    install_crash_logger(&app);
    app.run(|app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            // Windows still exist here; the last drag may not have settled.
            window_state::flush(app_handle);
            if !EXIT_AFTER_SYNC.load(std::sync::atomic::Ordering::Relaxed)
                && cloud_backup::manager::is_sync_in_progress()
            {
                // The window close already checked, but a game can exit and
                // start an upload between that check and this event. Keep the
                // process alive until the transfer (bounded) finishes.
                api.prevent_exit();
                if !WAITING_FOR_SYNC.swap(true, std::sync::atomic::Ordering::Relaxed) {
                    let app = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let deadline = tokio::time::Instant::now() + EXIT_SYNC_WAIT;
                        while cloud_backup::manager::is_sync_in_progress()
                            && tokio::time::Instant::now() < deadline
                        {
                            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        }
                        perf::write_line_global("boot: save transfer finished; exiting");
                        EXIT_AFTER_SYNC.store(true, std::sync::atomic::Ordering::Relaxed);
                        app.exit(0);
                    });
                }
                return;
            }
            if !EXITING.swap(true, std::sync::atomic::Ordering::Relaxed) {
                perf::write_line_global("boot: exit requested");
            }
        }
        if let tauri::RunEvent::Exit = event {
            EXITING.store(true, std::sync::atomic::Ordering::Relaxed);
            // The last geometry must be on disk even when a tray quit skips
            // the window close event.
            window_state::stop(app_handle);
            // A transfer must not outlive the launcher: its workers would keep
            // writing and hold legendary's install lock for the next run.
            legendary::transfers::stop_transfer_on_exit(app_handle);
            // Same for gogdl; its saved resume record stays on disk so the
            // next launch offers the interrupted transfer again.
            gogdl::transfers::stop_transfer_on_exit();
            // The last line of a run. Without it a log cannot tell a clean quit
            // from a process that died between two boots.
            perf::write_line_global("boot: exit");
            // A clean exit means the next boot finds no beat and logs nothing.
            heartbeat::stop();
            // A clean exit means the next boot should not show the recovery
            // feedback prompt.
            if let Some(marker) = app_handle.try_state::<RunMarker>() {
                if let Some(path) = &marker.path {
                    let _ = std::fs::remove_file(path);
                }
            }
            reset_crash_streak(app_handle);
            // Best effort: drop the GOG presence before the process ends.
            tauri::async_runtime::block_on(gogdl::presence::go_offline(app_handle));
            // Best effort: close the Spotify Connect receiver and any YouTube PiP cleanly.
            spotify::playback::stop();
            youtube_pip::close_window(app_handle);
            pip_unlock_pill::shutdown();
            // The bundled ByeDPI relay must not outlive the launcher.
            discord_access::shutdown();
            if RESTART_ON_EXIT.swap(false, std::sync::atomic::Ordering::SeqCst) {
                relaunch_after_exit(app_handle);
            }
        }
    });
}
