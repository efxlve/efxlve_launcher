//! Experimental direct download from Rockstar's CDN.
//!
//! The manifest and chunk-list endpoints are the same ones the launcher uses
//! (`GetBuildManifestFull` / `RetrieveFileChunkMulti`). Files are assembled by
//! chunk offset, each chunk's SHA-256 is checked before it is recorded in a
//! local ledger, and an interrupted download resumes from verified chunks.
//!
//! This path is opt-in and off by default: without a real Rockstar Store
//! purchase the launcher's own detection and DRM launch chain cannot be
//! verified. The normal install path always hands off to the Rockstar Games
//! Launcher.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::accounts;
use super::rockstar::{self, RockstarBranch, RockstarOwned};
use super::rockstar_login;

const ROS_BASE: &str = "https://rgl-prod.ros.rockstargames.com/launcher/11/launcherservices/";
const LEDGER: &str = ".efxlve-rockstar-chunks";
const WORKERS: usize = 4;
const BATCH_BYTES: u64 = 48 * 1024 * 1024;
const BATCH_COUNT: usize = 16;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct InstallRecord {
    pub id: String,
    pub name: String,
    pub install_dir: String,
    #[serde(default)]
    pub exe: String,
    #[serde(default)]
    pub build_id: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub files: usize,
    #[serde(default)]
    pub bytes: u64,
    #[serde(default)]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RockstarDirectPlan {
    pub id: String,
    pub name: String,
    pub build_id: String,
    pub version: String,
    pub files: usize,
    pub bytes: u64,
    pub preload: bool,
    pub install_dir: String,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn records_path() -> PathBuf {
    accounts::data_dir().join("companion_rockstar_installs.json")
}

pub(crate) fn installed_records() -> Vec<InstallRecord> {
    let Ok(text) = std::fs::read_to_string(records_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_records(records: &[InstallRecord]) {
    let path = records_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(records) {
        let _ = std::fs::write(path, text);
    }
}

fn upsert_record(record: InstallRecord) {
    let mut records = installed_records();
    records.retain(|row| row.id != record.id);
    records.push(record);
    save_records(&records);
}

fn remove_record(id: &str) {
    let mut records = installed_records();
    records.retain(|row| row.id != id);
    save_records(&records);
}

/// Whether the experimental direct download path is enabled in Settings.
pub(crate) fn enabled(app: &AppHandle) -> bool {
    crate::load_settings(app).rockstar_direct_enabled.unwrap_or(false)
}

pub(crate) fn default_install_dir() -> String {
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Games")
        .join("Rockstar")
        .to_string_lossy()
        .to_string()
}

fn saved_install_dir(app: &AppHandle) -> Option<String> {
    crate::load_settings(app)
        .rockstar_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

fn folder_name(name: &str, fallback: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { ' ' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim().to_string();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn target_dir(path: Option<String>, app: &AppHandle, name: &str, id: &str) -> PathBuf {
    if let Some(path) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        return PathBuf::from(path);
    }
    let base = saved_install_dir(app).unwrap_or_else(default_install_dir);
    PathBuf::from(base).join(folder_name(name, id))
}

/* ---------- Manifest and chunk URLs ---------- */

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Chunk {
    pub file_entry_id: String,
    pub chunk_id: String,
    pub sha256: String,
    pub offset: u64,
    pub size: u64,
}

impl Chunk {
    fn key(&self, version_id: &str) -> String {
        format!("{version_id}:{}", self.chunk_id)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct FileEntry {
    pub entry_id: String,
    pub version_id: String,
    pub path: String,
    pub size: u64,
    pub sha256: String,
    pub chunks: Vec<Chunk>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct BuildManifest {
    pub build_id: String,
    pub version: String,
    pub preload: bool,
    pub files: Vec<FileEntry>,
}

impl BuildManifest {
    fn total_bytes(&self) -> u64 {
        self.files.iter().map(|file| file.size).sum()
    }
}

pub(crate) fn safe_relative_path(raw: &str) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    let parts: Vec<&str> = normalized
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    if parts.is_empty() {
        return None;
    }
    for part in &parts {
        if *part == ".."
            || part.contains(':')
            || part.chars().any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*') || c == '\0')
        {
            return None;
        }
    }
    Some(parts.join("/"))
}

pub(crate) fn parse_manifest(xml: &str) -> Option<BuildManifest> {
    let result = *rockstar::xml_elements(xml, "Result").first()?;
    let mut files = Vec::new();
    for file in rockstar::xml_elements(result, "FileDetails") {
        let entry_id = rockstar::xml_attr(file, "FileEntryId")?;
        let version_id = rockstar::xml_attr(file, "FileEntryVersionId").unwrap_or_default();
        let path_raw = rockstar::xml_text_of(file, "RelativePath")?;
        let path = safe_relative_path(&path_raw)?;
        let size = rockstar::xml_attr(file, "FileSize")
            .and_then(|value| value.trim().parse::<u64>().ok())
            .unwrap_or(0);
        let sha256 = rockstar::xml_text_of(file, "SHA256Hash")
            .map(|value| value.trim().to_ascii_lowercase())
            .unwrap_or_default();
        let mut chunks = Vec::new();
        if let Some(chunk_list) = rockstar::xml_elements(file, "FileChunks").first().copied() {
            for chunk in rockstar::xml_elements(chunk_list, "Chunk") {
                let chunk_id = rockstar::xml_attr(chunk, "FileChunkId")?;
                let offset = rockstar::xml_attr(chunk, "StartByteOffset")
                    .and_then(|value| value.trim().parse::<u64>().ok())?;
                let chunk_size = rockstar::xml_attr(chunk, "Size")
                    .and_then(|value| value.trim().parse::<u64>().ok())?;
                let hash = rockstar::xml_attr(chunk, "SHA256Hash")
                    .unwrap_or_default()
                    .trim()
                    .to_ascii_lowercase();
                if let Some(end) = offset.checked_add(chunk_size) {
                    if end > size {
                        return None;
                    }
                } else {
                    return None;
                }
                chunks.push(Chunk {
                    file_entry_id: entry_id.clone(),
                    chunk_id,
                    sha256: hash,
                    offset,
                    size: chunk_size,
                });
            }
        }
        files.push(FileEntry {
            entry_id,
            version_id,
            path,
            size,
            sha256,
            chunks,
        });
    }
    Some(BuildManifest {
        build_id: rockstar::xml_attr(result, "BuildId").unwrap_or_default(),
        version: rockstar::xml_attr(result, "VersionNumber").unwrap_or_default(),
        preload: rockstar::xml_text_of(result, "IsPreload")
            .map(|value| value.eq_ignore_ascii_case("true"))
            .unwrap_or(false),
        files,
    })
}

pub(crate) fn parse_chunk_urls(xml: &str) -> HashMap<String, String> {
    let mut urls = HashMap::new();
    for chunk in rockstar::xml_elements(xml, "Chunk") {
        let Some(id) = rockstar::xml_attr(chunk, "FileChunkId") else {
            continue;
        };
        let Some(url) = rockstar::xml_text_of(chunk, "RedirectUrl") else {
            continue;
        };
        if url.starts_with("https://") || url.starts_with("http://") {
            urls.insert(id, url);
        }
    }
    urls
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(rockstar::USER_AGENT)
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())
}

async fn fetch_owned_context(id: &str) -> Result<(RockstarOwned, HashMap<String, String>, RockstarBranch), String> {
    let ticket = rockstar_login::ensure_ticket().await?;
    let account = rockstar_login::fetch_account(&ticket).await?;
    let owned = rockstar::owned_from_account(&account)
        .into_iter()
        .find(|game| game.id.eq_ignore_ascii_case(id))
        .ok_or_else(|| "@t:rockstar.notOwned".to_string())?;
    let (app, branch) = rockstar::deliverer_branch(&account, &owned.id)
        .ok_or_else(|| "@t:rockstar.otherStore".to_string())?;
    let mut tokens = HashMap::new();
    tokens.insert("ticket".to_string(), ticket);
    tokens.insert("branch".to_string(), branch.access_token.clone());
    let _ = app;
    Ok((owned, tokens, branch.clone()))
}

async fn fetch_manifest(ticket: &str, branch: &RockstarBranch) -> Result<BuildManifest, String> {
    let response = client()?
        .post(format!("{ROS_BASE}app.asmx/GetBuildManifestFull"))
        .form(&[
            ("ticket", ticket),
            ("branchAccessToken", branch.access_token.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("manifest request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("manifest request failed: HTTP {}", response.status()));
    }
    let text = response.text().await.map_err(|e| format!("manifest read failed: {e}"))?;
    parse_manifest(&text).ok_or_else(|| "manifest could not be parsed".to_string())
}

async fn resolve_install(
    app: &AppHandle,
    id: &str,
    path: Option<String>,
) -> Result<(RockstarOwned, BuildManifest, String, String, PathBuf), String> {
    let (owned, tokens, branch) = fetch_owned_context(id).await?;
    let ticket = tokens.get("ticket").cloned().unwrap_or_default();
    let branch_token = tokens.get("branch").cloned().unwrap_or_default();
    let manifest = fetch_manifest(&ticket, &branch).await?;
    if manifest.preload {
        return Err("@t:rockstar.preloadLocked".into());
    }
    let dir = target_dir(path, app, &owned.name, &owned.id);
    Ok((owned, manifest, ticket, branch_token, dir))
}

pub(crate) async fn plan(app: &AppHandle, id: &str, path: Option<String>) -> Result<RockstarDirectPlan, String> {
    if !enabled(app) {
        return Err("@t:settings.rockstarDirectDisabled".into());
    }
    let (owned, manifest, _ticket, _branch_token, dir) = resolve_install(app, id, path).await?;
    Ok(RockstarDirectPlan {
        id: owned.id,
        name: owned.name,
        build_id: manifest.build_id.clone(),
        version: manifest.version.clone(),
        files: manifest.files.len(),
        bytes: manifest.total_bytes(),
        preload: manifest.preload,
        install_dir: dir.to_string_lossy().to_string(),
    })
}

/* ---------- Download jobs ---------- */

static JOBS: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

fn job_flag(id: &str) -> Result<Arc<AtomicBool>, String> {
    let mut guard = JOBS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.contains_key(id) {
        return Err("@t:rockstar.downloadBusy".into());
    }
    let flag = Arc::new(AtomicBool::new(false));
    map.insert(id.to_string(), flag.clone());
    Ok(flag)
}

fn finish_job(id: &str) {
    if let Ok(mut guard) = JOBS.lock() {
        if let Some(map) = guard.as_mut() {
            map.remove(id);
        }
    }
}

pub(crate) fn cancel(id: &str) {
    if let Ok(guard) = JOBS.lock() {
        if let Some(flag) = guard.as_ref().and_then(|map| map.get(id)) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn ledger_path(dir: &Path) -> PathBuf {
    dir.join(LEDGER)
}

fn read_ledger(dir: &Path) -> HashSet<String> {
    std::fs::read_to_string(ledger_path(dir))
        .map(|text| text.lines().filter(|line| !line.trim().is_empty()).map(|line| line.trim().to_string()).collect())
        .unwrap_or_default()
}

fn append_ledger(dir: &Path, key: &str) {
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(ledger_path(dir))
    {
        let _ = writeln!(file, "{key}");
    }
}

fn verify_chunk(path: &Path, chunk: &Chunk) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    let Some(end) = chunk.offset.checked_add(chunk.size) else {
        return false;
    };
    if end > meta.len() {
        return false;
    }
    if file.seek(SeekFrom::Start(chunk.offset)).is_err() {
        return false;
    }
    let mut buf = vec![0u8; 256 * 1024];
    let mut remaining = chunk.size;
    let mut digest = Sha256::new();
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        match file.read(&mut buf[..want]) {
            Ok(0) => return false,
            Ok(read) => {
                digest.update(&buf[..read]);
                remaining -= read as u64;
            }
            Err(_) => return false,
        }
    }
    hex_digest(digest.finalize().as_slice()).eq_ignore_ascii_case(&chunk.sha256)
}

fn hex_digest(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn safe_join(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let Some(clean) = safe_relative_path(relative) else {
        return Err(format!("unsafe Rockstar install path: {relative}"));
    };
    let mut target = root.to_path_buf();
    for part in clean.split('/') {
        target.push(part);
        if let Ok(meta) = std::fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                return Err("Rockstar install path is a symbolic link".into());
            }
        }
    }
    Ok(target)
}

fn ensure_file_size(path: &Path, size: u64) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create folder failed: {e}"))?;
    }
    let file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("open file failed: {e}"))?;
    if file.metadata().map(|meta| meta.len()).unwrap_or(0) != size {
        file.set_len(size).map_err(|e| format!("size file failed: {e}"))?;
    }
    Ok(())
}

fn write_chunk(path: &Path, chunk: &Chunk, bytes: &[u8]) -> Result<(), String> {
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("open chunk target failed: {e}"))?;
    file.seek(SeekFrom::Start(chunk.offset))
        .map_err(|e| format!("seek failed: {e}"))?;
    file.write_all(bytes).map_err(|e| format!("write failed: {e}"))
}

#[derive(Clone)]
struct PendingChunk {
    target: PathBuf,
    version_id: String,
    chunk: Chunk,
}

async fn chunk_urls(
    client: &reqwest::Client,
    ticket: &str,
    branch_token: &str,
    chunks: &[&Chunk],
) -> Result<HashMap<String, String>, String> {
    let csv = chunks
        .iter()
        .map(|chunk| format!("{}:{}", chunk.file_entry_id, chunk.chunk_id))
        .collect::<Vec<_>>()
        .join(",");
    let response = client
        .post(format!("{ROS_BASE}app.asmx/RetrieveFileChunkMulti"))
        .form(&[
            ("ticket", ticket),
            ("branchAccessToken", branch_token),
            ("fileEntryAndChunkIdCsv", csv.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("chunk URL request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("chunk URL request failed: HTTP {}", response.status()));
    }
    let text = response.text().await.map_err(|e| format!("chunk URL read failed: {e}"))?;
    let urls = parse_chunk_urls(&text);
    if urls.is_empty() {
        return Err("chunk URL response had no URLs".into());
    }
    Ok(urls)
}

async fn download_chunk(
    client: &reqwest::Client,
    url: &str,
    target: &Path,
    chunk: &Chunk,
) -> Result<(), String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("chunk {} failed: {e}", chunk.chunk_id))?;
    if !response.status().is_success() {
        return Err(format!("chunk {} failed: HTTP {}", chunk.chunk_id, response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("chunk {} read failed: {e}", chunk.chunk_id))?;
    if bytes.len() as u64 != chunk.size {
        return Err(format!("chunk {} length mismatch", chunk.chunk_id));
    }
    let digest = hex_digest(Sha256::digest(&bytes).as_slice());
    if !digest.eq_ignore_ascii_case(&chunk.sha256) {
        return Err(format!("chunk {} failed its SHA-256 check", chunk.chunk_id));
    }
    let target = target.to_path_buf();
    let chunk = chunk.clone();
    let data = bytes.to_vec();
    tokio::task::spawn_blocking(move || write_chunk(&target, &chunk, &data))
        .await
        .map_err(|e| format!("chunk write task failed: {e}"))?
}

pub(crate) fn start_install(app: AppHandle, id: String, path: Option<String>) -> Result<(), String> {
    if !enabled(&app) {
        return Err("@t:settings.rockstarDirectDisabled".into());
    }
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let flag = job_flag(&id)?;
    let handle = app.clone();
    let job_id = id.clone();
    tauri::async_runtime::spawn(async move {
        let result = run_install(&handle, &job_id, path, &flag).await;
        finish_job(&job_id);
        match result {
            Ok(record) => {
                let _ = handle.emit(
                    "rockstar-direct-done",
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
                    "rockstar-direct-failed",
                    serde_json::json!({ "id": job_id, "error": error }),
                );
            }
        }
    });
    Ok(())
}

async fn run_install(
    app: &AppHandle,
    id: &str,
    path: Option<String>,
    cancelled: &AtomicBool,
) -> Result<InstallRecord, String> {
    let (owned, manifest, ticket, branch_token, dir) = resolve_install(app, id, path).await?;
    if owned.id.is_empty() || manifest.files.is_empty() {
        return Err("Rockstar manifest had no files".into());
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("create install folder failed: {e}"))?;
    let total = manifest.total_bytes().max(1);
    let file_count = manifest.files.len();
    let client = client()?;
    let mut ledger = read_ledger(&dir);
    let mut pending: Vec<PendingChunk> = Vec::new();
    let mut have = 0u64;

    for file in &manifest.files {
        if cancelled.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let target = safe_join(&dir, &file.path)?;
        ensure_file_size(&target, file.size)?;
        for chunk in &file.chunks {
            let key = chunk.key(&file.version_id);
            if ledger.contains(&key) && verify_chunk(&target, chunk) {
                have = have.saturating_add(chunk.size);
                continue;
            }
            ledger.remove(&key);
            pending.push(PendingChunk {
                target: target.clone(),
                version_id: file.version_id.clone(),
                chunk: chunk.clone(),
            });
        }
    }

    let _ = app.emit(
        "rockstar-direct-progress",
        serde_json::json!({
            "id": owned.id, "name": owned.name, "doneBytes": have, "totalBytes": total, "files": manifest.files.len(), "phase": "preparing"
        }),
    );

    // Group pending chunks into bounded batches so the URL call stays small.
    let mut batches: Vec<Vec<PendingChunk>> = Vec::new();
    let mut current: Vec<PendingChunk> = Vec::new();
    let mut current_bytes = 0u64;
    for pending_chunk in pending {
        let size = pending_chunk.chunk.size;
        if !current.is_empty() && (current_bytes + size > BATCH_BYTES || current.len() >= BATCH_COUNT) {
            batches.push(std::mem::take(&mut current));
            current_bytes = 0;
        }
        current_bytes = current_bytes.saturating_add(size);
        current.push(pending_chunk);
    }
    if !current.is_empty() {
        batches.push(current);
    }

    let done = Arc::new(AtomicU64::new(have));
    for batch in batches {
        if cancelled.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let refs: Vec<&Chunk> = batch.iter().map(|row| &row.chunk).collect();
        let urls = chunk_urls(&client, &ticket, &branch_token, &refs).await?;
        let results = stream::iter(batch.into_iter().map(|pending_chunk| {
            let client = client.clone();
            let app = app.clone();
            let urls = urls.clone();
            let ticket = ticket.clone();
            let branch_token = branch_token.clone();
            let owned = owned.clone();
            let cancelled = cancelled;
            let file_count = file_count;
            let done = done.clone();
            async move {
                if cancelled.load(Ordering::SeqCst) {
                    return Err("cancelled".to_string());
                }
                let key = pending_chunk.chunk.key(&pending_chunk.version_id);
                let chunk_id = pending_chunk.chunk.chunk_id.clone();
                let url = match urls.get(&chunk_id).cloned() {
                    Some(url) => url,
                    None => {
                        let single = chunk_urls(&client, &ticket, &branch_token, &[&pending_chunk.chunk]).await?;
                        single
                            .get(&chunk_id)
                            .cloned()
                            .ok_or_else(|| format!("chunk {chunk_id} had no URL"))?
                    }
                };
                let size = pending_chunk.chunk.size;
                download_chunk(&client, &url, &pending_chunk.target, &pending_chunk.chunk).await?;
                let done_bytes = done.fetch_add(size, Ordering::SeqCst) + size;
                let _ = app.emit(
                    "rockstar-direct-progress",
                    serde_json::json!({
                        "id": owned.id, "name": owned.name, "doneBytes": done_bytes, "totalBytes": total,
                        "files": file_count, "phase": "downloading"
                    }),
                );
                Ok::<(String, PathBuf), String>((key, pending_chunk.target))
            }
        }))
        .buffer_unordered(WORKERS)
        .collect::<Vec<_>>()
        .await;
        for result in results {
            match result {
                Ok((key, _target)) => {
                    ledger.insert(key.clone());
                    append_ledger(&dir, &key);
                }
                Err(error) => return Err(error),
            }
        }
    }

    if cancelled.load(Ordering::SeqCst) {
        return Err("cancelled".into());
    }
    let _ = std::fs::remove_file(ledger_path(&dir));
    let exe = owned
        .exe
        .replace('\\', "/")
        .split('/')
        .last()
        .map(|name| name.to_string())
        .unwrap_or_default();
    let file_count = manifest.files.len();
    let manifest_bytes = manifest.total_bytes();
    let record = InstallRecord {
        id: owned.id.clone(),
        name: owned.name.clone(),
        install_dir: dir.to_string_lossy().to_string(),
        exe,
        build_id: manifest.build_id,
        version: manifest.version,
        files: file_count,
        bytes: manifest_bytes,
        created_at: now_secs(),
    };
    upsert_record(record.clone());
    Ok(record)
}

pub(crate) fn uninstall_game(id: &str) -> Result<(), String> {
    let record = installed_records()
        .into_iter()
        .find(|row| row.id == id)
        .ok_or_else(|| "@t:rockstar.notManaged".to_string())?;
    let folder = PathBuf::from(&record.install_dir);
    if !folder.is_dir() {
        remove_record(id);
        return Ok(());
    }
    let canonical = folder.canonicalize().map_err(|e| e.to_string())?;
    let home = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default());
    // Only remove a normal game folder: never a drive root, a home directory
    // or a folder shared with another recorded title.
    if canonical.parent().is_none()
        || canonical == home
        || canonical == home.join("Documents")
        || canonical == home.join("Games")
        || installed_records()
            .iter()
            .any(|row| row.id != id && Path::new(&row.install_dir).canonicalize().ok().as_ref() == Some(&canonical))
    {
        return Err("Refusing to remove an unsafe Rockstar install folder".into());
    }
    std::fs::remove_dir_all(&canonical).map_err(|e| format!("remove failed: {e}"))?;
    remove_record(id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_and_chunk_urls_parse() {
        let manifest = r#"<Response><Result BuildId="1311" VersionNumber="1.0.1.2">
          <IsPreload>false</IsPreload>
          <FileDetails FileEntryId="100" FileEntryVersionId="2" FileSize="20">
            <RelativePath>RDR2.exe</RelativePath>
            <SHA256Hash>abcd</SHA256Hash>
            <FileChunks>
              <Chunk FileChunkId="1" SHA256Hash="aa" StartByteOffset="0" Size="10" />
              <Chunk FileChunkId="2" SHA256Hash="bb" StartByteOffset="10" Size="10" />
            </FileChunks>
          </FileDetails>
        </Result></Response>"#;
        let parsed = parse_manifest(manifest).expect("manifest");
        assert_eq!(parsed.build_id, "1311");
        assert_eq!(parsed.version, "1.0.1.2");
        assert!(!parsed.preload);
        assert_eq!(parsed.files.len(), 1);
        assert_eq!(parsed.files[0].path, "RDR2.exe");
        assert_eq!(parsed.files[0].chunks.len(), 2);
        assert_eq!(parsed.files[0].chunks[1].offset, 10);
        assert_eq!(parsed.files[0].chunks[1].key("2"), "2:2");
    }

    #[test]
    fn unsafe_manifest_paths_are_rejected() {
        assert!(safe_relative_path("../evil.exe").is_none());
        assert!(safe_relative_path("C:/Windows/evil.exe").is_none());
        assert!(safe_relative_path("folder/file.bin").is_some());
        let manifest = r#"<Result BuildId="1"><FileDetails FileEntryId="1" FileSize="1"><RelativePath>../x</RelativePath><FileChunks/></FileDetails></Result>"#;
        assert!(parse_manifest(manifest).is_none());
    }

    #[test]
    fn chunk_redirect_urls_parse_and_filter() {
        let xml = r#"<Response><Result><Chunk FileChunkId="46859"><RedirectUrl>https://cdn.example/chunk</RedirectUrl></Chunk><Chunk FileChunkId="46860"><RedirectUrl>file:///bad</RedirectUrl></Chunk></Result></Response>"#;
        let urls = parse_chunk_urls(xml);
        assert_eq!(urls.get("46859").map(String::as_str), Some("https://cdn.example/chunk"));
        assert!(!urls.contains_key("46860"));
    }

    #[test]
    fn chunk_hash_verification_reads_the_right_offset() {
        let dir = std::env::temp_dir().join(format!("efxlve-rockstar-chunk-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("test.bin");
        let _ = std::fs::write(&file, b"0123456789abcdefghij");
        let chunk = Chunk {
            file_entry_id: "1".into(),
            chunk_id: "2".into(),
            sha256: hex_digest(Sha256::digest(b"abcdefghij").as_slice()),
            offset: 10,
            size: 10,
        };
        assert!(verify_chunk(&file, &chunk));
        let bad = Chunk { sha256: "00".into(), ..chunk };
        assert!(!verify_chunk(&file, &bad));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
