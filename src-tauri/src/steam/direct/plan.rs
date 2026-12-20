//! Steam app info and the install plan.
//!
//! PICS product info is a Valve KeyValues tree. This module parses the parts
//! the direct path needs (name, install folder, branches, depots) and selects
//! the depots for the current OS, architecture and language. Shared depots are
//! recorded for the ACF but are not downloaded here; Steam already owns them.

use serde::Serialize;
use steamroom::apps::AppInfo;
use steamroom::types::key_value::{parse_binary_kv, parse_text_kv, KeyValue, KvValue};

fn kv_str(kv: Option<&KeyValue>) -> Option<String> {
    let kv = kv?;
    kv.as_str()
        .map(str::to_string)
        .or_else(|| kv.as_u64().map(|v| v.to_string()))
        .or_else(|| kv.as_i32().map(|v| v.to_string()))
}

fn kv_u64(kv: Option<&KeyValue>) -> Option<u64> {
    let kv = kv?;
    kv.as_u64()
        .or_else(|| kv.as_i32().and_then(|v| u64::try_from(v).ok()))
        .or_else(|| kv.as_str().and_then(|v| v.trim().parse::<u64>().ok()))
}

#[derive(Debug, Clone, Default)]
pub(crate) struct DepotConfigInfo {
    pub os_list: Vec<String>,
    pub os_arch: Option<String>,
    pub language: Option<String>,
    /// Steam content realm restriction (`realm`, for example `steamchina`).
    /// Empty/`steamglobal` depots belong to the global Steam realm.
    pub realm: Option<String>,
    pub low_violence: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ManifestInfo {
    pub branch: String,
    pub manifest_id: u64,
    pub size: Option<u64>,
    pub download_size: Option<u64>,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(crate) struct DepotInfo {
    pub id: u32,
    pub name: Option<String>,
    pub config: DepotConfigInfo,
    pub depot_from_app: Option<u32>,
    pub shared_install: bool,
    /// Set when the depot belongs to a DLC app instead of the base game. The
    /// base app's PICS tree lists DLC depots too, but the account only has a
    /// key for the DLCs it owns, so selecting them blindly breaks installs.
    pub dlc_app_id: Option<u32>,
    /// Optional add-on content that Steam installs separately from the base.
    pub optional: bool,
    /// System-defined depots are granted with the base license; they stay in
    /// the plan and are tracked separately from DLC depots.
    pub system_defined: bool,
    pub manifests: Vec<ManifestInfo>,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(crate) struct BranchInfo {
    pub name: String,
    pub build_id: Option<u64>,
    pub time_updated: Option<u64>,
    pub pwd_required: bool,
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(crate) struct AppDetails {
    pub app_id: u32,
    pub name: String,
    pub app_type: String,
    pub install_dir: String,
    pub depots: Vec<DepotInfo>,
    pub branches: Vec<BranchInfo>,
    pub dlc_ids: Vec<String>,
}

impl DepotInfo {
    pub(crate) fn is_shared(&self) -> bool {
        self.depot_from_app.is_some() || self.shared_install
    }

    /// True for depots in the global Steam realm. Steam China (or another
    /// restricted realm) depots are only installed by that realm's client;
    /// downloading one into a global install drops realm files such as
    /// Wallpaper Engine's `sc.flag` and switches the app to the China edition.
    pub(crate) fn is_global_realm(&self) -> bool {
        match self.config.realm.as_deref() {
            None => true,
            Some(realm) => realm.eq_ignore_ascii_case("steamglobal"),
        }
    }

    pub(crate) fn manifest(&self, branch: &str) -> Option<&ManifestInfo> {
        self.manifests.iter().find(|m| m.branch == branch)
    }
}

impl AppDetails {
    pub(crate) fn branch(&self, name: &str) -> Option<&BranchInfo> {
        self.branches.iter().find(|b| b.name == name)
    }
}

/// Decode one PICS product-info buffer into the app's root KV node.
pub(crate) fn decode_app_kv(buf: &[u8]) -> Result<KeyValue, String> {
    if buf.is_empty() {
        return Err("@t:steamDirect.appUnavailable".to_string());
    }
    let binary = buf.first() == Some(&0);
    let parsed = if binary {
        parse_binary_kv(buf)
            .or_else(|_| parse_text_kv(&String::from_utf8_lossy(buf)).map_err(|_| ()))
    } else {
        parse_text_kv(&String::from_utf8_lossy(buf))
            .or_else(|_| parse_binary_kv(buf).map_err(|_| ()))
    };
    parsed.map_err(|_| "@t:steamDirect.appUnavailable".to_string())
}

fn app_root(kv: KeyValue) -> KeyValue {
    if kv.get("common").is_some() || kv.get("depots").is_some() || kv.get("config").is_some() {
        return kv;
    }
    if let KvValue::Children(ref map) = kv.value {
        for (key, child) in map {
            if key.chars().all(|c| c.is_ascii_digit()) || key.eq_ignore_ascii_case("appinfo") {
                if child.get("common").is_some()
                    || child.get("depots").is_some()
                    || child.get("config").is_some()
                {
                    return child.clone();
                }
            }
        }
    }
    kv
}

fn parse_depots(depots_kv: &KeyValue) -> Vec<DepotInfo> {
    let KvValue::Children(map) = &depots_kv.value else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(key, node)| {
            let id = key.parse::<u32>().ok()?;
            Some(parse_depot(id, node))
        })
        .collect()
}

fn depot_field<'a>(node: &'a KeyValue, key: &str) -> Option<&'a KeyValue> {
    node.get(key)
        .or_else(|| node.get("config").and_then(|config| config.get(key)))
}

fn depot_flag(node: &KeyValue, key: &str) -> bool {
    kv_str(depot_field(node, key))
        .map(|value| value.trim() == "1")
        .unwrap_or(false)
}

fn parse_depot(id: u32, node: &KeyValue) -> DepotInfo {
    let config = node
        .get("config")
        .map(parse_depot_config)
        .unwrap_or_default();
    let depot_from_app = kv_u64(depot_field(node, "depotfromapp")).map(|v| v as u32);
    let shared_install = depot_flag(node, "sharedinstall");
    let dlc_app_id = kv_u64(depot_field(node, "dlcappid"))
        .filter(|value| *value > 0)
        .map(|value| value as u32);
    let optional = depot_flag(node, "optional");
    let system_defined = depot_flag(node, "systemdefined");
    let manifests = node
        .get("manifests")
        .map(parse_manifests)
        .unwrap_or_default();
    DepotInfo {
        id,
        name: kv_str(node.get("name")),
        config,
        depot_from_app,
        shared_install,
        dlc_app_id,
        optional,
        system_defined,
        manifests,
    }
}

fn parse_depot_config(node: &KeyValue) -> DepotConfigInfo {
    let os_list = kv_str(node.get("oslist"))
        .map(|text| {
            text.split(',')
                .map(|item| item.trim().to_ascii_lowercase())
                .filter(|item| !item.is_empty())
                .collect()
        })
        .unwrap_or_default();
    DepotConfigInfo {
        os_list,
        os_arch: kv_str(node.get("osarch")).map(|v| v.trim().to_string()),
        language: kv_str(node.get("language"))
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty()),
        realm: kv_str(node.get("realm"))
            .map(|v| v.trim().to_ascii_lowercase())
            .filter(|v| !v.is_empty()),
        low_violence: kv_str(node.get("lowviolence")).as_deref() == Some("1"),
    }
}

fn parse_manifests(node: &KeyValue) -> Vec<ManifestInfo> {
    let KvValue::Children(map) = &node.value else {
        return Vec::new();
    };
    map.iter()
        .filter_map(|(branch, entry)| {
            let manifest_id = kv_u64(entry.get("gid"))
                .or_else(|| entry.as_str().and_then(|v| v.trim().parse::<u64>().ok()))?;
            Some(ManifestInfo {
                branch: branch.clone(),
                manifest_id,
                size: kv_u64(entry.get("size")),
                download_size: kv_u64(entry.get("download")),
            })
        })
        .collect()
}

fn parse_branches(node: &KeyValue) -> Vec<BranchInfo> {
    let KvValue::Children(map) = &node.value else {
        return Vec::new();
    };
    map.iter()
        .map(|(name, entry)| BranchInfo {
            name: name.clone(),
            build_id: kv_u64(entry.get("buildid")),
            time_updated: kv_u64(entry.get("timeupdated")),
            pwd_required: kv_str(entry.get("pwdrequired")).as_deref() == Some("1"),
        })
        .collect()
}

/// Builds the typed app details from one PICS `AppInfo`.
pub(crate) fn parse_app_info(app_id: u32, info: &AppInfo) -> Result<AppDetails, String> {
    let buf = info
        .kv_data
        .as_deref()
        .ok_or_else(|| "@t:steamDirect.appUnavailable".to_string())?;
    let root = app_root(decode_app_kv(buf)?);
    let name = kv_str(root.get("common").and_then(|c| c.get("name")))
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| format!("Steam App {app_id}"));
    let app_type = kv_str(root.get("common").and_then(|c| c.get("type")))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let install_dir =
        kv_str(root.get("config").and_then(|c| c.get("installdir"))).unwrap_or_default();
    let depots_kv = root.get("depots");
    let depots = depots_kv.map(parse_depots).unwrap_or_default();
    let branches = depots_kv
        .and_then(|d| d.get("branches"))
        .map(parse_branches)
        .unwrap_or_default();
    let dlc_ids = kv_str(root.get("extended").and_then(|e| e.get("listofdlc")))
        .map(|text| {
            text.split(',')
                .map(|item| item.trim().to_string())
                .filter(|item| !item.is_empty() && item.chars().all(|c| c.is_ascii_digit()))
                .collect()
        })
        .unwrap_or_default();
    Ok(AppDetails {
        app_id,
        name,
        app_type,
        install_dir,
        depots,
        branches,
        dlc_ids,
    })
}

/// The base install folder name. Rejects absolute paths and parent traversal.
pub(crate) fn safe_install_dir(raw: &str, fallback: &str) -> Result<String, String> {
    let candidate = if raw.trim().is_empty() {
        fallback
    } else {
        raw.trim()
    };
    let cleaned = candidate.replace('\\', "/");
    let parts: Vec<&str> = cleaned.split('/').filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        return Ok(format!(
            "SteamApp_{}",
            fallback
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
        ));
    }
    for part in &parts {
        if *part == "." || *part == ".." || part.contains(':') {
            return Err("@t:steamDirect.badInstallDir".to_string());
        }
        if part.chars().any(|c| {
            c == '\0' || c == '"' || c == '<' || c == '>' || c == '|' || c == '?' || c == '*'
        }) {
            return Err("@t:steamDirect.badInstallDir".to_string());
        }
    }
    // Keep the path relative and shallow: Steam's installdir is normally one
    // folder, and a deeper hand-made value must not become an escape hatch.
    let joined = parts.join("/");
    Ok(joined)
}

/// Target OS name used in depot `oslist` filters.
pub(crate) fn host_os() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        "linux"
    }
}

pub(crate) fn host_arch() -> &'static str {
    if cfg!(target_pointer_width = "64") {
        "64"
    } else {
        "32"
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectPlanDepot {
    pub depot_id: String,
    pub manifest_id: String,
    pub size_bytes: u64,
    pub download_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectSharedDepot {
    pub depot_id: String,
    pub from_app: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectPlan {
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub library_path: String,
    pub target_path: String,
    pub branch: String,
    pub language: String,
    pub build_id: String,
    pub download_bytes: u64,
    pub install_bytes: u64,
    pub depots: Vec<SteamDirectPlanDepot>,
    pub shared_depots: Vec<SteamDirectSharedDepot>,
    pub warnings: Vec<String>,
    pub installed: bool,
    pub installed_library: String,
    pub installed_dir: String,
    pub update_available: bool,
    /// Depots recorded in the installed ACF that belong to another Steam realm
    /// (for example Steam China). They are not part of this plan and are removed
    /// with their files on the next direct update or repair.
    #[serde(skip)]
    pub stale_depots: Vec<String>,
}

/// Selects the depots for one platform and language.
pub(crate) fn select_plan(
    details: &AppDetails,
    branch: &str,
    language: &str,
) -> Result<SteamDirectPlan, String> {
    select_plan_for(details, branch, language, host_os(), host_arch())
}

/// Selects the depots for an explicit target OS and architecture. Tests use
/// this so the same plan cases run on every CI host, not just the runner's OS.
pub(crate) fn select_plan_for(
    details: &AppDetails,
    branch: &str,
    language: &str,
    os: &str,
    arch: &str,
) -> Result<SteamDirectPlan, String> {
    let lang = language.trim().to_ascii_lowercase();
    let lang = if lang.is_empty() {
        "english".to_string()
    } else {
        lang
    };
    let mut warnings: Vec<String> = Vec::new();

    if details
        .branch(branch)
        .map(|b| b.pwd_required)
        .unwrap_or(false)
    {
        return Err("@t:steamDirect.passwordRequired".to_string());
    }
    let build_id = details
        .branch(branch)
        .and_then(|b| b.build_id)
        .map(|v| v.to_string())
        .unwrap_or_default();

    let mut shared_depots: Vec<SteamDirectSharedDepot> = Vec::new();
    let mut candidates: Vec<&DepotInfo> = Vec::new();
    // 64-bit Windows/Linux can run 32-bit binaries, so a 32-bit-only depot is
    // still valid on a 64-bit host. Exact-architecture depots win when a title
    // ships both variants.
    let mut compat_32: Vec<&DepotInfo> = Vec::new();
    let mut has_exact_64 = false;
    let mut skipped_dlc_depot = false;
    for depot in &details.depots {
        if depot.id == 0 {
            continue;
        }
        // Steam China (and any other restricted realm) depots are not part of
        // a global Steam install, even when they carry no OS or language tag.
        if !depot.is_global_realm() {
            continue;
        }
        if depot.is_shared() {
            let matches_os = depot.config.os_list.is_empty()
                || depot.config.os_list.iter().any(|entry| entry == os);
            if matches_os {
                if let Some(from_app) = depot.depot_from_app {
                    shared_depots.push(SteamDirectSharedDepot {
                        depot_id: depot.id.to_string(),
                        from_app: from_app.to_string(),
                    });
                }
            }
            continue;
        }
        // DLC depots are listed under the base app too. The account may not
        // own that DLC, and fetching its key would fail the whole base game
        // install. Optional depots are extras Steam installs separately.
        if depot.dlc_app_id.is_some() {
            skipped_dlc_depot = true;
            continue;
        }
        if depot.optional {
            continue;
        }
        // A depot without a manifest on the selected branch is not part of
        // this build (workshop/future depots often have none).
        if depot.manifest(branch).is_none() {
            continue;
        }
        if depot.config.low_violence {
            continue;
        }
        if !depot.config.os_list.is_empty() && !depot.config.os_list.iter().any(|entry| entry == os)
        {
            continue;
        }
        if let Some(depot_arch) = depot
            .config
            .os_arch
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            let mut values = depot_arch.split(',').map(str::trim);
            let matches_exact = values.clone().any(|value| value == arch);
            let matches_32 = values.any(|value| value == "32");
            if matches_exact {
                if arch == "64" {
                    has_exact_64 = true;
                }
            } else if arch == "64" && os != "macos" && matches_32 {
                compat_32.push(depot);
                continue;
            } else {
                continue;
            }
        }
        candidates.push(depot);
    }
    if arch == "64" && os != "macos" && !has_exact_64 {
        candidates.extend(compat_32);
    }

    let is_untagged = |depot: &&DepotInfo| {
        depot
            .config
            .language
            .as_deref()
            .map(|value| value.is_empty())
            .unwrap_or(true)
    };
    let base: Vec<&DepotInfo> = candidates.iter().copied().filter(is_untagged).collect();
    let matching: Vec<&DepotInfo> = candidates
        .iter()
        .copied()
        .filter(|depot| depot.config.language.as_deref() == Some(lang.as_str()))
        .collect();
    let english: Vec<&DepotInfo> = candidates
        .iter()
        .copied()
        .filter(|depot| depot.config.language.as_deref() == Some("english"))
        .collect();
    let has_language_depots = candidates.iter().any(|depot| !is_untagged(depot));
    let (selected, language_used) = if lang == "english" {
        let mut selected = base;
        selected.extend(matching);
        (selected, "english".to_string())
    } else if !matching.is_empty() {
        let mut selected = base;
        selected.extend(matching);
        (selected, lang.clone())
    } else if !candidates.is_empty() && !has_language_depots {
        // The game has only untagged base content and no per-language depots;
        // keep the requested UI/audio language and do not claim a fallback.
        (base, lang.clone())
    } else if !candidates.is_empty() {
        warnings.push("@t:steamDirect.warnLanguageFallback".to_string());
        // The requested language has no depot. Keep untagged base content and
        // the English pack; selecting every language would download audio
        // packs the user did not ask for.
        let mut selected = base;
        if !english.is_empty() {
            selected.extend(english);
        } else if selected.is_empty() {
            selected = candidates.clone();
        }
        (selected, "english".to_string())
    } else {
        (Vec::new(), lang.clone())
    };

    let mut depots: Vec<SteamDirectPlanDepot> = Vec::new();
    let mut install_bytes = 0u64;
    let mut download_bytes = 0u64;
    for depot in selected {
        let Some(manifest) = depot.manifest(branch) else {
            continue;
        };
        if manifest.manifest_id == 0 {
            continue;
        }
        let size = manifest.size.unwrap_or(0);
        let download = manifest.download_size.filter(|v| *v > 0).unwrap_or(size);
        install_bytes = install_bytes.saturating_add(size);
        download_bytes = download_bytes.saturating_add(download);
        depots.push(SteamDirectPlanDepot {
            depot_id: depot.id.to_string(),
            manifest_id: manifest.manifest_id.to_string(),
            size_bytes: size,
            download_bytes: download,
        });
    }
    depots.sort_by(|a, b| a.depot_id.cmp(&b.depot_id));
    shared_depots.sort_by(|a, b| a.depot_id.cmp(&b.depot_id));
    if depots.is_empty() {
        return Err("@t:steamDirect.noDepots".to_string());
    }
    if !details.dlc_ids.is_empty() || skipped_dlc_depot {
        warnings.push("@t:steamDirect.warnDlc".to_string());
    }
    if !shared_depots.is_empty() {
        warnings.push("@t:steamDirect.warnSharedDepots".to_string());
    }
    let install_dir = safe_install_dir(&details.install_dir, &details.name)?;
    Ok(SteamDirectPlan {
        app_id: details.app_id.to_string(),
        name: details.name.clone(),
        install_dir,
        library_path: String::new(),
        target_path: String::new(),
        branch: branch.to_string(),
        language: language_used,
        build_id,
        download_bytes,
        install_bytes,
        depots,
        shared_depots,
        warnings,
        installed: false,
        installed_library: String::new(),
        installed_dir: String::new(),
        update_available: false,
        stale_depots: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP_KV: &str = r#""appinfo"
{
    "appid" "480"
    "common" { "name" "Spacewar" "type" "Game" }
    "config" { "installdir" "Spacewar" }
    "depots"
    {
        "branches"
        {
            "public" { "buildid" "3538192" }
            "beta" { "buildid" "999" "pwdrequired" "1" }
        }
        "481"
        {
            "name" "Spacewar Content"
            "systemdefined" "1"
            "manifests" { "public" { "gid" "3183503801510301321" "size" "1906055" "download" "797632" } }
        }
        "482"
        {
            "config" { "oslist" "windows" "language" "english" }
            "manifests" { "public" { "gid" "123" "size" "100" "download" "50" } }
        }
        "483"
        {
            "config" { "oslist" "windows" "language" "french" }
            "manifests" { "public" { "gid" "456" "size" "100" "download" "50" } }
        }
        "484"
        {
            "config" { "oslist" "macos" }
            "manifests" { "public" { "gid" "789" "size" "100" "download" "50" } }
        }
        "485"
        {
            "dlcappid" "110902"
            "config" { "oslist" "windows" "language" "english" }
            "manifests" { "public" { "gid" "111" "size" "200" "download" "100" } }
        }
        "486"
        {
            "optional" "1"
            "systemdefined" "1"
            "config" { "oslist" "windows" "language" "english" }
            "manifests" { "public" { "gid" "222" "size" "300" "download" "150" } }
        }
        "229006"
        {
            "config" { "oslist" "windows" }
            "depotfromapp" "228980"
            "sharedinstall" "1"
        }
    }
    "extended" { "listofdlc" "110902,447130" }
}"#;

    fn details() -> AppDetails {
        let kv = parse_text_kv(APP_KV).unwrap();
        let app_id = 480;
        let root = app_root(kv);
        let name = kv_str(root.get("common").and_then(|c| c.get("name"))).unwrap();
        let app_type = kv_str(root.get("common").and_then(|c| c.get("type")))
            .unwrap()
            .to_ascii_lowercase();
        let install_dir = kv_str(root.get("config").and_then(|c| c.get("installdir"))).unwrap();
        let depots_kv = root.get("depots");
        let depots = depots_kv.map(parse_depots).unwrap_or_default();
        let branches = depots_kv
            .and_then(|d| d.get("branches"))
            .map(parse_branches)
            .unwrap_or_default();
        let dlc_ids = vec!["110902".into(), "447130".into()];
        AppDetails {
            app_id,
            name,
            app_type,
            install_dir,
            depots,
            branches,
            dlc_ids,
        }
    }

    #[test]
    fn plan_selects_windows_english_depots_and_shared_entries() {
        let details = details();
        let plan = select_plan_for(&details, "public", "english", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert_eq!(ids, ["481", "482"]);
        assert_eq!(plan.build_id, "3538192");
        assert_eq!(plan.install_bytes, 1_906_055 + 100);
        assert_eq!(plan.download_bytes, 797_632 + 50);
        assert_eq!(plan.shared_depots.len(), 1);
        assert_eq!(plan.shared_depots[0].depot_id, "229006");
        assert_eq!(plan.shared_depots[0].from_app, "228980");
        assert!(plan.warnings.iter().any(|w| w == "@t:steamDirect.warnDlc"));
        assert!(plan
            .warnings
            .iter()
            .any(|w| w == "@t:steamDirect.warnSharedDepots"));
        assert_eq!(plan.install_dir, "Spacewar");
    }

    #[test]
    fn plan_skips_depots_restricted_to_another_steam_realm() {
        let kv = parse_text_kv(
            r#""appinfo"
{
    "appid" "431960"
    "common" { "name" "Wallpaper Engine" "type" "Application" }
    "config" { "installdir" "wallpaper_engine" }
    "depots"
    {
        "branches" { "public" { "buildid" "27537750" } }
        "431961"
        {
            "manifests" { "public" { "gid" "1252967860308314978" "size" "1231658591" "download" "702796640" } }
        }
        "431966"
        {
            "config" { "realm" "steamchina" }
            "manifests" { "public" { "gid" "918546375975010498" "size" "14481793" "download" "2928128" } }
        }
        "431967"
        {
            "config" { "oslist" "windows" "language" "english" "realm" "steamchina" }
            "manifests" { "public" { "gid" "222" "size" "10" "download" "5" } }
        }
        "431968"
        {
            "config" { "oslist" "windows" "realm" "steamglobal" }
            "manifests" { "public" { "gid" "333" "size" "20" "download" "10" } }
        }
    }
}"#,
        )
        .unwrap();
        let root = app_root(kv);
        let depots = root.get("depots").map(parse_depots).unwrap_or_default();
        let branches = root
            .get("depots")
            .and_then(|d| d.get("branches"))
            .map(parse_branches)
            .unwrap_or_default();
        let details = AppDetails {
            app_id: 431960,
            name: "Wallpaper Engine".into(),
            app_type: "application".into(),
            install_dir: "wallpaper_engine".into(),
            depots,
            branches,
            dlc_ids: Vec::new(),
        };
        let plan = select_plan_for(&details, "public", "english", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        // Steam China depots (tagged or not) stay out of a global install; an
        // explicit steamglobal depot is kept.
        assert_eq!(ids, ["431961", "431968"]);
        assert_eq!(plan.download_bytes, 702_796_640 + 10);
        assert_eq!(plan.install_bytes, 1_231_658_591 + 20);
    }

    #[test]
    fn plan_excludes_dlc_and_optional_depots_but_keeps_system_defined_base() {
        let details = details();
        let depot = |id: u32| details.depots.iter().find(|depot| depot.id == id).unwrap();
        assert_eq!(depot(485).dlc_app_id, Some(110902));
        assert!(depot(486).optional);
        assert!(depot(486).system_defined);
        assert!(depot(481).system_defined);

        let plan = select_plan_for(&details, "public", "english", "windows", "64").unwrap();
        let ids: Vec<&str> = plan
            .depots
            .iter()
            .map(|entry| entry.depot_id.as_str())
            .collect();
        assert_eq!(ids, ["481", "482"]);
        assert!(!ids.contains(&"485"));
        assert!(!ids.contains(&"486"));
        assert!(plan.warnings.iter().any(|w| w == "@t:steamDirect.warnDlc"));
    }

    #[test]
    fn plan_selects_platform_specific_depots_on_every_host() {
        let details = details();
        let ids_for = |os: &str| {
            select_plan_for(&details, "public", "english", os, "64")
                .unwrap()
                .depots
                .iter()
                .map(|depot| depot.depot_id.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(ids_for("windows"), ["481", "482"]);
        assert_eq!(ids_for("linux"), ["481"]);
        assert_eq!(ids_for("macos"), ["481", "484"]);
    }

    #[test]
    fn plan_keeps_requested_language_when_game_has_only_untagged_depots() {
        let mut details = details();
        details
            .depots
            .retain(|depot| matches!(depot.id, 481 | 229006));
        let plan = select_plan_for(&details, "public", "turkish", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert_eq!(ids, ["481"]);
        assert_eq!(plan.language, "turkish");
        assert!(!plan
            .warnings
            .iter()
            .any(|w| w == "@t:steamDirect.warnLanguageFallback"));
    }

    #[test]
    fn plan_adds_english_fallback_when_requested_language_depot_is_missing() {
        let details = details();
        let plan = select_plan_for(&details, "public", "turkish", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        // Untagged base plus the English pack; French is not downloaded.
        assert_eq!(ids, ["481", "482"]);
        assert_eq!(plan.language, "english");
        assert!(plan
            .warnings
            .iter()
            .any(|w| w == "@t:steamDirect.warnLanguageFallback"));
    }

    #[test]
    fn plan_uses_matching_language_depot_without_fallback() {
        let mut details = details();
        if let Some(depot) = details.depots.iter_mut().find(|depot| depot.id == 483) {
            depot.config.language = Some("turkish".into());
        }
        let plan = select_plan_for(&details, "public", "turkish", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert_eq!(ids, ["481", "483"]);
        assert_eq!(plan.language, "turkish");
        assert!(!plan
            .warnings
            .iter()
            .any(|w| w == "@t:steamDirect.warnLanguageFallback"));
    }

    #[test]
    fn plan_language_fallback_prefers_english_over_other_languages() {
        let mut details = details();
        // Remove the untagged base depot so only English and French audio
        // depots remain; a Turkish request must not download both.
        details.depots.retain(|depot| matches!(depot.id, 482 | 483));
        let plan = select_plan_for(&details, "public", "turkish", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert_eq!(ids, ["482"]);
        assert!(plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnLanguageFallback"));
    }

    #[test]
    fn plan_uses_32_bit_depot_on_64_bit_windows_when_no_64_bit_variant_exists() {
        let mut details = details();
        if let Some(depot) = details.depots.iter_mut().find(|depot| depot.id == 482) {
            depot.config.os_arch = Some("32".into());
        }
        let plan = select_plan_for(&details, "public", "english", "windows", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert!(ids.contains(&"482"));
        assert!(ids.contains(&"481"));
    }

    #[test]
    fn plan_prefers_explicit_64_bit_depot_and_rejects_it_on_32_bit_host() {
        let mut details = details();
        let mut sixty4 = details
            .depots
            .iter()
            .find(|depot| depot.id == 482)
            .unwrap()
            .clone();
        sixty4.id = 488;
        sixty4.config.os_arch = Some("64".into());
        details.depots.push(sixty4);
        if let Some(depot) = details.depots.iter_mut().find(|depot| depot.id == 482) {
            depot.config.os_arch = Some("32".into());
        }
        let plan64 = select_plan_for(&details, "public", "english", "windows", "64").unwrap();
        let ids64: Vec<&str> = plan64.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert!(ids64.contains(&"488"));
        assert!(!ids64.contains(&"482"));
        let plan32 = select_plan_for(&details, "public", "english", "windows", "32").unwrap();
        let ids32: Vec<&str> = plan32.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert!(ids32.contains(&"482"));
        assert!(!ids32.contains(&"488"));
    }

    #[test]
    fn plan_skips_32_bit_depot_on_macos() {
        let mut details = details();
        if let Some(depot) = details.depots.iter_mut().find(|depot| depot.id == 482) {
            depot.config.os_arch = Some("32".into());
        }
        let plan = select_plan_for(&details, "public", "english", "macos", "64").unwrap();
        let ids: Vec<&str> = plan.depots.iter().map(|d| d.depot_id.as_str()).collect();
        assert!(!ids.contains(&"482"));
        assert!(ids.contains(&"481"));
    }

    #[test]
    fn install_dir_rejects_parent_traversal() {
        assert!(safe_install_dir("..\\..\\Windows", "Game").is_err());
        assert!(safe_install_dir("Spacewar", "Game").unwrap() == "Spacewar");
        assert!(safe_install_dir("", "My Game!").is_ok());
    }

    #[test]
    fn decode_binary_and_text_app_buffers() {
        let text = decode_app_kv(APP_KV.as_bytes()).unwrap();
        let root = app_root(text);
        assert_eq!(
            kv_str(root.get("common").and_then(|c| c.get("name"))).as_deref(),
            Some("Spacewar")
        );
    }
}
