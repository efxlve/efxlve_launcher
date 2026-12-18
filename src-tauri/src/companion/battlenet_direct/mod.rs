//! Experimental direct installs from Blizzard's CDN.
//!
//! The launcher resolves NGDP/TACT metadata, fetches only the files the build's
//! download manifest selects for this machine, writes a local CASC store
//! (`Data/data/data.NNN`, v7 `.idx` journals, `Data/indices/*.index`), extracts
//! the install-manifest executables and finally writes `.build.info` and
//! `.product.db` so Battle.net can adopt the install. Launch stays with the
//! Battle.net client (`battlenet://<family>`), which owns the account session.

pub(crate) mod cdn;
pub(crate) mod format;
pub(crate) mod productdb;
pub(crate) mod store;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use super::accounts;
use cdn::{BuildConfig, CdnClient, CdnConfig, ProductConfig, VersionRow};
use format::{
    blte_decode, hex_encode, md5_bytes, parse_archive_index, parse_file_index, parse_keyring,
    DownloadManifest, Encoding, EKey, InstallManifest, TagSet,
};
use store::StoreWriter;

const REGION: &str = "us";
const LOCALE: &str = "enUS";
const CHECKPOINT_BYTES: u64 = 512 * 1024 * 1024;
const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;
const RANGE_GAP: u64 = 64 * 1024;
const MARKER: &str = ".efxlve-bnet.json";

struct ProductDef {
    product: &'static str,
    uid: &'static str,
    name: &'static str,
    aliases: &'static [&'static str],
}

const PRODUCTS: &[ProductDef] = &[
    ProductDef {
        product: "wow",
        uid: "wow",
        name: "World of Warcraft",
        aliases: &["wow", "world of warcraft"],
    },
    ProductDef {
        product: "wow_classic",
        uid: "wow_classic",
        name: "World of Warcraft Classic",
        aliases: &["wow classic", "world of warcraft classic"],
    },
    ProductDef {
        product: "wow_classic_era",
        uid: "wow_classic_era",
        name: "World of Warcraft Classic Era",
        aliases: &["wow classic era", "world of warcraft classic era"],
    },
    ProductDef {
        product: "wow_anniversary",
        uid: "wow_anniversary",
        name: "World of Warcraft Anniversary",
        aliases: &["wow anniversary", "world of warcraft anniversary"],
    },
    ProductDef {
        product: "d3",
        uid: "diablo3",
        name: "Diablo III",
        aliases: &["diablo3", "d3", "diablo iii"],
    },
    ProductDef {
        product: "fenris",
        uid: "fenris",
        name: "Diablo IV",
        aliases: &["fenris", "diablo iv", "diablo 4"],
    },
    ProductDef {
        product: "pro",
        uid: "prometheus",
        name: "Overwatch 2",
        aliases: &["prometheus", "pro", "overwatch", "overwatch 2"],
    },
    ProductDef {
        product: "s2",
        uid: "s2",
        name: "StarCraft II",
        aliases: &["s2", "starcraft2", "starcraft ii"],
    },
    ProductDef {
        product: "s1",
        uid: "s1",
        name: "StarCraft",
        aliases: &["s1", "starcraft", "starcraft remastered"],
    },
    ProductDef {
        product: "w3",
        uid: "w3",
        name: "Warcraft III: Reforged",
        aliases: &["w3", "warcraft3", "warcraft iii", "warcraft iii reforged"],
    },
    ProductDef {
        product: "hsb",
        uid: "hs_beta",
        name: "Hearthstone",
        aliases: &["hsb", "hs beta", "wtcg", "hearthstone"],
    },
    ProductDef {
        product: "hero",
        uid: "heroes",
        name: "Heroes of the Storm",
        aliases: &["hero", "heroes", "heroes of the storm"],
    },
    ProductDef {
        product: "viper",
        uid: "viper",
        name: "Call of Duty: Black Ops 4",
        aliases: &["viper", "call of duty black ops 4"],
    },
    ProductDef {
        product: "odin",
        uid: "odin",
        name: "Call of Duty: Modern Warfare",
        aliases: &["odin", "call of duty modern warfare"],
    },
    ProductDef {
        product: "lazr",
        uid: "lazarus",
        name: "Call of Duty: Modern Warfare 2 Campaign Remastered",
        aliases: &["lazarus", "lazr", "call of duty modern warfare 2 campaign remastered"],
    },
    ProductDef {
        product: "zeus",
        uid: "zeus",
        name: "Call of Duty: Black Ops Cold War",
        aliases: &["zeus", "call of duty black ops cold war"],
    },
    ProductDef {
        product: "fore",
        uid: "fore",
        name: "Call of Duty: Vanguard",
        aliases: &["fore", "call of duty vanguard"],
    },
    ProductDef {
        product: "auks",
        uid: "auks",
        name: "Call of Duty: Modern Warfare II",
        aliases: &["auks", "call of duty modern warfare ii"],
    },
    ProductDef {
        product: "osi",
        uid: "osi",
        name: "Diablo II: Resurrected",
        aliases: &["osi", "diablo ii resurrected"],
    },
    ProductDef {
        product: "rtro",
        uid: "rtro",
        name: "Blizzard Arcade Collection",
        aliases: &["rtro", "blizzard arcade collection"],
    },
    ProductDef {
        product: "wlby",
        uid: "wlby",
        name: "Crash Bandicoot 4: It's About Time",
        aliases: &["wlby", "crash bandicoot 4 its about time"],
    },
];

fn normalize(text: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            space = false;
        } else if !out.is_empty() && !space {
            out.push(' ');
            space = true;
        }
    }
    out.trim().to_string()
}

fn find_product(id: &str, name: &str) -> Option<&'static ProductDef> {
    let id = normalize(id);
    let name = normalize(name);
    PRODUCTS.iter().find(|def| {
        def.aliases.iter().any(|alias| *alias == id || *alias == name)
            || normalize(def.name) == name
    })
}

fn agent_tags(cpu: &str, region: &str, locale: &str) -> String {
    let common = format!("Windows {cpu} {}? {locale}", region.to_uppercase());
    format!("{common} speech?:{common} text?")
}

fn tag_set(product: &ProductConfig) -> TagSet {
    // Product configs name extra tags the Windows client installs (`code`,
    // Hearthstone's content packs, Overwatch's TPWin/SPWin); the desktop
    // texture/storefront choice covers manifests that carry those groups.
    let mut allowed = product.win_tags.clone();
    allowed.extend(product.arch_tags.iter().cloned());
    allowed.extend(["dxt".to_string(), "Google".to_string(), "Production".to_string()]);
    TagSet::parse(&agent_tags("x86_64", REGION, LOCALE)).with_optional(allowed)
}

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

pub(crate) fn default_install_dir() -> String {
    home_dir().join("Games").join("Battle.net").to_string_lossy().to_string()
}

pub(crate) fn enabled(app: &AppHandle) -> bool {
    crate::load_settings(app).battlenet_direct_enabled.unwrap_or(false)
}

fn saved_install_dir(app: &AppHandle) -> Option<String> {
    crate::load_settings(app)
        .battlenet_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

fn folder_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|ch| {
            if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn target_dir(app: &AppHandle, path: Option<String>, folder: &str) -> PathBuf {
    if let Some(path) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        return PathBuf::from(path);
    }
    let base = saved_install_dir(app).unwrap_or_else(default_install_dir);
    PathBuf::from(base).join(folder_name(folder, "Battle.net Game"))
}

/* ---------- Install records ---------- */

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstallRecord {
    pub id: String,
    pub name: String,
    pub install_dir: String,
    #[serde(default)]
    pub product: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub build_id: String,
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub files: usize,
    #[serde(default)]
    pub flavor: String,
    #[serde(default)]
    pub created_at: u64,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn records_path() -> PathBuf {
    accounts::data_dir().join("companion_battlenet_installs.json")
}

static RECORDS_LOCK: Mutex<()> = Mutex::new(());

fn read_records() -> Vec<InstallRecord> {
    let Ok(text) = std::fs::read_to_string(records_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub(crate) fn installed_records() -> Vec<InstallRecord> {
    let _guard = RECORDS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read_records()
}

fn save_records(records: &[InstallRecord]) {
    let path = records_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let Ok(text) = serde_json::to_string(records) else {
        return;
    };
    let temp = path.with_extension("json.tmp");
    if std::fs::write(&temp, text).is_ok() {
        let _ = std::fs::rename(&temp, path);
    }
}

fn upsert_record(record: InstallRecord) {
    let _guard = RECORDS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut records = read_records();
    records.retain(|row| !row.id.eq_ignore_ascii_case(&record.id));
    records.push(record);
    save_records(&records);
}

fn remove_record(id: &str) {
    let _guard = RECORDS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut records = read_records();
    records.retain(|row| !row.id.eq_ignore_ascii_case(id));
    save_records(&records);
}

/* ---------- Plan ---------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BnetDirectPlan {
    pub id: String,
    pub name: String,
    pub product_code: String,
    pub version: String,
    pub build_id: String,
    pub install_dir: String,
    pub archives: usize,
    pub files: usize,
    pub bytes: u64,
    pub flavor: String,
    pub executable: String,
}

struct Resolved {
    def: &'static ProductDef,
    name: String,
    version: VersionRow,
    cdn: cdn::CdnRow,
    client: CdnClient,
    build: BuildConfig,
    cdn_config: CdnConfig,
    product: ProductConfig,
}

async fn fetch_build(client: &CdnClient, hash: &str) -> Result<BuildConfig, String> {
    let text = client.fetch_config(hash).await?;
    Ok(BuildConfig::parse(&text))
}

async fn resolve(id: &str, name_hint: &str) -> Result<Resolved, String> {
    let def = find_product(id, name_hint).ok_or_else(|| format!("Battle.net product {id} has no CDN mapping"))?;
    let name = if name_hint.trim().is_empty() { def.name.to_string() } else { name_hint.trim().to_string() };
    let (version, cdn, client) = cdn::resolve_remote(def.product, REGION).await?;
    let build = fetch_build(&client, &version.build_config).await?;
    let cdn_text = client.fetch_config(&version.cdn_config).await?;
    let cdn_config = CdnConfig::parse(&cdn_text);
    let product = if version.product_config.is_empty() {
        ProductConfig::default()
    } else {
        let text = client.fetch_product_config(&version.product_config).await?;
        ProductConfig::parse(&text)?
    };
    Ok(Resolved {
        def,
        name,
        version,
        cdn,
        client,
        build,
        cdn_config,
        product,
    })
}

fn library_name(id: &str) -> String {
    super::discover("battlenet")
        .into_iter()
        .find(|game| game.id == id)
        .map(|game| game.name)
        .unwrap_or_default()
}

async fn loose_manifest(
    client: &CdnClient,
    build: &BuildConfig,
    key: &str,
    keys: &HashMap<u64, [u8; 16]>,
) -> Result<Vec<u8>, String> {
    let pair = build
        .pair(key)
        .ok_or_else(|| format!("build config has no {key} manifest"))?;
    let raw = client.fetch_data(&hex_encode(&pair.ekey)).await?;
    blte_decode(&raw, keys)
}

fn selected_install_entries(
    build: &BuildConfig,
    manifest: &InstallManifest,
    tags: &TagSet,
) -> Vec<format::InstallEntry> {
    let _ = build;
    manifest.select(tags).into_iter().cloned().collect()
}

pub(crate) async fn plan(app: &AppHandle, id: &str, path: Option<String>) -> Result<BnetDirectPlan, String> {
    if !enabled(app) {
        return Err("@t:settings.battlenetDirectDisabled".into());
    }
    let name_hint = library_name(id);
    let resolved = resolve(id, &name_hint).await?;
    let tags = tag_set(&resolved.product);
    let keys = fetch_keyring(&resolved.client, &resolved.version).await;
    let install = match loose_manifest(&resolved.client, &resolved.build, "install", &keys).await {
        Ok(bytes) => InstallManifest::parse(&bytes).ok(),
        Err(_) => None,
    };
    let selected = install
        .as_ref()
        .map(|manifest| selected_install_entries(&resolved.build, manifest, &tags))
        .unwrap_or_default();
    if selected.is_empty() {
        return Err("Battle.net install manifest selectors matched no files on this machine".into());
    }
    let install_bytes: u64 = selected.iter().map(|entry| u64::from(entry.size)).sum();
    let bytes = if resolved.product.required_space > 0 {
        resolved.product.required_space
    } else {
        install_bytes
    };
    let folder = if resolved.product.dirname.is_empty() {
        resolved.name.clone()
    } else {
        resolved.product.dirname.clone()
    };
    let dir = target_dir(app, path, &folder);
    Ok(BnetDirectPlan {
        id: id.to_string(),
        name: resolved.name.clone(),
        product_code: resolved.def.product.to_string(),
        version: resolved.version.version.clone(),
        build_id: resolved.version.build_id.clone(),
        install_dir: dir.to_string_lossy().to_string(),
        archives: resolved.cdn_config.archives.len(),
        files: selected.len(),
        bytes,
        flavor: resolved.product.shared_subfolder.clone(),
        executable: resolved.product.executable.clone(),
    })
}

/* ---------- Download jobs ---------- */

static JOBS: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

fn job_key_for(id: &str) -> String {
    find_product(id, &library_name(id))
        .map(|def| def.product.to_ascii_lowercase())
        .unwrap_or_else(|| id.trim().to_ascii_lowercase())
}

fn job_flag(key: &str) -> Result<Arc<AtomicBool>, String> {
    let mut guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.contains_key(key) {
        return Err("@t:battlenet.downloadBusy".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    map.insert(key.to_string(), flag.clone());
    Ok(flag)
}

fn finish_job(key: &str) {
    let mut guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(map) = guard.as_mut() {
        map.remove(key);
    }
}

pub(crate) fn active() -> bool {
    let guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.as_ref().is_some_and(|map| !map.is_empty())
}

pub(crate) fn cancel(id: &str) {
    let key = job_key_for(id);
    let guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(flag) = guard.as_ref().and_then(|map| map.get(&key)) {
        flag.store(true, Ordering::SeqCst);
    }
}

fn emit_progress(
    app: &AppHandle,
    id: &str,
    name: &str,
    phase: &str,
    done: u64,
    total: u64,
    files: usize,
) {
    let _ = app.emit(
        "battlenet-direct-progress",
        serde_json::json!({
            "id": id,
            "name": name,
            "phase": phase,
            "doneBytes": done,
            "totalBytes": total,
            "files": files,
        }),
    );
}

pub(crate) fn start_install(app: AppHandle, id: String, path: Option<String>) -> Result<(), String> {
    if !enabled(&app) {
        return Err("@t:settings.battlenetDirectDisabled".into());
    }
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    if find_product(&id, &library_name(&id)).is_none() {
        return Err("This Battle.net title is not available for direct CDN install".into());
    }
    let key = job_key_for(&id);
    let flag = job_flag(&key)?;
    let handle = app.clone();
    let job_id = id.clone();
    let finish_key = key.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_install(&handle, &job_id, path, &flag).await;
        finish_job(&finish_key);
        match result {
            Ok(record) => {
                let _ = handle.emit(
                    "battlenet-direct-done",
                    serde_json::json!({
                        "id": record.id,
                        "name": record.name,
                        "installDir": record.install_dir,
                        "version": record.version,
                        "bytes": record.bytes,
                    }),
                );
            }
            Err(error) => {
                let _ = handle.emit(
                    "battlenet-direct-failed",
                    serde_json::json!({ "id": job_id, "error": error }),
                );
            }
        }
    });
    Ok(())
}

async fn fetch_keyring(client: &CdnClient, version: &VersionRow) -> HashMap<u64, [u8; 16]> {
    if version.key_ring.is_empty() {
        return HashMap::new();
    }
    match client.fetch_config(&version.key_ring).await {
        Ok(text) => parse_keyring(&text),
        Err(_) => HashMap::new(),
    }
}

fn write_config(root: &Path, hash: &str, text: &str) -> Result<(), String> {
    if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("invalid Battle.net config hash {hash:?}"));
    }
    let path = root
        .join("Data")
        .join("config")
        .join(&hash[..2])
        .join(&hash[2..4])
        .join(hash);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create config folder: {e}"))?;
    }
    std::fs::write(&path, text).map_err(|e| format!("write {}: {e}", path.display()))
}

fn write_index_file(root: &Path, hash: &str, bytes: &[u8]) -> Result<(), String> {
    if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("invalid Battle.net index hash {hash:?}"));
    }
    let dir = root.join("Data").join("indices");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create indices folder: {e}"))?;
    let path = dir.join(format!("{hash}.index"));
    std::fs::write(&path, bytes).map_err(|e| format!("write {}: {e}", path.display()))
}

struct RangeItem {
    ekey: EKey,
    offset: u32,
    size: u32,
}

async fn run_install(
    app: &AppHandle,
    id: &str,
    path: Option<String>,
    cancelled: &AtomicBool,
) -> Result<InstallRecord, String> {
    let name_hint = library_name(id);
    let resolved = resolve(id, &name_hint).await?;
    let folder = if resolved.product.dirname.is_empty() {
        resolved.name.clone()
    } else {
        resolved.product.dirname.clone()
    };
    let root = target_dir(app, path, &folder);
    if root.exists() {
        let marker_path = root.join(MARKER);
        if let Ok(text) = std::fs::read_to_string(&marker_path) {
            let marker_id = serde_json::from_str::<serde_json::Value>(&text)
                .ok()
                .and_then(|value| value.get("id").and_then(|v| v.as_str()).map(str::to_string));
            if !marker_id.as_deref().is_some_and(|value| value.eq_ignore_ascii_case(id)) {
                return Err("Battle.net install folder belongs to another title".into());
            }
        } else {
            let empty = std::fs::read_dir(&root)
                .map(|mut rows| rows.next().is_none())
                .unwrap_or(true);
            if !empty {
                return Err("Battle.net install folder is not empty and is not managed by Efxlve".into());
            }
        }
    }
    std::fs::create_dir_all(&root).map_err(|e| format!("create install folder: {e}"))?;
    let marker = serde_json::json!({ "id": id, "product": resolved.def.uid });
    std::fs::write(root.join(MARKER), marker.to_string())
        .map_err(|e| format!("write install marker: {e}"))?;
    write_config(&root, &resolved.version.build_config, &resolved.build.raw)?;
    let cdn_text = resolved
        .client
        .fetch_config(&resolved.version.cdn_config)
        .await
        .map_err(|e| format!("CDN config: {e}"))?;
    write_config(&root, &resolved.version.cdn_config, &cdn_text)?;

    let keys = fetch_keyring(&resolved.client, &resolved.version).await;
    let tag_column = agent_tags("x86_64", REGION, LOCALE);
    let tags = tag_set(&resolved.product);

    // Encoding table first: it maps every install-manifest content key to the
    // encoding key the CDN store is addressed by.
    let encoding_pair = resolved
        .build
        .pair("encoding")
        .ok_or("build config has no encoding table")?;
    let encoding_raw = resolved
        .client
        .fetch_data(&hex_encode(&encoding_pair.ekey))
        .await?;
    let encoding_decoded = blte_decode(&encoding_raw, &keys)?;
    let encoding = Encoding::parse(&encoding_decoded)?;
    drop(encoding_decoded);

    let install_raw = loose_manifest(&resolved.client, &resolved.build, "install", &keys).await?;
    let install_manifest = InstallManifest::parse(&install_raw)?;
    let selected_install = selected_install_entries(&resolved.build, &install_manifest, &tags);
    let download_raw = loose_manifest(&resolved.client, &resolved.build, "download", &keys).await?;
    let download_manifest = DownloadManifest::parse(&download_raw)?;
    drop(download_raw);
    let selected_download = download_manifest.select(&tags);
    if selected_install.is_empty() {
        return Err("Battle.net install manifest selectors matched no files on this machine".into());
    }
    if selected_download.is_empty() {
        return Err("Battle.net download manifest selectors matched no files on this machine".into());
    }

    let mut wanted: HashMap<EKey, u64> = HashMap::new();
    for entry in &selected_download {
        wanted.insert(entry.ekey, entry.size);
    }
    let mut required: Vec<EKey> = Vec::new();
    required.push(encoding_pair.ekey);
    if let Some(pair) = resolved.build.pair("install") {
        required.push(pair.ekey);
    }
    if let Some(pair) = resolved.build.pair("download") {
        required.push(pair.ekey);
    }
    if let Some(root_ckey) = resolved.build.root_ckey() {
        if let Some(ekey) = encoding.ekey_for(&root_ckey) {
            required.push(ekey);
        }
    }
    required.extend(resolved.build.auxiliary_ekey_words());
    let mut install_ekeys: Vec<EKey> = Vec::new();
    for entry in &selected_install {
        if let Some(ekey) = encoding.ekey_for(&entry.ckey) {
            install_ekeys.push(ekey);
        } else {
            return Err(format!(
                "encoding table does not list install file {}",
                entry.path
            ));
        }
    }
    required.extend(install_ekeys);
    for ekey in required {
        wanted.entry(ekey).or_insert(0);
    }
    let data_dir = root.join("Data").join("data");
    let mut writer = StoreWriter::create(&data_dir)?;
    // Resumed stores already hold some wanted keys; fill their sizes from the
    // loaded indices so totals and completion counts stay honest.
    for (ekey, size) in wanted.iter_mut() {
        if *size == 0 {
            if let Some(entry) = writer.lookup(ekey) {
                *size = u64::from(entry.size.saturating_sub(store::ENTRY_HEADER as u32));
            }
        }
    }
    let mut total_bytes: u64 = wanted.values().fold(0u64, |sum, size| sum.saturating_add(*size));
    let file_count = wanted.len();
    writer.write(&encoding_pair.ekey, &encoding_raw)?;

    emit_progress(app, id, &resolved.name, "preparing", 0, total_bytes, file_count);

    // Loose file index: keys served directly at data/<ekey>.
    let mut loose: HashMap<EKey, u32> = HashMap::new();
    if let Some(hash) = resolved.cdn_config.file_index.as_deref() {
        let bytes = resolved.client.fetch_index(hash).await?;
        write_index_file(&root, hash, &bytes)?;
        for entry in parse_file_index(&bytes)? {
            loose.insert(entry.ekey, entry.size);
        }
    }

    let mut done_bytes: u64 = 0;
    let mut checkpoint_at: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    // Archives: read each index, fetch only the wanted ranges.
    for archive in &resolved.cdn_config.archives {
        if cancelled.load(Ordering::SeqCst) {
            let _ = writer.checkpoint();
            return Err("cancelled".into());
        }
        let index_bytes = resolved.client.fetch_index(archive).await?;
        write_index_file(&root, archive, &index_bytes)?;
        let entries = parse_archive_index(&index_bytes)?;
        let mut selected: Vec<RangeItem> = Vec::new();
        for entry in entries {
            if !wanted.contains_key(&entry.ekey) || writer.contains(&entry.ekey) {
                continue;
            }
            if let Some(size) = wanted.get_mut(&entry.ekey) {
                if *size == 0 {
                    *size = u64::from(entry.size);
                    total_bytes = total_bytes.saturating_add(u64::from(entry.size));
                }
            }
            selected.push(RangeItem {
                ekey: entry.ekey,
                offset: entry.offset,
                size: entry.size,
            });
        }
        selected.sort_unstable_by_key(|item| item.offset);
        let mut position = 0usize;
        while position < selected.len() {
            if cancelled.load(Ordering::SeqCst) {
                let _ = writer.checkpoint();
                return Err("cancelled".into());
            }
            let mut end = position + 1;
            let start_offset = u64::from(selected[position].offset);
            let mut run_end = start_offset + u64::from(selected[position].size);
            while end < selected.len() {
                let next_start = u64::from(selected[end].offset);
                let next_end = next_start + u64::from(selected[end].size);
                if next_start < run_end
                    || next_start - run_end > RANGE_GAP
                    || next_end - start_offset > MAX_RANGE_BYTES
                {
                    break;
                }
                run_end = next_end;
                end += 1;
            }
            let bytes = resolved
                .client
                .fetch_range(archive, start_offset, run_end - 1)
                .await?;
            let expected = (run_end - start_offset) as usize;
            if bytes.len() != expected {
                return Err(format!(
                    "CDN range for archive {archive} returned {} bytes, expected {expected}",
                    bytes.len()
                ));
            }
            for item in &selected[position..end] {
                let begin = (u64::from(item.offset) - start_offset) as usize;
                let finish = begin + item.size as usize;
                let slice = bytes
                    .get(begin..finish)
                    .ok_or("CDN range did not cover a selected archive entry")?;
                writer.write(&item.ekey, slice)?;
                done_bytes = done_bytes.saturating_add(u64::from(item.size));
            }
            if done_bytes.saturating_sub(checkpoint_at) >= CHECKPOINT_BYTES {
                writer.checkpoint()?;
                checkpoint_at = done_bytes;
            }
            if last_emit.elapsed() >= Duration::from_millis(250) {
                emit_progress(app, id, &resolved.name, "downloading", done_bytes, total_bytes.max(done_bytes), file_count);
                last_emit = Instant::now();
            }
            position = end;
        }
    }

    // Loose files (encoding/config-adjacent manifests, loose data assets).
    for (ekey, size) in &loose {
        if !wanted.contains_key(ekey) || writer.contains(ekey) {
            continue;
        }
        if let Some(wanted_size) = wanted.get_mut(ekey) {
            if *wanted_size == 0 {
                *wanted_size = u64::from(*size);
                total_bytes = total_bytes.saturating_add(u64::from(*size));
            }
        }
        if cancelled.load(Ordering::SeqCst) {
            let _ = writer.checkpoint();
            return Err("cancelled".into());
        }
        let bytes = resolved.client.fetch_data(&hex_encode(ekey)).await?;
        if bytes.len() != *size as usize {
            return Err(format!(
                "loose CDN file {} returned {} bytes, expected {size}",
                hex_encode(ekey),
                bytes.len()
            ));
        }
        writer.write(ekey, &bytes)?;
        done_bytes = done_bytes.saturating_add(u64::from(*size));
        if done_bytes.saturating_sub(checkpoint_at) >= CHECKPOINT_BYTES {
            writer.checkpoint()?;
            checkpoint_at = done_bytes;
        }
        if last_emit.elapsed() >= Duration::from_millis(250) {
            emit_progress(app, id, &resolved.name, "downloading", done_bytes, total_bytes.max(done_bytes), file_count);
            last_emit = Instant::now();
        }
    }

    if cancelled.load(Ordering::SeqCst) {
        let _ = writer.checkpoint();
        return Err("cancelled".into());
    }
    let missing: Vec<EKey> = wanted
        .keys()
        .copied()
        .filter(|ekey| !writer.contains(ekey))
        .collect();
    let summary = writer.finish()?;
    if !missing.is_empty() {
        return Err(format!(
            "{} selected CDN files were not found in the archive or loose indexes",
            missing.len()
        ));
    }

    // Extract the install manifest's files (executables, libraries, resources).
    let flavor_dir = if resolved.product.shared_subfolder.is_empty() {
        root.clone()
    } else {
        root.join(&resolved.product.shared_subfolder)
    };
    std::fs::create_dir_all(&flavor_dir).map_err(|e| format!("create flavor folder: {e}"))?;
    let mut extracted = 0usize;
    let mut extracted_bytes = 0u64;
    let extract_started = Instant::now();
    for entry in &selected_install {
        if cancelled.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let Some(relative) = entry.relative_path() else {
            return Err(format!("install manifest has an unsafe path: {}", entry.path));
        };
        let target = safe_install_join(&flavor_dir, &relative)?;
        if let Ok(existing) = std::fs::read(&target) {
            if md5_bytes(&existing) == entry.ckey {
                extracted += 1;
                extracted_bytes = extracted_bytes.saturating_add(existing.len() as u64);
                continue;
            }
        }
        let ekey = encoding
            .ekey_for(&entry.ckey)
            .ok_or_else(|| format!("encoding table lost content key for {}", entry.path))?;
        let location = writer
            .lookup(&ekey)
            .ok_or_else(|| format!("install file {} is missing from the local store", entry.path))?;
        let blte = store::read_entry_blte(writer.data_dir(), &location)?;
        let decoded = blte_decode(&blte, &keys)?;
        let actual = md5_bytes(&decoded);
        if actual != entry.ckey {
            return Err(format!(
                "install file {} decoded to {}, expected {}",
                entry.path,
                hex_encode(&actual),
                hex_encode(&entry.ckey)
            ));
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        }
        let temp = target.with_extension("efxlve-tmp");
        std::fs::write(&temp, &decoded).map_err(|e| format!("write {}: {e}", temp.display()))?;
        if target.exists() {
            std::fs::remove_file(&target).map_err(|e| format!("replace {}: {e}", target.display()))?;
        }
        std::fs::rename(&temp, &target).map_err(|e| format!("publish {}: {e}", target.display()))?;
        extracted += 1;
        extracted_bytes = extracted_bytes.saturating_add(decoded.len() as u64);
        if extract_started.elapsed() >= Duration::from_millis(250) {
            emit_progress(app, id, &resolved.name, "extracting", extracted as u64, selected_install.len() as u64, extracted);
        }
    }

    // .flavor.info and .build.info are written last: their presence is what
    // Agent reads as proof of a complete install.
    let flavor_info = format!("Product Flavor!STRING:0\n{}\n", resolved.def.product);
    std::fs::write(flavor_dir.join(".flavor.info"), flavor_info)
        .map_err(|e| format!("write .flavor.info: {e}"))?;
    write_build_info(&root, &resolved, &tag_column)?;

    let record = InstallRecord {
        id: id.to_string(),
        name: resolved.name.clone(),
        install_dir: root.to_string_lossy().to_string(),
        product: resolved.def.uid.to_string(),
        version: resolved.version.version.clone(),
        build_id: resolved.version.build_id.clone(),
        bytes: total_bytes.max(summary.bytes),
        files: summary.files.max(file_count),
        flavor: resolved.product.shared_subfolder.clone(),
        created_at: now_secs(),
    };
    let db_record = productdb::ProductInstall {
        product: resolved.def.uid.to_string(),
        install_path: root.to_string_lossy().replace('\\', "/"),
        region: REGION.to_string(),
        locale: LOCALE.to_string(),
        flavor_dir: resolved.product.shared_subfolder.clone(),
        version: resolved.version.version.clone(),
        build_key: resolved.version.build_config.clone(),
        tags: tag_column.clone(),
        key_ring: (!resolved.version.key_ring.is_empty()).then(|| resolved.version.key_ring.clone()),
        installed_at_ms: productdb::now_ms(),
        family: if resolved.def.uid.starts_with("wow") {
            "wow".to_string()
        } else {
            resolved.def.uid.to_string()
        },
    };
    productdb::upsert_install_db(&root, &db_record)?;
    if !battle_net_running() {
        if let Some(agent_dir) = agent_dir() {
            let _ = productdb::register_agent(&agent_dir, &db_record);
        }
    }
    upsert_record(record.clone());
    emit_progress(app, id, &resolved.name, "done", done_bytes.max(extracted_bytes), done_bytes.max(extracted_bytes).max(1), file_count);
    Ok(record)
}

fn write_build_info(root: &Path, resolved: &Resolved, tag_column: &str) -> Result<(), String> {
    const HEADER: &str = "Branch!STRING:0|Active!DEC:1|Build Key!HEX:16|CDN Key!HEX:16|Install Key!HEX:16|IM Size!DEC:4|CDN Path!STRING:0|CDN Hosts!STRING:0|CDN Servers!STRING:0|Tags!STRING:0|Armadillo!STRING:0|Last Activated!STRING:0|Version!STRING:0|KeyRing!HEX:16|Product!STRING:0";
    let columns = [
        "Branch",
        "Active",
        "Build Key",
        "CDN Key",
        "Install Key",
        "IM Size",
        "CDN Path",
        "CDN Hosts",
        "CDN Servers",
        "Tags",
        "Armadillo",
        "Last Activated",
        "Version",
        "KeyRing",
        "Product",
    ];
    let install_key = resolved
        .build
        .pair("install")
        .map(|pair| hex_encode(&pair.ckey))
        .unwrap_or_default();
    let im_size = resolved.build.install_size().unwrap_or(0).to_string();
    let now = chrono_like_utc();
    let row = vec![
        resolved.version.region.clone(),
        "1".to_string(),
        resolved.version.build_config.clone(),
        resolved.version.cdn_config.clone(),
        install_key,
        im_size,
        resolved.cdn.path.clone(),
        resolved.cdn.hosts.join(" "),
        resolved.cdn.servers.join(" "),
        tag_column.to_string(),
        String::new(),
        now,
        resolved.version.version.clone(),
        resolved.version.key_ring.clone(),
        resolved.def.product.to_string(),
    ];
    let path = root.join(".build.info");
    let mut rows: Vec<Vec<String>> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(&path) {
        let mut lines = text.lines().filter(|line| !line.trim().is_empty());
        let header_line = lines.next().unwrap_or(HEADER);
        let existing_columns: Vec<String> = header_line
            .split('|')
            .map(|cell| cell.split('!').next().unwrap_or(cell).trim().to_string())
            .collect();
        if existing_columns == columns {
            for line in lines {
                let cells: Vec<String> = line.split('|').map(str::to_string).collect();
                if cells.get(14).map(String::as_str) != Some(resolved.def.product) {
                    rows.push(cells);
                }
            }
        }
    }
    rows.push(row);
    let mut out = String::from(HEADER);
    out.push('\n');
    for row in rows {
        let mut cells = row;
        cells.resize(columns.len(), String::new());
        out.push_str(&cells.join("|"));
        out.push('\n');
    }
    std::fs::write(&path, out).map_err(|e| format!("write .build.info: {e}"))
}

fn chrono_like_utc() -> String {
    let secs = now_secs();
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era as i64 + era * 400;
    let day_of_year =
        day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

fn agent_dir() -> Option<PathBuf> {
    let path = PathBuf::from(r"C:\ProgramData\Battle.net\Agent");
    path.is_dir().then_some(path)
}

fn safe_install_join(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut target = root.to_path_buf();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err("Battle.net install manifest has an unsafe path".into());
        };
        target.push(part);
        if let Ok(meta) = std::fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                return Err("Battle.net install path is a symbolic link".into());
            }
        }
    }
    Ok(target)
}

/// The Battle.net client UI (not Blizzard's resident update Agent) is open.
fn battle_net_running() -> bool {
    use sysinfo::{ProcessesToUpdate, System};
    let mut system = System::new();
    system.refresh_processes(ProcessesToUpdate::All, true);
    system.processes().values().any(|process| {
        let name = process.name().to_string_lossy().to_ascii_lowercase();
        matches!(name.as_str(), "battle.net.exe" | "battle.net launcher.exe")
    })
}

/* ---------- Uninstall ---------- */

pub(crate) fn uninstall_game(id: &str) -> Result<(), String> {
    let records = installed_records();
    let record = records
        .iter()
        .find(|row| row.id.eq_ignore_ascii_case(id))
        .cloned()
        .ok_or_else(|| "@t:battlenet.notManaged".to_string())?;
    if active() {
        return Err("@t:battlenet.downloadBusy".into());
    }
    let folder = PathBuf::from(&record.install_dir);
    if folder.is_dir() {
        let canonical = folder.canonicalize().map_err(|e| e.to_string())?;
        let owned_by_record = std::fs::read_to_string(canonical.join(MARKER))
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .and_then(|value| value.get("id").and_then(|v| v.as_str()).map(str::to_string))
            .is_some_and(|marker_id| marker_id.eq_ignore_ascii_case(&record.id));
        if !owned_by_record || !super::safe_install_remove_target(&canonical, &home_dir()) {
            return Err("@t:battlenet.notManaged".into());
        }
        if records.iter().any(|row| {
            !row.id.eq_ignore_ascii_case(&record.id)
                && Path::new(&row.install_dir).canonicalize().ok().as_ref() == Some(&canonical)
        }) {
            return Err("Refusing to remove a Battle.net install folder shared with another title".into());
        }
        if battle_net_running() {
            return Err("@t:battlenet.clientRunning".into());
        }
        if crate::legendary::transfers::is_game_process_running(Some(&canonical), &[]) {
            return Err("@t:move.gameRunning".into());
        }
        std::fs::remove_dir_all(&canonical).map_err(|e| format!("remove failed: {e}"))?;
    }
    if !battle_net_running() {
        if let Some(agent_dir) = agent_dir() {
            let _ = productdb::unregister_agent(&agent_dir, &record.product);
        }
    }
    remove_record(&record.id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn product_aliases_cover_library_ids_and_titles() {
        assert_eq!(find_product("wow", "").map(|def| def.product), Some("wow"));
        assert_eq!(find_product("prometheus", "").map(|def| def.product), Some("pro"));
        assert_eq!(find_product("d3", "").map(|def| def.uid), Some("diablo3"));
        assert_eq!(find_product("", "Overwatch®").map(|def| def.product), Some("pro"));
        assert_eq!(find_product("", "Hearthstone").map(|def| def.product), Some("hsb"));
        assert!(find_product("unknown", "Unknown Game").is_none());
    }

    #[test]
    fn agent_tag_column_matches_the_build_info_shape() {
        assert_eq!(
            agent_tags("x86_64", "us", "enUS"),
            "Windows x86_64 US? enUS speech?:Windows x86_64 US? enUS text?"
        );
    }

    #[test]
    fn safe_folder_names_drop_reserved_characters() {
        assert_eq!(folder_name("Diablo IV", "x"), "Diablo IV");
        assert_eq!(folder_name("bad/name:*?", "Fallback"), "bad name");
        assert_eq!(folder_name("..", "Fallback"), "Fallback");
    }

    #[test]
    #[ignore = "hits Blizzard's live version service and CDN"]
    fn live_bnet_metadata_and_store_roundtrip() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            // bna is small enough to parse every real manifest and fetch one
            // archive fragment without downloading a game.
            let (version, cdn, client) = cdn::resolve_remote("bna", "us").await.unwrap();
            let build_text = client.fetch_config(&version.build_config).await.unwrap();
            let build = BuildConfig::parse(&build_text);
            let cdn_text = client.fetch_config(&version.cdn_config).await.unwrap();
            let cdn_config = CdnConfig::parse(&cdn_text);
            assert!(!cdn_config.archives.is_empty());
            println!(
                "bna version {} build {} archives {} path {}",
                version.version,
                version.build_id,
                cdn_config.archives.len(),
                cdn.path
            );
            let keys = fetch_keyring(&client, &version).await;
            let encoding_raw = client
                .fetch_data(&hex_encode(&build.pair("encoding").unwrap().ekey))
                .await
                .unwrap();
            let encoding_decoded = blte_decode(&encoding_raw, &keys).unwrap();
            let encoding = Encoding::parse(&encoding_decoded).unwrap();
            println!("encoding entries {}", encoding.len());

            let install_raw = loose_manifest(&client, &build, "install", &keys).await.unwrap();
            let install = InstallManifest::parse(&install_raw).unwrap();
            let tags = TagSet::parse(&agent_tags("x86_64", "us", "enUS"));
            let selected_install = install.select(&tags);
            println!("bna install selected {} entries", selected_install.len());
            assert!(!selected_install.is_empty());

            let download_raw = loose_manifest(&client, &build, "download", &keys).await.unwrap();
            let download = DownloadManifest::parse(&download_raw).unwrap();
            let selected_download = download.select(&tags);
            println!("bna download selected {} entries", selected_download.len());
            assert!(!selected_download.is_empty());

            let file_index = cdn_config.file_index.as_ref().unwrap();
            let file_index_bytes = client.fetch_index(file_index).await.unwrap();
            let loose = parse_file_index(&file_index_bytes).unwrap();
            println!("bna loose entries {}", loose.len());

            let archive = &cdn_config.archives[0];
            let index_bytes = client.fetch_index(archive).await.unwrap();
            let entries = parse_archive_index(&index_bytes).unwrap();
            println!("first archive {} entries {}", archive, entries.len());
            // Pick a small real fragment and round-trip it through our store.
            let pick = entries
                .iter()
                .filter(|entry| entry.size >= 64 && entry.size <= 64 * 1024)
                .min_by_key(|entry| entry.size)
                .expect("small fragment");
            let range = client
                .fetch_range(archive, u64::from(pick.offset), u64::from(pick.offset + pick.size - 1))
                .await
                .unwrap();
            assert_eq!(range.len(), pick.size as usize);
            let dir = std::env::temp_dir().join(format!("efxlve-bnet-live-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let data_dir = dir.join("Data").join("data");
            let mut writer = StoreWriter::create(&data_dir).unwrap();
            writer.write(&pick.ekey, &range).unwrap();
            let summary = writer.finish().unwrap();
            assert_eq!(summary.files, 1);
            let stored = writer.lookup(&pick.ekey).unwrap();
            assert_eq!(store::read_entry_blte(&data_dir, &stored).unwrap(), range);
            let _ = blte_decode(&range, &keys);
            let _ = std::fs::remove_dir_all(&dir);
        });
    }

    #[test]
    #[ignore = "hits Blizzard's live version service and CDN"]
    fn live_download_selection_is_non_empty_for_known_titles() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            for id in ["w3", "d3", "s2", "hero", "hsb", "fenris", "pro"] {
                let resolved = resolve(id, "").await.unwrap();
                let keys = fetch_keyring(&resolved.client, &resolved.version).await;
                let raw = loose_manifest(&resolved.client, &resolved.build, "download", &keys)
                    .await
                    .unwrap();
                let manifest = DownloadManifest::parse(&raw).unwrap();
                let selected = manifest.select(&tag_set(&resolved.product));
                let bytes: u64 = selected.iter().map(|entry| entry.size).sum();
                println!(
                    "{id:8} selected {:>8} files, {:>6.2} GiB, win_tags {:?}",
                    selected.len(),
                    bytes as f64 / (1024.0 * 1024.0 * 1024.0),
                    resolved.product.win_tags
                );
                assert!(!selected.is_empty(), "{id} selected no files");
            }
        });
    }

    #[test]
    #[ignore = "hits Blizzard's live version service and CDN"]
    fn live_wow_install_manifest_selection() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let resolved = resolve("wow", "World of Warcraft").await.unwrap();
            let keys = fetch_keyring(&resolved.client, &resolved.version).await;
            let raw = loose_manifest(&resolved.client, &resolved.build, "install", &keys)
                .await
                .unwrap();
            let manifest = InstallManifest::parse(&raw).unwrap();
            let tags = TagSet::parse(&agent_tags("x86_64", "us", "enUS"));
            let selected = manifest.select(&tags);
            println!("wow install selected {} entries", selected.len());
            assert!(selected.len() >= 30);
            assert!(selected
                .iter()
                .any(|entry| entry.path.to_ascii_lowercase().ends_with("wow.exe")));
        });
    }
}
