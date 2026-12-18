//! Screenshot hotkey, capture, and the Pictures folder.
//!
//! Owns the global hotkey hook and moving new captures into per-game folders.
//! Steam's own screenshots are read in `steam/shots.rs`, not here.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use tauri::{AppHandle, Emitter};

#[derive(Clone)]
struct RunningGame {
    app_name: String,
    title: String,
    install_path: Option<PathBuf>,
    exes: Vec<String>,
    /// A launcher session watcher owns this entry: closing the window must keep
    /// its playtime monitor alive. A game the launcher only observed (started
    /// from Steam or another store client) must not hold the window open.
    owned: bool,
}

/// Every game currently running, oldest registration first.
///
/// More than one can run at once (a Steam title plus a utility, two store
/// clients, a game left open in the background), so the hotkey resolves the
/// target from the foreground window instead of a single slot that the last
/// launch overwrote.
static RUNNING_GAMES: RwLock<Vec<RunningGame>> = RwLock::new(Vec::new());
static CAPTURE_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn upsert_running_game(
    app_name: &str,
    title: &str,
    install_path: Option<PathBuf>,
    exes: Vec<String>,
    owned: bool,
) {
    if let Ok(mut games) = RUNNING_GAMES.write() {
        if let Some(existing) = games.iter_mut().find(|game| game.app_name == app_name) {
            if !title.trim().is_empty() {
                existing.title = title.to_string();
            }
            if install_path.is_some() {
                existing.install_path = install_path;
            }
            if !exes.is_empty() {
                existing.exes = exes;
            }
            // A store watcher may see a launcher-started game too; that sighting
            // must not turn the session back into an observed one.
            existing.owned |= owned;
            return;
        }
        games.push(RunningGame {
            app_name: app_name.to_string(),
            title: title.to_string(),
            install_path,
            exes,
            owned,
        });
    }
}

/// Registers a session this launcher started.
pub fn set_active_running_game(
    app_name: &str,
    title: &str,
    install_path: Option<PathBuf>,
    exes: Vec<String>,
) {
    upsert_running_game(app_name, title, install_path, exes, true);
}

/// Registers a game the launcher only noticed, such as a Steam client launch.
pub fn observe_running_game(
    app_name: &str,
    title: &str,
    install_path: Option<PathBuf>,
    exes: Vec<String>,
) {
    upsert_running_game(app_name, title, install_path, exes, false);
}

/// PIDs of the running game, cached for a second.
///
/// `game_process_pids` walks every process, and the hotkey loop asks fifty
/// times a second while a game is on screen. A game's process does not change
/// identity while it runs, so one snapshot per second is enough.
fn game_pids_cached(game: &RunningGame) -> Vec<u32> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    static CACHE: Mutex<Option<HashMap<String, (Instant, Vec<u32>)>>> = Mutex::new(None);
    const TTL: Duration = Duration::from_secs(1);

    if let Ok(guard) = CACHE.lock() {
        if let Some(map) = guard.as_ref() {
            if let Some((at, pids)) = map.get(&game.app_name) {
                if at.elapsed() < TTL {
                    return pids.clone();
                }
            }
        }
    }
    let pids = super::transfers::game_process_pids(game.install_path.as_deref(), &game.exes);
    if let Ok(mut guard) = CACHE.lock() {
        let map = guard.get_or_insert_with(HashMap::new);
        map.retain(|_, (at, _)| at.elapsed() < TTL);
        map.insert(game.app_name.clone(), (Instant::now(), pids.clone()));
    }
    pids
}

/// PID that owns the foreground window, or `None` when there is no window.
fn foreground_pid() -> Option<u32> {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" {
            fn GetForegroundWindow() -> *mut std::ffi::c_void;
            fn GetWindowThreadProcessId(hwnd: *mut std::ffi::c_void, pid: *mut u32) -> u32;
        }
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            return (pid != 0).then_some(pid);
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn running_games() -> Vec<RunningGame> {
    RUNNING_GAMES
        .read()
        .map(|games| games.clone())
        .unwrap_or_default()
}

/// The running game whose own window is in front, if any.
fn foreground_game() -> Option<RunningGame> {
    let games = running_games();
    if games.is_empty() {
        return None;
    }
    let pid = foreground_pid()?;
    games
        .into_iter()
        .rev()
        .find(|game| game_pids_cached(game).contains(&pid))
}

/// The game the screenshot hotkey and the overlay should follow.
///
/// Prefer the game in front; when the launcher has focus, fall back to a
/// session it owns, then to the most recently registered game.
pub fn get_active_running_game() -> Option<(String, String)> {
    let game = foreground_game().or_else(|| {
        let games = running_games();
        games
            .iter()
            .rev()
            .find(|game| game.owned)
            .or_else(|| games.last())
            .cloned()
    })?;
    Some((game.app_name, game.title))
}

/// The game whose window is in front, if one is.
pub fn foreground_running_game() -> Option<(String, String)> {
    foreground_game().map(|game| (game.app_name, game.title))
}

/// True only when the foreground window belongs to `app_name`.
pub fn game_window_is_foreground_for(app_name: &str) -> bool {
    let Some(game) = running_games()
        .into_iter()
        .find(|game| game.app_name == app_name)
    else {
        return false;
    };
    let Some(pid) = foreground_pid() else {
        return false;
    };
    game_pids_cached(&game).contains(&pid)
}

/// True while `app_name` has a live session, even if another window is in
/// front. Used where a running game must block a destructive action.
///
/// The registry entry is the signal, not the process list: the PID cache is
/// empty for a game started outside its install folder, for an entry without an
/// install path, and for a session that has not spawned its main executable yet.
pub fn is_running_game(app_name: &str) -> bool {
    RUNNING_GAMES
        .read()
        .map(|games| games.iter().any(|game| game.app_name == app_name))
        .unwrap_or(false)
}

pub fn clear_active_running_game(app_name: &str) {
    if let Ok(mut games) = RUNNING_GAMES.write() {
        games.retain(|game| game.app_name != app_name);
    }
}

/// Clears an observed entry without touching a session the launcher owns.
pub fn release_observed_running_game(app_name: &str) {
    if let Ok(mut games) = RUNNING_GAMES.write() {
        games.retain(|game| !(game.app_name == app_name && !game.owned));
    }
}

/// True when a session the launcher itself started is registered for this
/// game; the launcher's exit watcher owns that session's playtime record.
pub fn owned_running_session(app_name: &str) -> bool {
    RUNNING_GAMES
        .read()
        .map(|games| games.iter().any(|game| game.app_name == app_name && game.owned))
        .unwrap_or(false)
}

/// True while any registered game is running. Closing the window keeps the
/// screenshot hotkey and the overlay alive for it.
pub fn has_running_game() -> bool {
    RUNNING_GAMES
        .read()
        .map(|games| !games.is_empty())
        .unwrap_or(false)
}

/// True while a session this launcher started is still open. The window may
/// close to the tray for it; an observed game does not hold an explicit quit.
pub fn has_launcher_session() -> bool {
    RUNNING_GAMES
        .read()
        .map(|games| games.iter().any(|game| game.owned))
        .unwrap_or(false)
}

/// PIDs of one registered game. The task manager uses it for the tracked key
/// instead of whatever game happens to be in front.
pub fn running_game_pids(app_name: &str) -> Vec<u32> {
    running_games()
        .into_iter()
        .find(|game| game.app_name == app_name)
        .map(|game| game_pids_cached(&game))
        .unwrap_or_default()
}

/// PIDs of every running game, for guards that must not touch a game process
/// that happens to be in the background.
pub fn all_game_pids() -> Vec<u32> {
    let mut pids = Vec::new();
    for game in running_games() {
        pids.extend(game_pids_cached(&game));
    }
    pids.sort_unstable();
    pids.dedup();
    pids
}

/// PIDs of the game currently on screen. The overlay metrics and HUD use it.
pub fn active_game_pids() -> Vec<u32> {
    let game = foreground_game().or_else(|| {
        let games = running_games();
        games
            .iter()
            .rev()
            .find(|game| game.owned)
            .or_else(|| games.last())
            .cloned()
    });
    game.map(|game| game_pids_cached(&game)).unwrap_or_default()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameScreenshotItem {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub date_str: String,
    pub timestamp: u64,
    pub size_bytes: u64,
    pub size_str: String,
    pub data_url: String,
    /// Retained for the wire format: the listing ships previews only and the
    /// original is fetched per file when a viewer asks for it.
    #[serde(default)]
    pub full_data_url: String,
    #[serde(default)]
    pub game_title: String,
    /// A file another client owns (Steam's userdata, Ubisoft Connect's folder).
    /// The gallery shows it but never edits, deletes or compresses it.
    #[serde(default)]
    pub read_only: bool,
}

pub fn clean_folder_name(name: &str) -> String {
    name.replace([':', '/', '\\', '*', '?', '"', '<', '>', '|'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn get_user_pictures_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile).join("Pictures");
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(dir) = std::env::var("XDG_PICTURES_DIR") {
            if !dir.trim().is_empty() {
                return PathBuf::from(dir);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join("Pictures");
        }
    }
    std::env::temp_dir()
}

pub fn get_user_videos_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile).join("Videos");
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(dir) = std::env::var("XDG_VIDEOS_DIR") {
            if !dir.trim().is_empty() {
                return PathBuf::from(dir);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join("Videos");
        }
    }
    std::env::temp_dir()
}

pub fn get_user_documents_dir() -> PathBuf {
    #[cfg(windows)]
    {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            return PathBuf::from(profile).join("Documents");
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(dir) = std::env::var("XDG_DOCUMENTS_DIR") {
            if !dir.trim().is_empty() {
                return PathBuf::from(dir);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join("Documents");
        }
    }
    std::env::temp_dir()
}

/// User-configured screenshots root. `None` keeps the legacy
/// `%USERPROFILE%\Pictures\Efxlve Screenshots` layout.
static SCREENSHOT_ROOT: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// When off, the gallery reads the chosen folder only. The extra roots exist to
/// keep captures from other tools visible, not to surprise anyone — a beta
/// tester asked for the switch.
static SCREENSHOT_SCAN_ALL: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

/// Folders the user added to the gallery's read list.
static SCREENSHOT_EXTRA_ROOTS: std::sync::Mutex<Vec<PathBuf>> =
    std::sync::Mutex::new(Vec::new());

/// When true the gallery walks every subfolder of the chosen and added roots.
/// On by default so a copied Steam screenshot tree (userdata/<id>/760/remote/…)
/// is found without asking the user to add each app folder by hand.
static SCREENSHOT_SUBFOLDERS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

/// Automatic folders the user removed from the gallery's read list.
static SCREENSHOT_HIDDEN_ROOTS: std::sync::Mutex<Vec<PathBuf>> =
    std::sync::Mutex::new(Vec::new());

/// Stores the subfolder preference for this session (startup and settings save).
pub fn set_screenshot_subfolders(on: bool) {
    SCREENSHOT_SUBFOLDERS.store(on, std::sync::atomic::Ordering::Relaxed);
}

fn screenshot_subfolders() -> bool {
    SCREENSHOT_SUBFOLDERS.load(std::sync::atomic::Ordering::Relaxed)
}

/// Stores the scan preference for this session (called at startup and on save).
pub fn set_screenshot_scan_all(on: bool) {
    SCREENSHOT_SCAN_ALL.store(on, std::sync::atomic::Ordering::Relaxed);
}

fn screenshot_scan_all() -> bool {
    SCREENSHOT_SCAN_ALL.load(std::sync::atomic::Ordering::Relaxed)
}

/// Windows paths are case-insensitive; the settings list and the automatic list
/// must compare and dedupe the same folder even when one was typed differently.
#[cfg(windows)]
fn root_key(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// Other platforms compare paths exactly: `/home/A` and `/home/a` are different.
#[cfg(not(windows))]
fn root_key(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn same_path(a: &Path, b: &Path) -> bool {
    root_key(a) == root_key(b)
}

/// Drops blanks and duplicates before a list reaches the settings file.
pub fn clean_root_list(values: Vec<String>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut roots = Vec::new();
    for value in values {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        if seen.insert(root_key(&path)) {
            roots.push(path);
        }
    }
    roots
}

pub fn set_screenshot_extra_roots(roots: Vec<String>) {
    let cleaned = clean_root_list(roots);
    if let Ok(mut slot) = SCREENSHOT_EXTRA_ROOTS.lock() {
        *slot = cleaned;
    }
}

pub fn set_screenshot_hidden_roots(roots: Vec<String>) {
    let cleaned = clean_root_list(roots);
    if let Ok(mut slot) = SCREENSHOT_HIDDEN_ROOTS.lock() {
        *slot = cleaned;
    }
}

fn screenshot_extra_roots() -> Vec<PathBuf> {
    SCREENSHOT_EXTRA_ROOTS
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default()
}

fn screenshot_hidden_roots() -> Vec<PathBuf> {
    SCREENSHOT_HIDDEN_ROOTS
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default()
}

/// Stores the configured root for this session (called at startup and on save).
pub fn set_screenshot_root(root: Option<String>) {
    let cleaned = root
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .map(PathBuf::from);
    if let Ok(mut slot) = SCREENSHOT_ROOT.lock() {
        *slot = cleaned;
    }
}

fn configured_screenshot_root() -> Option<PathBuf> {
    SCREENSHOT_ROOT.lock().ok().and_then(|slot| slot.clone())
}

/// Pure resolver: the configured folder wins, otherwise the Pictures default.
/// Kept pure so the fallback rule is unit-testable without session state.
pub fn resolve_screenshot_root(configured: Option<&Path>) -> PathBuf {
    match configured {
        Some(path) => path.to_path_buf(),
        None => get_user_pictures_dir().join("Efxlve Screenshots"),
    }
}

/// Root that holds one screenshot folder per game.
pub fn screenshots_root() -> PathBuf {
    resolve_screenshot_root(configured_screenshot_root().as_deref())
}

/// The folders the stores and Game Bar write into. They are only scanned while
/// "also scan the store folders" is on.
fn automatic_screenshot_roots() -> Vec<PathBuf> {
    let pictures = get_user_pictures_dir();
    let mut roots = vec![
        pictures.join("Efxlve Screenshots"),
        get_user_videos_dir().join("Captures"),
        pictures.join("UbisoftConnect"),
        // Rockstar keeps its captures under Documents\Rockstar Games\<game>\Screenshots.
        get_user_documents_dir().join("Rockstar Games"),
    ];
    // The old Ubisoft client used Uplay; only offer it when it exists.
    let uplay = pictures.join("Uplay");
    if uplay.is_dir() {
        roots.push(uplay);
    }
    // GOG Galaxy writes its F12 captures under Documents/GOG Galaxy/Screenshots.
    let gog = get_user_documents_dir()
        .join("GOG Galaxy")
        .join("Screenshots");
    if gog.is_dir() {
        roots.push(gog);
    }
    if let Some(steam) = crate::steam::steam_install_path() {
        roots.push(steam.join("userdata"));
    }
    roots
}

/// The final read list in display order. The chosen folder is always first and
/// cannot be removed; automatic folders follow only when scanning is on, then
/// the folders the user added. Hidden folders are skipped everywhere.
fn merge_screenshot_roots(
    chosen: PathBuf,
    scan_all: bool,
    automatic: Vec<PathBuf>,
    extra: Vec<PathBuf>,
    hidden: &[PathBuf],
) -> Vec<PathBuf> {
    let hidden: HashSet<String> = hidden.iter().map(|path| root_key(path)).collect();
    let mut seen = HashSet::new();
    let mut roots = Vec::new();
    let mut push = |path: PathBuf, roots: &mut Vec<PathBuf>| {
        if path.as_os_str().is_empty() {
            return;
        }
        let key = root_key(&path);
        if hidden.contains(&key) || !seen.insert(key) {
            return;
        }
        roots.push(path);
    };

    push(chosen, &mut roots);
    if scan_all {
        for path in automatic {
            push(path, &mut roots);
        }
    }
    for path in extra {
        push(path, &mut roots);
    }
    roots
}

/// Every root the gallery reads from.
///
/// The scan walks more than the configured folder — Steam's userdata, Game Bar
/// captures, Rockstar's Documents folder — and a capture the user can see must
/// also be editable where it lives, so the write guard accepts them all.
///
/// It does NOT walk the whole Documents folder: that pulled in unrelated images
/// from every app that writes there, which a beta tester rightly reported.
pub fn screenshot_roots() -> Vec<PathBuf> {
    merge_screenshot_roots(
        screenshots_root(),
        screenshot_scan_all(),
        automatic_screenshot_roots(),
        screenshot_extra_roots(),
        &screenshot_hidden_roots(),
    )
}

/// The roots as labels for the settings row, so the user can see where the
/// gallery reads from instead of guessing.
#[tauri::command]
pub fn screenshot_scan_roots() -> Vec<String> {
    screenshot_roots()
        .iter()
        .map(|root| root.to_string_lossy().to_string())
        .collect()
}

fn root_strings(roots: &[PathBuf]) -> Vec<String> {
    roots
        .iter()
        .map(|root| root.to_string_lossy().to_string())
        .collect()
}

/// Saves the user's add/remove overrides. The chosen screenshot folder stays
/// out of both lists: the gallery always reads it.
fn persist_root_overrides(app: &AppHandle, extra: &[PathBuf], hidden: &[PathBuf]) {
    let mut settings = crate::load_settings(app);
    settings.screenshot_extra_roots = root_strings(extra);
    settings.screenshot_hidden_roots = root_strings(hidden);
    crate::save_settings(app, &settings);
}

/// Adds a folder the gallery should read. A removed automatic folder is simply
/// unhidden again; anything else becomes a user root.
#[tauri::command]
pub fn epic_add_screenshot_root(app: AppHandle, path: String) -> Vec<String> {
    let Some(path) = clean_root_list(vec![path]).into_iter().next() else {
        return screenshot_scan_roots();
    };
    let key = root_key(&path);
    if key == root_key(&screenshots_root()) {
        return screenshot_scan_roots();
    }

    let automatic = automatic_screenshot_roots();
    let is_automatic = automatic.iter().any(|root| root_key(root) == key);
    let mut extra = screenshot_extra_roots();
    let mut hidden = screenshot_hidden_roots();

    // Picking a folder that was removed before re-enables it instead of
    // creating a second entry, whether it was automatic or user-added.
    hidden.retain(|root| root_key(root) != key);
    if !is_automatic && !extra.iter().any(|root| root_key(root) == key) {
        extra.push(path);
    }

    set_screenshot_extra_roots(root_strings(&extra));
    set_screenshot_hidden_roots(root_strings(&hidden));
    persist_root_overrides(&app, &extra, &hidden);
    screenshot_scan_roots()
}

/// Removes one folder from the gallery's read list. The chosen screenshot
/// folder is fixed: captures are written there.
#[tauri::command]
pub fn epic_remove_screenshot_root(app: AppHandle, path: String) -> Vec<String> {
    let Some(path) = clean_root_list(vec![path]).into_iter().next() else {
        return screenshot_scan_roots();
    };
    let key = root_key(&path);
    if key == root_key(&screenshots_root()) {
        return screenshot_scan_roots();
    }

    let automatic = automatic_screenshot_roots();
    let mut extra = screenshot_extra_roots();
    let mut hidden = screenshot_hidden_roots();

    if extra.iter().any(|root| root_key(root) == key) {
        extra.retain(|root| root_key(root) != key);
    } else if automatic.iter().any(|root| root_key(root) == key)
        && !hidden.iter().any(|root| root_key(root) == key)
    {
        hidden.push(path);
    }

    set_screenshot_extra_roots(root_strings(&extra));
    set_screenshot_hidden_roots(root_strings(&hidden));
    persist_root_overrides(&app, &extra, &hidden);
    screenshot_scan_roots()
}

/// True when a path lives under one of the roots the gallery scans.
pub fn is_under_screenshot_roots(path: &Path) -> bool {
    screenshot_roots().iter().any(|root| path.starts_with(root))
}

pub fn game_screenshots_dir(clean_title: &str) -> PathBuf {
    screenshots_root().join(clean_title)
}

pub fn format_bytes(bytes: u64) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("{} B", bytes)
    }
}

pub fn file_to_data_url(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => "image/png",
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

/// Size under which a screenshot is its own preview: compressed captures and
/// client thumbnails are already small enough for the grid.
const PREVIEW_MAX_BYTES: u64 = 200 * 1024;

/// Preview data URL for the gallery grid.
///
/// Full-size captures would cross the IPC boundary as hundreds of megabytes of
/// base64 (Rust string, JSON copy, WebView copy), which kills the process on a
/// folder of 4K PNGs. Large files get a cached JPEG thumbnail instead; the
/// original is read only when the lightbox, share sheet or compressor asks for
/// it. A file no preview can be produced for (GDI+ cannot read AVIF/WebP)
/// reports an empty preview: the grid shows a placeholder, the WebView builds
/// one from the original and `epic_save_screenshot_preview` caches it.
pub fn file_to_preview_data_url(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    if metadata.len() <= PREVIEW_MAX_BYTES {
        return file_to_data_url(path);
    }

    let cache_dir = shot_thumbs_dir();
    let cached = shot_thumb_path(&cache_dir, path, &metadata);
    if !cached.is_file()
        && (std::fs::create_dir_all(&cache_dir).is_err()
            || win_capture::make_thumbnail(path, &cached, 480).is_err())
    {
        // Falling back to the full file here would restore the exact memory
        // spike this helper exists to prevent.
        return Some(String::new());
    }
    if let Some(data) = file_to_data_url(&cached) {
        return Some(data);
    }
    // A preview that cannot be read is worse than none: drop it and let the
    // next listing regenerate it.
    let _ = std::fs::remove_file(&cached);
    Some(String::new())
}

/// `~/.config/efxlve/shot_thumbs` on Windows, `$XDG_CACHE_HOME/efxlve` (or
/// `~/.cache/efxlve`) elsewhere, next to the other launcher caches.
fn shot_thumbs_dir() -> PathBuf {
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        return PathBuf::from(profile)
            .join(".config")
            .join("efxlve")
            .join("shot_thumbs");
    }
    let cache = std::env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache"))
        })
        .unwrap_or_else(std::env::temp_dir);
    cache.join("efxlve").join("shot_thumbs")
}

/// Cache file keyed by path, mtime and size: a compressed or replaced capture
/// gets a new key, so a stale preview is never served.
fn shot_thumb_path(cache_dir: &Path, path: &Path, metadata: &std::fs::Metadata) -> PathBuf {
    use std::hash::{Hash, Hasher};

    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    path.to_string_lossy().to_lowercase().hash(&mut hasher);
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
        .hash(&mut hasher);
    metadata.len().hash(&mut hasher);
    cache_dir.join(format!("{:016x}.jpg", hasher.finish()))
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct SYSTEMTIME {
    pub w_year: u16,
    pub w_month: u16,
    pub w_day_of_week: u16,
    pub w_day: u16,
    pub w_hour: u16,
    pub w_minute: u16,
    pub w_second: u16,
    pub w_milliseconds: u16,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct FILETIME {
    pub dw_low_date_time: u32,
    pub dw_high_date_time: u32,
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn GetLocalTime(lpSystemTime: *mut SYSTEMTIME);
    fn FileTimeToLocalFileTime(lpFileTime: *const FILETIME, lpLocalFileTime: *mut FILETIME) -> i32;
    fn FileTimeToSystemTime(lpFileTime: *const FILETIME, lpSystemTime: *mut SYSTEMTIME) -> i32;
}

pub fn get_local_now_systemtime() -> SYSTEMTIME {
    #[cfg(target_os = "windows")]
    unsafe {
        let mut st = SYSTEMTIME::default();
        GetLocalTime(&mut st);
        st
    }
    #[cfg(not(target_os = "windows"))]
    SYSTEMTIME::default()
}

pub fn get_file_local_datetime_str(
    _path: &Path,
    metadata: &std::fs::Metadata,
    epoch_sec: u64,
) -> String {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        let ft_u64 = metadata.last_write_time();
        let ft_utc = FILETIME {
            dw_low_date_time: (ft_u64 & 0xFFFFFFFF) as u32,
            dw_high_date_time: (ft_u64 >> 32) as u32,
        };
        let mut ft_local = FILETIME::default();
        let mut st = SYSTEMTIME::default();
        unsafe {
            if FileTimeToLocalFileTime(&ft_utc, &mut ft_local) != 0
                && FileTimeToSystemTime(&ft_local, &mut st) != 0
            {
                return format!(
                    "{:02}.{:02}.{:04} {:02}:{:02}:{:02}",
                    st.w_day, st.w_month, st.w_year, st.w_hour, st.w_minute, st.w_second
                );
            }
        }
    }
    chrono_fallback(epoch_sec)
}

static TITLE_CACHE: std::sync::RwLock<
    Option<(std::time::Instant, std::collections::HashMap<String, String>)>,
> = std::sync::RwLock::new(None);

/// Resolves raw identifiers (such as Epic 32-hex app names, codenames like Ginger/Heather/Jasper/Brill,
/// or numeric Steam App IDs) to clean, human-readable game titles across all supported stores.
pub fn resolve_name_to_game_title(raw_name: &str) -> Option<String> {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_lowercase();

    // 1. Check title cache (30s TTL)
    const TTL: std::time::Duration = std::time::Duration::from_secs(30);
    if let Ok(guard) = TITLE_CACHE.read() {
        if let Some((at, map)) = guard.as_ref() {
            if at.elapsed() < TTL {
                if let Some(t) = map.get(&lower) {
                    if t.is_empty() {
                        return None;
                    }
                    return Some(t.clone());
                }
                return None;
            }
        }
    }

    // 2. Build or refresh cache with fast sources (installed.json is only ~10 KB)
    let mut map = std::collections::HashMap::new();
    let config = crate::legendary::skip::default_config_dir();

    // Epic / Legendary: installed.json
    let inst_path = config.join("installed.json");
    if let Ok(text) = std::fs::read_to_string(&inst_path) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
            if let Some(obj) = val.as_object() {
                for (k, v) in obj {
                    let title = v
                        .get("title")
                        .or_else(|| v.get("app_title"))
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .trim();
                    if !title.is_empty() {
                        map.insert(k.to_lowercase(), title.to_string());
                        map.insert(title.to_lowercase(), title.to_string());
                        if let Some(app_name) = v.get("app_name").and_then(|s| s.as_str()) {
                            map.insert(app_name.to_lowercase(), title.to_string());
                        }
                    }
                }
            }
        }
    }

    // Steam games across library folders
    if let Some(steam) = crate::steam::steam_install_path() {
        for folder in crate::steam::library_folders(&steam) {
            if let Ok(entries) = std::fs::read_dir(&folder) {
                for entry in entries.flatten() {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if fname.starts_with("appmanifest_") && fname.ends_with(".acf") {
                        let id = fname
                            .trim_start_matches("appmanifest_")
                            .trim_end_matches(".acf")
                            .to_string();
                        if let Ok(content) = std::fs::read_to_string(entry.path()) {
                            for line in content.lines() {
                                let l = line.trim();
                                if l.starts_with("\"name\"") {
                                    let parts: Vec<&str> = l.split('"').collect();
                                    if parts.len() >= 4 && !parts[3].trim().is_empty() {
                                        let name = parts[3].trim().to_string();
                                        // Steam leaves the app id in the manifest
                                        // while it updates or verifies a game;
                                        // filing screenshots under it is worse than
                                        // the folder/app-name fallbacks below.
                                        if crate::steam::is_placeholder_app_name(&name) {
                                            break;
                                        }
                                        map.insert(id.to_lowercase(), name.clone());
                                        map.insert(name.to_lowercase(), name.clone());
                                        map.insert(format!("steam_{}", id.to_lowercase()), name);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Nile (Amazon) installed games
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let nile_inst = PathBuf::from(profile)
            .join(".config")
            .join("nile")
            .join("installed.json");
        if let Ok(text) = std::fs::read_to_string(&nile_inst) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(obj) = val.as_object() {
                    for (k, v) in obj {
                        if let Some(t) = v.get("title").and_then(|s| s.as_str()) {
                            if !t.trim().is_empty() {
                                map.insert(k.to_lowercase(), t.trim().to_string());
                                map.insert(t.trim().to_lowercase(), t.trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    let mut result = map.get(&lower).cloned();

    // 3. Fallback: check individual 2 KB metadata file metadata/<trimmed>.json
    if result.is_none() && trimmed.len() >= 3 {
        let meta_file = config.join("metadata").join(format!("{trimmed}.json"));
        if let Ok(text) = std::fs::read_to_string(&meta_file) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                if let Some(t) = v
                    .get("app_title")
                    .or_else(|| v.get("title"))
                    .and_then(|s| s.as_str())
                {
                    let cleaned = t.trim().to_string();
                    if !cleaned.is_empty() {
                        result = Some(cleaned);
                    }
                }
            }
        }
    }

    map.insert(lower.clone(), result.clone().unwrap_or_default());

    if let Ok(mut guard) = TITLE_CACHE.write() {
        *guard = Some((std::time::Instant::now(), map));
    }

    result
}

/// Automatically renames/merges screenshot folders named after raw IDs or codenames
/// (e.g. 3419b0161b3c4b5da5f33ab69ad030f0, Ginger, Heather) into their clean readable game titles.
pub fn migrate_known_app_folders(root: &Path) {
    if !root.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let folder_name = entry.file_name().to_string_lossy().to_string();
        let is_candidate = (folder_name.len() == 32
            && folder_name.chars().all(|c| c.is_ascii_hexdigit()))
            || matches!(
                folder_name.to_lowercase().as_str(),
                "ginger" | "heather" | "jasper" | "brill"
            );
        if is_candidate {
            if let Some(resolved) = resolve_name_to_game_title(&folder_name) {
                let clean = clean_folder_name(&resolved);
                if !clean.is_empty() && !clean.eq_ignore_ascii_case(&folder_name) {
                    let target_dir = root.join(&clean);
                    if let Ok(()) = std::fs::create_dir_all(&target_dir) {
                        if let Ok(files) = std::fs::read_dir(&path) {
                            for file_entry in files.flatten() {
                                let fpath = file_entry.path();
                                if fpath.is_file() {
                                    let fname = file_entry.file_name();
                                    let target_file = target_dir.join(&fname);
                                    if !target_file.exists() {
                                        let _ = std::fs::rename(&fpath, &target_file);
                                    }
                                }
                            }
                        }
                        let _ = std::fs::remove_dir(&path);
                    }
                }
            }
        }
    }
}

pub fn detect_game_title_from_path(path: &Path) -> String {
    let parent = path.parent();
    let parent_name = parent
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");

    if parent_name.eq_ignore_ascii_case("screenshots") {
        if let Some(grandparent) = parent.and_then(|p| p.parent()) {
            let gp_name = grandparent
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            let great_gp_name = grandparent
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("");

            // Steam screenshots: .../userdata/<acc>/760/remote/<app_id>/screenshots/
            if great_gp_name.eq_ignore_ascii_case("remote") && gp_name.chars().all(|c| c.is_ascii_digit()) {
                if let Some(title) = resolve_name_to_game_title(gp_name) {
                    return title;
                }
                return format!("Steam {}", gp_name);
            }

            // Documents/<Game>/Screenshots or Pictures/<Game>/Screenshots
            if !gp_name.is_empty()
                && !matches!(
                    gp_name.to_lowercase().as_str(),
                    "pictures" | "documents" | "remote" | "videos" | "temp" | "my games" | "rockstar games"
                )
            {
                if let Some(title) = resolve_name_to_game_title(gp_name) {
                    return title;
                }
                return gp_name.to_string();
            }
        }
    }

    if parent_name.eq_ignore_ascii_case("Captures") {
        let file_stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        for marker in [" 202", " 201", " Screenshot 20"] {
            if let Some(pos) = file_stem.find(marker) {
                let candidate = file_stem[..pos].trim();
                if !candidate.is_empty() {
                    return candidate.to_string();
                }
            }
        }
        return "Captures".to_string();
    }

    if !parent_name.is_empty()
        && !matches!(
            parent_name.to_lowercase().as_str(),
            "efxlve screenshots"
                | "pictures"
                | "videos"
                | "screenshots"
                | "ubisoftconnect"
                | "uplay"
                | "temp"
        )
    {
        if let Some(title) = resolve_name_to_game_title(parent_name) {
            return title;
        }
        return parent_name.to_string();
    }

    String::new()
}

/// One gallery row without its preview.
///
/// Reading the image is the expensive part of the scan, so it is kept apart:
/// the Media Studio page lists every capture first, keeps the newest ones and
/// only then builds their thumbnails.
fn shot_item(path: &Path) -> Option<GameScreenshotItem> {
    if !is_screenshot_file(path) {
        return None;
    }
    let metadata = std::fs::metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }

    let file_name = path.file_name()?.to_string_lossy().to_string();
    let size_bytes = metadata.len();
    let size_str = format_bytes(size_bytes);

    let modified = metadata
        .modified()
        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
    let duration = modified
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let timestamp = duration.as_secs();

    // Get Windows' real local file time and date (local timezone instead of UTC)
    let datetime = get_file_local_datetime_str(path, &metadata, timestamp);
    let game_title = detect_game_title_from_path(path);

    Some(GameScreenshotItem {
        id: format!("{}_{}", file_name, timestamp),
        file_path: path.to_string_lossy().to_string(),
        file_name,
        date_str: datetime,
        timestamp,
        size_bytes,
        size_str,
        data_url: String::new(),
        full_data_url: String::new(),
        game_title,
        read_only: false,
    })
}

/// One item with its grid preview, for the per-game gallery.
fn parse_file_to_item(path: &Path) -> Option<GameScreenshotItem> {
    let mut item = shot_item(path)?;
    item.data_url = file_to_preview_data_url(path).unwrap_or_default();
    Some(item)
}

/// One launcher capture as a gallery item, preview included.
///
/// The Steam listing reuses this so a shot taken with the launcher hotkey shows
/// on the Steam game's page next to the client's own captures.
pub fn capture_item(path: &Path) -> Option<GameScreenshotItem> {
    parse_file_to_item(path)
}

fn chrono_fallback(epoch_sec: u64) -> String {
    let days_since_epoch = epoch_sec / 86400;
    let day_sec = epoch_sec % 86400;
    let hours = (day_sec / 3600) % 24;
    let minutes = (day_sec / 60) % 60;
    let seconds = day_sec % 60;

    let mut year = 1970;
    let mut days_left = days_since_epoch;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        let days_in_year = if leap { 366 } else { 365 };
        if days_left < days_in_year {
            break;
        }
        days_left -= days_in_year;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let month_days = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut month = 1;
    for &d in &month_days {
        if days_left < d {
            break;
        }
        days_left -= d;
        month += 1;
    }
    let day = days_left + 1;
    format!(
        "{:02}.{:02}.{:04} {:02}:{:02}:{:02}",
        day, month, year, hours, minutes, seconds
    )
}

/// Scans and returns all of a game's screenshots from disk.
#[tauri::command]
pub async fn epic_get_game_screenshots(
    _app: AppHandle,
    app_name: String,
    title: String,
) -> Result<Vec<GameScreenshotItem>, String> {
    tokio::task::spawn_blocking(move || {
        let mut walk = ScanWalk::new(None, 0);
        let clean_t = clean_folder_name(&title);
        let clean_app = clean_folder_name(&app_name);

        // 1. Per-game folders: the configured root plus the legacy default so
        // screenshots taken before a folder change stay visible.
        let legacy_root = get_user_pictures_dir().join("Efxlve Screenshots");
        let dirs_to_check = vec![
            game_screenshots_dir(&clean_t),
            game_screenshots_dir(&clean_app),
            legacy_root.join(&clean_t),
            legacy_root.join(&clean_app),
            get_user_pictures_dir().join(&clean_t),
        ];

        for dir in dirs_to_check {
            scan_dir_files(&dir, &mut walk);
        }

        // 2. Ubisoft Connect's own captures: the client groups them under
        // `Pictures\UbisoftConnect\<game>` (older builds used `Pictures\Uplay`).
        // Loose files in the root are matched by title like Game Bar captures.
        if app_name.starts_with("ubisoft::") {
            for root_name in ["UbisoftConnect", "Uplay"] {
                let root = get_user_pictures_dir().join(root_name);
                if !root.is_dir() {
                    continue;
                }
                let Ok(entries) = std::fs::read_dir(&root) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        let folder = clean_folder_name(&entry.file_name().to_string_lossy());
                        if folder.eq_ignore_ascii_case(&clean_t) || folder.eq_ignore_ascii_case(&clean_app) {
                            scan_dir_files(&path, &mut walk);
                        }
                    } else {
                        let name = path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .unwrap_or("")
                            .to_lowercase();
                        if name.contains(&clean_t.to_lowercase())
                            || (!clean_app.is_empty() && name.contains(&clean_app.to_lowercase()))
                        {
                            walk.take(path);
                        }
                    }
                }
            }
        }

        // 3. Windows Game Bar / Captures folder: %USERPROFILE%\Videos\Captures
        let captures_dir = get_user_videos_dir().join("Captures");
        if captures_dir.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&captures_dir) {
                let lower_title = clean_t.to_lowercase();
                let lower_app = clean_app.to_lowercase();
                for entry in entries.flatten() {
                    let path = entry.path();
                    let name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    // Match when the file name contains the game title or app_name
                    if name.contains(&lower_title)
                        || (!lower_app.is_empty() && name.contains(&lower_app))
                    {
                        walk.take(path);
                    }
                }
            }
        }

        // The cap comes before the previews: a folder with thousands of shots
        // must not decode files the gallery never shows.
        newest_candidates(&mut walk.candidates, SCREENSHOT_LIST_CAP);
        let mut results: Vec<GameScreenshotItem> = walk
            .candidates
            .iter()
            .filter_map(|candidate| parse_file_to_item(&candidate.path))
            .collect();

        let fallback_title = if !title.is_empty() {
            title.clone()
        } else {
            clean_t.clone()
        };
        for item in &mut results {
            if item.game_title.is_empty() {
                item.game_title = fallback_title.clone();
            }
            // A file the Ubisoft client wrote stays read-only; the launcher's
            // own per-game captures in the same list remain editable.
            item.read_only = is_client_owned_shot(Path::new(&item.file_path));
        }

        // Sort newest to oldest
        results.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
        Ok(results)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One capture found by a walk, with the timestamp the "newest first" cap needs.
struct ShotCandidate {
    path: PathBuf,
    timestamp: u64,
}

/// A capture file the gallery can show. Checked while walking so a folder of
/// videos cannot push a screenshot out of the newest-N cap.
fn is_screenshot_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif")
}

fn shot_candidate(path: PathBuf) -> Option<ShotCandidate> {
    if !is_screenshot_file(&path) {
        return None;
    }
    let metadata = std::fs::metadata(&path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    let timestamp = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some(ShotCandidate { path, timestamp })
}

/// Newest first, capped. The cap has to come before any preview is built:
/// decoding a 4K capture costs far more than listing it, and a library with
/// thousands of shots would spend the wait on files the grid never shows.
fn newest_candidates(candidates: &mut Vec<ShotCandidate>, cap: usize) {
    candidates.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    candidates.truncate(cap);
}

fn scan_dir_files(dir: &Path, walk: &mut ScanWalk) {
    if dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                if !walk.visit() {
                    return;
                }
                let path = entry.path();
                if path.is_file() {
                    walk.take(path);
                }
            }
        }
    }
}

/// Deepest level the recursive walk follows. A copied Steam tree keeps its
/// captures under `userdata/<account>/760/remote/<app>/screenshots`, five
/// levels below the chosen folder; anything deeper is not a screenshot tree.
const MAX_SCREENSHOT_DEPTH: usize = 8;

/// Walks a root the way a file manager would: every subfolder, to a bounded
/// depth. Symlinks are skipped so a junction cannot loop the scan.
fn scan_dir_recursive(dir: &Path, depth: usize, walk: &mut ScanWalk) {
    if depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if !walk.visit() {
            return;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            scan_dir_recursive(&path, depth - 1, walk);
        } else if file_type.is_file() {
            walk.take(path);
        }
    }
}

/// A root that keeps one folder per game, plus optional loose files. This is
/// the shape of the chosen folder, the legacy folder and every folder the user
/// adds by hand. `recursive` follows nested folders too, which is what a
/// backup of a Steam screenshot tree needs.
fn scan_per_game_root(root: &Path, recursive: bool, walk: &mut ScanWalk) {
    if !root.is_dir() {
        return;
    }
    if recursive {
        scan_dir_recursive(root, MAX_SCREENSHOT_DEPTH, walk);
        return;
    }
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            if !walk.visit() {
                return;
            }
            let path = entry.path();
            if path.is_dir() {
                scan_dir_files(&path, walk);
            } else if path.is_file() {
                walk.take(path);
            }
        }
    }
}

/// Rockstar keeps captures under `<game>\Screenshots` and
/// `<game>\Profiles\<profile>\Screenshots`.
fn scan_rockstar_root(root: &Path, walk: &mut ScanWalk) {
    if !root.is_dir() {
        return;
    }
    if let Ok(games) = std::fs::read_dir(root) {
        for game in games.flatten() {
            if !walk.visit() {
                return;
            }
            let game_path = game.path();
            if !game_path.is_dir() {
                continue;
            }
            scan_dir_files(&game_path.join("Screenshots"), walk);
            if let Ok(profiles) = std::fs::read_dir(game_path.join("Profiles")) {
                for profile in profiles.flatten() {
                    scan_dir_files(&profile.path().join("Screenshots"), walk);
                }
            }
        }
    }
}

/// Steam stores each app's captures under
/// `userdata\<account>\760\remote\<app>\screenshots`.
fn scan_steam_userdata(root: &Path, walk: &mut ScanWalk) {
    if !root.is_dir() {
        return;
    }
    if let Ok(accounts) = std::fs::read_dir(root) {
        for account in accounts.flatten() {
            if !walk.visit() {
                return;
            }
            let remote = account.path().join("760").join("remote");
            if let Ok(apps) = std::fs::read_dir(remote) {
                for app in apps.flatten() {
                    scan_dir_files(&app.path().join("screenshots"), walk);
                }
            }
        }
    }
}

/// Most recent captures a gallery keeps. The Media Studio page shows the same
/// number in its cap note; older files stay on disk.
const SCREENSHOT_LIST_CAP: usize = 300;

/// Most folder entries one walk may visit.
///
/// The chosen folder is any folder: a whole pictures library, a drive root or a
/// copied Steam tree. Walking one of those took minutes, and because the page
/// only heard "scan started" it looked like an endless refresh. The ceiling
/// bounds that wait; the newest captures are still chosen from everything the
/// walk did see before the ceiling.
const SCAN_WALK_ENTRY_BUDGET: usize = 200_000;

/// How often a running walk tells the page how many entries it has seen.
const SCAN_WALK_REPORT: std::time::Duration = std::time::Duration::from_millis(500);

/// How far along a gallery scan is.
///
/// `scan_id` is the id the page passed to the command: a scan started by the
/// settings page (id 0) or an older retry must not drive the Media Studio bar.
/// `phase` is `"scan"` while the roots are opened, `"walk"` while the folders
/// are walked (`done` is the entry count, no total) and `"preview"` while the
/// grid thumbnails are built.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MediaScanProgress<'a> {
    scan_id: u64,
    phase: &'a str,
    done: usize,
    total: usize,
}

fn emit_scan_progress(
    app: &AppHandle,
    scan_id: u64,
    phase: &'static str,
    done: usize,
    total: usize,
) {
    let _ = app.emit(
        "media-scan-progress",
        MediaScanProgress {
            scan_id,
            phase,
            done,
            total,
        },
    );
}

/// One folder walk's shared state: the captures found so far, the paths already
/// counted, and the budget that keeps a huge tree from holding the tab.
struct ScanWalk<'a> {
    candidates: Vec<ShotCandidate>,
    scanned: std::collections::HashSet<PathBuf>,
    entries: usize,
    app: Option<&'a AppHandle>,
    scan_id: u64,
    last_report: std::time::Instant,
}

impl<'a> ScanWalk<'a> {
    fn new(app: Option<&'a AppHandle>, scan_id: u64) -> Self {
        Self {
            candidates: Vec::new(),
            scanned: std::collections::HashSet::new(),
            entries: 0,
            app,
            scan_id,
            last_report: std::time::Instant::now(),
        }
    }

    /// Counts one visited entry; `false` means the budget is spent and the
    /// caller must stop walking.
    fn visit(&mut self) -> bool {
        self.entries += 1;
        if self.entries > SCAN_WALK_ENTRY_BUDGET {
            return false;
        }
        if let Some(app) = self.app {
            if self.last_report.elapsed() >= SCAN_WALK_REPORT {
                self.last_report = std::time::Instant::now();
                emit_scan_progress(app, self.scan_id, "walk", self.entries, 0);
            }
        }
        true
    }

    /// Records one file when it is a capture this walk has not seen yet.
    fn take(&mut self, path: PathBuf) {
        if !self.scanned.insert(path.clone()) {
            return;
        }
        if let Some(candidate) = shot_candidate(path) {
            self.candidates.push(candidate);
        }
    }
}

/// Builds the grid previews for the captures the page will show.
///
/// Decoding a 4K PNG costs more than the rest of the scan put together, so the
/// files are split over a few workers and the page hears how far along it is
/// instead of waiting on an empty grid.
fn fill_media_previews(items: &mut [GameScreenshotItem], app: &AppHandle, scan_id: u64) {
    let total = items.len();
    emit_scan_progress(app, scan_id, "preview", 0, total);
    if total == 0 {
        return;
    }

    let workers = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1)
        .clamp(1, 4);
    let chunk = total.div_ceil(workers);
    let done = std::sync::atomic::AtomicUsize::new(0);

    std::thread::scope(|scope| {
        for part in items.chunks_mut(chunk) {
            let done = &done;
            let app = app.clone();
            scope.spawn(move || {
                for item in part {
                    item.data_url =
                        file_to_preview_data_url(Path::new(&item.file_path)).unwrap_or_default();
                    let seen = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                    // One event per image would cost more than the thumbnail.
                    if seen % 8 == 0 || seen == total {
                        emit_scan_progress(&app, scan_id, "preview", seen, total);
                    }
                }
            });
        }
    });
}

/// Folders whose screenshots belong to another client: Steam's own captures
/// (`userdata/<account>/760/remote/<app>/screenshots`) and Ubisoft Connect's
/// (older builds wrote to `Uplay`). This launcher only lists and opens them.
fn client_owned_shot_roots() -> Vec<PathBuf> {
    let mut roots = vec![
        get_user_pictures_dir().join("UbisoftConnect"),
        get_user_pictures_dir().join("Uplay"),
    ];
    if let Some(steam) = crate::steam::steam_install_path() {
        roots.push(steam.join("userdata"));
    }
    roots
}

/// True when a capture lives in a client's own folder and must stay read-only.
fn is_client_owned_shot(path: &Path) -> bool {
    client_owned_shot_roots()
        .iter()
        .any(|root| path.starts_with(root))
}

/// Scans and returns all screenshots from all games and capture folders from disk,
/// sorted chronologically (newest to oldest). `scan_id` tags the progress events
/// so the page only paints the bar of the scan it started.
#[tauri::command]
pub async fn epic_get_all_screenshots(
    app: AppHandle,
    scan_id: u64,
) -> Result<Vec<GameScreenshotItem>, String> {
    tokio::task::spawn_blocking(move || {
        emit_scan_progress(&app, scan_id, "scan", 0, 0);
        let mut walk = ScanWalk::new(Some(&app), scan_id);

        // The settings page lists exactly the roots this loop scans. Hidden
        // folders are already gone from `screenshot_roots`, and every folder
        // the user added is in the same list.
        let chosen = screenshots_root();
        let legacy = get_user_pictures_dir().join("Efxlve Screenshots");
        let scan_subfolders = screenshot_subfolders();
        let captures = get_user_videos_dir().join("Captures");
        let ubisoft = get_user_pictures_dir().join("UbisoftConnect");
        let uplay = get_user_pictures_dir().join("Uplay");
        let rockstar = get_user_documents_dir().join("Rockstar Games");
        let steam = crate::steam::steam_install_path().map(|path| path.join("userdata"));

        for root in screenshot_roots() {
            if same_path(&root, &captures) {
                // Game Bar writes files directly into Videos\Captures.
                scan_dir_files(&root, &mut walk);
            } else if same_path(&root, &ubisoft) || same_path(&root, &uplay) {
                scan_per_game_root(&root, scan_subfolders, &mut walk);
            } else if same_path(&root, &rockstar) {
                scan_rockstar_root(&root, &mut walk);
            } else if steam.as_ref().is_some_and(|steam| same_path(&root, steam)) {
                scan_steam_userdata(&root, &mut walk);
            } else {
                // The chosen folder, its legacy twin and every user-added
                // folder keep one subfolder per game.
                if same_path(&root, &chosen) || same_path(&root, &legacy) {
                    migrate_known_app_folders(&root);
                }
                scan_per_game_root(&root, scan_subfolders, &mut walk);
            }
        }

        newest_candidates(&mut walk.candidates, SCREENSHOT_LIST_CAP);
        let mut results: Vec<GameScreenshotItem> = walk
            .candidates
            .into_iter()
            .filter_map(|candidate| shot_item(&candidate.path))
            .collect();
        // The studio lists the clients' own folders too: those files stay
        // read-only here exactly as they are on the game page. Resolving the
        // roots once keeps `steam_install_path` out of the per-row loop.
        let client_roots = client_owned_shot_roots();
        for item in &mut results {
            item.read_only = client_roots
                .iter()
                .any(|root| Path::new(&item.file_path).starts_with(root));
        }
        fill_media_previews(&mut results, &app, scan_id);
        Ok(results)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Full-resolution data URL for one screenshot, produced only when the
/// lightbox, share sheet or compressor asks for it. The listing ships previews.
#[tauri::command]
pub async fn epic_get_screenshot_full_data(file_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&file_path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "avif") {
            return Err("@t:ss.fileNotFound".to_string());
        }
        let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
        if !metadata.is_file() {
            return Err("@t:ss.fileNotFound".to_string());
        }
        // A file this large is not a screenshot and would only repeat the
        // memory spike the preview listing avoids.
        if metadata.len() > 64 * 1024 * 1024 {
            return Err("Screenshot is too large to load".to_string());
        }
        file_to_data_url(path).ok_or_else(|| "@t:ss.fileNotFound".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stores a grid preview the WebView generated for a format GDI+ cannot read
/// (AVIF/WebP), so the next listing serves it from the disk cache.
#[tauri::command]
pub async fn epic_save_screenshot_preview(
    file_path: String,
    data_url: String,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&file_path);
        let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
        if !metadata.is_file() {
            return Err("@t:ss.fileNotFound".to_string());
        }
        let encoded = data_url
            .strip_prefix("data:image/jpeg;base64,")
            .ok_or_else(|| "Preview must be a JPEG data URL".to_string())?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .map_err(|e| e.to_string())?;
        if bytes.len() > 512 * 1024 {
            return Err("Preview is too large".to_string());
        }
        let cache_dir = shot_thumbs_dir();
        std::fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
        std::fs::write(shot_thumb_path(&cache_dir, path, &metadata), bytes)
            .map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "windows")]
#[path = "screenshot_capture.rs"]
mod win_capture;

/// The recorder's frame grabber (same module as the F12 capture).
#[cfg(target_os = "windows")]
pub use win_capture::capture_frame_jpeg;

#[cfg(not(target_os = "windows"))]
#[path = "screenshot_capture_stub.rs"]
mod win_capture;

/// The stub keeps the recorder's frame-grabber name so the clip code links on
/// every platform; it reports the "Windows only" error instead of a frame.
#[cfg(not(target_os = "windows"))]
pub use win_capture::capture_frame_jpeg;


/// Synchronously captures the primary screen and saves it to the running game's folder.
/// Refuses when the game is not running or not in front, and ignores a second
/// request while one capture is in flight.
pub fn capture_game_screenshot_sync(
    app_name: &str,
    title: &str,
) -> Result<GameScreenshotItem, String> {
    // Achievement souvenirs pass an empty app name: they mean "whatever game
    // owns the window right now".
    let game = if app_name.is_empty() {
        foreground_game().ok_or_else(|| "@t:ss.notInGame".to_string())?
    } else {
        running_games()
            .into_iter()
            .find(|game| game.app_name == app_name)
            .ok_or_else(|| "@t:ss.notInGame".to_string())?
    };
    if !game_window_is_foreground_for(&game.app_name) {
        return Err("@t:ss.notInGame".to_string());
    }
    if CAPTURE_BUSY.swap(true, std::sync::atomic::Ordering::AcqRel) {
        return Err("@t:ss.busy".to_string());
    }
    // The registered title is what the folder was named from; a caller's title
    // can be empty or a stale page label.
    let _ = title;
    struct ReleaseCapture;
    impl Drop for ReleaseCapture {
        fn drop(&mut self) {
            CAPTURE_BUSY.store(false, std::sync::atomic::Ordering::Release);
        }
    }
    let _guard = ReleaseCapture;
    capture_screen_to_game_folder(&game.app_name, &game.title)
}

fn capture_screen_to_game_folder(
    app_name: &str,
    title: &str,
) -> Result<GameScreenshotItem, String> {
    let clean_t = if !title.trim().is_empty() && title.trim() != app_name.trim() {
        clean_folder_name(title)
    } else if let Some(resolved) = resolve_name_to_game_title(app_name) {
        clean_folder_name(&resolved)
    } else if !title.trim().is_empty() {
        clean_folder_name(title)
    } else {
        clean_folder_name(app_name)
    };
    let target_dir = game_screenshots_dir(&clean_t);
    let _ = std::fs::create_dir_all(&target_dir);

    let st = get_local_now_systemtime();
    let file_name = if st.w_year >= 2020 {
        format!(
            "{}_{:04}-{:02}-{:02}_{:02}-{:02}-{:02}_{:03}.png",
            clean_t.replace(' ', "_"),
            st.w_year,
            st.w_month,
            st.w_day,
            st.w_hour,
            st.w_minute,
            st.w_second,
            st.w_milliseconds
        )
    } else {
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        format!("{}_Screenshot_{}.png", clean_t.replace(' ', "_"), timestamp)
    };
    let target_file = target_dir.join(&file_name);

    // 1. Try native Win32 GDI + GDI+ first (< 20 ms, full physical resolution)
    let native_res = win_capture::capture_screen_native(&target_file);

    // The PowerShell fallback is a Windows shell path; elsewhere native capture
    // is the only implementation and its error is returned as-is.
    #[cfg(not(windows))]
    {
        return Err(format!(
            "@t:ss.captureFailedNative\u{1f}{:?}",
            native_res.err()
        ));
    }

    #[cfg(windows)]
    if native_res
        .as_ref()
        .err()
        .is_some_and(|err| err == win_capture::BLACK_FRAME_ERROR)
    {
        // The desktop DC handed back an empty frame and the GPU fallback could
        // not replace it. PowerShell reads the same DC, so it would only write a
        // black PNG. The player sees a translated sentence, not the internal
        // "black frame" marker.
        return Err("@t:ss.captureFailedBlackFrame".to_string());
    }

    #[cfg(windows)]
    if native_res.is_err() {
        // 2. Fallback: DPI-aware PowerShell command (full 2560x1600 resolution)
        let target_str = target_file.to_string_lossy().to_string();
        let ps_code = format!(
            r#"
[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms') | Out-Null
[System.Reflection.Assembly]::LoadWithPartialName('System.Drawing') | Out-Null
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class DpiAware {{ [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }}' -ErrorAction SilentlyContinue
[DpiAware]::SetProcessDPIAware()
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save('{}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
"#,
            target_str.replace('\'', "''")
        );

        let utf16_bytes: Vec<u8> = ps_code
            .encode_utf16()
            .flat_map(|u| u.to_le_bytes())
            .collect();
        let encoded_cmd = base64::engine::general_purpose::STANDARD.encode(&utf16_bytes);

        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("powershell.exe");
        cmd.arg("-NoProfile")
            .arg("-NonInteractive")
            .arg("-EncodedCommand")
            .arg(&encoded_cmd);
        cmd.creation_flags(0x08000000);
        let _ = cmd.status();

        if !target_file.exists() {
            return Err(format!(
                "@t:ss.captureFailedNative\u{1f}{:?}",
                native_res.err()
            ));
        }
    }

    parse_file_to_item(&target_file).ok_or_else(|| "@t:ss.fileReadFailed".to_string())
}

static SCREENSHOT_HOTKEY: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0x7B);

/// Updates the screenshot hotkey (default: 0x7B = VK_F12).
#[tauri::command]
pub fn epic_set_screenshot_hotkey(vkey: i32) {
    if vkey > 0 {
        SCREENSHOT_HOTKEY.store(vkey, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Returns the active screenshot hotkey virtual key code (test accessor; the
/// hook reads the atomic directly, so this is not an IPC command).
#[cfg(test)]
pub fn epic_get_screenshot_hotkey() -> i32 {
    SCREENSHOT_HOTKEY.load(std::sync::atomic::Ordering::Relaxed)
}

/// Games the user turned capture off for ("Disable for this game" on the game
/// page). The F12 listener and the manual capture path both consult it.
static DISABLED_GAMES: std::sync::RwLock<Vec<String>> = std::sync::RwLock::new(Vec::new());

/// Replaces the disabled list (boot reads it from settings, the command saves).
pub fn set_disabled_games(list: Vec<String>) {
    if let Ok(mut guard) = DISABLED_GAMES.write() {
        *guard = list;
    }
}

fn capture_disabled(app_name: &str) -> bool {
    DISABLED_GAMES
        .read()
        .map(|list| list.iter().any(|key| key == app_name))
        .unwrap_or(false)
}

/// Turns capture off for one game (or back on). The settings file remembers it.
#[tauri::command]
pub fn epic_set_screenshot_disabled_games(app: AppHandle, games: Vec<String>) {
    let cleaned: Vec<String> = games
        .into_iter()
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
        .collect();
    set_disabled_games(cleaned.clone());
    let mut settings = crate::load_settings(&app);
    settings.screenshot_disabled_games = cleaned;
    crate::save_settings(&app, &settings);
}

/// The games with capture turned off (the overlay's settings row reads this).
#[tauri::command]
pub fn epic_get_screenshot_disabled_games() -> Vec<String> {
    DISABLED_GAMES
        .read()
        .map(|list| list.clone())
        .unwrap_or_default()
}

/// Turns "read the chosen folder only" on or off. The settings file remembers it.
#[tauri::command]
pub fn epic_set_screenshot_scan_all(app: AppHandle, scan_all: bool) {
    set_screenshot_scan_all(scan_all);
    let mut settings = crate::load_settings(&app);
    settings.screenshot_scan_all = scan_all;
    crate::save_settings(&app, &settings);
}

/// Whether the gallery walks the extra store folders (default on).
#[tauri::command]
pub fn epic_get_screenshot_scan_all() -> bool {
    screenshot_scan_all()
}

/// Turns the deep subfolder walk of the chosen and added folders on or off.
#[tauri::command]
pub fn epic_set_screenshot_subfolders(app: AppHandle, enabled: bool) {
    set_screenshot_subfolders(enabled);
    let mut settings = crate::load_settings(&app);
    settings.screenshot_scan_subfolders = enabled;
    crate::save_settings(&app, &settings);
}

/// Whether the gallery walks nested subfolders (default on).
#[tauri::command]
pub fn epic_get_screenshot_subfolders() -> bool {
    screenshot_subfolders()
}

/// Background listener that captures a screenshot when the hotkey (default F12) is pressed while a game is running.
#[cfg(target_os = "windows")]
pub fn start_f12_listener(app: AppHandle) {
    std::thread::spawn(move || {
        #[link(name = "user32")]
        extern "system" {
            fn GetAsyncKeyState(vKey: i32) -> i16;
        }

        let mut was_down = false;
        let mut was_clip_down = false;
        let mut last_capture_time = std::time::Instant::now() - std::time::Duration::from_secs(10);

        loop {
            // Only check the hotkey while a game owns the foreground window.
            let running = foreground_running_game();
            let Some((app_name, title)) = running else {
                was_down = false;
                // The clip key is tracked separately; a release while another
                // window was in front must not count as an edge on return.
                was_clip_down = false;
                std::thread::sleep(std::time::Duration::from_millis(250));
                continue;
            };
            // A game with capture turned off never fires the hotkey.
            if capture_disabled(&app_name) {
                was_down = false;
                was_clip_down = false;
                std::thread::sleep(std::time::Duration::from_millis(250));
                continue;
            }

            std::thread::sleep(std::time::Duration::from_millis(20));

            let hotkey = SCREENSHOT_HOTKEY.load(std::sync::atomic::Ordering::Relaxed);
            let state = unsafe { GetAsyncKeyState(hotkey) };
            let is_down = (state as u16 & 0x8000) != 0;

            if is_down && !was_down {
                // Hotkey pressed! (key-down edge)
                if last_capture_time.elapsed() >= std::time::Duration::from_millis(400) {
                    last_capture_time = std::time::Instant::now();
                    // 1. IMMEDIATE SHUTTER TRIGGER (shutter sound and UI notice with 0 ms delay)
                    let _ = app.emit(
                        "screenshot-shutter",
                        serde_json::json!({
                            "id": app_name,
                            "title": title,
                        }),
                    );

                    // 2. Hardware screenshot capture in the background (< 110 ms)
                    let app_clone = app.clone();
                    let app_name_clone = app_name.clone();
                    let title_clone = title.clone();
                    std::thread::spawn(move || {
                        // A busy capture is dropped; the previous one is still writing.
                        match capture_game_screenshot_sync(&app_name_clone, &title_clone) {
                            Ok(item) => {
                                let _ = app_clone.emit(
                                    "screenshot-captured",
                                    serde_json::json!({
                                        "id": app_name_clone,
                                        "title": title_clone,
                                        "item": item,
                                    }),
                                );
                            }
                            Err(err) => {
                                // The shutter already fired; without this the player
                                // only hears the sound and never learns why no file
                                // appeared.
                                crate::perf::write_line_global(&format!(
                                    "screenshot: capture failed: {err}"
                                ));
                                let _ = app_clone.emit(
                                    "screenshot-error",
                                    serde_json::json!({
                                        "id": app_name_clone,
                                        "title": title_clone,
                                        "message": err,
                                    }),
                                );
                            }
                        }
                    });
                }
            }

            was_down = is_down;

            // The clip hotkey toggles recording; its edge is tracked apart from
            // the screenshot key so holding one never blocks the other.
            let clip_key = crate::legendary::clip_recorder::hotkey();
            if clip_key > 0 {
                let clip_state = unsafe { GetAsyncKeyState(clip_key as i32) };
                let clip_down = (clip_state as u16 & 0x8000) != 0;
                if clip_down && !was_clip_down {
                    if crate::legendary::clip_recorder::running() {
                        crate::legendary::clip_recorder::stop();
                        crate::legendary::clip_recorder::log(&app, "hotkey: stop requested");
                        let _ = app.emit("clip-stopping", ());
                    } else {
                        crate::legendary::clip_recorder::log(&app, "hotkey: start requested");
                        match crate::legendary::clip_recorder::start(&app, &title) {
                            Ok(()) => {
                                let _ = app.emit("clip-started", serde_json::json!({ "title": title }));
                            }
                            Err(err) => {
                                let _ = app.emit("clip-error", err);
                            }
                        }
                    }
                }
                was_clip_down = clip_down;
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn start_f12_listener(_app: AppHandle) {}

/// Replaces the original screenshot with a compressed image (AVIF / WebP / JPEG).
/// On success it removes the original raw file and returns the new file.
#[tauri::command]
pub async fn epic_replace_screenshot_with_compressed(
    _app: AppHandle,
    original_path: String,
    compressed_base64: String,
    new_ext: String,
) -> Result<GameScreenshotItem, String> {
    tokio::task::spawn_blocking(move || {
        let orig = Path::new(&original_path);
        if !orig.exists() || !orig.is_file() {
            return Err("@t:ss.originalNotFound".to_string());
        }

        let clean_b64 = if let Some(idx) = compressed_base64.find(',') {
            &compressed_base64[idx + 1..]
        } else {
            &compressed_base64
        };

        let bytes = base64::engine::general_purpose::STANDARD
            .decode(clean_b64)
            .map_err(|e| format!("@t:ss.base64Failed\u{1f}{e}"))?;

        if bytes.is_empty() {
            return Err("@t:ss.emptyData".to_string());
        }

        let clean_ext = new_ext.trim().trim_start_matches('.').to_lowercase();
        let valid_ext = match clean_ext.as_str() {
            "avif" => "avif",
            "webp" => "webp",
            "jpg" | "jpeg" => "jpg",
            _ => "avif",
        };

        let parent_dir = orig.parent().unwrap_or_else(|| Path::new("."));
        let file_stem = orig
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("screenshot");
        let new_file_name = format!("{}.{}", file_stem, valid_ext);
        let new_path = parent_dir.join(&new_file_name);

        std::fs::write(&new_path, &bytes)
            .map_err(|e| format!("@t:ss.writeCompressedFailed\u{1f}{e}"))?;

        // Clean up the old raw file if it has a different extension (e.g. .png -> .avif)
        if new_path != orig && orig.exists() {
            let _ = std::fs::remove_file(orig);
        }

        parse_file_to_item(&new_path).ok_or_else(|| "@t:ss.compressedReadFailed".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes a screenshot file.
#[tauri::command]
pub async fn epic_delete_game_screenshot(
    _app: AppHandle,
    file_path: String,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&file_path);
        if p.exists() && p.is_file() {
            std::fs::remove_file(p)
                .map(|_| true)
                .map_err(|e| e.to_string())
        } else {
            Err("@t:ss.fileNotFound".to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes an edited copy of a screenshot and returns its path.
///
/// The original stays untouched unless `replace` is set — and only a PNG can be
/// replaced, so the encoded data always matches the extension. Copies land next
/// to the original as `<name>_edited.png` (`_edited-2`, … when taken).
#[tauri::command]
pub async fn epic_save_edited_screenshot(
    file_path: String,
    data_url: String,
    replace: bool,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let source = PathBuf::from(&file_path);
        if !source.is_file() {
            return Err("@t:ss.fileNotFound".to_string());
        }
        // The path comes from the UI; writing must stay inside a folder the
        // gallery actually reads (the configured root, Steam's userdata, Game
        // Bar captures, …), so a wrong one cannot touch anything else on disk.
        if !is_under_screenshot_roots(&source) {
            return Err("@t:ss.outsideRoot".to_string());
        }
        let bytes = decode_data_url(&data_url)?;
        let is_png = source
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("png"))
            .unwrap_or(false);
        let target = if replace && is_png {
            source.clone()
        } else {
            edited_sibling(&source)
        };
        std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
        Ok(target.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `<stem>_edited.png`, then `_edited-2.png`, … so nothing is overwritten.
fn edited_sibling(source: &Path) -> PathBuf {
    let dir = source.parent().unwrap_or_else(|| Path::new("."));
    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "screenshot".to_string());
    let mut candidate = dir.join(format!("{stem}_edited.png"));
    let mut index = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{stem}_edited-{index}.png"));
        index += 1;
    }
    candidate
}

/// `data:image/png;base64,…` (or a bare base64 payload) → bytes.
fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    let payload = data_url
        .split_once(',')
        .map(|(_, rest)| rest)
        .unwrap_or(data_url)
        .trim();
    base64::engine::general_purpose::STANDARD
        .decode(payload)
        .map_err(|_| "@t:ss.badImage".to_string())
}

/// Discord refuses anything over 8 MB on a webhook, which a clip passes long
/// before it is worth sending. The share path cuts the range down first.
pub const DISCORD_WEBHOOK_LIMIT: u64 = 8 * 1024 * 1024;

/// Checks a webhook URL against Discord's own hosts. Everything shared here goes
/// to the user's own channel address, and nowhere else.
pub(crate) fn checked_webhook(webhook: &str) -> Result<String, String> {
    let webhook = webhook.trim().to_string();
    let allowed = [
        "https://discord.com/api/webhooks/",
        "https://discordapp.com/api/webhooks/",
        "https://canary.discord.com/api/webhooks/",
        "https://ptb.discord.com/api/webhooks/",
    ];
    if !allowed.iter().any(|prefix| webhook.starts_with(prefix)) {
        return Err("@t:ss.badWebhook".to_string());
    }
    Ok(webhook)
}

/// Posts one file to a webhook, with an optional message. Shared by screenshots
/// and clips: the multipart shape and the status mapping are the same.
pub(crate) async fn post_webhook_file(
    webhook: &str,
    bytes: &[u8],
    upload_name: &str,
    mime: &str,
    message: &str,
) -> Result<(), String> {
    let boundary = format!(
        "----efxlve{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let payload = serde_json::json!({ "content": message }).to_string();
    let mut body: Vec<u8> = Vec::with_capacity(bytes.len() + 512);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"payload_json\"\r\n\r\n{payload}\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"{upload_name}\"\r\nContent-Type: {mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|_| "@t:ss.shareFailed".to_string())?;
    let response = client
        .post(webhook)
        .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
        .body(body)
        .send()
        .await
        .map_err(|_| "@t:ss.shareFailed".to_string())?;

    match response.status().as_u16() {
        200 | 204 => Ok(()),
        401 | 403 | 404 => Err("@t:ss.badWebhook".to_string()),
        413 => Err("@t:ss.shareTooLarge".to_string()),
        429 => Err("@t:ss.shareRateLimited".to_string()),
        _ => Err("@t:ss.shareFailed".to_string()),
    }
}

/// Posts a screenshot to the user's own Discord webhook.
///
/// One-click sharing without asking anyone for API keys: the webhook is the
/// user's own channel address. The command refuses anything that is not a
/// Discord webhook URL, so it cannot be used to post anywhere else.
#[tauri::command]
pub async fn screenshot_share_discord(
    webhook: String,
    file_path: Option<String>,
    data_url: Option<String>,
    file_name: String,
    message: String,
) -> Result<(), String> {
    let webhook = checked_webhook(&webhook)?;

    // The caller sends a path for formats Discord accepts, and a PNG data URL
    // for anything it does not (AVIF), so the upload always lands.
    let (bytes, upload_name, mime) = match (file_path, data_url) {
        (Some(path), _) if Path::new(&path).is_file() => {
            let bytes = std::fs::read(&path).map_err(|_| "@t:ss.fileNotFound".to_string())?;
            let name = Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| file_name.clone());
            let mime = match Path::new(&name)
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase())
                .unwrap_or_default()
                .as_str()
            {
                "jpg" | "jpeg" => "image/jpeg",
                "webp" => "image/webp",
                "gif" => "image/gif",
                _ => "image/png",
            };
            (bytes, name, mime.to_string())
        }
        (_, Some(url)) => (
            decode_data_url(&url)?,
            if file_name.trim().is_empty() {
                "screenshot.png".to_string()
            } else {
                file_name.clone()
            },
            "image/png".to_string(),
        ),
        _ => return Err("@t:ss.fileNotFound".to_string()),
    };

    post_webhook_file(&webhook, &bytes, &upload_name, &mime, &message).await
}

/// The name Discord gives a webhook, so the list can show "#screenshots" style
/// labels instead of raw URLs. Also proves the URL works before it is stored.
#[tauri::command]
pub async fn screenshot_webhook_info(webhook: String) -> Result<String, String> {
    let webhook = checked_webhook(&webhook)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| "@t:ss.shareFailed".to_string())?;
    let response = client
        .get(&webhook)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| "@t:ss.shareFailed".to_string())?;
    match response.status().as_u16() {
        200 => {
            let body = response
                .json::<serde_json::Value>()
                .await
                .map_err(|_| "@t:ss.badWebhook".to_string())?;
            Ok(body
                .get("name")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .to_string())
        }
        401 | 403 | 404 => Err("@t:ss.badWebhook".to_string()),
        _ => Err("@t:ss.shareFailed".to_string()),
    }
}

/// Per-game folder the Ubisoft Connect client writes its captures to. Falls
/// back to the client's root when it stores loose files there.
fn ubisoft_game_dir(title: &str) -> Option<PathBuf> {
    let clean = clean_folder_name(title);
    for root_name in ["UbisoftConnect", "Uplay"] {
        let root = get_user_pictures_dir().join(root_name);
        if !root.is_dir() {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(&root) {
            for entry in entries.flatten() {
                if entry.path().is_dir()
                    && clean_folder_name(&entry.file_name().to_string_lossy()).eq_ignore_ascii_case(&clean)
                {
                    return Some(entry.path());
                }
            }
        }
        return Some(root);
    }
    None
}

/// Opens the game's screenshots folder with Windows Explorer.
#[tauri::command]
pub async fn epic_open_game_screenshots_folder(
    _app: AppHandle,
    app_name: String,
    title: String,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let clean_t = if !title.trim().is_empty() {
            clean_folder_name(&title)
        } else {
            clean_folder_name(&app_name)
        };
        // Ubisoft games keep their captures in the client's own folder.
        let target_dir = if clean_t.is_empty() {
            screenshots_root()
        } else if app_name.starts_with("ubisoft::") {
            ubisoft_game_dir(&title).unwrap_or_else(|| game_screenshots_dir(&clean_t))
        } else {
            game_screenshots_dir(&clean_t)
        };
        let _ = std::fs::create_dir_all(&target_dir);

        // Rule 10: opening a folder = explorer from Rust
        let _ = std::process::Command::new("explorer.exe")
            .arg(&target_dir)
            .spawn();
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Effective screenshots root (configured folder or the Pictures default).
#[tauri::command]
pub fn epic_get_screenshot_dir(app: AppHandle) -> String {
    set_screenshot_root(crate::load_settings(&app).screenshot_dir);
    screenshots_root().to_string_lossy().to_string()
}

/// Files and bytes currently stored in the effective screenshots root.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotMoveInfo {
    pub count: u32,
    pub bytes: u64,
    pub dir: String,
}

/// Outcome of a screenshots root change (`skipped` = target file already existed).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotDirResult {
    pub dir: String,
    pub moved: u32,
    pub skipped: u32,
}

/// Counts screenshot files directly under `root` and inside its game folders.
fn count_screenshots_in(root: &Path) -> (u32, u64) {
    let mut count = 0u32;
    let mut bytes = 0u64;
    let Ok(entries) = std::fs::read_dir(root) else {
        return (0, 0);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Ok(files) = std::fs::read_dir(&path) {
                for file in files.flatten() {
                    let file_path = file.path();
                    if file_path.is_file() {
                        count += 1;
                        bytes += file_path.metadata().map(|m| m.len()).unwrap_or(0);
                    }
                }
            }
        } else if path.is_file() {
            count += 1;
            bytes += path.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (count, bytes)
}

/// Moves one file; falls back to copy + delete when the target is on another drive.
fn move_file_to(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    std::fs::copy(from, to).map_err(|e| e.to_string())?;
    std::fs::remove_file(from).map_err(|e| e.to_string())?;
    Ok(())
}

/// Moves every screenshot from `old_root` into `new_root`, keeping the per-game
/// folder layout. Files that already exist at the target are left untouched.
fn move_screenshots(old_root: &Path, new_root: &Path) -> Result<(u32, u32), String> {
    if !old_root.is_dir() || old_root == new_root {
        return Ok((0, 0));
    }
    std::fs::create_dir_all(new_root).map_err(|e| e.to_string())?;
    let mut moved = 0u32;
    let mut skipped = 0u32;
    let entries = std::fs::read_dir(old_root).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let dest_dir = new_root.join(entry.file_name());
            let files = std::fs::read_dir(&path).map_err(|e| e.to_string())?;
            for file in files.flatten() {
                let file_path = file.path();
                if !file_path.is_file() {
                    continue;
                }
                let target = dest_dir.join(file.file_name());
                if target.exists() {
                    skipped += 1;
                    continue;
                }
                move_file_to(&file_path, &target)?;
                moved += 1;
            }
        } else if path.is_file() {
            let target = new_root.join(entry.file_name());
            if target.exists() {
                skipped += 1;
                continue;
            }
            move_file_to(&path, &target)?;
            moved += 1;
        }
    }
    Ok((moved, skipped))
}

/// Stats for the "move existing screenshots?" confirmation.
#[tauri::command]
pub fn epic_get_screenshot_move_info(app: AppHandle) -> ScreenshotMoveInfo {
    set_screenshot_root(crate::load_settings(&app).screenshot_dir);
    let root = screenshots_root();
    let (count, bytes) = count_screenshots_in(&root);
    ScreenshotMoveInfo {
        count,
        bytes,
        dir: root.to_string_lossy().to_string(),
    }
}

/// Opens the effective screenshots root, creating it when missing.
#[tauri::command]
pub fn epic_open_screenshot_dir(app: AppHandle) -> Result<String, String> {
    set_screenshot_root(crate::load_settings(&app).screenshot_dir);
    let root = screenshots_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("@t:ss.dirCreateFailed\u{1f}{e}"))?;
    #[cfg(windows)]
    let res = std::process::Command::new("explorer").arg(&root).spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg(&root).spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let res = std::process::Command::new("xdg-open").arg(&root).spawn();
    res.map(|_| "@t:win.folderOpened".to_string())
        .map_err(|e| format!("@t:win.folderOpenFailed\u{1f}{e}"))
}

/// Saves the screenshots root (`None` = default). With `move_existing`, the
/// files from the previous root are moved into the new one first.
#[tauri::command]
pub fn epic_set_screenshot_dir(
    app: AppHandle,
    path: Option<String>,
    move_existing: Option<bool>,
) -> Result<ScreenshotDirResult, String> {
    let cleaned = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    if let Some(dir) = &cleaned {
        std::fs::create_dir_all(dir).map_err(|e| format!("@t:ss.dirCreateFailed\u{1f}{e}"))?;
    }
    let old_root = screenshots_root();
    let new_root = resolve_screenshot_root(cleaned.as_deref().map(Path::new));
    let mut moved = 0u32;
    let mut skipped = 0u32;
    if move_existing.unwrap_or(false) && old_root != new_root {
        let (m, s) = move_screenshots(&old_root, &new_root)
            .map_err(|e| format!("@t:ss.moveFailed\u{1f}{e}"))?;
        moved = m;
        skipped = s;
    }
    let mut settings = crate::load_settings(&app);
    settings.screenshot_dir = cleaned;
    crate::save_settings(&app, &settings);
    set_screenshot_root(settings.screenshot_dir.clone());
    Ok(ScreenshotDirResult {
        dir: new_root.to_string_lossy().to_string(),
        moved,
        skipped,
    })
}

/// Detects new screenshots taken during play and moves / links them.
pub fn scan_new_captures_for_game(
    clean_title: &str,
    start_time: std::time::SystemTime,
) -> Vec<PathBuf> {
    let mut added = Vec::new();
    let target_dir = game_screenshots_dir(clean_title);
    let _ = std::fs::create_dir_all(&target_dir);

    // 1. Pictures\Screenshots check
    let pic_ss = get_user_pictures_dir().join("Screenshots");
    if pic_ss.is_dir() {
        if let Ok(entries) = std::fs::read_dir(pic_ss) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Ok(meta) = path.metadata() {
                    if meta.is_file() {
                        if let Ok(mod_time) = meta.modified() {
                            if mod_time >= start_time {
                                if let Some(name) = path.file_name() {
                                    let dest = target_dir.join(name);
                                    if !dest.exists() {
                                        if let Ok(_) = std::fs::copy(&path, &dest) {
                                            added.push(dest);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Videos\Captures check
    let vid_cap = get_user_videos_dir().join("Captures");
    if vid_cap.is_dir() {
        if let Ok(entries) = std::fs::read_dir(vid_cap) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Ok(meta) = path.metadata() {
                    if meta.is_file() {
                        if let Ok(mod_time) = meta.modified() {
                            if mod_time >= start_time {
                                if let Some(name) = path.file_name() {
                                    let dest = target_dir.join(name);
                                    if !dest.exists() {
                                        if let Ok(_) = std::fs::copy(&path, &dest) {
                                            added.push(dest);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    added
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clean_folder_name() {
        assert_eq!(
            clean_folder_name("Dead by Daylight: Special Edition"),
            "Dead by Daylight Special Edition"
        );
        assert_eq!(
            clean_folder_name("Tom Clancy's The Division / 2"),
            "Tom Clancy's The Division 2"
        );
    }

    #[test]
    fn screenshot_root_prefers_configured_folder() {
        let custom = Path::new(r"D:\Captures");
        assert_eq!(resolve_screenshot_root(Some(custom)), PathBuf::from(custom));
        assert_eq!(
            resolve_screenshot_root(Some(custom)).join("Game"),
            PathBuf::from(r"D:\Captures").join("Game")
        );
        // No configured folder: the legacy Pictures root stays the default.
        assert!(resolve_screenshot_root(None).ends_with("Efxlve Screenshots"));
    }

    #[test]
    fn screenshot_roots_merge_extra_and_hidden() {
        let chosen = PathBuf::from(r"C:\Shots");
        let automatic = vec![
            PathBuf::from(r"C:\Videos\Captures"),
            PathBuf::from(r"C:\Steam\userdata"),
        ];
        let extra = vec![PathBuf::from(r"D:\My Pics")];
        // Root keys fold case on Windows only; elsewhere hiding is exact.
        #[cfg(windows)]
        let hidden = vec![PathBuf::from(r"c:\videos\captures")];
        #[cfg(not(windows))]
        let hidden = vec![PathBuf::from(r"C:\Videos\Captures")];

        let roots = merge_screenshot_roots(
            chosen.clone(),
            true,
            automatic.clone(),
            extra.clone(),
            &hidden,
        );
        assert_eq!(
            roots,
            vec![
                chosen.clone(),
                PathBuf::from(r"C:\Steam\userdata"),
                PathBuf::from(r"D:\My Pics")
            ]
        );

        // Turning the automatic folders off keeps the chosen folder and the
        // folders the user added by hand.
        let roots = merge_screenshot_roots(chosen.clone(), false, automatic, extra, &[]);
        assert_eq!(roots, vec![chosen, PathBuf::from(r"D:\My Pics")]);
    }

    #[test]
    fn clean_root_list_dedupes_entries() {
        let roots = clean_root_list(vec![
            r"D:\Shots".to_string(),
            r"D:\Shots".to_string(),
            "".to_string(),
        ]);
        assert_eq!(roots, vec![PathBuf::from(r"D:\Shots")]);
    }

    #[cfg(windows)]
    #[test]
    fn clean_root_list_dedupes_case_insensitively() {
        let roots = clean_root_list(vec![
            r"D:\Shots".to_string(),
            " d:\\shots ".to_string(),
        ]);
        assert_eq!(roots, vec![PathBuf::from(r"D:\Shots")]);
    }

    #[test]
    fn move_screenshots_keeps_game_folders_and_skips_existing_files() {
        let base = std::env::temp_dir().join(format!("efxlve-ss-move-{}", std::process::id()));
        let old = base.join("old");
        let new = base.join("new");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(old.join("Game A")).unwrap();
        std::fs::create_dir_all(old.join("Game B")).unwrap();
        std::fs::create_dir_all(new.join("Game B")).unwrap();
        std::fs::write(old.join("Game A").join("a1.png"), b"a1").unwrap();
        std::fs::write(old.join("Game A").join("a2.png"), b"a2").unwrap();
        std::fs::write(old.join("Game B").join("b1.png"), b"b1").unwrap();
        std::fs::write(new.join("Game B").join("b1.png"), b"already").unwrap();
        std::fs::write(old.join("loose.png"), b"loose").unwrap();

        let (count, bytes) = count_screenshots_in(&old);
        assert_eq!(count, 4);
        assert!(bytes > 0);

        let (moved, skipped) = move_screenshots(&old, &new).unwrap();
        assert_eq!((moved, skipped), (3, 1));
        assert!(new.join("Game A").join("a1.png").is_file());
        assert!(new.join("Game A").join("a2.png").is_file());
        assert!(new.join("loose.png").is_file());
        // An existing target file is never overwritten.
        assert_eq!(
            std::fs::read(new.join("Game B").join("b1.png")).unwrap(),
            b"already"
        );
        assert!(!old.join("Game A").join("a1.png").exists());
        // The same root is a no-op even when "move" was requested.
        assert_eq!(move_screenshots(&new, &new).unwrap(), (0, 0));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_chrono_fallback() {
        // 1700000000 = 14.11.2023 22:13:20
        let date_str = chrono_fallback(1700000000);
        assert!(date_str.contains("2023"));
    }

    #[test]
    fn owned_running_session_distinguishes_launcher_sessions_from_observed() {
        clear_active_running_game("steam::owned-test");
        observe_running_game("steam::owned-test", "Observed", None, Vec::new());
        assert!(!owned_running_session("steam::owned-test"));
        set_active_running_game("steam::owned-test", "Owned", None, Vec::new());
        assert!(owned_running_session("steam::owned-test"));
        clear_active_running_game("steam::owned-test");
        assert!(!owned_running_session("steam::owned-test"));
    }

    #[test]
    fn test_running_game_lifecycle() {
        clear_active_running_game("Sugar");
        clear_active_running_game("steam::2");

        set_active_running_game("Sugar", "Alan Wake 2", None, Vec::new());
        assert_eq!(
            get_active_running_game(),
            Some(("Sugar".to_string(), "Alan Wake 2".to_string()))
        );
        assert!(has_launcher_session());
        clear_active_running_game("Sugar");
        assert_eq!(get_active_running_game(), None);

        // A game the launcher only observed still offers a hotkey target, but
        // it must not keep the window open for an explicit quit.
        observe_running_game("steam::2", "Portal 2", None, Vec::new());
        assert_eq!(
            get_active_running_game(),
            Some(("steam::2".to_string(), "Portal 2".to_string()))
        );
        assert!(has_running_game());
        assert!(!has_launcher_session());
        release_observed_running_game("steam::2");
        assert!(!has_running_game());
        assert_eq!(get_active_running_game(), None);

        // Two observed titles: the most recent one owns the fallback target,
        // and closing one hands it back to the other instead of clearing it.
        observe_running_game("steam::3", "Game A", None, Vec::new());
        observe_running_game("steam::4", "Game B", None, Vec::new());
        assert_eq!(
            get_active_running_game(),
            Some(("steam::4".to_string(), "Game B".to_string()))
        );
        release_observed_running_game("steam::4");
        assert_eq!(
            get_active_running_game(),
            Some(("steam::3".to_string(), "Game A".to_string()))
        );
        release_observed_running_game("steam::3");
        assert_eq!(get_active_running_game(), None);
    }

    #[test]
    fn disabled_games_block_capture() {
        set_disabled_games(vec!["steam::1".to_string()]);
        assert!(capture_disabled("steam::1"));
        assert!(!capture_disabled("steam::2"));
        set_disabled_games(Vec::new());
        assert!(!capture_disabled("steam::1"));
    }

    #[test]
    fn test_capture_screen_native() {
        #[cfg(target_os = "windows")]
        {
            let temp_file = std::env::temp_dir().join("efxlve_test_screen_capture.png");
            let _ = std::fs::remove_file(&temp_file);
            let start = std::time::Instant::now();
            let res = win_capture::capture_screen_native(&temp_file);
            let elapsed = start.elapsed();
            println!("Capture result: {:?}, took: {:?}", res, elapsed);
            if let Ok(()) = res {
                assert!(
                    temp_file.exists(),
                    "Captured screenshot file does not exist"
                );
                let meta = temp_file.metadata().unwrap();
                println!("Captured file size: {} KB", meta.len() / 1024);
                assert!(
                    meta.len() > 1000,
                    "Screenshot file is too small (size: {})",
                    meta.len()
                );
                let _ = std::fs::remove_file(&temp_file);
            }
        }
    }

    #[test]
    fn test_local_systemtime_and_file_time() {
        let st = get_local_now_systemtime();
        println!(
            "Local system time: {:04}-{:02}-{:02} {:02}:{:02}:{:02}",
            st.w_year, st.w_month, st.w_day, st.w_hour, st.w_minute, st.w_second
        );
        #[cfg(target_os = "windows")]
        {
            assert!(st.w_year >= 2026);
            assert!(st.w_month >= 1 && st.w_month <= 12);
            assert!(st.w_day >= 1 && st.w_day <= 31);
        }
    }

    #[test]
    fn test_file_local_datetime_str() {
        let temp_file = std::env::temp_dir().join("efxlve_test_time.png");
        std::fs::write(&temp_file, b"fake png data").unwrap();
        let meta = temp_file.metadata().unwrap();
        let dt_str = get_file_local_datetime_str(&temp_file, &meta, 1789859000);
        println!("File local datetime str: {}", dt_str);
        #[cfg(target_os = "windows")]
        {
            assert!(dt_str.contains("2026"));
        }
        let _ = std::fs::remove_file(&temp_file);
    }

    #[test]
    fn test_screenshot_hotkey_set_and_get() {
        epic_set_screenshot_hotkey(0x7A); // F11
        assert_eq!(epic_get_screenshot_hotkey(), 0x7A);
        epic_set_screenshot_hotkey(0x7B); // F12 (reset)
        assert_eq!(epic_get_screenshot_hotkey(), 0x7B);
    }

    #[test]
    fn test_avif_parsing_and_mime() {
        let temp_file = std::env::temp_dir().join("efxlve_test_avif.avif");
        std::fs::write(&temp_file, b"fake avif byte content").unwrap();
        let item = parse_file_to_item(&temp_file);
        assert!(item.is_some(), "AVIF file should be parsed to item");
        let unwrapped = item.unwrap();
        assert!(unwrapped.data_url.starts_with("data:image/avif;base64,"));
        let _ = std::fs::remove_file(&temp_file);
    }

    #[test]
    fn thumb_cache_key_tracks_the_file() {
        let temp_file = std::env::temp_dir().join("efxlve_test_thumb_key.png");
        std::fs::write(&temp_file, b"first").unwrap();
        let cache_dir = Path::new(r"C:\cache");
        let first = shot_thumb_path(cache_dir, &temp_file, &std::fs::metadata(&temp_file).unwrap());

        // The same file and stamp serve the same cache entry.
        let same = shot_thumb_path(cache_dir, &temp_file, &std::fs::metadata(&temp_file).unwrap());
        assert_eq!(first, same);

        // A rewritten capture (different size) gets a fresh key.
        std::fs::write(&temp_file, b"second version with more bytes").unwrap();
        let second = shot_thumb_path(cache_dir, &temp_file, &std::fs::metadata(&temp_file).unwrap());
        assert_ne!(first, second);
        let _ = std::fs::remove_file(&temp_file);
    }

    /// Minimal 24-bit BMP of `width` x `height`: GDI+ reads it like a capture.
    #[cfg(target_os = "windows")]
    fn write_test_bmp(path: &Path, width: u32, height: u32) {
        let row_bytes = ((width * 3 + 3) / 4) * 4;
        let pixels = vec![0x40u8; (row_bytes * height) as usize];
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"BM");
        bytes.extend_from_slice(&(54u32 + pixels.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&54u32.to_le_bytes());
        bytes.extend_from_slice(&40u32.to_le_bytes());
        bytes.extend_from_slice(&(width as i32).to_le_bytes());
        bytes.extend_from_slice(&(height as i32).to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&24u16.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&(pixels.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&2835i32.to_le_bytes());
        bytes.extend_from_slice(&2835i32.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(&pixels);
        std::fs::write(path, bytes).unwrap();
    }

    /// A large capture becomes a small JPEG preview: the gallery listing must
    /// never ship the full-size data URL that used to kill the process.
    #[test]
    #[cfg(target_os = "windows")]
    fn preview_thumbnail_is_cached_and_smaller() {
        let source = std::env::temp_dir().join("efxlve_test_preview.bmp");
        write_test_bmp(&source, 600, 400);
        let source_len = std::fs::metadata(&source).unwrap().len();
        assert!(
            source_len > PREVIEW_MAX_BYTES,
            "test capture must exceed the preview threshold"
        );

        let preview = file_to_preview_data_url(&source).expect("preview");
        assert!(preview.starts_with("data:image/jpeg;base64,"));
        assert!(
            preview.len() < source_len as usize,
            "preview must be smaller than the capture"
        );

        // The second call serves the cache without regenerating.
        let cached = file_to_preview_data_url(&source).expect("cached preview");
        assert_eq!(preview, cached);
        let _ = std::fs::remove_file(&source);
    }

    /// A capture no preview can be produced for must report an empty preview
    /// instead of falling back to the full-size data URL.
    #[test]
    fn unpreviewable_capture_reports_empty_preview() {
        let temp_file = std::env::temp_dir().join("efxlve_test_big_avif.avif");
        std::fs::write(&temp_file, vec![0u8; (PREVIEW_MAX_BYTES + 4096) as usize]).unwrap();
        let item = parse_file_to_item(&temp_file).expect("item");
        assert_eq!(item.data_url, "");
        let _ = std::fs::remove_file(&temp_file);
    }

    /// A preview the WebView generated is cached and served by the next listing.
    #[test]
    fn saved_preview_is_served_by_the_next_listing() {
        let temp_file = std::env::temp_dir().join("efxlve_test_saved_preview.avif");
        std::fs::write(&temp_file, vec![0u8; (PREVIEW_MAX_BYTES + 4096) as usize]).unwrap();
        // Nothing GDI+ can read: the listing reports an empty preview.
        assert_eq!(
            parse_file_to_item(&temp_file).map(|item| item.data_url),
            Some(String::new())
        );

        let preview = format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(b"jpeg preview bytes")
        );
        let rt = tokio::runtime::Runtime::new().unwrap();
        let saved = rt
            .block_on(epic_save_screenshot_preview(
                temp_file.to_string_lossy().to_string(),
                preview.clone(),
            ))
            .expect("save preview");
        assert!(saved);

        // The next listing serves the stored preview.
        let item = parse_file_to_item(&temp_file).expect("item");
        assert_eq!(item.data_url, preview);
        let _ = std::fs::remove_file(&temp_file);
    }

    /// Times preview generation on the real capture folders.
    /// Run: `cargo test live_preview_real_captures -- --ignored --nocapture`
    #[test]
    #[ignore]
    #[cfg(target_os = "windows")]
    fn live_preview_real_captures() {
        let root = get_user_pictures_dir().join("Efxlve Screenshots");
        let mut checked = 0;
        for entry in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            for file in std::fs::read_dir(&path).into_iter().flatten().flatten() {
                let file_path = file.path();
                let size = std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
                let start = std::time::Instant::now();
                let preview = file_to_preview_data_url(&file_path);
                println!(
                    "{} | {} KB -> preview {} KB in {:?}",
                    file_path.file_name().unwrap_or_default().to_string_lossy(),
                    size / 1024,
                    preview.as_deref().map(str::len).unwrap_or(0) / 1024,
                    start.elapsed()
                );
                checked += 1;
                if checked >= 6 {
                    return;
                }
            }
        }
        println!("no capture folders found under {}", root.display());
    }

    /// A copied Steam screenshot tree is several folders deep. The normal
    /// per-game scan stops one level down; the recursive option must reach the
    /// captures without asking the user to add every app folder.
    #[test]
    #[cfg(target_os = "windows")]
    fn recursive_scan_finds_nested_steam_backup() {
        let base = std::env::temp_dir().join(format!(
            "efxlve-ss-recursive-{}",
            std::process::id()
        ));
        let nested = base
            .join("userdata")
            .join("123")
            .join("760")
            .join("remote")
            .join("456")
            .join("screenshots");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&nested).unwrap();
        write_test_bmp(&nested.join("shot.bmp"), 4, 4);

        let mut walk = ScanWalk::new(None, 0);
        scan_per_game_root(&base, false, &mut walk);
        assert!(walk.candidates.is_empty(), "the shallow scan must not reach the backup");

        let mut walk = ScanWalk::new(None, 0);
        scan_per_game_root(&base, true, &mut walk);
        assert_eq!(walk.candidates.len(), 1);
        assert_eq!(
            walk.candidates[0].path.file_name().unwrap_or_default().to_string_lossy(),
            "shot.bmp"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    /// The Media Studio cap must pick the newest files before any preview is
    /// built; decoding the ones that get dropped is the whole first-scan wait.
    #[test]
    fn newest_candidates_keeps_the_newest_and_drops_the_rest() {
        let mut candidates: Vec<ShotCandidate> = [100u64, 300, 200]
            .iter()
            .map(|timestamp| ShotCandidate {
                path: PathBuf::from(format!("shot_{timestamp}.png")),
                timestamp: *timestamp,
            })
            .collect();
        newest_candidates(&mut candidates, 2);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].timestamp, 300);
        assert_eq!(candidates[1].timestamp, 200);
    }

    #[test]
    #[ignore]
    fn test_live_all_screenshots_scan() {
        let start = std::time::Instant::now();
        let mut walk = ScanWalk::new(None, 0);
        let root = screenshots_root();
        migrate_known_app_folders(&root);
        if root.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&root) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        scan_dir_files(&path, &mut walk);
                    }
                }
            }
        }
        println!("Scanned {} screenshots in {:?}", walk.candidates.len(), start.elapsed());
        for candidate in &walk.candidates {
            if let Some(item) = shot_item(&candidate.path) {
                println!("- Game: '{}', File: {}", item.game_title, item.file_name);
            }
        }
    }
}
