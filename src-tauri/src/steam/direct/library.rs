//! Steam libraries, ACF files and the launcher's direct-install record.
//!
//! The game stays a normal Steam install: files live under
//! `steamapps/common/<installdir>` and the source of truth for Steam is its
//! `appmanifest_<appid>.acf`. The JSON record here only keeps what Steam does
//! not store (depot keys for offline verify and the launcher's install mode).

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::plan::SteamDirectPlan;
use super::super::library::library_folders;
use super::super::runtime::path_key;
use super::super::vdf::{parse_vdf, Vdf};

fn copy_dir_missing(source: &Path, destination: &Path) {
    let Ok(entries) = std::fs::read_dir(source) else {
        return;
    };
    if std::fs::create_dir_all(destination).is_err() {
        return;
    }
    for entry in entries.flatten() {
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            copy_dir_missing(&from, &to);
        } else if !to.exists() {
            let _ = std::fs::copy(&from, &to);
        }
    }
}

/// User data directory for the launcher's own Steam direct records and cached
/// manifests. On Windows the launcher app-data directory (redirected by
/// portable mode through APPDATA) is used; on Unix previews the platform data
/// directory is used. An existing legacy `~/.config/efxlve/steam_direct`
/// folder is copied over once. Missing environment variables fall back to a
/// relative path rather than a world-writable temp directory.
#[cfg(windows)]
fn platform_data_dir(_home: Option<&Path>) -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|appdata| {
        PathBuf::from(appdata)
            .join("com.efxlve.launcher")
            .join("steam_direct")
    })
}

#[cfg(target_os = "macos")]
fn platform_data_dir(home: Option<&Path>) -> Option<PathBuf> {
    home.map(|dir| {
        dir.join("Library")
            .join("Application Support")
            .join("com.efxlve.launcher")
            .join("steam_direct")
    })
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn platform_data_dir(home: Option<&Path>) -> Option<PathBuf> {
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| home.map(|dir| dir.join(".local").join("share")))?;
    Some(base.join("com.efxlve.launcher").join("steam_direct"))
}

pub(crate) fn data_dir() -> PathBuf {
    if let Some(path) = std::env::var_os("EFXLVE_STEAM_DIRECT_DATA_DIR") {
        return PathBuf::from(path);
    }
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let legacy = home
        .as_ref()
        .map(|dir| dir.join(".config").join("efxlve").join("steam_direct"));
    let current = platform_data_dir(home.as_deref())
        .or_else(|| legacy.clone())
        .unwrap_or_else(|| {
            PathBuf::from(".").join(".config").join("efxlve").join("steam_direct")
        });
    if !current.exists() {
        static MIGRATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = MIGRATION_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        if !current.exists() {
            if let Some(legacy) = legacy.as_ref().filter(|path| path.is_dir()) {
                copy_dir_missing(legacy, &current);
            }
        }
    }
    current
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DepotRecord {
    pub depot_id: String,
    pub manifest_id: String,
    pub size_bytes: u64,
    /// Normalized file paths from the installed manifest. Used for stale-file
    /// cleanup when Steam will not serve the old manifest again.
    #[serde(default)]
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SteamDirectRecord {
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub library_path: String,
    pub build_id: String,
    pub language: String,
    pub depots: Vec<DepotRecord>,
    /// Depot ID (decimal string) -> 32-byte key as hex.
    #[serde(default)]
    pub depot_keys: BTreeMap<String, String>,
    pub installed_at: u64,
}

fn record_path() -> PathBuf {
    if let Some(path) = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD") {
        return PathBuf::from(path);
    }
    data_dir().join("installs.json")
}

fn sibling_path(path: &Path, suffix: &str) -> PathBuf {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "installs.json".to_string());
    path.with_file_name(format!("{name}.{suffix}"))
}

fn valid_records(mut records: Vec<SteamDirectRecord>) -> Vec<SteamDirectRecord> {
    records.retain(|record| !record.app_id.is_empty() && !record.install_dir.is_empty());
    records
}

fn encode_secret(value: &str) -> Option<String> {
    use base64::Engine as _;
    if value.is_empty() || value.starts_with("dpapi:") {
        return Some(value.to_string());
    }
    let sealed = crate::steam_auth::vault::dpapi::protect(value.as_bytes()).ok()?;
    Some(format!(
        "dpapi:{}",
        base64::engine::general_purpose::STANDARD.encode(sealed)
    ))
}

fn decode_secret(value: &str) -> Option<String> {
    use base64::Engine as _;
    let Some(encoded) = value.strip_prefix("dpapi:") else {
        return Some(value.to_string());
    };
    let sealed = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
    let plain = crate::steam_auth::vault::dpapi::unprotect(&sealed).ok()?;
    String::from_utf8(plain).ok()
}

fn read_records_file(path: &Path) -> Option<Vec<SteamDirectRecord>> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut records = serde_json::from_str::<Vec<SteamDirectRecord>>(&text).ok()?;
    for record in &mut records {
        for value in record.depot_keys.values_mut() {
            if let Some(plain) = decode_secret(value) {
                *value = plain;
            }
        }
    }
    Some(valid_records(records))
}

/// Serializes record read-modify-write updates. Without this two commands that
/// finish close together can overwrite each other's game record.
static RECORDS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn records_guard() -> std::sync::MutexGuard<'static, ()> {
    RECORDS_LOCK.lock().unwrap_or_else(|error| error.into_inner())
}

fn load_records_unlocked() -> Vec<SteamDirectRecord> {
    let path = record_path();
    if let Some(records) = read_records_file(&path) {
        return records;
    }
    // A corrupt or unreadable live file falls back to the last known-good save
    // instead of presenting an empty list that the next save would persist.
    read_records_file(&sibling_path(&path, "bak")).unwrap_or_default()
}

pub(crate) fn load_records() -> Vec<SteamDirectRecord> {
    let _guard = records_guard();
    load_records_unlocked()
}

pub(crate) fn find_record(app_id: &str) -> Option<SteamDirectRecord> {
    let _guard = records_guard();
    load_records_unlocked()
        .into_iter()
        .find(|record| record.app_id == app_id)
}

fn save_failed() -> String {
    "@t:steam.err.secureStore".to_string()
}

fn save_records_unlocked(records: &[SteamDirectRecord]) -> Result<(), String> {
    let mut sealed = records.to_vec();
    for record in &mut sealed {
        for value in record.depot_keys.values_mut() {
            let Some(encoded) = encode_secret(value) else {
                // Never overwrite a record with plaintext depot keys if the OS
                // seal is unavailable; keep the previous record intact.
                return Err(save_failed());
            };
            *value = encoded;
        }
    }
    let text = serde_json::to_string_pretty(&sealed).map_err(|_| save_failed())?;
    let path = record_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| save_failed())?;
    }
    if let Ok(existing) = std::fs::read_to_string(&path) {
        if serde_json::from_str::<Vec<SteamDirectRecord>>(&existing).is_ok() {
            crate::steam_auth::vault::write_private(
                &sibling_path(&path, "bak"),
                existing.as_bytes(),
            )
            .map_err(|_| save_failed())?;
        } else {
            // Keep a corrupt file for recovery instead of silently discarding it.
            crate::steam_auth::vault::write_private(
                &sibling_path(&path, "corrupt"),
                existing.as_bytes(),
            )
            .map_err(|_| save_failed())?;
        }
    }
    let tmp = sibling_path(&path, "tmp");
    crate::steam_auth::vault::write_private(&tmp, text.as_bytes())
        .map_err(|_| save_failed())?;
    if std::fs::read_to_string(&tmp).ok().as_deref() != Some(text.as_str()) {
        let _ = std::fs::remove_file(&tmp);
        return Err(save_failed());
    }
    if std::fs::rename(&tmp, &path).is_err() {
        if std::fs::copy(&tmp, &path).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return Err(save_failed());
        }
        let _ = std::fs::remove_file(&tmp);
    }
    // Keep the backup at the latest valid state so a later corruption never
    // rolls back to an older save.
    crate::steam_auth::vault::write_private(
        &sibling_path(&path, "bak"),
        text.as_bytes(),
    )
    .map_err(|_| save_failed())?;
    Ok(())
}

pub(crate) fn save_record(record: &SteamDirectRecord) -> Result<(), String> {
    let _guard = records_guard();
    let mut records = load_records_unlocked();
    records.retain(|existing| existing.app_id != record.app_id);
    records.push(record.clone());
    records.sort_by(|a, b| a.app_id.cmp(&b.app_id));
    save_records_unlocked(&records)
}

pub(crate) fn remove_record(app_id: &str) -> Result<(), String> {
    let _guard = records_guard();
    let mut records = load_records_unlocked();
    records.retain(|record| record.app_id != app_id);
    save_records_unlocked(&records)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectLibrary {
    pub path: String,
    pub label: String,
    pub free_bytes: Option<u64>,
    pub is_default: bool,
}

fn mount_matches_path(path: &Path, mount: &Path) -> bool {
    #[cfg(windows)]
    {
        let normalize = |value: &Path| {
            let raw = value.to_string_lossy().replace('/', "\\");
            let trimmed = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
                format!(r"\\{rest}")
            } else {
                raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
            };
            trimmed.to_ascii_lowercase()
        };
        let path = normalize(path);
        let mount = normalize(mount);
        let mount = mount.trim_end_matches('\\');
        if mount.is_empty() {
            return false;
        }
        if path == mount {
            return true;
        }
        // Drive roots are "c:" after trimming, so the boundary is "c:\".
        let prefix = format!("{mount}\\");
        path == prefix || path.starts_with(&prefix)
    }
    #[cfg(not(windows))]
    {
        // Path::starts_with compares complete components and is case-sensitive
        // on Unix, so /mnt/data never matches mount /mnt/d.
        path.starts_with(mount)
    }
}

/// Free bytes on the filesystem holding `path`, or `None` when no mounted disk
/// matches (for example an unknown UNC share). A real zero-byte disk is
/// `Some(0)` and must still fail a space preflight.
pub(crate) fn available_space_checked(path: &Path) -> Option<u64> {
    // Resolve symlinks/junctions so a library reached through a link is
    // measured on the filesystem that actually holds its files.
    let probe = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let mut best: Option<(usize, u64)> = None;
    for disk in disks.iter() {
        let mount = disk.mount_point();
        if mount_matches_path(&probe, mount) {
            let length = mount.as_os_str().len();
            if best.map(|(current, _)| length > current).unwrap_or(true) {
                best = Some((length, disk.available_space()));
            }
        }
    }
    best.map(|(_, bytes)| bytes)
}

fn library_labels(steam: &Path) -> Vec<(String, String)> {
    let Ok(text) = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")) else {
        return Vec::new();
    };
    let root = parse_vdf(&text);
    let Some(folders) = root.get("libraryfolders") else {
        return Vec::new();
    };
    folders
        .entries()
        .iter()
        .filter_map(|(_, node)| {
            let path = node.get("path").and_then(Vdf::as_str)?.to_string();
            let label = node
                .get("label")
                .and_then(Vdf::as_str)
                .unwrap_or("")
                .to_string();
            Some((path_key(Path::new(&path)), label))
        })
        .collect()
}

/// The registered Steam libraries as roots (the folder that contains
/// `steamapps`), main install first.
pub(crate) fn library_roots(steam: &Path) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for steamapps in library_folders(steam) {
        let root = steamapps
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| steam.to_path_buf());
        if seen.insert(path_key(&root)) {
            roots.push(root);
        }
    }
    if roots.is_empty() {
        roots.push(steam.to_path_buf());
    }
    roots
}

pub(crate) fn list_libraries(steam: &Path) -> Vec<SteamDirectLibrary> {
    let labels = library_labels(steam);
    let default_key = path_key(steam);
    library_roots(steam)
        .into_iter()
        .map(|root| {
            let key = path_key(&root);
            let label = labels
                .iter()
                .find(|(path, _)| *path == key)
                .map(|(_, label)| label.clone())
                .unwrap_or_default();
            let free_bytes = available_space_checked(&root);
            let is_default = key == default_key;
            SteamDirectLibrary {
                path: root.to_string_lossy().to_string(),
                label,
                free_bytes,
                is_default,
            }
        })
        .collect()
}

/// Resolves the selected library root, rejecting paths outside Steam's list.
pub(crate) fn resolve_library(steam: &Path, requested: Option<&str>) -> Result<PathBuf, String> {
    let roots = library_roots(steam);
    let Some(requested) = requested.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(roots.first().cloned().unwrap_or_else(|| steam.to_path_buf()));
    };
    let wanted = path_key(Path::new(requested));
    roots
        .into_iter()
        .find(|root| path_key(root) == wanted)
        .ok_or_else(|| "@t:steamDirect.badLibrary".to_string())
}

pub(crate) fn common_dir(library_root: &Path) -> PathBuf {
    library_root.join("steamapps").join("common")
}

/// A relative install directory with no parent/root/prefix components.
pub(crate) fn safe_install_path(base: &Path, install_dir: &str) -> Result<PathBuf, String> {
    let install_dir = install_dir.trim();
    if install_dir.is_empty() {
        return Err("@t:steamDirect.badInstallDir".to_string());
    }
    let path = Path::new(install_dir);
    if path.is_absolute() {
        return Err("@t:steamDirect.badInstallDir".to_string());
    }
    for component in path.components() {
        match component {
            Component::Normal(_) => {}
            _ => return Err("@t:steamDirect.badInstallDir".to_string()),
        }
    }
    Ok(base.join(path))
}

fn unsafe_manifest() -> String {
    "@t:steamDirect.failed\u{1f}unsafe manifest path".to_string()
}

/// Validates one depot manifest entry and its optional symlink target before a
/// download or verify touches `root`. `steamroom`'s path normalization only
/// swaps separators, so `..`, absolute paths and escaping symlink targets must
/// be rejected here. Existing ancestor links are resolved and must stay under
/// `root` as well; otherwise writing through a pre-existing symlink or
/// junction could leave the game folder.
pub(crate) fn validate_manifest_file(
    root: &Path,
    relative: &str,
    link_target: Option<&str>,
) -> Result<PathBuf, String> {
    let path = safe_install_path(root, relative).map_err(|_| unsafe_manifest())?;
    if let Ok(root_canon) = root.canonicalize() {
        let rel = path.strip_prefix(root).map_err(|_| unsafe_manifest())?;
        let mut current = root.to_path_buf();
        for component in rel.components() {
            let Component::Normal(part) = component else {
                return Err(unsafe_manifest());
            };
            current.push(part);
            if let Ok(meta) = std::fs::symlink_metadata(&current) {
                if meta.file_type().is_symlink() {
                    match current.canonicalize() {
                        Ok(canon) if canon.starts_with(&root_canon) => {}
                        _ => return Err(unsafe_manifest()),
                    }
                } else if meta.is_dir() {
                    if let Ok(canon) = current.canonicalize() {
                        if !canon.starts_with(&root_canon) {
                            return Err(unsafe_manifest());
                        }
                    }
                }
            }
        }
    }
    if let Some(target) = link_target {
        validate_link_target(relative, target)?;
    }
    Ok(path)
}

/// A relative symlink target must stay inside the game folder when resolved
/// from the link's parent directory.
fn validate_link_target(relative: &str, target: &str) -> Result<(), String> {
    if target.trim().is_empty() {
        return Err(unsafe_manifest());
    }
    let normalized = target.replace('\\', "/");
    let target_path = Path::new(&normalized);
    if target_path.is_absolute() {
        return Err(unsafe_manifest());
    }
    let mut depth: usize = 0;
    if let Some(parent) = Path::new(relative).parent() {
        for component in parent.components() {
            match component {
                Component::Normal(_) => depth += 1,
                Component::CurDir => {}
                _ => return Err(unsafe_manifest()),
            }
        }
    }
    for component in target_path.components() {
        match component {
            Component::Normal(_) => depth += 1,
            Component::ParentDir => {
                if depth == 0 {
                    return Err(unsafe_manifest());
                }
                depth -= 1;
            }
            Component::CurDir => {}
            _ => return Err(unsafe_manifest()),
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub(crate) struct AcfDepot {
    pub depot_id: String,
    pub manifest_id: String,
    pub size: u64,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(crate) struct AcfInfo {
    pub path: PathBuf,
    pub steamapps: PathBuf,
    pub library_root: PathBuf,
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub build_id: String,
    pub state_flags: u32,
    pub size_on_disk: u64,
    pub last_owner: String,
    pub last_played: u64,
    pub language: String,
    pub beta_key: String,
    pub auto_update_behavior: String,
    pub allow_other_downloads: String,
    pub compat_tool: String,
    pub depots: Vec<AcfDepot>,
    pub shared_depots: Vec<(String, String)>,
}

impl AcfInfo {
    pub(crate) fn game_dir(&self) -> Result<PathBuf, String> {
        safe_install_path(&common_dir(&self.library_root), &self.install_dir)
    }

    /// PICS branch this install tracks. Steam writes the branch key into
    /// UserConfig as `betakey`; an empty or `public` value means the public
    /// branch.
    pub(crate) fn branch(&self) -> &str {
        let key = self.beta_key.trim();
        if key.is_empty() || key.eq_ignore_ascii_case("public") {
            "public"
        } else {
            key
        }
    }
}

fn acf_u64(state: &Vdf, key: &str) -> u64 {
    state
        .get(key)
        .and_then(Vdf::as_str)
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(0)
}

fn parse_acf(text: &str, path: PathBuf, steamapps: PathBuf) -> Option<AcfInfo> {
    let root = parse_vdf(text);
    let state = root.get("AppState")?;
    let app_id = state.get("appid").and_then(Vdf::as_str)?.trim().to_string();
    if app_id.is_empty() {
        return None;
    }
    let library_root = steamapps
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| steamapps.clone());
    let depots = state
        .get("InstalledDepots")
        .map(|node| {
            node.entries()
                .iter()
                .filter(|(id, _)| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
                .filter_map(|(id, entry)| {
                    let manifest_id = entry
                        .get("manifest")
                        .and_then(Vdf::as_str)?
                        .trim()
                        .to_string();
                    let size = entry
                        .get("size")
                        .and_then(Vdf::as_str)
                        .and_then(|value| value.trim().parse::<u64>().ok())
                        .unwrap_or(0);
                    Some(AcfDepot {
                        depot_id: id.clone(),
                        manifest_id,
                        size,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let shared_depots = state
        .get("SharedDepots")
        .map(|node| {
            node.entries()
                .iter()
                .filter_map(|(id, value)| {
                    Some((id.clone(), value.as_str()?.trim().to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    let user_config = state.get("UserConfig");
    let mounted_config = state.get("MountedConfig");
    let language = user_config
        .and_then(|node| node.get("language"))
        .and_then(Vdf::as_str)
        .or_else(|| {
            mounted_config
                .and_then(|node| node.get("language"))
                .and_then(Vdf::as_str)
        })
        .unwrap_or("")
        .to_string();
    let beta_key = user_config
        .and_then(|node| node.get("betakey").or_else(|| node.get("beta")))
        .or_else(|| state.get("BetaKey"))
        .or_else(|| mounted_config.and_then(|node| node.get("betakey")))
        .and_then(Vdf::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let auto_update_behavior = state
        .get("AutoUpdateBehavior")
        .and_then(Vdf::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "0".to_string());
    let allow_other_downloads = state
        .get("AllowOtherDownloadsWhileRunning")
        .and_then(Vdf::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "0".to_string());
    let compat_tool = state
        .get("CompatTool")
        .or_else(|| state.get("compatTool"))
        .or_else(|| user_config.and_then(|node| node.get("CompatTool")))
        .or_else(|| user_config.and_then(|node| node.get("compatTool")))
        .or_else(|| mounted_config.and_then(|node| node.get("CompatTool")))
        .or_else(|| mounted_config.and_then(|node| node.get("compatTool")))
        .and_then(Vdf::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    Some(AcfInfo {
        path,
        steamapps,
        library_root,
        app_id,
        name: state
            .get("name")
            .and_then(Vdf::as_str)
            .unwrap_or("")
            .to_string(),
        install_dir: state
            .get("installdir")
            .and_then(Vdf::as_str)
            .unwrap_or("")
            .to_string(),
        build_id: state
            .get("buildid")
            .and_then(Vdf::as_str)
            .unwrap_or("")
            .to_string(),
        state_flags: acf_u64(state, "StateFlags") as u32,
        size_on_disk: acf_u64(state, "SizeOnDisk"),
        last_owner: state
            .get("LastOwner")
            .and_then(Vdf::as_str)
            .unwrap_or("")
            .to_string(),
        last_played: acf_u64(state, "LastPlayed"),
        language,
        beta_key,
        auto_update_behavior,
        allow_other_downloads,
        compat_tool,
        depots,
        shared_depots,
    })
}

/// Finds the app manifest in any Steam library.
pub(crate) fn find_installed(steam: &Path, app_id: &str) -> Option<AcfInfo> {
    if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    for steamapps in library_folders(steam) {
        let path = steamapps.join(format!("appmanifest_{app_id}.acf"));
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        if let Some(info) = parse_acf(&text, path, steamapps) {
            return Some(info);
        }
    }
    None
}

fn escape_vdf(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t")
}

fn acf_text(
    plan: &SteamDirectPlan,
    owner: &str,
    steam: &Path,
    existing: Option<&AcfInfo>,
    now: u64,
) -> String {
    let launcher = if cfg!(windows) {
        steam.join("steam.exe")
    } else {
        steam.join("steam")
    };
    let last_played = existing.map(|info| info.last_played).unwrap_or(0);
    let last_owner = if owner.trim().is_empty() {
        existing.map(|info| info.last_owner.clone()).unwrap_or_default()
    } else {
        owner.trim().to_string()
    };
    let mut text = String::new();
    text.push_str("\"AppState\"\n{\n");
    let mut field = |key: &str, value: &str| {
        text.push_str(&format!("\t\"{key}\"\t\t\"{}\"\n", escape_vdf(value)));
    };
    field("appid", &plan.app_id);
    field("universe", "1");
    field("LauncherPath", &launcher.to_string_lossy());
    field("name", &plan.name);
    field("StateFlags", "4");
    field("installdir", &plan.install_dir);
    field("LastUpdated", &now.to_string());
    field("LastPlayed", &last_played.to_string());
    let extra_size = existing
        .map(|info| {
            info.depots
                .iter()
                .filter(|old| !plan.depots.iter().any(|depot| depot.depot_id == old.depot_id))
                .map(|old| old.size)
                .sum::<u64>()
        })
        .unwrap_or(0);
    let total_install_size = plan.install_bytes.saturating_add(extra_size);
    field("SizeOnDisk", &total_install_size.to_string());
    field("StagingSize", "0");
    field("buildid", &plan.build_id);
    field("LastOwner", &last_owner);
    field("DownloadType", "1");
    field("UpdateResult", "0");
    field("BytesToDownload", &plan.download_bytes.to_string());
    field("BytesDownloaded", &plan.download_bytes.to_string());
    field("BytesToStage", &total_install_size.to_string());
    field("BytesStaged", &total_install_size.to_string());
    field("TargetBuildID", &plan.build_id);
    let auto_update_behavior = existing
        .map(|info| info.auto_update_behavior.as_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("0");
    let allow_other_downloads = existing
        .map(|info| info.allow_other_downloads.as_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("0");
    field("AutoUpdateBehavior", auto_update_behavior);
    field("AllowOtherDownloadsWhileRunning", allow_other_downloads);
    field("ScheduledAutoUpdate", "0");
    text.push_str("\t\"InstalledDepots\"\n\t{\n");
    for depot in &plan.depots {
        text.push_str(&format!("\t\t\"{}\"\n\t\t{{\n", depot.depot_id));
        text.push_str(&format!("\t\t\t\"manifest\"\t\t\"{}\"\n", depot.manifest_id));
        text.push_str(&format!("\t\t\t\"size\"\t\t\"{}\"\n", depot.size_bytes));
        text.push_str("\t\t}\n");
    }
    // Keep depots an existing Steam install had that this plan did not select
    // (for example owned DLC). Rewriting only the planned base depots would
    // make Steam think the add-ons were uninstalled.
    if let Some(info) = existing {
        for old in &info.depots {
            if plan.depots.iter().any(|depot| depot.depot_id == old.depot_id) {
                continue;
            }
            text.push_str(&format!("\t\t\"{}\"\n\t\t{{\n", old.depot_id));
            text.push_str(&format!("\t\t\t\"manifest\"\t\t\"{}\"\n", old.manifest_id));
            text.push_str(&format!("\t\t\t\"size\"\t\t\"{}\"\n", old.size));
            text.push_str("\t\t}\n");
        }
    }
    text.push_str("\t}\n");
    let mut shared_entries: Vec<(String, String)> = plan
        .shared_depots
        .iter()
        .map(|shared| (shared.depot_id.clone(), shared.from_app.clone()))
        .collect();
    if let Some(info) = existing {
        for (depot, from_app) in &info.shared_depots {
            if !shared_entries.iter().any(|(id, _)| id == depot) {
                shared_entries.push((depot.clone(), from_app.clone()));
            }
        }
    }
    if !shared_entries.is_empty() {
        text.push_str("\t\"SharedDepots\"\n\t{\n");
        for (depot_id, from_app) in shared_entries {
            text.push_str(&format!("\t\t\"{depot_id}\"\t\t\"{from_app}\"\n"));
        }
        text.push_str("\t}\n");
    }
    text.push_str("\t\"UserConfig\"\n\t{\n");
    text.push_str(&format!(
        "\t\t\"language\"\t\t\"{}\"\n",
        escape_vdf(&plan.language)
    ));
    let beta_key = if plan.branch != "public" {
        plan.branch.as_str()
    } else {
        existing.map(|info| info.beta_key.as_str()).unwrap_or("")
    };
    if !beta_key.trim().is_empty() {
        text.push_str(&format!(
            "\t\t\"betakey\"\t\t\"{}\"\n",
            escape_vdf(beta_key)
        ));
    }
    let mounted_beta_key = beta_key;
    if let Some(compat_tool) = existing
        .map(|info| info.compat_tool.as_str())
        .filter(|value| !value.is_empty())
    {
        text.push_str(&format!(
            "\t\t\"CompatTool\"\t\t\"{}\"\n",
            escape_vdf(compat_tool)
        ));
    }
    text.push_str("\t}\n\t\"MountedConfig\"\n\t{\n");
    text.push_str(&format!(
        "\t\t\"language\"\t\t\"{}\"\n",
        escape_vdf(&plan.language)
    ));
    if !mounted_beta_key.trim().is_empty() {
        text.push_str(&format!(
            "\t\t\"betakey\"\t\t\"{}\"\n",
            escape_vdf(mounted_beta_key)
        ));
    }
    text.push_str("\t}\n}\n");
    text
}

/// Writes the ACF last, after a backup of any previous manifest. Steam reads
/// this file on its next start.
pub(crate) fn write_acf(
    steam: &Path,
    library_root: &Path,
    plan: &SteamDirectPlan,
    owner: &str,
) -> Result<PathBuf, String> {
    let steamapps = library_root.join("steamapps");
    if !steamapps.is_dir() {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    let path = steamapps.join(format!("appmanifest_{}.acf", plan.app_id));
    let existing = find_installed(steam, &plan.app_id);
    let text = acf_text(plan, owner, steam, existing.as_ref(), now_secs());
    let backup = path.with_extension("acf.efxlve-backup");
    let had_existing = path.exists();
    if had_existing {
        let _ = std::fs::copy(&path, &backup);
    }
    let tmp = path.with_extension("acf.efxlve-new");
    std::fs::write(&tmp, text).map_err(steam_error_io)?;
    if std::fs::rename(&tmp, &path).is_err() {
        if let Err(error) = std::fs::copy(&tmp, &path) {
            // A failed fallback copy can leave a partial ACF. Restore the
            // previous file when there was one, otherwise remove the fragment.
            if backup.is_file() {
                let _ = std::fs::copy(&backup, &path);
            } else if !had_existing {
                let _ = std::fs::remove_file(&path);
            }
            let _ = std::fs::remove_file(&tmp);
            return Err(steam_error_io(error));
        }
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(path)
}

pub(crate) fn cleanup_staging(game_dir: &Path) {
    let staging = game_dir.join(".DepotDownloader");
    if staging.is_dir() {
        let _ = crate::legendary::transfers::force_remove_dir_all(&staging);
    }
}

pub(crate) fn plan_record(
    plan: &SteamDirectPlan,
    library_root: &Path,
    depot_keys: &BTreeMap<String, String>,
    depot_files: &BTreeMap<String, Vec<String>>,
    old: Option<&SteamDirectRecord>,
) -> SteamDirectRecord {
    let installed_at = old.map(|record| record.installed_at).unwrap_or_else(now_secs);
    let mut keys = old.map(|record| record.depot_keys.clone()).unwrap_or_default();
    for (depot_id, key) in depot_keys {
        keys.insert(depot_id.clone(), key.clone());
    }
    SteamDirectRecord {
        app_id: plan.app_id.clone(),
        name: plan.name.clone(),
        install_dir: common_dir(library_root)
            .join(&plan.install_dir)
            .to_string_lossy()
            .to_string(),
        library_path: library_root.to_string_lossy().to_string(),
        build_id: plan.build_id.clone(),
        language: plan.language.clone(),
        depots: plan
            .depots
            .iter()
            .map(|depot| DepotRecord {
                depot_id: depot.depot_id.clone(),
                manifest_id: depot.manifest_id.clone(),
                size_bytes: depot.size_bytes,
                files: depot_files
                    .get(&depot.depot_id)
                    .cloned()
                    .unwrap_or_default(),
            })
            .collect(),
        depot_keys: keys,
        installed_at,
    }
}

/// Cheap comparison used by plan and update checks: same build and every
/// planned depot manifest present with the same ID.
pub(crate) fn acf_is_current(plan: &SteamDirectPlan, acf: &AcfInfo) -> bool {
    if !plan.build_id.is_empty() && acf.build_id != plan.build_id {
        return false;
    }
    plan.depots.iter().all(|planned| {
        acf.depots
            .iter()
            .find(|depot| depot.depot_id == planned.depot_id)
            .map(|depot| depot.manifest_id == planned.manifest_id)
            .unwrap_or(false)
    })
}

/// Parses one ACF file at a known path (used after a move to verify the copy).
pub(crate) fn read_acf_file(path: &Path, steamapps: &Path) -> Option<AcfInfo> {
    let text = std::fs::read_to_string(path).ok()?;
    parse_acf(&text, path.to_path_buf(), steamapps.to_path_buf())
}

fn resolved_path_key(path: &Path) -> String {
    path.canonicalize()
        .map(|canon| path_key(&canon))
        .unwrap_or_else(|_| path_key(path))
}

/// Returns another registered app ID whose `installdir` resolves to the same
/// game folder, so uninstall/move does not touch files shared with a second app.
pub(crate) fn shared_install_dir(
    steam: &Path,
    app_id: &str,
    target: &Path,
) -> Option<String> {
    let target_key = resolved_path_key(target);
    for steamapps in library_folders(steam) {
        let Ok(entries) = std::fs::read_dir(&steamapps) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("appmanifest_") || !name.ends_with(".acf") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(entry.path()) else {
                continue;
            };
            let Some(info) = parse_acf(&text, entry.path(), steamapps.clone()) else {
                continue;
            };
            if info.app_id == app_id {
                continue;
            }
            let Ok(other_dir) = info.game_dir() else {
                continue;
            };
            if resolved_path_key(&other_dir) == target_key {
                return Some(info.app_id);
            }
        }
    }
    None
}

fn vdf_backup_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "libraryfolders.vdf".to_string());
    path.with_file_name(format!("{name}.efxlve-backup"))
}

/// Last structural `}` of a VDF document, skipping quoted strings and line
/// comments so a trailing `// }` comment is not treated as a block close.
fn last_root_brace(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut index = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    let mut line_comment = false;
    let mut last = None;
    while index < bytes.len() {
        let byte = bytes[index];
        if line_comment {
            if byte == b'\n' {
                line_comment = false;
            }
            index += 1;
            continue;
        }
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            line_comment = true;
            index += 2;
            continue;
        }
        if byte == b'"' {
            in_string = true;
            index += 1;
            continue;
        }
        if byte == b'}' {
            last = Some(index);
        }
        index += 1;
    }
    last
}

/// Inserts a library folder into an existing `libraryfolders.vdf` text while
/// keeping every existing entry and comment byte-for-byte.
pub(crate) fn insert_library_vdf(text: &str, path: &Path) -> Result<String, String> {
    let root = parse_vdf(text);
    let folders = root
        .get("libraryfolders")
        .ok_or_else(|| "@t:steamDirect.badLibrary".to_string())?;
    let want = path_key(path);
    for (_, node) in folders.entries() {
        if let Some(existing) = node.get("path").and_then(Vdf::as_str) {
            if path_key(Path::new(existing)) == want {
                return Ok(text.to_string());
            }
        }
    }
    let next_index = folders
        .entries()
        .iter()
        .filter_map(|(key, _)| key.parse::<u64>().ok())
        .max()
        .map(|value| value + 1)
        .unwrap_or(0);
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let escaped = escape_vdf(&path.to_string_lossy());
    let block = format!(
        "\t\"{next_index}\"{newline}\t{{{newline}\t\t\"path\"\t\t\"{escaped}\"{newline}\t\t\"label\"\t\t\"\"{newline}\t\t\"apps\"{newline}\t\t{{{newline}\t\t}}{newline}\t}}{newline}"
    );
    let close = last_root_brace(text)
        .ok_or_else(|| "@t:steamDirect.badLibrary".to_string())?;
    let mut out = text[..close].to_string();
    if !out.ends_with('\n') {
        out.push_str(newline);
    }
    out.push_str(&block);
    out.push_str(&text[close..]);
    // Parse the rewritten text back: a malformed insertion must never reach
    // Steam's library list.
    let check = parse_vdf(&out);
    let found = check
        .get("libraryfolders")
        .map(|folders| {
            folders.entries().iter().any(|(_, node)| {
                node.get("path")
                    .and_then(Vdf::as_str)
                    .map(|value| path_key(Path::new(value)) == want)
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    if !found {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    Ok(out)
}

fn empty_library_vdf(steam_root: Option<&Path>) -> String {
    match steam_root {
        Some(root) => format!(
            "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{{\n\t\t}}\n\t}}\n}}\n",
            escape_vdf(&root.to_string_lossy())
        ),
        None => "\"libraryfolders\"\n{\n}\n".to_string(),
    }
}

fn update_library_vdf(
    file: &Path,
    path: &Path,
    default_root: Option<&Path>,
) -> Result<bool, String> {
    // Only a genuinely missing file may start from an empty skeleton. A locked,
    // unreadable or non-UTF-8 file must fail before anything overwrites it,
    // otherwise every existing Steam library entry would disappear.
    let existing = match std::fs::read_to_string(file) {
        Ok(text) => Some(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(steam_error_io(error)),
    };
    let text = existing
        .clone()
        .unwrap_or_else(|| empty_library_vdf(default_root));
    let rewritten = insert_library_vdf(&text, path)?;
    if rewritten == text {
        return Ok(false);
    }
    let backup = vdf_backup_path(file);
    if existing.is_some() {
        // Do not touch the live VDF unless the backup was written and read back.
        std::fs::write(&backup, &text).map_err(steam_error_io)?;
        let backup_ok = std::fs::read_to_string(&backup)
            .map(|saved| saved == text)
            .unwrap_or(false);
        if !backup_ok {
            return Err("@t:steamDirect.badLibrary".to_string());
        }
    } else {
        let _ = std::fs::remove_file(&backup);
    }
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent).map_err(steam_error_io)?;
    }
    let tmp = file.with_file_name(format!(
        "{}.efxlve-new",
        file.file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "libraryfolders.vdf".to_string())
    ));
    std::fs::write(&tmp, &rewritten).map_err(steam_error_io)?;
    if std::fs::rename(&tmp, file).is_err() {
        if let Err(error) = std::fs::copy(&tmp, file) {
            if existing.is_some() {
                let _ = std::fs::copy(&backup, file);
            } else {
                let _ = std::fs::remove_file(file);
            }
            let _ = std::fs::remove_file(&tmp);
            return Err(steam_error_io(error));
        }
        let _ = std::fs::remove_file(&tmp);
    }
    let verified = std::fs::read_to_string(file)
        .ok()
        .and_then(|saved| {
            let parsed = parse_vdf(&saved);
            parsed.get("libraryfolders").map(|folders| {
                let want = path_key(path);
                folders.entries().iter().any(|(_, node)| {
                    node.get("path")
                        .and_then(Vdf::as_str)
                        .map(|value| path_key(Path::new(value)) == want)
                        .unwrap_or(false)
                })
            })
        })
        .unwrap_or(false);
    if !verified {
        if existing.is_some() {
            let _ = std::fs::copy(&backup, file);
        } else {
            let _ = std::fs::remove_file(file);
        }
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    Ok(true)
}

fn steam_error_io(error: std::io::Error) -> String {
    format!("@t:steamDirect.failed\u{1f}{error}")
}

/// Registers a new Steam library folder in `libraryfolders.vdf` (main and the
/// config copy when present), creating `steamapps/common`. Existing entries
/// are preserved textually and a backup is kept.
pub(crate) fn register_library(steam: &Path, raw_path: &str) -> Result<PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    if path.exists() && !path.is_dir() {
        return Err("@t:steamDirect.badLibrary".to_string());
    }
    let roots = library_roots(steam);
    if roots.iter().any(|root| path_key(root) == path_key(&path)) {
        return Ok(path);
    }
    let main = steam.join("steamapps").join("libraryfolders.vdf");
    let config = steam.join("config").join("libraryfolders.vdf");
    // Validate every existing library list before creating the target folder;
    // a malformed or unreadable VDF must fail without leaving an empty library.
    if main.exists() {
        let text = std::fs::read_to_string(&main).map_err(steam_error_io)?;
        insert_library_vdf(&text, &path)?;
    } else {
        insert_library_vdf(&empty_library_vdf(Some(steam)), &path)?;
    }
    if config.exists() {
        let text = std::fs::read_to_string(&config).map_err(steam_error_io)?;
        insert_library_vdf(&text, &path)?;
    }
    std::fs::create_dir_all(path.join("steamapps").join("common"))
        .map_err(steam_error_io)?;
    let main_existed = main.is_file();
    // Seed a missing steamapps VDF from config when only the legacy config
    // copy exists, otherwise the other libraries in it would be dropped.
    if !main_existed && config.is_file() {
        let seed = std::fs::read_to_string(&config).map_err(steam_error_io)?;
        if let Some(parent) = main.parent() {
            std::fs::create_dir_all(parent).map_err(steam_error_io)?;
        }
        std::fs::write(&main, seed).map_err(steam_error_io)?;
    }
    let main_changed = update_library_vdf(&main, &path, Some(steam))?;
    if config.is_file() {
        if let Err(error) = update_library_vdf(&config, &path, None) {
            if main_changed {
                if main_existed {
                    let backup = vdf_backup_path(&main);
                    if backup.is_file() {
                        let _ = std::fs::copy(&backup, &main);
                    }
                } else {
                    let _ = std::fs::remove_file(&main);
                }
            }
            return Err(error);
        }
    }
    Ok(path)
}

/// True when a destructive delete stays inside `steamapps/common`.
pub(crate) fn safe_to_delete(common: &Path, target: &Path) -> bool {
    if !target.starts_with(common) || target == common {
        return false;
    }
    let Ok(common_canon) = common.canonicalize() else {
        // common exists in every real library; if it does not, refuse.
        return false;
    };
    match std::fs::symlink_metadata(target) {
        Ok(meta) if meta.file_type().is_symlink() => false,
        Ok(_) => {
            let Ok(target_canon) = target.canonicalize() else {
                return false;
            };
            target_canon.starts_with(&common_canon) && target_canon != common_canon
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // Nothing to delete; the caller still removes the ACF.
            true
        }
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::steam::direct::plan::{
        SteamDirectPlanDepot, SteamDirectSharedDepot,
    };
    use crate::steam::direct::test_lock;

    fn sample_plan() -> SteamDirectPlan {
        SteamDirectPlan {
            app_id: "480".into(),
            name: "Spacewar".into(),
            install_dir: "Spacewar".into(),
            library_path: String::new(),
            target_path: String::new(),
            branch: "public".into(),
            language: "english".into(),
            build_id: "3538192".into(),
            download_bytes: 797_632,
            install_bytes: 1_906_055,
            depots: vec![SteamDirectPlanDepot {
                depot_id: "481".into(),
                manifest_id: "3183503801510301321".into(),
                size_bytes: 1_906_055,
                download_bytes: 797_632,
            }],
            shared_depots: vec![SteamDirectSharedDepot {
                depot_id: "229006".into(),
                from_app: "228980".into(),
            }],
            warnings: Vec::new(),
            installed: false,
            installed_library: String::new(),
            installed_dir: String::new(),
            update_available: false,
        }
    }

    #[test]
    fn acf_round_trips_through_the_existing_parser() {
        let plan = sample_plan();
        let text = acf_text(&plan, "76561199140017878", Path::new(r"C:\Program Files (x86)\Steam"), None, 100);
        let info = parse_acf(
            &text,
            PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps\appmanifest_480.acf"),
            PathBuf::from(r"C:\Program Files (x86)\Steam\steamapps"),
        )
        .expect("parsed acf");
        assert_eq!(info.app_id, "480");
        assert_eq!(info.name, "Spacewar");
        assert_eq!(info.install_dir, "Spacewar");
        assert_eq!(info.build_id, "3538192");
        assert_eq!(info.state_flags, 4);
        assert_eq!(info.depots.len(), 1);
        assert_eq!(info.depots[0].manifest_id, "3183503801510301321");
        assert_eq!(info.depots[0].size, 1_906_055);
        assert_eq!(info.shared_depots, vec![("229006".into(), "228980".into())]);
        assert!(acf_is_current(&plan, &info));
    }

    #[test]
    fn acf_preserves_extra_depots_and_counts_their_size() {
        let plan = sample_plan();
        let existing_text = "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Spacewar\"\n\t\"installdir\"\t\t\"Spacewar\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"SizeOnDisk\"\t\t\"123\"\n\t\"InstalledDepots\"\n\t{\n\t\t\"999\"\n\t\t{\n\t\t\t\"manifest\"\t\t\"42\"\n\t\t\t\"size\"\t\t\"123\"\n\t\t}\n\t}\n}\n";
        let existing = parse_acf(
            existing_text,
            PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
            PathBuf::from("/steam/steamapps"),
        )
        .unwrap();
        let text = acf_text(&plan, "1", Path::new("/steam"), Some(&existing), 2);
        let info = parse_acf(
            &text,
            PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
            PathBuf::from("/steam/steamapps"),
        )
        .unwrap();
        assert!(info.depots.iter().any(|depot| depot.depot_id == "999"));
        assert_eq!(info.depots.iter().find(|depot| depot.depot_id == "999").unwrap().size, 123);
        assert_eq!(info.size_on_disk, 1_906_055 + 123);
    }

    #[test]
    fn acf_preserves_beta_branch_and_download_settings() {
        let mut plan = sample_plan();
        plan.branch = "public-beta".into();
        plan.language = "turkish".into();
        let existing_text = "\"AppState\"\n{\n\t\"appid\"\t\t\"480\"\n\t\"name\"\t\t\"Spacewar\"\n\t\"installdir\"\t\t\"Spacewar\"\n\t\"buildid\"\t\t\"1\"\n\t\"StateFlags\"\t\t\"4\"\n\t\"AutoUpdateBehavior\"\t\t\"1\"\n\t\"AllowOtherDownloadsWhileRunning\"\t\t\"2\"\n\t\"CompatTool\"\t\t\"proton_experimental\"\n\t\"UserConfig\"\n\t{\n\t\t\"language\"\t\t\"turkish\"\n\t\t\"betakey\"\t\t\"public-beta\"\n\t}\n}\n";
        let existing = parse_acf(
            existing_text,
            PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
            PathBuf::from("/steam/steamapps"),
        )
        .unwrap();
        assert_eq!(existing.branch(), "public-beta");
        let text = acf_text(&plan, "1", Path::new("/steam"), Some(&existing), 2);
        let info = parse_acf(
            &text,
            PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
            PathBuf::from("/steam/steamapps"),
        )
        .unwrap();
        assert_eq!(info.branch(), "public-beta");
        assert_eq!(info.auto_update_behavior, "1");
        assert_eq!(info.allow_other_downloads, "2");
        assert_eq!(info.compat_tool, "proton_experimental");
        assert_eq!(info.language, "turkish");
        assert_eq!(text.matches("\"betakey\"").count(), 2);
    }

    #[test]
    fn old_build_marks_plan_outdated() {
        let plan = sample_plan();
        let mut info = parse_acf(
            &acf_text(&plan, "1", Path::new("/steam"), None, 1),
            PathBuf::from("/steam/steamapps/appmanifest_480.acf"),
            PathBuf::from("/steam/steamapps"),
        )
        .unwrap();
        info.build_id = "1".into();
        assert!(!acf_is_current(&plan, &info));
    }

    #[test]
    fn record_round_trips_with_isolated_file() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let temp = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-record-{}.json",
            std::process::id()
        ));
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
        let record = SteamDirectRecord {
            app_id: "480".into(),
            name: "Spacewar".into(),
            install_dir: r"C:\Steam\steamapps\common\Spacewar".into(),
            library_path: r"C:\Steam".into(),
            build_id: "3538192".into(),
            language: "english".into(),
            depots: vec![DepotRecord {
                depot_id: "481".into(),
                manifest_id: "3183503801510301321".into(),
                size_bytes: 1_906_055,
                files: vec!["a.bin".into()],
            }],
            depot_keys: BTreeMap::from([("481".into(), "00".into())]),
            installed_at: 1,
        };
        save_record(&record).unwrap();
        assert_eq!(find_record("480").unwrap().depots.len(), 1);
        remove_record("480").unwrap();
        assert!(find_record("480").is_none());
        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
        let _ = std::fs::remove_file(temp);
    }

    fn sample_record(app_id: &str) -> SteamDirectRecord {
        SteamDirectRecord {
            app_id: app_id.into(),
            name: format!("Game {app_id}"),
            install_dir: format!("/steam/steamapps/common/Game{app_id}"),
            library_path: "/steam".into(),
            build_id: "1".into(),
            language: "english".into(),
            depots: Vec::new(),
            depot_keys: BTreeMap::new(),
            installed_at: 1,
        }
    }

    #[test]
    fn record_load_recovers_from_backup_and_preserves_corrupt_copy() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let temp = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-record-recover-{}.json",
            std::process::id()
        ));
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

        save_record(&sample_record("480")).unwrap();
        save_record(&sample_record("481")).unwrap();
        std::fs::write(&temp, "{ broken").unwrap();
        assert_eq!(load_records().len(), 2);
        save_record(&sample_record("482")).unwrap();
        let saved = load_records();
        assert_eq!(saved.len(), 3);
        assert_eq!(std::fs::read_to_string(sibling_path(&temp, "corrupt")).unwrap(), "{ broken");

        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
    }

    #[test]
    fn record_seals_depot_keys_on_disk_and_reads_legacy_plaintext() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let temp = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-record-keys-{}.json",
            std::process::id()
        ));
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

        let hex = "ab".repeat(32);
        let mut record = sample_record("480");
        record.depot_keys.insert("481".into(), hex.clone());
        save_record(&record).unwrap();
        let on_disk = std::fs::read_to_string(&temp).unwrap();
        assert!(!on_disk.contains(&hex));
        assert!(on_disk.contains("dpapi:"));
        assert_eq!(find_record("480").unwrap().depot_keys["481"], hex);

        // A legacy plaintext file still loads, and the next save seals it.
        let legacy = serde_json::to_string(&vec![record]).unwrap();
        std::fs::write(&temp, legacy).unwrap();
        assert_eq!(find_record("480").unwrap().depot_keys["481"], hex);
        save_record(&sample_record("481")).unwrap();
        let sealed = std::fs::read_to_string(&temp).unwrap();
        assert!(!sealed.contains(&hex));

        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
    }

    #[test]
    fn concurrent_record_saves_do_not_drop_games() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let temp = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-record-concurrent-{}.json",
            std::process::id()
        ));
        let previous = std::env::var_os("EFXLVE_STEAM_DIRECT_RECORD");
        std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", &temp);
        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));

        let handles: Vec<_> = (0..8)
            .map(|index| {
                std::thread::spawn(move || {
                    save_record(&sample_record(&(500 + index).to_string())).unwrap();
                })
            })
            .collect();
        for handle in handles {
            handle.join().unwrap();
        }
        assert_eq!(load_records().len(), 8);

        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(sibling_path(&temp, "bak"));
        let _ = std::fs::remove_file(sibling_path(&temp, "corrupt"));
        match previous {
            Some(value) => std::env::set_var("EFXLVE_STEAM_DIRECT_RECORD", value),
            None => std::env::remove_var("EFXLVE_STEAM_DIRECT_RECORD"),
        }
    }

    #[test]
    fn safe_delete_requires_a_child_of_common() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-safe-{}",
            std::process::id()
        ));
        let common = root.join("steamapps").join("common");
        let game = common.join("Spacewar");
        std::fs::create_dir_all(&game).unwrap();
        assert!(safe_to_delete(&common, &game));
        assert!(!safe_to_delete(&common, &common));
        assert!(!safe_to_delete(&common, &root.join("steamapps").join("appmanifest_480.acf")));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn install_path_rejects_escape_components() {
        let base = Path::new("/steam/steamapps/common");
        assert!(safe_install_path(base, "Spacewar").is_ok());
        assert!(safe_install_path(base, "../Game").is_err());
        assert!(safe_install_path(base, "/abs").is_err());
        assert!(safe_install_path(base, "").is_err());
    }

    #[test]
    fn manifest_paths_and_symlink_targets_stay_inside_the_game_folder() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-manifest-paths-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(game.join("bin")).unwrap();
        assert!(validate_manifest_file(&game, "bin/game.exe", None).is_ok());
        assert!(validate_manifest_file(&game, "../escape.bin", None).is_err());
        assert!(validate_manifest_file(&game, "/absolute.bin", None).is_err());
        assert!(validate_manifest_file(&game, "bin/link", Some("game.exe")).is_ok());
        assert!(validate_manifest_file(&game, "bin/link", Some("../root.bin")).is_ok());
        assert!(validate_manifest_file(&game, "bin/link", Some("../../escape")).is_err());
        assert!(validate_manifest_file(&game, "bin/link", Some("/etc/passwd")).is_err());
        #[cfg(unix)]
        {
            let outside = root.join("outside");
            std::fs::create_dir_all(&outside).unwrap();
            std::os::unix::fs::symlink(&outside, game.join("escape")).unwrap();
            assert!(validate_manifest_file(&game, "escape/file.bin", None).is_err());
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn library_vdf_insert_ignores_a_brace_in_a_trailing_comment() {
        let original = "\"libraryfolders\"\n{\n\t\"0\"\n\t{\n\t\t\"path\"\t\t\"C:\\\\Steam\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{\n\t\t}\n\t}\n}\n// }\n";
        let new_path = Path::new(r"D:\SteamLibrary");
        let updated = insert_library_vdf(original, new_path).unwrap();
        assert_eq!(parse_vdf(&updated).get("libraryfolders").unwrap().entries().len(), 2);
        assert!(updated.ends_with("// }\n"));
    }

    #[test]
    fn library_vdf_insert_keeps_existing_entries_and_is_idempotent() {
        let original = r#""libraryfolders"
{
	"0"
	{
		"path"		"C:\\Program Files (x86)\\Steam"
		"label"		""
		"apps"
		{
			"480"		"1906055"
		}
	}
}
"#;
        let new_path = Path::new(r"D:\SteamLibrary");
        let updated = insert_library_vdf(original, new_path).unwrap();
        assert!(updated.contains("\"1\""));
        assert!(updated.contains(r"D:\\SteamLibrary"));
        assert!(updated.contains("\"480\"\t\t\"1906055\""));
        let parsed = crate::steam::vdf::parse_vdf(&updated);
        let folders = parsed.get("libraryfolders").unwrap();
        assert_eq!(folders.entries().len(), 2);
        assert_eq!(insert_library_vdf(&updated, new_path).unwrap(), updated);
    }

    #[test]
    fn register_library_creates_steamapps_and_updates_both_vdfs() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-lib-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let library = root.join("SteamLibrary");
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        std::fs::create_dir_all(steam.join("config")).unwrap();
        let vdf = format!(
            "\"libraryfolders\"\n{{\n\t\"0\"\n\t{{\n\t\t\"path\"\t\t\"{}\"\n\t\t\"label\"\t\t\"\"\n\t\t\"apps\"\n\t\t{{\n\t\t}}\n\t}}\n}}\n",
            escape_vdf(&steam.to_string_lossy())
        );
        std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), &vdf).unwrap();
        std::fs::write(steam.join("config").join("libraryfolders.vdf"), &vdf).unwrap();
        register_library(&steam, &library.to_string_lossy()).unwrap();
        assert!(library.join("steamapps").join("common").is_dir());
        assert!(library_jfolders_contains(&steam.join("steamapps").join("libraryfolders.vdf"), &library));
        assert!(library_jfolders_contains(&steam.join("config").join("libraryfolders.vdf"), &library));
        // The old entry stayed.
        assert!(library_jfolders_contains(&steam.join("steamapps").join("libraryfolders.vdf"), &steam));
        // The previous file was preserved in the backup.
        assert_eq!(
            std::fs::read_to_string(vdf_backup_path(&steam.join("steamapps").join("libraryfolders.vdf")))
                .unwrap(),
            vdf
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn register_library_refuses_unreadable_vdf_without_overwriting() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-lib-bad-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let library = root.join("SteamLibrary");
        let main = steam.join("steamapps").join("libraryfolders.vdf");
        std::fs::create_dir_all(main.parent().unwrap()).unwrap();
        let invalid = [b'"', 0xff, 0xfe, b'"', b'\n'];
        std::fs::write(&main, invalid).unwrap();
        std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), invalid).unwrap();
        let error = register_library(&steam, &library.to_string_lossy()).unwrap_err();
        assert!(error.starts_with("@t:steamDirect.failed"));
        assert_eq!(std::fs::read(&main).unwrap(), invalid);
        assert!(!vdf_backup_path(&main).exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn register_library_seeds_main_root_when_vdf_is_missing() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-lib-new-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let steam = root.join("Steam");
        let library = root.join("SteamLibrary");
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        std::fs::create_dir_all(steam.join("config")).unwrap();
        register_library(&steam, &library.to_string_lossy()).unwrap();
        let main = steam.join("steamapps").join("libraryfolders.vdf");
        assert!(library_jfolders_contains(&main, &steam));
        assert!(library_jfolders_contains(&main, &library));
        assert!(!vdf_backup_path(&main).exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(not(windows))]
    #[test]
    fn mount_match_respects_unix_component_boundary() {
        assert!(mount_matches_path(
            Path::new("/mnt/data/SteamLibrary"),
            Path::new("/mnt/data")
        ));
        assert!(!mount_matches_path(
            Path::new("/mnt/database/SteamLibrary"),
            Path::new("/mnt/d")
        ));
        assert!(!mount_matches_path(
            Path::new("/mnt/DATA/SteamLibrary"),
            Path::new("/mnt/data")
        ));
    }

    #[cfg(windows)]
    #[test]
    fn mount_match_respects_windows_component_boundary() {
        assert!(mount_matches_path(
            Path::new(r"D:\Games\SteamLibrary"),
            Path::new(r"D:\Games")
        ));
        assert!(mount_matches_path(
            Path::new(r"d:\games\steamlibrary"),
            Path::new(r"D:\Games")
        ));
        assert!(!mount_matches_path(
            Path::new(r"D:\Games2\SteamLibrary"),
            Path::new(r"D:\Games")
        ));
        assert!(mount_matches_path(
            Path::new(r"C:\SteamLibrary"),
            Path::new(r"C:\")
        ));
    }

    fn library_jfolders_contains(file: &Path, path: &Path) -> bool {
        let Ok(text) = std::fs::read_to_string(file) else {
            return false;
        };
        let root = parse_vdf(&text);
        let want = path_key(path);
        root.get("libraryfolders")
            .map(|folders| {
                folders.entries().iter().any(|(_, node)| {
                    node.get("path")
                        .and_then(Vdf::as_str)
                        .map(|value| path_key(Path::new(value)) == want)
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false)
    }
}
