//! Experimental Xbox package download from Microsoft's CDN.
//!
//! `packagespc.xboxlive.com` hands out the full `.msixvc` package for an owned
//! title when asked with an XSTS token for `http://update.xboxlive.com`, and
//! the package itself is served unauthenticated from `assets*.xboxlive.com`.
//! This module resolves the package and downloads it with resume support.
//! Installing it still goes through the Microsoft Store: the MSIXVC container
//! is encrypted and its content keys come from the device licence service, so
//! the launcher never writes or registers package files here.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::{accounts, xbox_login};

const CATALOG_URL: &str = "https://displaycatalog.mp.microsoft.com/v7.0/products";
const PACKAGE_URL: &str = "https://packagespc.xboxlive.com/GetBasePackage";
const USER_AGENT: &str = "XboxWebApi/1.0";

pub(crate) fn enabled(app: &AppHandle) -> bool {
    crate::load_settings(app).xbox_direct_enabled.unwrap_or(false)
}

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

pub(crate) fn default_install_dir() -> String {
    home_dir().join("Games").join("Xbox").to_string_lossy().to_string()
}

fn saved_download_dir(app: &AppHandle) -> Option<String> {
    crate::load_settings(app)
        .xbox_download_dir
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
    if let Some(path) = path.map(|value| value.trim().to_string()).filter(|value| !value.is_empty()) {
        return PathBuf::from(path);
    }
    let base = saved_download_dir(app).unwrap_or_else(default_install_dir);
    PathBuf::from(base).join(folder_name(folder, "Xbox Game"))
}

/* ---------- Package API shapes ---------- */

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct PackageFile {
    pub file_name: String,
    pub size: u64,
    pub relative_url: String,
    pub cdn_roots: Vec<String>,
    pub background_roots: Vec<String>,
    pub file_hash: String,
}

impl PackageFile {
    /// Download URLs in the order worth trying: every TLS origin first, then
    /// the plain HTTP origins Microsoft's CDN also publishes as fallbacks.
    pub(crate) fn download_urls(&self) -> Vec<String> {
        let relative = self.relative_url.trim().trim_start_matches('/');
        if relative.is_empty() {
            return Vec::new();
        }
        let mut tls = Vec::new();
        let mut plain = Vec::new();
        for root in self.cdn_roots.iter().chain(self.background_roots.iter()) {
            let root = root.trim().trim_end_matches('/');
            let url = if root.starts_with("https://") {
                Some(format!("{root}/{relative}"))
            } else {
                root.strip_prefix("http://")
                    .map(|rest| format!("https://{rest}/{relative}"))
            };
            if let Some(url) = url {
                if !tls.contains(&url) {
                    tls.push(url);
                }
            }
        }
        for root in self.cdn_roots.iter().chain(self.background_roots.iter()) {
            let root = root.trim().trim_end_matches('/');
            if let Some(rest) = root.strip_prefix("http://") {
                let url = format!("http://{rest}/{relative}");
                if !tls.contains(&url) && !plain.contains(&url) {
                    plain.push(url);
                }
            }
        }
        tls.extend(plain);
        tls
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct PackageInfo {
    pub content_id: String,
    pub version_id: String,
    pub version: String,
    pub files: Vec<PackageFile>,
}

pub(crate) fn parse_package_response(value: &serde_json::Value) -> Result<PackageInfo, String> {
    if !value.get("PackageFound").and_then(|flag| flag.as_bool()).unwrap_or(false) {
        return Err("@t:accounts.xboxNotOwned".into());
    }
    let files = value
        .get("PackageFiles")
        .and_then(|files| files.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let file_name = row.get("FileName").and_then(|v| v.as_str())?.to_string();
                    let relative_url = row.get("RelativeUrl").and_then(|v| v.as_str())?.to_string();
                    let roots = |key: &str| -> Vec<String> {
                        row.get(key)
                            .and_then(|v| v.as_array())
                            .map(|values| {
                                values
                                    .iter()
                                    .filter_map(|v| v.as_str().map(str::to_string))
                                    .collect()
                            })
                            .unwrap_or_default()
                    };
                    Some(PackageFile {
                        file_name,
                        size: row.get("FileSize").and_then(|v| v.as_u64()).unwrap_or(0),
                        relative_url,
                        cdn_roots: roots("CdnRootPaths"),
                        background_roots: roots("BackgroundCdnRootPaths"),
                        file_hash: row
                            .get("FileHash")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(PackageInfo {
        content_id: value
            .get("ContentId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        version_id: value
            .get("VersionId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        version: value
            .get("Version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        files,
    })
}

/// Only the full `.msixvc` package is an installable download; `.xsp` deltas
/// and licence/blockmap side files are not.
pub(crate) fn select_package_file(files: &[PackageFile]) -> Option<&PackageFile> {
    files
        .iter()
        .filter(|file| {
            !file.relative_url.trim().is_empty()
                && file.file_name.to_ascii_lowercase().ends_with(".msixvc")
        })
        .max_by_key(|file| file.size)
}

fn library_name(id: &str) -> String {
    super::discover("xbox")
        .into_iter()
        .find(|game| game.id == id)
        .map(|game| game.name)
        .unwrap_or_default()
}

fn library_row(id: &str) -> Option<super::FoundGame> {
    super::discover("xbox").into_iter().find(|game| game.id == id)
}

fn xbox_http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("efxlve-launcher")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))
}

fn is_product_id(value: &str) -> bool {
    value.len() == 12 && value.chars().all(|ch| ch.is_ascii_alphanumeric())
}

struct CatalogProduct {
    product_id: String,
    title: String,
    pfn: String,
    content_id: String,
}

async fn lookup_product_id(client: &reqwest::Client, pfn: &str) -> Option<String> {
    let url = format!("{CATALOG_URL}/lookup");
    let response = client
        .get(url)
        .query(&[
            ("value", pfn),
            ("market", "US"),
            ("languages", "en-US"),
            ("alternateId", "PackageFamilyName"),
            ("fieldsTemplate", "Details"),
        ])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let value: serde_json::Value = response.json().await.ok()?;
    value
        .pointer("/Products/0/ProductId")
        .and_then(|v| v.as_str())
        .filter(|id| is_product_id(id))
        .map(str::to_string)
}

async fn fetch_catalog(client: &reqwest::Client, product_id: &str) -> Result<CatalogProduct, String> {
    let url = format!("{CATALOG_URL}/{product_id}");
    let response = client
        .get(url)
        .query(&[
            ("market", "US"),
            ("languages", "en-US"),
            ("fieldsTemplate", "details"),
        ])
        .send()
        .await
        .map_err(|e| format!("Display catalog request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Display catalog answered HTTP {}", response.status()));
    }
    let value: serde_json::Value = response.json().await.map_err(|e| e.to_string())?;
    parse_catalog_product(&value, product_id)
}

fn parse_catalog_product(
    value: &serde_json::Value,
    fallback_id: &str,
) -> Result<CatalogProduct, String> {
    let product = value.get("Product").ok_or("Display catalog has no product")?;
    let title = product
        .pointer("/LocalizedProperties/0/ProductTitle")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let product_id = product
        .get("ProductId")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_id)
        .to_string();
    let mut content_id = String::new();
    let mut pfn = String::new();
    let mut fallback_content = String::new();
    let mut fallback_pfn = String::new();
    let skus = product
        .get("DisplaySkuAvailabilities")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for availability in &skus {
        let Some(packages) = availability
            .pointer("/Sku/Properties/Packages")
            .and_then(|v| v.as_array())
        else {
            continue;
        };
        for package in packages {
            let Some(package_content) = package.get("ContentId").and_then(|v| v.as_str()) else {
                continue;
            };
            if package_content.is_empty() {
                continue;
            }
            let package_pfn = package
                .get("PackageFamilyName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let windows = package
                .get("PlatformDependencies")
                .and_then(|v| v.as_array())
                .is_some_and(|rows| {
                    rows.iter().any(|row| {
                        row.get("PlatformName")
                            .and_then(|v| v.as_str())
                            .is_some_and(|name| name.eq_ignore_ascii_case("Windows.Desktop"))
                    })
                });
            let msixvc = package
                .get("PackageFormat")
                .and_then(|v| v.as_str())
                .is_some_and(|format| format.eq_ignore_ascii_case("MSIXVC"));
            if windows && msixvc {
                content_id = package_content.to_string();
                pfn = package_pfn;
                break;
            }
            if windows && fallback_content.is_empty() {
                fallback_content = package_content.to_string();
                fallback_pfn = package_pfn;
            }
        }
        if !content_id.is_empty() {
            break;
        }
    }
    if content_id.is_empty() {
        content_id = fallback_content;
        pfn = fallback_pfn;
    }
    if title.is_empty() || content_id.is_empty() {
        return Err("Display catalog product has no Windows package".into());
    }
    Ok(CatalogProduct {
        product_id,
        title,
        pfn,
        content_id,
    })
}

async fn fetch_package(client: &reqwest::Client, content_id: &str) -> Result<PackageInfo, String> {
    let xsts = xbox_login::ensure_update_xsts().await?;
    let url = format!("{PACKAGE_URL}/{content_id}");
    let auth = format!("XBL3.0 x={};{}", xsts.uhs, xsts.token);
    let mut last = String::new();
    for contract in [None, Some("3")] {
        let mut request = client
            .get(&url)
            .header("Authorization", auth.as_str())
            .header("User-Agent", USER_AGENT)
            .header("Accept", "application/json");
        if let Some(version) = contract {
            request = request.header("x-xbl-contract-version", version);
        }
        match request.send().await {
            Ok(response) if response.status().is_success() => {
                let value: serde_json::Value =
                    response.json().await.map_err(|e| format!("Package response: {e}"))?;
                return parse_package_response(&value);
            }
            Ok(response) => last = format!("package service answered HTTP {}", response.status()),
            Err(error) => last = format!("package service request failed: {error}"),
        }
    }
    Err(if last.is_empty() {
        "package service did not answer".into()
    } else {
        last
    })
}

/* ---------- Plan and download records ---------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XboxDirectPlan {
    pub id: String,
    pub name: String,
    pub product_id: String,
    pub content_id: String,
    pub package_family_name: String,
    pub version: String,
    pub version_id: String,
    pub file_name: String,
    pub size: u64,
    pub download_dir: String,
    /// The package is encrypted; installing still needs the Store licence.
    pub license_required: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRecord {
    pub id: String,
    pub name: String,
    pub product_id: String,
    pub content_id: String,
    pub file_name: String,
    pub file_path: String,
    pub size: u64,
    pub version: String,
    pub downloaded_at: u64,
}

static RECORDS_LOCK: Mutex<()> = Mutex::new(());

fn records_path() -> PathBuf {
    accounts::data_dir().join("companion_xbox_downloads.json")
}

fn read_records() -> Vec<DownloadRecord> {
    let Ok(text) = std::fs::read_to_string(records_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub(crate) fn downloaded_records() -> Vec<DownloadRecord> {
    let _guard = RECORDS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read_records()
}

fn save_record(record: DownloadRecord) {
    let _guard = RECORDS_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut records = read_records();
    records.retain(|row| !row.id.eq_ignore_ascii_case(&record.id));
    records.push(record);
    let path = records_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&records) {
        let temp = path.with_extension("json.tmp");
        if std::fs::write(&temp, text).is_ok() {
            let _ = std::fs::rename(&temp, path);
        }
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

struct ResolvedPlan {
    plan: XboxDirectPlan,
    file: PackageFile,
}

async fn resolve_plan(app: &AppHandle, id: &str, path: Option<String>) -> Result<ResolvedPlan, String> {
    if !enabled(app) {
        return Err("@t:settings.xboxDirectDisabled".into());
    }
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let row = library_row(id);
    let name_hint = row.as_ref().map(|game| game.name.clone()).unwrap_or_else(|| library_name(id));
    let owned = xbox_login::cached_owned();
    let owned_hit = owned.iter().find(|game| {
        game.pfn.eq_ignore_ascii_case(id)
            || game.product_id.eq_ignore_ascii_case(id)
            || (!name_hint.is_empty() && game.name.eq_ignore_ascii_case(&name_hint))
    });
    let mut product_id = if is_product_id(id) {
        id.to_string()
    } else if let Some(store_id) = row
        .as_ref()
        .map(|game| game.store_id.clone())
        .filter(|store_id| is_product_id(store_id))
    {
        store_id
    } else {
        owned_hit
            .map(|game| game.product_id.clone())
            .filter(|value| is_product_id(value))
            .unwrap_or_default()
    };
    let mut pfn = if id.contains('_') && !is_product_id(id) {
        id.to_string()
    } else {
        row.as_ref()
            .map(|game| game.id.clone())
            .filter(|value| value.contains('_'))
            .or_else(|| owned_hit.map(|game| game.pfn.clone()).filter(|value| value.contains('_')))
            .unwrap_or_default()
    };
    if pfn.is_empty() {
        if let Some(store_row) = super::xbox_store::cached()
            .into_iter()
            .find(|game| !product_id.is_empty() && game.id.eq_ignore_ascii_case(&product_id))
        {
            pfn = store_row.pfn;
        }
    }
    let client = xbox_http()?;
    if product_id.is_empty() && !pfn.is_empty() {
        product_id = lookup_product_id(&client, &pfn).await.unwrap_or_default();
    }
    if product_id.is_empty() {
        return Err("@t:accounts.xboxNoProduct".into());
    }
    let catalog = fetch_catalog(&client, &product_id).await?;
    if pfn.is_empty() {
        pfn = catalog.pfn.clone();
    }
    let package = fetch_package(&client, &catalog.content_id).await?;
    let file = select_package_file(&package.files)
        .cloned()
        .ok_or_else(|| "Xbox package service returned no downloadable file".to_string())?;
    if file.size == 0 {
        return Err("Xbox package has no size".into());
    }
    if file.download_urls().is_empty() {
        return Err("Xbox package has no CDN URL".into());
    }
    let name = if catalog.title.is_empty() {
        if name_hint.is_empty() { id.to_string() } else { name_hint }
    } else {
        catalog.title
    };
    let dir = target_dir(app, path, &name);
    Ok(ResolvedPlan {
        plan: XboxDirectPlan {
            id: id.to_string(),
            name,
            product_id: catalog.product_id,
            content_id: catalog.content_id,
            package_family_name: if pfn.is_empty() { catalog.pfn } else { pfn },
            version: package.version,
            version_id: package.version_id,
            file_name: file.file_name.clone(),
            size: file.size,
            download_dir: dir.to_string_lossy().to_string(),
            license_required: true,
        },
        file,
    })
}

pub(crate) async fn plan(app: &AppHandle, id: &str, path: Option<String>) -> Result<XboxDirectPlan, String> {
    resolve_plan(app, id, path).await.map(|resolved| resolved.plan)
}

/* ---------- Download jobs ---------- */

static JOBS: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

fn job_key(id: &str) -> String {
    id.trim().to_ascii_lowercase()
}

fn job_flag(key: &str) -> Result<Arc<AtomicBool>, String> {
    let mut guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.contains_key(key) {
        return Err("@t:xbox.downloadBusy".into());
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
    let guard = JOBS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(flag) = guard.as_ref().and_then(|map| map.get(&job_key(id))) {
        flag.store(true, Ordering::SeqCst);
    }
}

fn emit_progress(app: &AppHandle, id: &str, name: &str, done: u64, total: u64) {
    let _ = app.emit(
        "xbox-direct-progress",
        serde_json::json!({
            "id": id,
            "name": name,
            "doneBytes": done,
            "totalBytes": total.max(1),
        }),
    );
}

pub(crate) fn start_download(app: AppHandle, id: String, path: Option<String>) -> Result<(), String> {
    if !enabled(&app) {
        return Err("@t:settings.xboxDirectDisabled".into());
    }
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let key = job_key(&id);
    let flag = job_flag(&key)?;
    let handle = app.clone();
    let job_id = id.clone();
    let finish_key = key.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_download(&handle, &job_id, path, &flag).await;
        finish_job(&finish_key);
        match result {
            Ok(record) => {
                let _ = handle.emit(
                    "xbox-direct-done",
                    serde_json::json!({
                        "id": record.id,
                        "name": record.name,
                        "filePath": record.file_path,
                        "bytes": record.size,
                    }),
                );
            }
            Err(error) => {
                let _ = handle.emit(
                    "xbox-direct-failed",
                    serde_json::json!({ "id": job_id, "error": error }),
                );
            }
        }
    });
    Ok(())
}

async fn download_from_urls(
    client: &reqwest::Client,
    urls: &[String],
    part: &Path,
    total: u64,
    app: &AppHandle,
    id: &str,
    name: &str,
    cancelled: &AtomicBool,
) -> Result<(), String> {
    let mut last = String::new();
    for url in urls {
        if cancelled.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let mut existing = std::fs::metadata(part).map(|meta| meta.len()).unwrap_or(0);
        if total > 0 && existing > total {
            // A leftover from another build cannot be resumed with a Range.
            let _ = std::fs::remove_file(part);
            existing = 0;
        }
        let mut request = client.get(url);
        if existing > 0 && existing < total {
            request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
        } else if existing == total && total > 0 {
            emit_progress(app, id, name, existing, total);
            return Ok(());
        }
        let response = match request.send().await {
            Ok(response) => response,
            Err(error) => {
                last = format!("{url}: {error}");
                continue;
            }
        };
        let status = response.status();
        if !status.is_success() {
            last = format!("{url}: HTTP {status}");
            continue;
        }
        let append = existing > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT;
        let mut file = match std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(part)
        {
            Ok(file) => file,
            Err(error) => return Err(format!("open {}: {error}", part.display())),
        };
        let mut done = if append { existing } else { 0 };
        let mut stream = response.bytes_stream();
        let mut last_emit = Instant::now() - Duration::from_millis(300);
        let mut failed = false;
        while let Some(chunk) = stream.next().await {
            if cancelled.load(Ordering::SeqCst) {
                let _ = file.flush();
                return Err("cancelled".into());
            }
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(error) => {
                    last = format!("{url}: {error}");
                    failed = true;
                    break;
                }
            };
            // Pace each network chunk through the shared bucket before reading
            // the next one, so the configured cap applies to Xbox packages too.
            crate::download_limit::throttle(chunk.len()).await;
            if let Err(error) = file.write_all(&chunk) {
                return Err(format!("write {}: {error}", part.display()));
            }
            done = done.saturating_add(chunk.len() as u64);
            if last_emit.elapsed() >= Duration::from_millis(250) {
                emit_progress(app, id, name, done, total.max(done));
                last_emit = Instant::now();
            }
        }
        let _ = file.flush();
        if failed {
            continue;
        }
        if total > 0 && done < total {
            last = format!("{url}: download stopped at {done} of {total} bytes");
            continue;
        }
        emit_progress(app, id, name, done, total.max(done));
        return Ok(());
    }
    Err(if last.is_empty() {
        "Xbox package download failed".into()
    } else {
        last
    })
}

fn verify_package_hash(path: &Path, expected_base64: &str) -> Result<(), String> {
    let expected_text = expected_base64.trim();
    if expected_text.is_empty() {
        return Ok(());
    }
    let expected = base64::engine::general_purpose::STANDARD
        .decode(expected_text)
        .map_err(|_| "Xbox package service returned a malformed SHA-256 hash".to_string())?;
    if expected.len() != 32 {
        return Err("Xbox package service returned a malformed SHA-256 hash".into());
    }
    let mut file = std::fs::File::open(path).map_err(|e| format!("open package: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        use std::io::Read;
        let read = file.read(&mut buffer).map_err(|e| format!("read package: {e}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    if hasher.finalize().as_slice() != expected.as_slice() {
        return Err("Xbox package failed its SHA-256 check".into());
    }
    Ok(())
}

async fn run_download(
    app: &AppHandle,
    id: &str,
    path: Option<String>,
    cancelled: &AtomicBool,
) -> Result<DownloadRecord, String> {
    let resolved = resolve_plan(app, id, path).await?;
    let plan = resolved.plan;
    let file_name = Path::new(&resolved.file.file_name)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or("Xbox package file name is unsafe")?
        .to_string();
    let dir = PathBuf::from(&plan.download_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("create download folder: {e}"))?;
    let target = dir.join(&file_name);
    let part = dir.join(format!("{file_name}.part"));
    let client = reqwest::Client::builder()
        .user_agent("efxlve-launcher")
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))?;
    let urls = resolved.file.download_urls();
    emit_progress(app, id, &plan.name, 0, plan.size);
    download_from_urls(
        &client,
        &urls,
        &part,
        resolved.file.size,
        app,
        id,
        &plan.name,
        cancelled,
    )
    .await?;
    if cancelled.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    if let Err(error) = verify_package_hash(&part, &resolved.file.file_hash) {
        // A mismatched partial can never pass a retry; remove it so the next
        // attempt downloads a clean copy instead of hitting the early return.
        let _ = std::fs::remove_file(&part);
        return Err(error);
    }
    if cancelled.load(Ordering::SeqCst) {
        let _ = std::fs::remove_file(&part);
        return Err("cancelled".into());
    }
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&part, &target).map_err(|e| format!("finish package download: {e}"))?;
    let record = DownloadRecord {
        id: plan.id.clone(),
        name: plan.name.clone(),
        product_id: plan.product_id.clone(),
        content_id: plan.content_id.clone(),
        file_name,
        file_path: target.to_string_lossy().to_string(),
        size: resolved.file.size,
        version: plan.version.clone(),
        downloaded_at: now_secs(),
    };
    save_record(record.clone());
    emit_progress(app, id, &plan.name, resolved.file.size, resolved.file.size);
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package_json() -> serde_json::Value {
        serde_json::json!({
            "PackageFound": true,
            "ContentId": "98bd2335-9b01-4e4c-bd05-ccc01614078b",
            "VersionId": "1.21.12021.0.abc",
            "Version": "1.21.12021.0",
            "PackageFiles": [
                {
                    "FileName": "update-1.21.12060.0.abc.xsp",
                    "FileSize": 6720,
                    "FileHash": "",
                    "CdnRootPaths": ["http://assets1.xboxlive.com/6/root/"],
                    "BackgroundCdnRootPaths": [],
                    "RelativeUrl": "content/ver/update.xsp"
                },
                {
                    "FileName": "Microsoft.Game_1.0_x64__8wekyb3d8bbwe.msixvc",
                    "FileSize": 1743065088u64,
                    "FileHash": "",
                    "CdnRootPaths": ["http://assets1.xboxlive.com/12/root/", "https://assets2.xboxlive.com/12/root/"],
                    "BackgroundCdnRootPaths": ["http://d1.xboxlive.com/12/root/"],
                    "RelativeUrl": "content/ver/game.msixvc"
                }
            ]
        })
    }

    #[test]
    fn package_response_picks_the_full_msixvc_file() {
        let info = parse_package_response(&package_json()).unwrap();
        assert_eq!(info.version, "1.21.12021.0");
        let file = select_package_file(&info.files).unwrap();
        assert!(file.file_name.ends_with(".msixvc"));
        assert_eq!(file.size, 1_743_065_088);
        let urls = file.download_urls();
        assert_eq!(
            urls[0],
            "https://assets1.xboxlive.com/12/root/content/ver/game.msixvc"
        );
        assert!(urls.contains(&"http://assets1.xboxlive.com/12/root/content/ver/game.msixvc".to_string()));
        assert!(urls.iter().any(|url| url.starts_with("https://assets2.xboxlive.com/")));
        assert!(urls.iter().any(|url| url.starts_with("https://d1.xboxlive.com/")));
        // Every TLS origin is tried before any plain HTTP fallback.
        let first_plain = urls.iter().position(|url| url.starts_with("http://")).unwrap();
        assert!(urls[..first_plain].iter().all(|url| url.starts_with("https://")));
        assert!(urls[first_plain..].iter().all(|url| url.starts_with("http://")));
    }

    #[test]
    fn missing_entitlement_is_reported() {
        let value = serde_json::json!({"PackageFound": false, "PackageFiles": []});
        assert!(parse_package_response(&value).is_err());
    }

    #[test]
    fn catalog_picks_only_the_windows_msixvc_package() {
        let value = serde_json::json!({"Product":{
            "ProductId":"9NBLGGH2JHXJ",
            "LocalizedProperties":[{"ProductTitle":"Minecraft for Windows"}],
            "DisplaySkuAvailabilities":[
                {"Sku":{"Properties":{"Packages":[
                    {"PackageFormat":"XVC","ContentId":"xbox-only","PlatformDependencies":[{"PlatformName":"Windows.Xbox"}]},
                    {"PackageFormat":"MSIXVC","ContentId":"7792d9ce-355a-493c-afbd-768f4a77c3b0","PackageFamilyName":"Microsoft.MinecraftUWP_8wekyb3d8bbwe","PlatformDependencies":[{"PlatformName":"Windows.Desktop"}]}
                ]}}}
            ]
        }});
        let product = parse_catalog_product(&value, "9NBLGGH2JHXJ").unwrap();
        assert_eq!(product.title, "Minecraft for Windows");
        assert_eq!(product.content_id, "7792d9ce-355a-493c-afbd-768f4a77c3b0");
        assert_eq!(product.pfn, "Microsoft.MinecraftUWP_8wekyb3d8bbwe");
    }

    #[test]
    fn product_ids_are_twelve_alphanumerics() {
        assert!(is_product_id("9NBLGGH2JHXJ"));
        assert!(!is_product_id("Microsoft.MinecraftUWP_8wekyb3d8bbwe"));
        assert!(!is_product_id(""));
    }

    #[test]
    fn only_the_full_msixvc_package_is_selected() {
        let mut info = parse_package_response(&package_json()).unwrap();
        info.files.retain(|file| !file.file_name.ends_with(".msixvc"));
        assert!(select_package_file(&info.files).is_none());
    }

    #[test]
    fn malformed_non_empty_package_hashes_are_rejected() {
        let dir = std::env::temp_dir().join(format!("efxlve-xbox-hash-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("package.msixvc");
        std::fs::write(&file, b"not-a-package").unwrap();
        assert!(verify_package_hash(&file, "").is_ok());
        assert!(verify_package_hash(&file, "not base64!").is_err());
        assert!(verify_package_hash(&file, "AAAA").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
