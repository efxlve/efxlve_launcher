//! Steam direct install, update and repair transfer.
//!
//! One CM session resolves PICS metadata, depot keys and manifests; each depot
//! is pinned to the CDN pool with `steamroom-client`'s `DepotJob`, which
//! verifies existing files, reuses unchanged chunks and removes stale files
//! from the previous manifest. The ACF is written last, after every depot
//! succeeded, so an interrupted job never registers half an install.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use futures::StreamExt;
use serde::Serialize;
use steamroom::cdn::{CdnClient, CdnServer, CdnServerPool};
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

pub(crate) fn manifest_install_bytes(manifest: &DepotManifest) -> u64 {
    manifest
        .total_uncompressed_size
        .unwrap_or_else(|| manifest.files.iter().map(|file| file.size).sum())
}

fn old_layouts(
    old: &DepotManifest,
) -> (Vec<String>, HashMap<String, Vec<OldChunkLoc>>) {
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
        .and_then(|record| record.depots.iter().find(|depot| depot.depot_id == depot_id))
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
    let new_keys: HashSet<String> = new_files.iter().map(|name| path_compare_key(name)).collect();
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

/// Wraps a chunk fetcher so cancellation also reaches fetches owned by the
/// per-chunk tasks that `steamroom-client` detaches from the job future. Those
/// tasks otherwise keep downloading and writing the current file after pause,
/// cancel or Steam opening.
struct CancellableChunkFetcher<F> {
    inner: Arc<F>,
    cancel: Arc<CancelToken>,
    network_bytes: Option<Arc<AtomicU64>>,
}

impl<F> CancellableChunkFetcher<F> {
    fn new(inner: Arc<F>, cancel: Arc<CancelToken>) -> Self {
        Self {
            inner,
            cancel,
            network_bytes: None,
        }
    }

    fn with_network_meter(
        inner: Arc<F>,
        cancel: Arc<CancelToken>,
        network_bytes: Arc<AtomicU64>,
    ) -> Self {
        Self {
            inner,
            cancel,
            network_bytes: Some(network_bytes),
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
    async fn fetch_chunk(
        &self,
        depot_id: DepotId,
        chunk_id: &ChunkId,
    ) -> Result<Bytes, BoxError> {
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
    cdn: CdnClient,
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
        cdn: CdnClient,
        servers: &[CdnServer],
    ) -> Self {
        Self {
            cdn,
            pool: CdnServerPool::new(servers.to_vec()),
            client: tokio::sync::Mutex::new(client.clone()),
            app_id,
            depot_id,
            tokens: tokio::sync::Mutex::new(HashMap::new()),
        }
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
                let refresh = expiry
                    .saturating_sub(60)
                    .max(unix_now().saturating_add(30));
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
    async fn fetch_chunk(
        &self,
        depot_id: DepotId,
        chunk_id: &ChunkId,
    ) -> Result<Bytes, BoxError> {
        let (server, wait) = self.pool.pick();
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        let host = server.host.clone();
        let token = self.token_for(&host).await;
        match self
            .cdn
            .download_chunk(server, depot_id, chunk_id, token.as_deref())
            .await
        {
            Ok(data) => {
                self.pool.report_success(server);
                Ok(data)
            }
            Err(steamroom::error::Error::CdnStatus {
                status,
                retry_after,
            }) => {
                if status.as_u16() == 401 || status.as_u16() == 403 {
                    self.invalidate(&host).await;
                }
                self.pool.report_failure(
                    server,
                    retry_after.map(Duration::from_secs),
                );
                Err(Box::new(steamroom::error::Error::CdnStatus {
                    status,
                    retry_after,
                }))
            }
            Err(error) => {
                self.pool.report_failure(server, None);
                Err(Box::new(error))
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
        if old_acf
            .and_then(|old| old.manifest_id.parse::<u64>().ok())
            == Some(depot.manifest_id)
        {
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
                        largest_replaced_new_file =
                            largest_replaced_new_file.max(new_file.size);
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

/// Turns steamroom's per-file progress events into monotonic byte progress
/// that also advances while the current file's chunks complete. `DepotProgress`
/// arrives only after a whole file is assembled, which leaves large `.pak` or
/// archive files stuck at 0% for minutes.
#[derive(Default)]
struct DepotProgressTracker {
    completed_bytes: u64,
    current_file_bytes: u64,
    local_files: u64,
    total_files: u64,
    file: String,
}

impl DepotProgressTracker {
    fn new(base_files: u64, depot_files: u64) -> Self {
        Self {
            completed_bytes: 0,
            current_file_bytes: 0,
            local_files: 0,
            total_files: base_files.saturating_add(depot_files),
            file: String::new(),
        }
    }

    fn apply(&mut self, event: &DownloadEvent, base_files: u64) {
        match event {
            DownloadEvent::DownloadStarted { total_files, .. } => {
                self.total_files = base_files.saturating_add(*total_files);
            }
            DownloadEvent::FileStarted { filename } => {
                self.file = filename.clone();
                self.current_file_bytes = 0;
            }
            DownloadEvent::FileCompleted { .. } | DownloadEvent::FileSkipped { .. } => {
                self.local_files = self.local_files.saturating_add(1);
            }
            DownloadEvent::ChunkCompleted { bytes } => {
                self.current_file_bytes = self.current_file_bytes.saturating_add(*bytes);
            }
            DownloadEvent::DepotProgress {
                completed_bytes, ..
            } => {
                self.completed_bytes = self.completed_bytes.max(*completed_bytes);
                self.current_file_bytes = 0;
            }
            _ => {}
        }
    }

    fn done_bytes(&self) -> u64 {
        self.completed_bytes.saturating_add(self.current_file_bytes)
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
    let depot_bytes = manifest_install_bytes(manifest).max(1);
    let depot_files = manifest.files.len() as u64;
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
    let cdn = CdnClient::new().map_err(steam_error)?;
    let network_bytes = Arc::new(AtomicU64::new(0));
    let fetcher = Arc::new(CancellableChunkFetcher::with_network_meter(
        Arc::new(HostTokenCdnFetcher::new(
            client,
            app_number,
            depot_id,
            cdn,
            servers,
        )),
        cancel.clone(),
        network_bytes.clone(),
    ));

    let app_for_task = app.cloned();
    let app_id_owned = app_id.to_string();
    let name_owned = name.to_string();
    let phase_owned = phase.to_string();
    let pump = tokio::spawn(async move {
        let mut progress = DepotProgressTracker::new(base_files, depot_files);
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
            progress.apply(&event, base_files);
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
    let game_dir = library::safe_install_path(
        &library::common_dir(&chosen_library),
        &plan.install_dir,
    )?;
    plan.library_path = chosen_library.to_string_lossy().to_string();
    plan.target_path = game_dir.to_string_lossy().to_string();
    if let Some(info) = &installed {
        plan.installed = true;
        plan.installed_library = info.library_root.to_string_lossy().to_string();
        plan.installed_dir = info.install_dir.clone();
        plan.update_available = !library::acf_is_current(&plan, info);
    }
    Ok((plan, installed, chosen_library, game_dir))
}

/// True when a depot file is a Steam first-time-setup install script.
pub(crate) fn is_install_script_file(file: &steamroom::depot::manifest::ManifestFile) -> bool {
    let path = file.normalized_path().to_ascii_lowercase();
    let name = path.rsplit('/').next().unwrap_or(&path);
    name.starts_with("installscript") && name.ends_with(".vdf")
}

/// Adds warnings that only the decoded depot manifests reveal: install scripts
/// and shared depot content. Best effort; a manifest failure is left for the
/// install call to report.
pub(crate) async fn inspect_plan_content(
    client: &steamroom::client::SteamClient<LoggedIn>,
    plan: &mut SteamDirectPlan,
) {
    // Shared depots are known from the PICS plan already, so keep this warning
    // even when a CDN or manifest lookup below fails early.
    if !plan.shared_depots.is_empty()
        && !plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnSharedDepots")
    {
        plan.warnings
            .push("@t:steamDirect.warnSharedDepots".to_string());
    }
    let Ok(app_id) = plan.app_id.parse::<u32>() else {
        return;
    };
    let Ok((servers, manifest_pool)) = content::cdn_pool(client).await else {
        return;
    };
    let Ok(manifest_cdn) = steamroom::cdn::CdnClient::new() else {
        return;
    };
    let branch = plan.branch.clone();
    let depots = plan.depots.clone();
    let checks = futures::stream::iter(depots.into_iter().map(|depot| {
        let servers = &servers;
        let manifest_pool = &manifest_pool;
        let manifest_cdn = &manifest_cdn;
        let branch = &branch;
        async move {
            let (Ok(depot_id), Ok(manifest_id)) = (
                depot.depot_id.parse::<u32>(),
                depot.manifest_id.parse::<u64>(),
            ) else {
                return false;
            };
            content::get_manifest(
                client,
                manifest_cdn,
                manifest_pool,
                servers,
                app_id,
                depot_id,
                manifest_id,
                branch,
                None,
            )
            .await
            .ok()
            .map(|(manifest, _, _)| manifest.files.iter().any(is_install_script_file))
            .unwrap_or(false)
        }
    }))
    .buffer_unordered(4);
    let mut has_script = false;
    let mut checks = std::pin::pin!(checks);
    while let Some(hit) = checks.next().await {
        if hit {
            has_script = true;
        }
    }
    if has_script
        && !plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnInstallScript")
    {
        plan.warnings
            .push("@t:steamDirect.warnInstallScript".to_string());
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
    let mode = if existing.is_some() {
        if existing
            .as_ref()
            .map(|info| library::acf_is_current(&plan, info))
            .unwrap_or(false)
        {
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

    // Preflight uses the decoded manifests: a fresh install only asks for the
    // files still missing (paused installs reuse completed files/staging), and
    // an update compares each new file with the old manifest instead of
    // charging for an unchanged giant depot file.
    let active_depots: Vec<&PreparedDepot> = prepared
        .iter()
        .filter(|depot| !(mode == "update" && !depot.changed))
        .collect();
    let global_total = active_depots
        .iter()
        .map(|depot| manifest_install_bytes(&depot.manifest))
        .sum::<u64>()
        .max(1);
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

    std::fs::create_dir_all(&game_dir)
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}creating {}: {error}", game_dir.display()))?;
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

    for depot in active_depots {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let run = download_one_depot(
            app,
            &app_id_text,
            &name,
            depot.depot_id,
            &depot.manifest,
            &depot.key,
            &game_dir,
            depot.old_manifest.as_ref(),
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
        library::write_acf(&steam_for_final, &library_for_final, &plan_for_final, &owner)?;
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
        bytes: plan.download_bytes,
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
        install_bytes: if update_available { plan.install_bytes } else { 0 },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest_file(name: &str) -> steamroom::depot::manifest::ManifestFile {
        steamroom::depot::manifest::ManifestFile::new(name.to_string(), 12)
    }

    #[test]
    fn install_script_detection_matches_nested_and_os_variants() {
        assert!(is_install_script_file(&manifest_file("installscript.vdf")));
        assert!(is_install_script_file(&manifest_file(
            "_CommonRedist\\vcredist\\installscript_win.vdf"
        )));
        assert!(!is_install_script_file(&manifest_file(
            "Data/installscript.txt"
        )));
        assert!(!is_install_script_file(&manifest_file("game.exe")));
    }

    #[test]
    fn installed_language_wins_over_the_requested_language() {
        let acf = crate::steam::direct::library::AcfInfo {
            path: PathBuf::new(),
            steamapps: PathBuf::new(),
            library_root: PathBuf::new(),
            app_id: "480".into(),
            name: "Spacewar".into(),
            install_dir: "Spacewar".into(),
            build_id: "1".into(),
            state_flags: 4,
            size_on_disk: 0,
            last_owner: String::new(),
            last_played: 0,
            language: "french".into(),
            beta_key: String::new(),
            auto_update_behavior: "0".into(),
            allow_other_downloads: "0".into(),
            compat_tool: String::new(),
            depots: Vec::new(),
            shared_depots: Vec::new(),
        };
        assert_eq!(resolve_language(Some(&acf), Some("turkish")), "french");
        assert_eq!(resolve_language(None, Some(" Turkish ")), "turkish");
        assert_eq!(resolve_language(None, None), "english");
    }

    struct FailingFetcher {
        started: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
        calls: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl ChunkFetcher for FailingFetcher {
        async fn fetch_chunk(
            &self,
            _depot_id: DepotId,
            _chunk_id: &ChunkId,
        ) -> Result<Bytes, BoxError> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if let Some(sender) = self.started.lock().unwrap().take() {
                let _ = sender.send(());
            }
            Err(Box::new(std::io::Error::new(
                std::io::ErrorKind::Other,
                "transient chunk failure",
            )))
        }
    }

    #[test]
    fn update_space_uses_changed_files_not_full_download() {
        let gb = 1024u64 * 1024 * 1024;
        let mb = 1024u64 * 1024;
        // 100 GB install with a 1 MB changed file is not rejected for 75 GB.
        assert_eq!(update_required_space(mb, mb, mb), mb);
        // Replacing a large file needs room for the staged new copy beside it.
        assert_eq!(update_required_space(50 * gb, 50 * gb, 50 * gb), 50 * gb);
        // A renamed 50 GB file keeps the stale old copy until pruning.
        assert_eq!(update_required_space(50 * gb, 0, 0), 50 * gb);
        // Many replaced files only need one staged replacement at a time.
        assert_eq!(update_required_space(100 * gb, 100 * gb, gb), gb);
        // New growth plus a replaced file's staged copy.
        assert_eq!(update_required_space(9 * gb, 4 * gb, 4 * gb), 9 * gb);
    }

    #[test]
    fn resumed_install_space_counts_only_missing_files_and_staging() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-resume-space-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(&game).unwrap();
        let mut done = ManifestFile::new("done.bin".into(), 5);
        done.sha_content = Some([0u8; 20]);
        let missing = ManifestFile::new("missing.bin".into(), 7);
        std::fs::write(game.join("done.bin"), b"hello").unwrap();
        let manifest = DepotManifest::new(vec![done, missing]);
        let root_manifest = [&manifest];
        assert_eq!(required_install_space(&root_manifest, &game), 7);
        let staging = game.join(".DepotDownloader").join("staging");
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join("missing.bin"), vec![0u8; 4]).unwrap();
        assert_eq!(required_install_space(&root_manifest, &game), 3);
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn cancel_during_chunk_retry_backoff_stops_immediately() {
        let cancel = Arc::new(CancelToken::new());
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let inner = Arc::new(FailingFetcher {
            started: std::sync::Mutex::new(Some(started_tx)),
            calls: calls.clone(),
        });
        let fetcher = Arc::new(CancellableChunkFetcher::new(inner, cancel.clone()));
        let task = {
            let fetcher = fetcher.clone();
            tokio::spawn(async move {
                let chunk = ChunkId([0u8; 20]);
                fetcher.fetch_chunk(DepotId(1), &chunk).await
            })
        };
        started_rx.await.unwrap();
        cancel.cancel();
        let result = tokio::time::timeout(Duration::from_millis(250), task)
            .await
            .expect("cancelled retry backoff resolves promptly")
            .unwrap();
        assert!(result.is_err());
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    struct PendingFetcher {
        started: std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
        calls: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl ChunkFetcher for PendingFetcher {
        async fn fetch_chunk(
            &self,
            _depot_id: DepotId,
            _chunk_id: &ChunkId,
        ) -> Result<Bytes, BoxError> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if let Some(sender) = self.started.lock().unwrap().take() {
                let _ = sender.send(());
            }
            std::future::pending::<Result<Bytes, BoxError>>().await
        }
    }

    #[tokio::test]
    async fn cancelled_chunk_fetcher_stops_in_flight_fetches_promptly() {
        let cancel = Arc::new(CancelToken::new());
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let inner = Arc::new(PendingFetcher {
            started: std::sync::Mutex::new(Some(started_tx)),
            calls: calls.clone(),
        });
        let fetcher = Arc::new(CancellableChunkFetcher::new(inner, cancel.clone()));
        let task = {
            let fetcher = fetcher.clone();
            tokio::spawn(async move {
                let chunk = ChunkId([0u8; 20]);
                fetcher.fetch_chunk(DepotId(1), &chunk).await
            })
        };
        started_rx.await.unwrap();
        cancel.cancel();
        let result = tokio::time::timeout(Duration::from_millis(500), task)
            .await
            .expect("cancelled chunk fetch resolves promptly")
            .unwrap();
        assert!(result.is_err());
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn pre_cancelled_chunk_fetcher_never_calls_the_cdn() {
        let cancel = Arc::new(CancelToken::new());
        cancel.cancel();
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let inner = Arc::new(PendingFetcher {
            started: std::sync::Mutex::new(None),
            calls: calls.clone(),
        });
        let fetcher = CancellableChunkFetcher::new(inner, cancel);
        let result = fetcher.fetch_chunk(DepotId(1), &ChunkId([0u8; 20])).await;
        assert!(result.is_err());
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    #[test]
    fn staging_guard_preserves_partial_files_until_success() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-staging-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        let staged = game.join(".DepotDownloader").join("staging");
        std::fs::create_dir_all(&staged).unwrap();
        std::fs::write(staged.join("partial.bin"), b"partial").unwrap();

        drop(StagingGuard::new(&game));
        assert!(staged.join("partial.bin").is_file());

        StagingGuard::new(&game).finish();
        assert!(!game.join(".DepotDownloader").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn chunk_progress_advances_before_a_file_completes() {
        let mut progress = DepotProgressTracker::new(2, 4);
        progress.apply(
            &DownloadEvent::DownloadStarted {
                total_bytes: 500,
                total_files: 4,
            },
            2,
        );
        progress.apply(
            &DownloadEvent::FileStarted {
                filename: "big.pak".into(),
            },
            2,
        );
        progress.apply(&DownloadEvent::ChunkCompleted { bytes: 100 }, 2);
        progress.apply(&DownloadEvent::ChunkCompleted { bytes: 50 }, 2);
        assert_eq!(progress.done_bytes(), 150);
        progress.apply(
            &DownloadEvent::FileCompleted {
                filename: "big.pak".into(),
            },
            2,
        );
        progress.apply(
            &DownloadEvent::DepotProgress {
                completed_bytes: 200,
                total_bytes: 500,
            },
            2,
        );
        assert_eq!(progress.done_bytes(), 200);
        assert_eq!(progress.local_files, 1);
        assert_eq!(progress.total_files, 6);
        assert_eq!(progress.file, "big.pak");
    }

    #[test]
    fn recorded_files_are_used_when_the_old_manifest_is_gone() {
        let record = crate::steam::direct::library::SteamDirectRecord {
            app_id: "480".into(),
            name: "Spacewar".into(),
            install_dir: "Spacewar".into(),
            library_path: "/steam".into(),
            build_id: "1".into(),
            language: "english".into(),
            depots: vec![crate::steam::direct::library::DepotRecord {
                depot_id: "481".into(),
                manifest_id: "2".into(),
                size_bytes: 10,
                files: vec!["old.bin".into(), "data/removed.bin".into()],
            }],
            depot_keys: std::collections::BTreeMap::new(),
            installed_at: 1,
        };
        assert_eq!(
            recorded_old_files(Some(&record), "481"),
            Some(vec!["old.bin".into(), "data/removed.bin".into()])
        );
        assert_eq!(recorded_old_files(Some(&record), "999"), None);
        assert_eq!(recorded_old_files(None, "481"), None);
    }

    #[test]
    fn recorded_old_files_remove_paths_missing_from_the_new_manifest() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-prune-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(game.join("data")).unwrap();
        std::fs::create_dir_all(game.join("keep")).unwrap();
        std::fs::write(game.join("stale.bin"), b"stale").unwrap();
        std::fs::write(game.join("data").join("removed.bin"), b"stale").unwrap();
        std::fs::write(game.join("keep").join("kept.bin"), b"keep").unwrap();
        std::fs::write(game.join("current.bin"), b"current").unwrap();

        std::fs::create_dir_all(game.join("moved")).unwrap();
        std::fs::write(game.join("moved").join("from-b.bin"), b"moved").unwrap();
        let old = vec![
            "stale.bin".to_string(),
            "data/removed.bin".to_string(),
            "data".to_string(),
            "keep/kept.bin".to_string(),
            "current.bin".to_string(),
            "moved/from-b.bin".to_string(),
            "../outside.bin".to_string(),
        ];
        let new: HashSet<String> = ["keep/kept.bin", "current.bin", "moved/from-b.bin"]
            .iter()
            .map(|value| value.to_string())
            .collect();
        let removed = prune_stale_files(&game, &old, &new);
        assert_eq!(removed, 3);
        assert!(!game.join("stale.bin").exists());
        assert!(!game.join("data").join("removed.bin").exists());
        assert!(!game.join("data").exists());
        assert!(game.join("keep").join("kept.bin").exists());
        assert!(game.join("current.bin").exists());
        // A file that moved from another depot's old manifest to this depot's
        // new manifest is not stale.
        assert!(game.join("moved").join("from-b.bin").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn stale_prune_keeps_a_file_renamed_only_by_case() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-prune-case-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(game.join("data")).unwrap();
        std::fs::write(game.join("data").join("foo.dll"), b"new").unwrap();
        let old = vec!["Data/Foo.dll".to_string()];
        let new: HashSet<String> = ["data/foo.dll"].iter().map(|value| value.to_string()).collect();
        let removed = prune_stale_files(&game, &old, &new);
        assert_eq!(removed, 0);
        assert!(game.join("data").join("foo.dll").is_file());
        let _ = std::fs::remove_dir_all(root);
    }
}


