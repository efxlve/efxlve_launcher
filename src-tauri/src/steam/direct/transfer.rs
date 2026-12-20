//! Steam direct install, update and repair transfer.
//!
//! One CM session resolves PICS metadata, depot keys and manifests; each depot
//! is pinned to the CDN pool with `steamroom-client`'s `DepotJob`, which
//! verifies existing files, reuses unchanged chunks and removes stale files
//! from the previous manifest. The ACF is written last, after every depot
//! succeeded, so an interrupted job never registers half an install.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use serde::Serialize;
use sha1::{Digest, Sha1};
use steamroom::cdn::{CdnServer, CdnServerPool};
use steamroom::client::{LoggedIn, SteamClient};
use steamroom::depot::manifest::{DepotManifest, ManifestFile};
use steamroom::depot::{AppId, ChunkId, DepotId, DepotKey};
use steamroom::enums::DepotFileFlags;
use steamroom_client::download::{
    BoxError, ChunkFetcher, DepotJob, DownloadStats, OldChunkLoc, RetryConfig,
};
use steamroom_client::event::DownloadEvent;

use super::super::runtime::{steam_client_running_now, steam_install_path};
use super::auth;
use super::content;
use super::library;
use super::plan::{self, SteamDirectPlan};
use super::{steam_error, CancelToken};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TransferSummary {
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub bytes: u64,
    pub files: u64,
    /// `install`, `update` or `repair`
    pub mode: String,
    pub build_id: String,
}

pub(crate) fn hex_key(value: &str) -> Option<DepotKey> {
    let trimmed = value.trim();
    if trimmed.len() != 64 {
        return None;
    }
    let mut key = [0u8; 32];
    for (index, chunk) in trimmed.as_bytes().chunks(2).enumerate() {
        let text = std::str::from_utf8(chunk).ok()?;
        key[index] = u8::from_str_radix(text, 16).ok()?;
    }
    Some(DepotKey(key))
}

pub(crate) fn key_hex(key: &DepotKey) -> String {
    key.0.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn ensure_closed() -> Result<PathBuf, String> {
    let steam = steam_install_path().ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    // Definitive read: a cached "not running" answer could let a transfer
    // start in the same tick the user opens Steam.
    if steam_client_running_now(&steam) {
        return Err("@t:steamDirect.closeSteam".to_string());
    }
    Ok(steam)
}

/// Removes steamroom's `.DepotDownloader` staging folder after a successful
/// job. On pause or error the guard is simply dropped without cleaning, so
/// partially downloaded staged files stay available for Resume to reuse.
pub(crate) struct StagingGuard {
    game_dir: PathBuf,
}

impl StagingGuard {
    pub(crate) fn new(game_dir: &Path) -> Self {
        Self {
            game_dir: game_dir.to_path_buf(),
        }
    }

    pub(crate) fn finish(self) {
        library::cleanup_staging(&self.game_dir);
    }
}

/// True when a manifest entry is a Steam `userconfig` / `versionedconfig`
/// file that the user or game may edit and Steam does not treat as corrupt.
pub(crate) fn is_user_config_file(file: &ManifestFile) -> bool {
    let flags = DepotFileFlags::from_bits_retain(file.flags);
    flags.contains(DepotFileFlags::USER_CONFIG)
        || flags.contains(DepotFileFlags::VERSIONED_USER_CONFIG)
}

/// An existing userconfig file is never overwritten. A versionedconfig file is
/// preserved while its manifest entry is unchanged, but is replaced when the
/// depot actually revises it (Steam's documented update behavior).
fn preserves_user_config_file(
    file: &ManifestFile,
    old: Option<&DepotManifest>,
    game_dir: &Path,
) -> bool {
    let flags = DepotFileFlags::from_bits_retain(file.flags);
    let user_config = flags.contains(DepotFileFlags::USER_CONFIG);
    let versioned = flags.contains(DepotFileFlags::VERSIONED_USER_CONFIG);
    if !user_config && !versioned {
        return false;
    }
    let exists = library::validate_manifest_file(
        game_dir,
        &file.normalized_path(),
        file.link_target.as_deref(),
    )
    .ok()
    .and_then(|path| std::fs::symlink_metadata(path).ok())
    .is_some();
    if !exists {
        return false;
    }
    if user_config {
        return true;
    }
    let Some(old) = old else {
        return true;
    };
    let key = path_compare_key(&file.normalized_path());
    match old
        .files
        .iter()
        .find(|old_file| path_compare_key(&old_file.normalized_path()) == key)
    {
        Some(old_file) => {
            old_file.size == file.size
                && old_file.sha_content == file.sha_content
                && old_file.link_target == file.link_target
        }
        None => false,
    }
}

pub(crate) fn job_manifest<'a>(
    manifest: &'a DepotManifest,
    old: Option<&DepotManifest>,
    game_dir: &Path,
    preserve_user_config: bool,
) -> std::borrow::Cow<'a, DepotManifest> {
    if !preserve_user_config || !manifest.files.iter().any(is_user_config_file) {
        return std::borrow::Cow::Borrowed(manifest);
    }
    let mut filtered = manifest.clone();
    filtered
        .files
        .retain(|file| !preserves_user_config_file(file, old, game_dir));
    std::borrow::Cow::Owned(filtered)
}

fn old_layouts(old: &DepotManifest) -> (Vec<String>, HashMap<String, Vec<OldChunkLoc>>) {
    let mut files = Vec::with_capacity(old.files.len());
    let mut layouts: HashMap<String, Vec<OldChunkLoc>> = HashMap::new();
    for file in &old.files {
        let path = file.normalized_path();
        files.push(path.clone());
        let mut offset = 0u64;
        let mut chunks = Vec::with_capacity(file.chunks.len());
        for chunk in &file.chunks {
            let chunk_offset = chunk.offset.unwrap_or(offset);
            let size = chunk.uncompressed_size;
            offset = chunk_offset.saturating_add(size as u64);
            chunks.push(OldChunkLoc {
                id: chunk.id.clone(),
                offset: chunk_offset,
                size,
            });
        }
        layouts.insert(path, chunks);
    }
    (files, layouts)
}

/// File list remembered from the last successful direct install. Steam does
/// not keep serving an old manifest forever, so this is the only way to remove
/// files that disappeared between two builds in that case.
fn recorded_old_files(
    record: Option<&library::SteamDirectRecord>,
    depot_id: &str,
) -> Option<Vec<String>> {
    record
        .and_then(|record| {
            record
                .depots
                .iter()
                .find(|depot| depot.depot_id == depot_id)
        })
        .map(|depot| depot.files.clone())
        .filter(|files| !files.is_empty())
}

fn path_compare_key(value: &str) -> String {
    if cfg!(any(target_os = "windows", target_os = "macos")) {
        value.to_lowercase()
    } else {
        value.to_string()
    }
}

/// Removes old manifest paths that are absent from every new planned manifest.
/// `new_files` is the union across all depots of the plan, so a file moved from
/// one depot to another is not treated as stale. Matching follows the host
/// filesystem's case rules and parent directories are canonicalized first so
/// an intermediate link cannot point deletion outside the game folder.
fn prune_stale_files(game_dir: &Path, old_files: &[String], new_files: &HashSet<String>) -> usize {
    let Ok(root_canon) = game_dir.canonicalize() else {
        return 0;
    };
    let new_keys: HashSet<String> = new_files
        .iter()
        .map(|name| path_compare_key(name))
        .collect();
    let mut removed = 0usize;
    let mut parents: Vec<PathBuf> = Vec::new();
    for name in old_files {
        if new_keys.contains(&path_compare_key(name)) {
            continue;
        }
        let Ok(path) = library::safe_install_path(game_dir, name) else {
            continue;
        };
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        let Some(parent) = path.parent() else {
            continue;
        };
        let Ok(parent_canon) = parent.canonicalize() else {
            continue;
        };
        if !parent_canon.starts_with(&root_canon) {
            continue;
        }
        let ok = if meta.is_dir() {
            std::fs::remove_dir(&path).is_ok()
        } else {
            std::fs::remove_file(&path).is_ok()
        };
        if ok {
            removed += 1;
            let mut parent = path.parent();
            while let Some(dir) = parent {
                if dir == game_dir || !dir.starts_with(game_dir) {
                    break;
                }
                parents.push(dir.to_path_buf());
                parent = dir.parent();
            }
        }
    }
    parents.sort_by_key(|dir| std::cmp::Reverse(dir.as_os_str().len()));
    parents.dedup();
    for dir in parents {
        let _ = std::fs::remove_dir(&dir);
    }
    removed
}

#[derive(Debug)]
struct ChunkCancelled;

impl std::fmt::Display for ChunkCancelled {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("chunk download cancelled")
    }
}

impl std::error::Error for ChunkCancelled {}

/// Tracks the uncompressed bytes of update-only chunks as the fetcher fetches
/// them. Used to report a content delta even when one changed file (a huge
/// archive) is far larger than the chunks an update actually replaces.
#[derive(Clone)]
struct ChunkProgressMeter {
    sizes: Arc<HashMap<[u8; 20], u64>>,
    done: Arc<AtomicU64>,
}

impl ChunkProgressMeter {
    fn new(sizes: HashMap<[u8; 20], u64>) -> Self {
        Self {
            sizes: Arc::new(sizes),
            done: Arc::new(AtomicU64::new(0)),
        }
    }

    fn add(&self, chunk_id: &ChunkId, fallback_bytes: u64) {
        let bytes = self
            .sizes
            .get(&chunk_id.0)
            .copied()
            .unwrap_or(fallback_bytes);
        self.done.fetch_add(bytes, Ordering::Relaxed);
    }

    fn done(&self) -> u64 {
        self.done.load(Ordering::Relaxed)
    }
}

/// Wraps a chunk fetcher so cancellation also reaches fetches owned by the
/// per-chunk tasks that `steamroom-client` detaches from the job future. Those
/// tasks otherwise keep downloading and writing the current file after pause,
/// cancel or Steam opening.
struct CancellableChunkFetcher<F> {
    inner: Arc<F>,
    cancel: Arc<CancelToken>,
    network_bytes: Option<Arc<AtomicU64>>,
    chunk_progress: Option<ChunkProgressMeter>,
}

impl<F> CancellableChunkFetcher<F> {
    #[cfg(test)]
    fn new(inner: Arc<F>, cancel: Arc<CancelToken>) -> Self {
        Self {
            inner,
            cancel,
            network_bytes: None,
            chunk_progress: None,
        }
    }

    fn with_meters(
        inner: Arc<F>,
        cancel: Arc<CancelToken>,
        network_bytes: Arc<AtomicU64>,
        chunk_progress: Option<ChunkProgressMeter>,
    ) -> Self {
        Self {
            inner,
            cancel,
            network_bytes: Some(network_bytes),
            chunk_progress,
        }
    }
}

fn chunk_retry_delay(error: &BoxError, default: Duration) -> Duration {
    if let Some(steamroom::error::Error::CdnStatus {
        status,
        retry_after,
    }) = error.downcast_ref::<steamroom::error::Error>()
    {
        if matches!(status.as_u16(), 429 | 503) {
            return retry_after
                .as_ref()
                .map(|secs| Duration::from_secs((*secs).min(60)))
                .unwrap_or_else(|| default.max(Duration::from_secs(5)));
        }
    }
    default
}

impl<F: ChunkFetcher> ChunkFetcher for CancellableChunkFetcher<F> {
    async fn fetch_chunk(&self, depot_id: DepotId, chunk_id: &ChunkId) -> Result<Bytes, BoxError> {
        // `DepotJob` runs with max_attempts = 1; retries live here so backoff
        // is cancellation-aware and a cancelled chunk never sleeps 7.5 s while
        // holding a file handle/permit.
        let attempts = 5u32;
        let mut delay = Duration::from_millis(500);
        for attempt in 1..=attempts {
            if self.cancel.is_cancelled() {
                return Err(Box::new(ChunkCancelled));
            }
            let fetch = self.inner.fetch_chunk(depot_id, chunk_id);
            tokio::pin!(fetch);
            let result = tokio::select! {
                biased;
                _ = self.cancel.wait() => return Err(Box::new(ChunkCancelled)),
                result = &mut fetch => result,
            };
            match result {
                Ok(data) => {
                    if let Some(meter) = &self.network_bytes {
                        meter.fetch_add(data.len() as u64, Ordering::Relaxed);
                    }
                    if let Some(progress) = &self.chunk_progress {
                        progress.add(chunk_id, data.len() as u64);
                    }
                    return Ok(data);
                }
                Err(error) if attempt < attempts => {
                    let wait = chunk_retry_delay(&error, delay);
                    tokio::select! {
                        biased;
                        _ = self.cancel.wait() => return Err(Box::new(ChunkCancelled)),
                        _ = tokio::time::sleep(wait) => {}
                    }
                    delay = (delay * 2).min(Duration::from_secs(30));
                }
                Err(error) => return Err(error),
            }
        }
        unreachable!("chunk retry loop always returns")
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

struct CdnTokenEntry {
    token: Option<String>,
    refresh_at: u64,
}

/// CDN fetcher that asks for an auth token for the host it actually picked and
/// refreshes it shortly before expiry. Sending the token issued for the first
/// server to every other host in the pool causes 401/403 responses on long
/// downloads and after server rotation.
struct HostTokenCdnFetcher {
    http: reqwest::Client,
    pool: CdnServerPool,
    client: tokio::sync::Mutex<SteamClient<LoggedIn>>,
    app_id: u32,
    depot_id: u32,
    tokens: tokio::sync::Mutex<HashMap<String, CdnTokenEntry>>,
}

impl HostTokenCdnFetcher {
    fn new(
        client: &SteamClient<LoggedIn>,
        app_id: u32,
        depot_id: u32,
        http: reqwest::Client,
        servers: &[CdnServer],
    ) -> Self {
        Self {
            http,
            pool: CdnServerPool::new(servers.to_vec()),
            client: tokio::sync::Mutex::new(client.clone()),
            app_id,
            depot_id,
            tokens: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    /// Streams one raw encrypted chunk instead of buffering the whole response
    /// like steamroom's `CdnClient::download_chunk`: each network chunk pays the
    /// shared download bucket before the next read, so the cap applies to the
    /// network itself. Status errors keep the same shape the pool retry logic
    /// inspects for 401/403 invalidation and 429/503 backoff.
    async fn download_chunk(
        &self,
        server: &CdnServer,
        depot_id: DepotId,
        chunk_id: &ChunkId,
        cdn_auth_token: Option<&str>,
    ) -> Result<Bytes, BoxError> {
        let path = format!("/depot/{}/chunk/{}", depot_id.0, chunk_id);
        let url = server.build_url(&path, cdn_auth_token);
        let mut response = self
            .http
            .get(&url)
            .send()
            .await
            .map_err(|error| -> BoxError { Box::new(error) })?;
        let status = response.status();
        if status != reqwest::StatusCode::OK {
            let retry_after = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok());
            return Err(Box::new(steamroom::error::Error::CdnStatus {
                status,
                retry_after,
            }));
        }
        let mut data = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| -> BoxError { Box::new(error) })?
        {
            crate::download_limit::throttle(chunk.len()).await;
            data.extend_from_slice(&chunk);
        }
        Ok(Bytes::from(data))
    }

    async fn token_for(&self, host: &str) -> Option<String> {
        let now = unix_now();
        {
            let tokens = self.tokens.lock().await;
            if let Some(entry) = tokens.get(host) {
                if now < entry.refresh_at {
                    return entry.token.clone();
                }
            }
        }
        let auth = {
            let client = self.client.lock().await;
            // Another chunk task may have refreshed the host token while this
            // task waited for the client lock; re-check before calling Steam.
            {
                let tokens = self.tokens.lock().await;
                let now = unix_now();
                if let Some(entry) = tokens.get(host) {
                    if now < entry.refresh_at {
                        return entry.token.clone();
                    }
                }
            }
            client
                .get_cdn_auth_token(AppId(self.app_id), DepotId(self.depot_id), host)
                .await
        };
        let (token, refresh_at) = match auth {
            Ok(auth) => {
                let expiry = auth
                    .expiration_time
                    .map(|value| value as u64)
                    .unwrap_or_else(|| unix_now().saturating_add(3600));
                let refresh = expiry.saturating_sub(60).max(unix_now().saturating_add(30));
                (auth.token, refresh)
            }
            // Keep a short negative cache so a transient CM hiccup is retried
            // soon instead of pinning the host without a token for minutes.
            Err(_) => (None, unix_now().saturating_add(15)),
        };
        self.tokens.lock().await.insert(
            host.to_string(),
            CdnTokenEntry {
                token: token.clone(),
                refresh_at,
            },
        );
        token
    }

    async fn invalidate(&self, host: &str) {
        self.tokens.lock().await.remove(host);
    }
}

impl ChunkFetcher for HostTokenCdnFetcher {
    async fn fetch_chunk(&self, depot_id: DepotId, chunk_id: &ChunkId) -> Result<Bytes, BoxError> {
        let (server, wait) = self.pool.pick();
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        let host = server.host.clone();
        let token = self.token_for(&host).await;
        match self
            .download_chunk(server, depot_id, chunk_id, token.as_deref())
            .await
        {
            Ok(data) => {
                self.pool.report_success(server);
                Ok(data)
            }
            Err(error) => {
                let status_error = error.downcast_ref::<steamroom::error::Error>().and_then(|inner| {
                    match inner {
                        steamroom::error::Error::CdnStatus {
                            status,
                            retry_after,
                        } => Some((*status, *retry_after)),
                        _ => None,
                    }
                });
                if let Some((status, retry_after)) = status_error {
                    if status.as_u16() == 401 || status.as_u16() == 403 {
                        self.invalidate(&host).await;
                    }
                    self.pool
                        .report_failure(server, retry_after.map(Duration::from_secs));
                    Err(Box::new(steamroom::error::Error::CdnStatus {
                        status,
                        retry_after,
                    }))
                } else {
                    self.pool.report_failure(server, None);
                    Err(error)
                }
            }
        }
    }
}

pub(crate) struct DepotRun {
    pub bytes: u64,
    pub files: u64,
    pub stats: DownloadStats,
}

async fn cancel_or<T>(
    cancel: &Arc<CancelToken>,
    future: impl std::future::Future<Output = T>,
) -> Result<T, String> {
    tokio::select! {
        biased;
        _ = cancel.wait() => Err("@t:dl.cancelled".to_string()),
        value = future => Ok(value),
    }
}

struct PreparedDepot {
    depot_id: u32,
    manifest_id: u64,
    manifest: DepotManifest,
    key: DepotKey,
    old_manifest: Option<DepotManifest>,
    changed: bool,
}

/// Free space an update needs: new/changed file bytes minus old copies that are
/// replaced in place (those are freed as each file is renamed), plus the
/// largest replaced file while its new copy is staged beside the old one. Old
/// files that will be pruned only after all downloads still occupy disk and
/// are already accounted for in the unchanged baseline.
fn update_required_space(
    changed_new_bytes: u64,
    replaced_old_bytes: u64,
    largest_replaced_new_file: u64,
) -> u64 {
    changed_new_bytes
        .saturating_sub(replaced_old_bytes)
        .saturating_add(largest_replaced_new_file)
}

/// Bytes already allocated under steamroom's `.DepotDownloader` staging
/// folder. A resumed install can reuse those files, so the preflight must not
/// ask for the same space twice.
pub(crate) fn staging_bytes(game_dir: &Path) -> u64 {
    fn walk(path: &Path) -> u64 {
        let Ok(entries) = std::fs::read_dir(path) else {
            return 0;
        };
        let mut total = 0u64;
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                total = total.saturating_add(walk(&entry.path()));
            } else if !kind.is_symlink() {
                if let Ok(meta) = entry.metadata() {
                    total = total.saturating_add(meta.len());
                }
            }
        }
        total
    }
    walk(&game_dir.join(".DepotDownloader"))
}

fn file_already_present(game_dir: &Path, file: &ManifestFile) -> bool {
    let flags = DepotFileFlags::from_bits_retain(file.flags);
    if flags.is_directory() {
        return true;
    }
    let Ok(path) = library::validate_manifest_file(
        game_dir,
        &file.normalized_path(),
        file.link_target.as_deref(),
    ) else {
        return false;
    };
    let Ok(meta) = std::fs::symlink_metadata(&path) else {
        return false;
    };
    if flags.is_symlink() || file.link_target.is_some() {
        return meta.file_type().is_symlink();
    }
    !meta.is_dir() && !meta.file_type().is_symlink() && meta.len() == file.size
}

fn required_install_space(manifests: &[&DepotManifest], game_dir: &Path) -> u64 {
    let mut missing = 0u64;
    for manifest in manifests {
        for file in &manifest.files {
            if !file_already_present(game_dir, file) {
                missing = missing.saturating_add(file.size);
            }
        }
    }
    missing.saturating_sub(staging_bytes(game_dir))
}

fn required_update_space(prepared: &[PreparedDepot], existing: &library::AcfInfo) -> u64 {
    let mut changed_new_bytes = 0u64;
    let mut replaced_old_bytes = 0u64;
    let mut largest_replaced_new_file = 0u64;
    for depot in prepared {
        let old_acf = existing
            .depots
            .iter()
            .find(|old| old.depot_id == depot.depot_id.to_string());
        if old_acf.and_then(|old| old.manifest_id.parse::<u64>().ok()) == Some(depot.manifest_id) {
            continue;
        }
        match &depot.old_manifest {
            Some(old) => {
                let mut old_map: HashMap<String, (u64, Option<[u8; 20]>, Option<String>)> =
                    HashMap::new();
                for old_file in &old.files {
                    old_map.insert(
                        path_compare_key(&old_file.normalized_path()),
                        (
                            old_file.size,
                            old_file.sha_content,
                            old_file.link_target.clone(),
                        ),
                    );
                }
                for new_file in &depot.manifest.files {
                    let flags = DepotFileFlags::from_bits_retain(new_file.flags);
                    if flags.is_directory() {
                        continue;
                    }
                    let key = path_compare_key(&new_file.normalized_path());
                    match old_map.get(&key) {
                        Some((size, sha, link))
                            if *size == new_file.size
                                && *sha == new_file.sha_content
                                && *link == new_file.link_target => {}
                        Some((old_size, _, _)) => {
                            changed_new_bytes = changed_new_bytes.saturating_add(new_file.size);
                            replaced_old_bytes = replaced_old_bytes.saturating_add(*old_size);
                            largest_replaced_new_file =
                                largest_replaced_new_file.max(new_file.size);
                        }
                        None => {
                            changed_new_bytes = changed_new_bytes.saturating_add(new_file.size);
                        }
                    }
                }
            }
            None if old_acf.is_none() => {
                // A depot added by this update has no old copy on disk.
                for new_file in &depot.manifest.files {
                    let flags = DepotFileFlags::from_bits_retain(new_file.flags);
                    if !flags.is_directory() {
                        changed_new_bytes = changed_new_bytes.saturating_add(new_file.size);
                    }
                }
            }
            None => {
                // The old manifest could not be fetched; fall back to the ACF
                // depot size and the full changed depot's file sizes.
                let old_size = old_acf.map(|old| old.size).unwrap_or(0);
                replaced_old_bytes = replaced_old_bytes.saturating_add(old_size);
                for new_file in &depot.manifest.files {
                    let flags = DepotFileFlags::from_bits_retain(new_file.flags);
                    if !flags.is_directory() {
                        changed_new_bytes = changed_new_bytes.saturating_add(new_file.size);
                        largest_replaced_new_file = largest_replaced_new_file.max(new_file.size);
                    }
                }
            }
        }
    }
    update_required_space(
        changed_new_bytes,
        replaced_old_bytes,
        largest_replaced_new_file,
    )
}

/// Files an update has to write and the bytes that work represents. When an
/// old manifest is available, files identical to it (same size, content hash
/// and link target) are left out so progress reports the changed delta instead
/// of the full install. Without an old manifest every file is planned so
/// verification skips still advance progress.
fn depot_work_files(
    manifest: &DepotManifest,
    old: Option<&DepotManifest>,
) -> (HashMap<String, u64>, u64) {
    let mut old_files: HashMap<String, (u64, Option<[u8; 20]>, Option<String>)> = HashMap::new();
    if let Some(old) = old {
        for file in &old.files {
            old_files.insert(
                path_compare_key(&file.normalized_path()),
                (file.size, file.sha_content, file.link_target.clone()),
            );
        }
    }
    let mut work = HashMap::new();
    let mut total = 0u64;
    for file in &manifest.files {
        let flags = DepotFileFlags::from_bits_retain(file.flags);
        if flags.is_directory() {
            continue;
        }
        if old.is_some() {
            let key = path_compare_key(&file.normalized_path());
            if let Some((size, sha, link)) = old_files.get(&key) {
                if *size == file.size && *sha == file.sha_content && *link == file.link_target {
                    continue;
                }
            }
        }
        work.insert(file.filename.clone(), file.size);
        total = total.saturating_add(file.size);
    }
    (work, total)
}

/// Compressed bytes an update is expected to fetch from the CDN: chunks in the
/// new manifest whose content id is absent from the old manifest. Chunks can
/// be copied from any old file by the content-addressed reuse, so only truly
/// new chunk content counts. Used by the dialog's update size estimate.
fn depot_update_download_bytes(manifest: &DepotManifest, old: &DepotManifest) -> u64 {
    let mut old_files: HashMap<String, (u64, Option<[u8; 20]>, Option<String>)> = HashMap::new();
    let mut old_chunks: HashSet<[u8; 20]> = HashSet::new();
    for file in &old.files {
        old_files.insert(
            path_compare_key(&file.normalized_path()),
            (file.size, file.sha_content, file.link_target.clone()),
        );
        for chunk in &file.chunks {
            if chunk.id.0 != [0u8; 20] {
                old_chunks.insert(chunk.id.0);
            }
        }
    }
    let mut total = 0u64;
    for file in &manifest.files {
        let flags = DepotFileFlags::from_bits_retain(file.flags);
        if flags.is_directory() || flags.contains(DepotFileFlags::USER_CONFIG) {
            continue;
        }
        let key = path_compare_key(&file.normalized_path());
        if let Some((size, sha, link)) = old_files.get(&key) {
            if *size == file.size && *sha == file.sha_content && *link == file.link_target {
                continue;
            }
        }
        for chunk in &file.chunks {
            if chunk.id.0 != [0u8; 20] && old_chunks.contains(&chunk.id.0) {
                continue;
            }
            let size = chunk.compressed_size.unwrap_or(chunk.uncompressed_size);
            total = total.saturating_add(u64::from(size));
        }
    }
    total
}

/// Content delta plan for a changed depot: every changed/new file with the
/// network (compressed) bytes of the chunks the old manifest does not already
/// contain. Reused chunks (including ones shifted inside a huge archive) cost
/// nothing, so an update to a large file is charged only for its new chunks,
/// and the progress total matches the dialog's compressed download estimate.
pub(crate) struct DepotUpdatePlan {
    /// Raw manifest filename -> new chunk bytes, used as the file work map.
    work: HashMap<String, u64>,
    /// New chunk id -> compressed size, for the fetcher's progress meter.
    chunk_sizes: HashMap<[u8; 20], u64>,
    total_bytes: u64,
}

fn depot_update_plan(manifest: &DepotManifest, old: &DepotManifest) -> DepotUpdatePlan {
    let mut old_files: HashMap<String, (u64, Option<[u8; 20]>, Option<String>)> = HashMap::new();
    let mut old_chunks: HashSet<[u8; 20]> = HashSet::new();
    for file in &old.files {
        old_files.insert(
            path_compare_key(&file.normalized_path()),
            (file.size, file.sha_content, file.link_target.clone()),
        );
        for chunk in &file.chunks {
            if chunk.id.0 != [0u8; 20] {
                old_chunks.insert(chunk.id.0);
            }
        }
    }
    let mut work = HashMap::new();
    let mut chunk_sizes = HashMap::new();
    let mut total_bytes = 0u64;
    for file in &manifest.files {
        let flags = DepotFileFlags::from_bits_retain(file.flags);
        if flags.is_directory() {
            continue;
        }
        let key = path_compare_key(&file.normalized_path());
        if let Some((size, sha, link)) = old_files.get(&key) {
            if *size == file.size && *sha == file.sha_content && *link == file.link_target {
                continue;
            }
        }
        let mut file_bytes = 0u64;
        for chunk in &file.chunks {
            if chunk.id.0 != [0u8; 20] && old_chunks.contains(&chunk.id.0) {
                continue;
            }
            let bytes = u64::from(chunk.compressed_size.unwrap_or(chunk.uncompressed_size));
            file_bytes = file_bytes.saturating_add(bytes);
            if chunk.id.0 != [0u8; 20] {
                chunk_sizes.entry(chunk.id.0).or_insert(bytes);
            }
        }
        work.insert(file.filename.clone(), file_bytes);
        total_bytes = total_bytes.saturating_add(file_bytes);
    }
    DepotUpdatePlan {
        work,
        chunk_sizes,
        total_bytes,
    }
}

/// What progress accounting a depot job uses: file bytes for installs/repairs
/// or new-chunk bytes for updates.
pub(crate) enum DepotProgressPlan {
    Files(HashMap<String, u64>),
    Chunks(DepotUpdatePlan),
}

impl DepotProgressPlan {
    fn total_bytes(&self) -> u64 {
        match self {
            Self::Files(work) => work.values().copied().sum(),
            Self::Chunks(plan) => plan.total_bytes,
        }
    }
}

fn whole_file_sha1(path: &Path) -> Option<[u8; 20]> {
    let mut handle = std::fs::File::open(path).ok()?;
    let mut hasher = Sha1::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        match handle.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => hasher.update(&buffer[..read]),
            Err(_) => return None,
        }
    }
    Some(hasher.finalize().into())
}

/// Builds the update plan without an old manifest by checking the installed
/// files on disk, exactly matching the same-file/chunk reuse the download job
/// can perform. Avoids charging a huge changed archive for chunks that already
/// exist at their new offsets.
fn depot_disk_update_plan_sync(
    manifest: &DepotManifest,
    game_dir: &Path,
    cancel: &CancelToken,
) -> Result<DepotUpdatePlan, String> {
    let mut work = HashMap::new();
    let mut chunk_sizes = HashMap::new();
    let mut total_bytes = 0u64;
    let mut buffer = vec![0u8; 1024 * 1024];

    for file in &manifest.files {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let flags = DepotFileFlags::from_bits_retain(file.flags);
        if flags.is_directory() || flags.is_symlink() || file.link_target.is_some() {
            continue;
        }
        if file.chunks.is_empty() && file.size == 0 {
            continue;
        }
        let mut offsets = Vec::with_capacity(file.chunks.len());
        let mut contiguous = true;
        let mut running = 0u64;
        for chunk in &file.chunks {
            let offset = chunk.offset.unwrap_or(running);
            if offset != running {
                contiguous = false;
            }
            offsets.push(offset);
            running = offset.saturating_add(u64::from(chunk.uncompressed_size));
        }
        let covers_file = contiguous && running == file.size;
        let mut reused = vec![false; file.chunks.len()];
        let mut unchanged = false;
        if let Ok(path) = library::validate_manifest_file(
            game_dir,
            &file.normalized_path(),
            file.link_target.as_deref(),
        ) {
            if let Ok(meta) = std::fs::symlink_metadata(&path) {
                if meta.is_file() && !meta.file_type().is_symlink() {
                    let existing_len = meta.len();
                    let mut whole_matches = false;
                    if covers_file {
                        if let Ok(mut handle) = std::fs::File::open(&path) {
                            let check_whole =
                                existing_len == file.size && file.sha_content.is_some();
                            let mut whole_hasher = check_whole.then(Sha1::new);
                            let mut complete = true;
                            for (index, chunk) in file.chunks.iter().enumerate() {
                                if cancel.is_cancelled() {
                                    return Err("@t:dl.cancelled".to_string());
                                }
                                let mut remaining = u64::from(chunk.uncompressed_size);
                                let mut chunk_hasher = Sha1::new();
                                while remaining > 0 {
                                    let want = remaining.min(buffer.len() as u64) as usize;
                                    if handle.read_exact(&mut buffer[..want]).is_err() {
                                        complete = false;
                                        break;
                                    }
                                    if let Some(hasher) = whole_hasher.as_mut() {
                                        hasher.update(&buffer[..want]);
                                    }
                                    chunk_hasher.update(&buffer[..want]);
                                    remaining -= want as u64;
                                }
                                if !complete {
                                    break;
                                }
                                let digest: [u8; 20] = chunk_hasher.finalize().into();
                                if chunk.id.0 != [0u8; 20] && digest == chunk.id.0 {
                                    reused[index] = true;
                                }
                            }
                            if complete {
                                if let (Some(hasher), Some(expected)) =
                                    (whole_hasher, file.sha_content)
                                {
                                    let digest: [u8; 20] = hasher.finalize().into();
                                    if digest == expected {
                                        whole_matches = true;
                                    }
                                }
                            }
                        }
                    } else {
                        if existing_len == file.size {
                            if let Some(expected) = file.sha_content {
                                if whole_file_sha1(&path) == Some(expected) {
                                    whole_matches = true;
                                }
                            }
                        }
                        if !whole_matches {
                            if let Ok(mut handle) = std::fs::File::open(&path) {
                                for (index, chunk) in file.chunks.iter().enumerate() {
                                    if cancel.is_cancelled() {
                                        return Err("@t:dl.cancelled".to_string());
                                    }
                                    if chunk.id.0 == [0u8; 20] {
                                        continue;
                                    }
                                    let size = u64::from(chunk.uncompressed_size);
                                    let end = offsets[index].saturating_add(size);
                                    if end > existing_len {
                                        continue;
                                    }
                                    if handle.seek(SeekFrom::Start(offsets[index])).is_err() {
                                        continue;
                                    }
                                    let mut hasher = Sha1::new();
                                    let mut remaining = size;
                                    let mut ok = true;
                                    while remaining > 0 {
                                        let want = remaining.min(buffer.len() as u64) as usize;
                                        if handle.read_exact(&mut buffer[..want]).is_err() {
                                            ok = false;
                                            break;
                                        }
                                        hasher.update(&buffer[..want]);
                                        remaining -= want as u64;
                                    }
                                    if ok {
                                        let digest: [u8; 20] = hasher.finalize().into();
                                        if digest == chunk.id.0 {
                                            reused[index] = true;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    unchanged = whole_matches;
                }
            }
        }
        if unchanged {
            continue;
        }
        let mut file_bytes = 0u64;
        for (index, chunk) in file.chunks.iter().enumerate() {
            if reused[index] {
                continue;
            }
            let bytes = u64::from(chunk.compressed_size.unwrap_or(chunk.uncompressed_size));
            file_bytes = file_bytes.saturating_add(bytes);
            if chunk.id.0 != [0u8; 20] {
                chunk_sizes.entry(chunk.id.0).or_insert(bytes);
            }
        }
        if file.chunks.is_empty() {
            file_bytes = file.size;
        }
        work.insert(file.filename.clone(), file_bytes);
        total_bytes = total_bytes.saturating_add(file_bytes);
    }
    Ok(DepotUpdatePlan {
        work,
        chunk_sizes,
        total_bytes,
    })
}

async fn depot_disk_update_plan(
    manifest: &DepotManifest,
    game_dir: &Path,
    cancel: &Arc<CancelToken>,
) -> Result<DepotUpdatePlan, String> {
    let manifest = manifest.clone();
    let game_dir = game_dir.to_path_buf();
    let cancel = cancel.clone();
    tokio::task::spawn_blocking(move || depot_disk_update_plan_sync(&manifest, &game_dir, &cancel))
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?
}

/// Turns steamroom's per-file progress events into monotonic byte progress
/// for the work the plan actually has to do. File-based installs charge each
/// planned file's bytes as its chunks complete; updates meter only new chunk
/// downloads, and `DepotProgress` (which counts the full manifest) is ignored
/// so a small update never jumps to the full install size.
struct DepotProgressTracker {
    completed_bytes: u64,
    current_file_bytes: u64,
    current_meter_start: u64,
    current_file: Option<String>,
    work: HashMap<String, u64>,
    chunk_meter: Option<ChunkProgressMeter>,
    local_files: u64,
    total_files: u64,
    file: String,
}

impl DepotProgressTracker {
    fn new(base_files: u64, work: HashMap<String, u64>, chunk_meter: Option<ChunkProgressMeter>) -> Self {
        let total_files = base_files.saturating_add(work.len() as u64);
        Self {
            completed_bytes: 0,
            current_file_bytes: 0,
            current_meter_start: 0,
            current_file: None,
            work,
            chunk_meter,
            local_files: 0,
            total_files,
            file: String::new(),
        }
    }

    fn apply(&mut self, event: &DownloadEvent) {
        match event {
            DownloadEvent::FileStarted { filename } => {
                self.file = filename.clone();
                self.current_file = Some(filename.clone());
                self.current_file_bytes = 0;
                self.current_meter_start = self
                    .chunk_meter
                    .as_ref()
                    .map(ChunkProgressMeter::done)
                    .unwrap_or(0);
            }
            DownloadEvent::FileCompleted { filename } => {
                if self.current_file.as_deref() == Some(filename.as_str()) {
                    if self.chunk_meter.is_some() {
                        if let Some(&planned) = self.work.get(filename) {
                            self.completed_bytes = self.completed_bytes.saturating_add(planned);
                            self.local_files = self.local_files.saturating_add(1);
                        }
                    } else {
                        let counted = self.current_file_bytes;
                        self.completed_bytes = self.completed_bytes.saturating_add(counted);
                        if let Some(&planned) = self.work.get(filename) {
                            self.completed_bytes = self
                                .completed_bytes
                                .saturating_add(planned.saturating_sub(counted));
                            self.local_files = self.local_files.saturating_add(1);
                        }
                    }
                    self.current_file = None;
                    self.current_file_bytes = 0;
                }
            }
            DownloadEvent::FileSkipped { filename } => {
                // A planned file that already matches the manifest on disk
                // (for example after a paused update) counts as finished work.
                // Skipped files outside the plan are unchanged content and are
                // not part of the update progress.
                if let Some(&planned) = self.work.get(filename) {
                    self.completed_bytes = self.completed_bytes.saturating_add(planned);
                    self.local_files = self.local_files.saturating_add(1);
                }
            }
            DownloadEvent::ChunkCompleted { bytes } => {
                if self.chunk_meter.is_none() {
                    self.current_file_bytes = self.current_file_bytes.saturating_add(*bytes);
                }
            }
            _ => {}
        }
    }

    fn done_bytes(&self) -> u64 {
        if let Some(meter) = &self.chunk_meter {
            let active = self
                .current_file
                .as_ref()
                .and_then(|file| {
                    let planned = *self.work.get(file)?;
                    let fetched = meter.done().saturating_sub(self.current_meter_start);
                    Some(fetched.min(planned))
                })
                .unwrap_or(0);
            self.completed_bytes.saturating_add(active)
        } else {
            self.completed_bytes.saturating_add(self.current_file_bytes)
        }
    }
}

/// Downloads, updates or verifies one depot into `game_dir`, emitting
/// `steam-direct-progress` while bytes move.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn download_one_depot(
    app: Option<&tauri::AppHandle>,
    app_id: &str,
    name: &str,
    depot_id: u32,
    manifest: &DepotManifest,
    key: &DepotKey,
    game_dir: &Path,
    old_manifest: Option<&DepotManifest>,
    progress_plan: DepotProgressPlan,
    servers: &[CdnServer],
    client: &SteamClient<LoggedIn>,
    cancel: &Arc<CancelToken>,
    base_bytes: u64,
    base_files: u64,
    global_total_bytes: u64,
    phase: &str,
) -> Result<DepotRun, String> {
    if cancel.is_cancelled() {
        return Err("@t:dl.cancelled".to_string());
    }
    // Validate every manifest path and symlink target before DepotJob can
    // create folders, links or files; steamroom itself does not reject `..`
    // or absolute/drive paths.
    for file in &manifest.files {
        library::validate_manifest_file(
            game_dir,
            &file.normalized_path(),
            file.link_target.as_deref(),
        )?;
    }
    if let Some(old) = old_manifest {
        // Old layouts are used for delta reuse from the same game folder, so a
        // stale cached manifest must not point outside it either.
        for file in &old.files {
            library::validate_manifest_file(
                game_dir,
                &file.normalized_path(),
                file.link_target.as_deref(),
            )?;
        }
    }
    let (work_files, depot_bytes, chunk_progress) = match progress_plan {
        DepotProgressPlan::Files(work) => {
            let total = work.values().copied().sum::<u64>();
            (work, total, None)
        }
        DepotProgressPlan::Chunks(plan) => {
            let meter = ChunkProgressMeter::new(plan.chunk_sizes);
            (plan.work, plan.total_bytes, Some(meter))
        }
    };
    let depot_files = work_files.len() as u64;
    let total_bytes = global_total_bytes.max(base_bytes.saturating_add(depot_bytes));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<DownloadEvent>();

    let mut single_attempt = RetryConfig::default();
    single_attempt.max_attempts = 1;
    single_attempt.initial_delay = Duration::ZERO;
    let mut builder = DepotJob::builder()
        .depot_id(DepotId(depot_id))
        .depot_key(key.clone())
        .install_dir(game_dir.to_path_buf())
        .verify(true)
        .max_downloads(8)
        .retry(single_attempt)
        .event_sender(tx);
    if let Some(old) = old_manifest {
        let (_files, layouts) = old_layouts(old);
        if !layouts.is_empty() {
            // Only the chunk layout feeds delta reuse; stale-file deletion is
            // done once for the whole plan in `install_app` so a path moved to
            // another depot or renamed by case is not removed.
            builder = builder.old_file_layouts(layouts);
        }
    }
    let job = builder
        .build()
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?;
    let app_number = app_id
        .parse::<u32>()
        .map_err(|_| "@t:steamDirect.badAppId".to_string())?;
    let http = reqwest::Client::builder()
        .build()
        .map_err(steam_error)?;
    let network_bytes = Arc::new(AtomicU64::new(0));
    let fetcher = Arc::new(CancellableChunkFetcher::with_meters(
        Arc::new(HostTokenCdnFetcher::new(
            client, app_number, depot_id, http, servers,
        )),
        cancel.clone(),
        network_bytes.clone(),
        chunk_progress.clone(),
    ));

    let app_for_task = app.cloned();
    let app_id_owned = app_id.to_string();
    let name_owned = name.to_string();
    let phase_owned = phase.to_string();
    let pump = tokio::spawn(async move {
        let mut progress = DepotProgressTracker::new(base_files, work_files, chunk_progress);
        let mut last_emit = Instant::now();
        let mut last_time = Instant::now();
        let mut last_network_bytes = 0u64;
        super::emit_progress(
            app_for_task.as_ref(),
            &app_id_owned,
            &name_owned,
            &phase_owned,
            base_bytes.min(total_bytes),
            total_bytes,
            0,
            base_files,
            progress.total_files,
            "",
        );
        while let Some(event) = rx.recv().await {
            progress.apply(&event);
            if last_emit.elapsed() >= Duration::from_millis(250) {
                let local_done = progress.done_bytes();
                let elapsed = last_time.elapsed().as_secs_f64().max(0.001);
                // Network speed must come from bytes actually fetched from the
                // CDN; local in-place reuse and skipped files would otherwise
                // produce multi-GB/s spikes in the progress event.
                let network_now = network_bytes.load(Ordering::Relaxed);
                let rate = if network_now >= last_network_bytes {
                    ((network_now - last_network_bytes) as f64 / elapsed) as u64
                } else {
                    0
                };
                last_network_bytes = network_now;
                last_time = Instant::now();
                let done = base_bytes.saturating_add(local_done).min(total_bytes);
                super::emit_progress(
                    app_for_task.as_ref(),
                    &app_id_owned,
                    &name_owned,
                    &phase_owned,
                    done,
                    total_bytes,
                    rate,
                    base_files.saturating_add(progress.local_files),
                    progress.total_files,
                    &progress.file,
                );
                last_emit = Instant::now();
            }
        }
    });

    let result = {
        let download = job.download(manifest, fetcher);
        tokio::pin!(download);
        // Opening the Steam client during a direct transfer would let two
        // writers touch the same library; abort before it can race the ACF.
        let steam_guard = async {
            let mut ticker = tokio::time::interval(Duration::from_secs(2));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                ticker.tick().await;
                // Process/registry probes block; keep them off the async worker.
                let running = tokio::task::spawn_blocking(|| {
                    steam_install_path()
                        .map(|steam| steam_client_running_now(&steam))
                        .unwrap_or(false)
                })
                .await
                .unwrap_or(false);
                if running {
                    break;
                }
            }
        };
        tokio::select! {
            biased;
            _ = cancel.wait() => Err("@t:dl.cancelled".to_string()),
            _ = steam_guard => {
                cancel.cancel();
                Err("@t:steamDirect.closeSteam".to_string())
            }
            res = &mut download => res.map_err(|report| {
                if cancel.is_cancelled() {
                    "@t:dl.cancelled".to_string()
                } else {
                    format!("@t:steamDirect.failed\u{1f}{report:?}")
                }
            }),
        }
    };
    // Dropping `job` closes the event sender so the pump task exits normally.
    drop(job);
    let stats = match result {
        Ok(stats) => {
            let _ = pump.await;
            stats
        }
        Err(error) => {
            // Detached chunk tasks wake on the cancel token, but retries may
            // still sleep; never hold the job lock waiting for the event sender.
            pump.abort();
            let _ = pump.await;
            return Err(error);
        }
    };
    Ok(DepotRun {
        bytes: depot_bytes,
        files: depot_files,
        stats,
    })
}

/// The installed ACF's language wins for updates; the requested language is
/// only used for a fresh install. Replanning an existing game with the UI
/// language could otherwise switch its audio/content depots.
fn resolve_language(installed: Option<&library::AcfInfo>, requested: Option<&str>) -> String {
    installed
        .map(|info| info.language.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            requested
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_ascii_lowercase())
        })
        .unwrap_or_else(|| "english".to_string())
}

/// True when a fresh install target exists but is not a real directory (a file
/// or a symlink/junction). Existing files inside a previous game folder are
/// leftovers that Steam's own installer merges over, so they stay installable.
fn target_folder_blocks_install(game_dir: &Path) -> bool {
    match std::fs::symlink_metadata(game_dir) {
        Ok(meta) => !meta.is_dir(),
        Err(_) => false,
    }
}

/// Marks kept depots whose files overlap with a dropped realm depot as changed.
/// The dropped realm depot ran after the kept depots when it was installed, so
/// shared files (localization JSON files, for example) hold the other realm's
/// copy; re-verifying the kept depot restores its own files, not just pruning
/// the dropped depot's unique files.
fn mark_realm_overlap(prepared: &mut [PreparedDepot], dropped_keys: &HashSet<String>) {
    if dropped_keys.is_empty() {
        return;
    }
    for depot in prepared {
        if depot.changed {
            continue;
        }
        if depot
            .manifest
            .files
            .iter()
            .any(|file| dropped_keys.contains(&path_compare_key(&file.normalized_path())))
        {
            depot.changed = true;
        }
    }
}

/// Depots recorded in an installed ACF that belong to another Steam realm
/// (for example Steam China). They are not part of the global plan and are
/// dropped with their files on the next direct update or repair.
fn stale_realm_depots(details: &plan::AppDetails, installed: &library::AcfInfo) -> Vec<String> {
    details
        .depots
        .iter()
        .filter(|depot| !depot.is_global_realm())
        .map(|depot| depot.id.to_string())
        .filter(|id| installed.depots.iter().any(|old| &old.depot_id == id))
        .collect()
}

/// Resolves PICS + an existing ACF into a complete plan for one app.
pub(crate) async fn plan_for(
    client: &steamroom::client::SteamClient<LoggedIn>,
    steam: &Path,
    app_id: u32,
    library_path: Option<&str>,
    language: Option<&str>,
) -> Result<(SteamDirectPlan, Option<library::AcfInfo>, PathBuf, PathBuf), String> {
    let details = content::fetch_app_details(client, app_id).await?;
    let app_id_text = app_id.to_string();
    let installed = library::find_installed(steam, &app_id_text);
    let chosen_library = match &installed {
        Some(info) => info.library_root.clone(),
        None => library::resolve_library(steam, library_path)?,
    };
    let chosen_language = resolve_language(installed.as_ref(), language);
    let branch = installed
        .as_ref()
        .map(|info| info.branch().to_string())
        .unwrap_or_else(|| "public".to_string());
    let mut plan = plan::select_plan(&details, &branch, &chosen_language)?;
    if let Some(info) = &installed {
        // Keep an existing install in its ACF folder even if the publisher
        // changed `installdir` in PICS; otherwise Steam would see two copies.
        let common = library::common_dir(&chosen_library);
        if library::safe_install_path(&common, &info.install_dir).is_ok() {
            plan.install_dir = info.install_dir.clone();
        }
    }
    let game_dir =
        library::safe_install_path(&library::common_dir(&chosen_library), &plan.install_dir)?;
    if installed.is_none() {
        if let Some(other_app) = library::shared_install_dir(steam, &app_id_text, &game_dir) {
            return Err(format!("@t:steamDirect.sharedInstallDir\u{1f}{other_app}"));
        }
        if target_folder_blocks_install(&game_dir) {
            return Err("@t:steamDirect.moveTargetExists".to_string());
        }
    }
    plan.library_path = chosen_library.to_string_lossy().to_string();
    plan.target_path = game_dir.to_string_lossy().to_string();
    if let Some(info) = &installed {
        plan.installed = true;
        plan.installed_library = info.library_root.to_string_lossy().to_string();
        plan.installed_dir = info.install_dir.clone();
        // Realm-restricted depots an older launcher build wrote into the ACF
        // (for example Wallpaper Engine's Steam China depot with `sc.flag`)
        // are dropped and pruned by the next direct update or repair, so the
        // install is reported as needing that update once.
        plan.stale_depots = stale_realm_depots(&details, info);
        plan.update_available =
            !library::acf_is_current(&plan, info) || !plan.stale_depots.is_empty();
    }
    Ok((plan, installed, chosen_library, game_dir))
}

/// True when a depot file is a Steam first-time-setup install script.
pub(crate) fn is_install_script_file(file: &steamroom::depot::manifest::ManifestFile) -> bool {
    let path = file.normalized_path().to_ascii_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    name.starts_with("installscript") && name.ends_with(".vdf")
}

/// Adds warnings that only the decoded depot manifests reveal (install
/// scripts) and returns the compressed delta download size for an installed
/// update when every selected depot could be compared against its ACF
/// manifest. Best effort; a manifest failure is left for the install call to
/// report. Runs sequentially because the Steam client shares one ordered
/// socket: two in-flight CM requests would consume each other's replies.
pub(crate) async fn inspect_plan_content(
    client: &steamroom::client::SteamClient<LoggedIn>,
    steam: &Path,
    existing: Option<&library::AcfInfo>,
    plan: &mut SteamDirectPlan,
) -> Option<u64> {
    let Ok(app_id) = plan.app_id.parse::<u32>() else {
        return None;
    };
    let Ok((servers, manifest_pool)) = content::cdn_pool(client).await else {
        return None;
    };
    let Ok(manifest_cdn) = steamroom::cdn::CdnClient::new() else {
        return None;
    };
    let branch = plan.branch.clone();
    let depots = plan.depots.clone();
    let want_delta = plan.installed && plan.update_available && existing.is_some();
    let mut delta_total = 0u64;
    let mut delta_complete = want_delta;
    let mut has_script = plan
        .warnings
        .iter()
        .any(|warning| warning == "@t:steamDirect.warnInstallScript");
    for depot in depots {
        let (Ok(depot_id), Ok(manifest_id)) = (
            depot.depot_id.parse::<u32>(),
            depot.manifest_id.parse::<u64>(),
        ) else {
            delta_complete = false;
            continue;
        };
        let Ok((manifest, key, _)) = content::get_manifest(
            client,
            &manifest_cdn,
            &manifest_pool,
            &servers,
            app_id,
            depot_id,
            manifest_id,
            &branch,
            None,
        )
        .await
        else {
            delta_complete = false;
            if !want_delta {
                break;
            }
            continue;
        };
        if !has_script && manifest.files.iter().any(is_install_script_file) {
            has_script = true;
            if !want_delta {
                break;
            }
        }
        if !want_delta {
            continue;
        }
        let old_entry = existing
            .and_then(|info| info.depots.iter().find(|entry| entry.depot_id == depot.depot_id));
        let Some(old_entry) = old_entry else {
            // A depot added by this update has no installed copy to reuse.
            delta_total = delta_total.saturating_add(depot_update_download_bytes(
                &manifest,
                &DepotManifest::new(Vec::new()),
            ));
            continue;
        };
        if old_entry.manifest_id == depot.manifest_id {
            continue;
        }
        let Ok(old_id) = old_entry.manifest_id.parse::<u64>() else {
            delta_complete = false;
            continue;
        };
        if old_id == 0 {
            delta_complete = false;
            continue;
        }
        let mut old_manifest = content::cached_manifest(depot_id, old_id, &key)
            .or_else(|| content::steam_cached_manifest(steam, depot_id, old_id, &key));
        if old_manifest.is_none() {
            // The dialog probe can still compare against the served old
            // manifest when neither local cache has it.
            if let Ok((manifest, _, _)) = content::get_manifest(
                client,
                &manifest_cdn,
                &manifest_pool,
                &servers,
                app_id,
                depot_id,
                old_id,
                &branch,
                Some(key.clone()),
            )
            .await
            {
                old_manifest = Some(manifest);
            }
        }
        match old_manifest {
            Some(old) => {
                delta_total =
                    delta_total.saturating_add(depot_update_download_bytes(&manifest, &old));
            }
            None => {
                // No old manifest anywhere; fall back to the depot's published
                // full download size instead of guessing a delta.
                delta_total = delta_total.saturating_add(depot.download_bytes);
            }
        }
    }
    if has_script && !plan
        .warnings
        .iter()
        .any(|warning| warning == "@t:steamDirect.warnInstallScript")
    {
        plan.warnings
            .push("@t:steamDirect.warnInstallScript".to_string());
    }
    if want_delta && delta_complete {
        Some(delta_total)
    } else {
        None
    }
}

/// Installs or updates one app from Steam's CDN and registers the ACF. The
/// caller holds the active job slot and cancel token.
pub(crate) async fn install_app(
    app: Option<&tauri::AppHandle>,
    app_id: u32,
    library_path: Option<String>,
    language: Option<String>,
    cancel: Arc<CancelToken>,
) -> Result<TransferSummary, String> {
    let steam = tokio::task::spawn_blocking(ensure_closed)
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))??;
    let client = {
        // Wait for a read-only CM command that may have started before this
        // job was registered; once the job exists, new read commands are
        // rejected by `ensure_idle`.
        let _read = cancel_or(&cancel, super::READ_CM_LOCK.lock()).await?;
        cancel_or(&cancel, auth::connect_any(app)).await??
    };
    let owner = auth::owner_any(app);
    let app_id_text = app_id.to_string();
    let (plan, existing, library_root, game_dir) = cancel_or(
        &cancel,
        plan_for(
            &client,
            &steam,
            app_id,
            library_path.as_deref(),
            language.as_deref(),
        ),
    )
    .await??;
    let name = plan.name.clone();
    let current = existing
        .as_ref()
        .map(|info| library::acf_is_current(&plan, info))
        .unwrap_or(false);
    let mode = if existing.is_some() {
        // A stale realm depot with an otherwise current ACF is still an update:
        // it removes the depot and its files without re-verifying every depot.
        if current && plan.stale_depots.is_empty() {
            "repair"
        } else {
            "update"
        }
    } else {
        "install"
    };
    if cancel.is_cancelled() {
        return Err("@t:dl.cancelled".to_string());
    }

    let (servers, manifest_pool) = cancel_or(&cancel, content::cdn_pool(&client)).await??;
    let manifest_cdn = steamroom::cdn::CdnClient::new().map_err(steam_error)?;
    let cleanup = StagingGuard::new(&game_dir);

    let record = library::find_record(&app_id_text);
    let mut depot_keys: BTreeMap<String, String> = BTreeMap::new();
    let mut depot_files: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut all_new_files: HashSet<String> = HashSet::new();
    let mut all_old_files: Vec<String> = Vec::new();
    let mut removed_depots: HashSet<String> = HashSet::new();
    let mut prepared: Vec<PreparedDepot> = Vec::new();
    let mut done_bytes = 0u64;
    let mut done_files = 0u64;

    for depot in &plan.depots {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let depot_id: u32 = depot
            .depot_id
            .parse()
            .map_err(|_| "@t:steamDirect.failed\u{1f}invalid depot id".to_string())?;
        let manifest_id: u64 = depot
            .manifest_id
            .parse()
            .map_err(|_| "@t:steamDirect.failed\u{1f}invalid manifest id".to_string())?;
        let known_key = record
            .as_ref()
            .and_then(|record| record.depot_keys.get(&depot.depot_id))
            .and_then(|value| hex_key(value));
        let (manifest, key, _raw) = cancel_or(
            &cancel,
            content::get_manifest(
                &client,
                &manifest_cdn,
                &manifest_pool,
                &servers,
                app_id,
                depot_id,
                manifest_id,
                &plan.branch,
                known_key,
            ),
        )
        .await??;
        depot_keys.insert(depot.depot_id.clone(), key_hex(&key));
        let depot_paths: Vec<String> = manifest
            .files
            .iter()
            .map(|file| file.normalized_path())
            .collect();
        all_new_files.extend(depot_paths.iter().cloned());
        depot_files.insert(depot.depot_id.clone(), depot_paths);

        let old_entry = existing.as_ref().and_then(|info| {
            info.depots
                .iter()
                .find(|entry| entry.depot_id == depot.depot_id)
        });
        let mut old_manifest_changed = match old_entry {
            Some(old) => old.manifest_id.parse::<u64>().ok() != Some(manifest_id),
            None => existing.is_some(),
        };
        let old_manifest = if let Some(old) = old_entry {
            if let Ok(old_id) = old.manifest_id.parse::<u64>() {
                if old_id != 0 && old_id != manifest_id {
                    old_manifest_changed = true;
                    if let Some(cached) = content::cached_manifest(depot_id, old_id, &key) {
                        Some(cached)
                    } else if let Some(cached) =
                        content::steam_cached_manifest(&steam, depot_id, old_id, &key)
                    {
                        Some(cached)
                    } else {
                        match cancel_or(
                            &cancel,
                            content::get_manifest(
                                &client,
                                &manifest_cdn,
                                &manifest_pool,
                                &servers,
                                app_id,
                                depot_id,
                                old_id,
                                &plan.branch,
                                Some(key.clone()),
                            ),
                        )
                        .await
                        {
                            Ok(Ok((manifest, _, _))) => Some(manifest),
                            Ok(Err(_)) => None,
                            Err(_) => return Err("@t:dl.cancelled".to_string()),
                        }
                    }
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        if old_manifest_changed && old_entry.is_some() {
            if let Some(old) = &old_manifest {
                all_old_files.extend(old.files.iter().map(|file| file.normalized_path()));
            } else if let Some(files) = recorded_old_files(record.as_ref(), &depot.depot_id) {
                all_old_files.extend(files);
            }
        }
        prepared.push(PreparedDepot {
            depot_id,
            manifest_id,
            manifest,
            key,
            old_manifest,
            changed: old_manifest_changed,
        });
    }

    // A depot the launcher managed before but the new plan no longer selects
    // (for example a publisher dropped a platform/language variant) must drop
    // out of the ACF and have its files pruned. Extra Steam-owned depots that
    // are not in the direct record (DLC, shared extras) stay untouched. A depot
    // from another Steam realm (for example Steam China) is always stale, even
    // when an older launcher build wrote it without a record file list.
    let mut dropped_realm_files: HashSet<String> = HashSet::new();
    if let Some(info) = &existing {
        for old in &info.depots {
            if plan
                .depots
                .iter()
                .any(|depot| depot.depot_id == old.depot_id)
            {
                continue;
            }
            let realm_drop = plan.stale_depots.iter().any(|id| id == &old.depot_id);
            let managed = realm_drop
                || record.as_ref().is_some_and(|entry| {
                    entry
                        .depots
                        .iter()
                        .any(|depot| depot.depot_id == old.depot_id)
                });
            if !managed {
                continue;
            }
            let mut dropped_files = recorded_old_files(record.as_ref(), &old.depot_id);
            if dropped_files.is_none() && realm_drop {
                // No recorded file list (a Steam-owned install or an older
                // record): read the old manifest so the dropped depot's files
                // (for example Wallpaper Engine's `sc.flag`) are pruned too.
                if let (Ok(old_depot_id), Ok(old_manifest_id)) = (
                    old.depot_id.parse::<u32>(),
                    old.manifest_id.parse::<u64>(),
                ) {
                    let known_key = record
                        .as_ref()
                        .and_then(|entry| entry.depot_keys.get(&old.depot_id))
                        .and_then(|value| hex_key(value));
                    let key = match known_key {
                        Some(key) => Some(key),
                        None => cancel_or(
                            &cancel,
                            content::fetch_depot_key(&client, app_id, old_depot_id),
                        )
                        .await?
                        .ok(),
                    };
                    if let Some(key) = key {
                        let cached = content::cached_manifest(old_depot_id, old_manifest_id, &key)
                            .or_else(|| {
                                content::steam_cached_manifest(
                                    &steam,
                                    old_depot_id,
                                    old_manifest_id,
                                    &key,
                                )
                            });
                        let old_manifest = match cached {
                            Some(manifest) => Some(manifest),
                            None => cancel_or(
                                &cancel,
                                content::get_manifest(
                                    &client,
                                    &manifest_cdn,
                                    &manifest_pool,
                                    &servers,
                                    app_id,
                                    old_depot_id,
                                    old_manifest_id,
                                    &plan.branch,
                                    Some(key),
                                ),
                            )
                            .await?
                            .ok()
                            .map(|(manifest, _, _)| manifest),
                        };
                        dropped_files = old_manifest.map(|manifest| {
                            manifest
                                .files
                                .iter()
                                .map(|file| file.normalized_path())
                                .collect()
                        });
                    }
                }
            }
            if realm_drop && dropped_files.is_none() {
                // A transient CDN/key failure must not remove the depot from
                // the ACF before its files can be pruned: doing so would hide
                // the stale files (for example Steam China's `sc.flag`) from
                // every later update. Keep the depot so the next update/repair
                // retries the manifest lookup.
                continue;
            }
            removed_depots.insert(old.depot_id.clone());
            if let Some(files) = dropped_files {
                if realm_drop {
                    dropped_realm_files
                        .extend(files.iter().map(|name| path_compare_key(name)));
                }
                all_old_files.extend(files);
            }
        }
    }
    mark_realm_overlap(&mut prepared, &dropped_realm_files);

    // Preflight uses the decoded manifests: a fresh install only asks for the
    // files still missing (paused installs reuse completed files/staging), and
    // an update compares each new file with the old manifest instead of
    // charging for an unchanged giant depot file.
    let active_depots: Vec<&PreparedDepot> = prepared
        .iter()
        .filter(|depot| !(mode == "update" && !depot.changed))
        .collect();
    let required = match &existing {
        Some(info) if game_dir.exists() && mode != "repair" => {
            required_update_space(&prepared, info)
        }
        Some(_) if mode == "repair" => {
            // Repair reserves only the damaged files after its verification pass.
            0
        }
        _ => {
            let manifests: Vec<&DepotManifest> =
                prepared.iter().map(|depot| &depot.manifest).collect();
            required_install_space(&manifests, &game_dir)
        }
    };
    if required > 0 {
        if let Some(free) = library::available_space_checked(&library_root) {
            if required > free {
                return Err("@t:dl.diskFull".to_string());
            }
        }
    }

    std::fs::create_dir_all(&game_dir).map_err(|error| {
        format!(
            "@t:steamDirect.failed\u{1f}creating {}: {error}",
            game_dir.display()
        )
    })?;
    // An update with no recoverable old manifest is planned against the files
    // on disk so its progress and ETA still describe only the needed chunks.
    let mut plans = Vec::with_capacity(active_depots.len());
    let mut job_manifests = Vec::with_capacity(active_depots.len());
    for depot in &active_depots {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let job = job_manifest(
            &depot.manifest,
            depot.old_manifest.as_ref(),
            &game_dir,
            mode != "install",
        );
        let plan = if let Some(old) = depot.old_manifest.as_ref() {
            DepotProgressPlan::Chunks(depot_update_plan(job.as_ref(), old))
        } else if mode == "update" {
            DepotProgressPlan::Chunks(
                depot_disk_update_plan(job.as_ref(), &game_dir, &cancel).await?,
            )
        } else {
            DepotProgressPlan::Files(depot_work_files(job.as_ref(), None).0)
        };
        job_manifests.push(job);
        plans.push(plan);
    }
    // Zero when a cleanup-only update has no depot to transfer; the progress
    // consumers treat a zero total as unknown rather than dividing by it.
    let global_total = plans
        .iter()
        .map(DepotProgressPlan::total_bytes)
        .sum::<u64>();
    super::emit_progress(
        app,
        &app_id_text,
        &name,
        "downloading",
        0,
        global_total,
        0,
        0,
        0,
        "",
    );

    for ((depot, job), plan) in active_depots
        .into_iter()
        .zip(job_manifests.into_iter())
        .zip(plans.into_iter())
    {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let run = download_one_depot(
            app,
            &app_id_text,
            &name,
            depot.depot_id,
            job.as_ref(),
            &depot.key,
            &game_dir,
            depot.old_manifest.as_ref(),
            plan,
            &servers,
            &client,
            &cancel,
            done_bytes,
            done_files,
            global_total,
            "downloading",
        )
        .await?;
        done_bytes = done_bytes.saturating_add(run.bytes);
        done_files = done_files.saturating_add(run.files);
        let _ = run.stats;
    }

    if cancel.is_cancelled() {
        return Err("@t:dl.cancelled".to_string());
    }
    let final_total = global_total.max(done_bytes);
    super::emit_progress(
        app,
        &app_id_text,
        &name,
        "finalizing",
        final_total,
        final_total,
        0,
        done_files,
        done_files,
        "",
    );

    // The ACF is the last write, and only while Steam stays closed. Keep the
    // process probe, stale prune and record/ACF writes off the async worker.
    let steam_for_final = steam.clone();
    let library_for_final = library_root.clone();
    let game_dir_for_final = game_dir.clone();
    let plan_for_final = plan.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        if steam_client_running_now(&steam_for_final) {
            return Err("@t:steamDirect.closeSteam".to_string());
        }
        if !all_old_files.is_empty() {
            let _ = prune_stale_files(&game_dir_for_final, &all_old_files, &all_new_files);
        }
        library::write_acf(
            &steam_for_final,
            &library_for_final,
            &plan_for_final,
            &owner,
            &removed_depots,
        )?;
        let record = library::plan_record(
            &plan_for_final,
            &library_for_final,
            &depot_keys,
            &depot_files,
            record.as_ref(),
        );
        library::save_record(&record)?;
        cleanup.finish();
        Ok(())
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))??;
    let _ = final_total;

    Ok(TransferSummary {
        app_id: app_id_text,
        name,
        install_dir: game_dir.to_string_lossy().to_string(),
        bytes: if mode == "update" {
            global_total
        } else {
            plan.download_bytes
        },
        files: done_files,
        mode: mode.to_string(),
        build_id: plan.build_id.clone(),
    })
}

/// Checks one installed app against its live branch (public, or the beta key
/// recorded in the ACF). Returns the comparison and leaves the update decision
/// to the caller.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectUpdate {
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub installed_build_id: String,
    pub latest_build_id: String,
    pub update_available: bool,
    pub download_bytes: u64,
    pub install_bytes: u64,
}

pub(crate) async fn check_update_with(
    client: &steamroom::client::SteamClient<LoggedIn>,
    steam: &Path,
    installed: &library::AcfInfo,
) -> Result<SteamDirectUpdate, String> {
    let app_id: u32 = installed
        .app_id
        .parse()
        .map_err(|_| "@t:steamDirect.badAppId".to_string())?;
    let language = if installed.language.trim().is_empty() {
        "english".to_string()
    } else {
        installed.language.to_ascii_lowercase()
    };
    let (plan, _, _, _) = plan_for(client, steam, app_id, None, Some(&language)).await?;
    let update_available = !library::acf_is_current(&plan, installed);
    let changed_download = if update_available {
        plan.depots
            .iter()
            .filter(|depot| {
                installed
                    .depots
                    .iter()
                    .find(|old| old.depot_id == depot.depot_id)
                    .map(|old| old.manifest_id != depot.manifest_id)
                    .unwrap_or(true)
            })
            .map(|depot| depot.download_bytes)
            .sum::<u64>()
    } else {
        0
    };
    Ok(SteamDirectUpdate {
        app_id: installed.app_id.clone(),
        name: plan.name,
        install_dir: installed
            .game_dir()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
        installed_build_id: installed.build_id.clone(),
        latest_build_id: plan.build_id,
        update_available,
        download_bytes: changed_download,
        install_bytes: if update_available {
            plan.install_bytes
        } else {
            0
        },
    })
}

#[cfg(test)]
#[path = "transfer_tests.rs"]
mod tests;
