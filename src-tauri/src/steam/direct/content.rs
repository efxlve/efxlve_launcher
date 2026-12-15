//! PICS details and depot manifest retrieval with an app-data cache.
//!
//! Manifests are cached as the raw CDN zip under the launcher's own data
//! directory, never inside a game folder. The cache lets verify/repair work
//! offline for a launcher-installed game and keeps update deltas possible.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use steamroom::apps::AppInfo;
use steamroom::cdn::{CdnClient, CdnServer, CdnServerPool};
use steamroom::client::{LoggedIn, SteamClient};
use steamroom::depot::manifest::DepotManifest;
use steamroom::depot::{AppId, CellId, DepotId, DepotKey, ManifestId};
use steamroom_client::manifest::parse_cdn_manifest;

use super::plan::{parse_app_info, AppDetails};
use super::{steam_error, data_dir};

pub(crate) fn manifest_cache_path(depot_id: u32, manifest_id: u64) -> PathBuf {
    data_dir()
        .join("manifests")
        .join(format!("{depot_id}_{manifest_id}.zip"))
}

pub(crate) fn load_cached_raw(depot_id: u32, manifest_id: u64) -> Option<Vec<u8>> {
    std::fs::read(manifest_cache_path(depot_id, manifest_id))
        .ok()
        .filter(|bytes| !bytes.is_empty())
}

static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

pub(crate) fn save_cached_raw(depot_id: u32, manifest_id: u64, raw: &[u8]) {
    let path = manifest_cache_path(depot_id, manifest_id);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let sequence = CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| format!("{depot_id}_{manifest_id}.zip"));
    let tmp = path.with_file_name(format!(
        "{name}.{}.{}.tmp",
        std::process::id(),
        sequence
    ));
    if std::fs::write(&tmp, raw).is_ok() {
        if std::fs::rename(&tmp, &path).is_err() {
            // Another download may have cached the same manifest first; keep
            // whichever valid file won and never leave a shared temp behind.
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

/// Parses a cached/CDN manifest and decrypts its file names with the depot key.
pub(crate) fn decode_manifest(raw: &[u8], key: &DepotKey) -> Result<DepotManifest, String> {
    let mut manifest = parse_cdn_manifest(raw).map_err(steam_error)?;
    if manifest.filenames_encrypted {
        manifest.decrypt_filenames(key).map_err(steam_error)?;
    }
    Ok(manifest)
}

/// Reads one app's PICS product info and parses its depot metadata.
pub(crate) async fn fetch_app_details(
    client: &SteamClient<LoggedIn>,
    app_id: u32,
) -> Result<AppDetails, String> {
    let tokens = client
        .pics_get_access_tokens(&[AppId(app_id)])
        .await
        .map_err(steam_error)?;
    if tokens.is_empty() {
        return Err("@t:steamDirect.appUnavailable".to_string());
    }
    let infos = client
        .pics_get_product_info(&tokens)
        .await
        .map_err(steam_error)?;
    let info: &AppInfo = infos
        .iter()
        .find(|info| info.app_id.map(|id| id.0) == Some(app_id))
        .ok_or_else(|| "@t:steamDirect.appUnavailable".to_string())?;
    parse_app_info(app_id, info)
}

/// Gets the CDN pool for a logged-in session.
pub(crate) async fn cdn_pool(
    client: &SteamClient<LoggedIn>,
) -> Result<(Vec<CdnServer>, CdnServerPool), String> {
    let servers = client
        .get_cdn_servers(CellId(0), Some(20))
        .await
        .map_err(steam_error)?;
    if servers.is_empty() {
        return Err("@t:steamDirect.noCdn".to_string());
    }
    let pool = CdnServerPool::new(servers.clone());
    Ok((servers, pool))
}

/// Fetches a depot key from Steam. Callers that already stored the key pass it
/// to `get_manifest` instead, allowing offline verify against cached manifests.
pub(crate) async fn fetch_depot_key(
    client: &SteamClient<LoggedIn>,
    app_id: u32,
    depot_id: u32,
) -> Result<DepotKey, String> {
    client
        .get_depot_decryption_key(DepotId(depot_id), AppId(app_id))
        .await
        .map_err(steam_error)
}

/// Returns a decrypted manifest and its depot key, preferring the local cache.
pub(crate) async fn get_manifest(
    client: &SteamClient<LoggedIn>,
    cdn: &CdnClient,
    pool: &CdnServerPool,
    servers: &[CdnServer],
    app_id: u32,
    depot_id: u32,
    manifest_id: u64,
    branch: &str,
    known_key: Option<DepotKey>,
) -> Result<(DepotManifest, DepotKey, Vec<u8>), String> {
    let key = match known_key {
        Some(key) => key,
        None => fetch_depot_key(client, app_id, depot_id).await?,
    };
    if let Some(raw) = load_cached_raw(depot_id, manifest_id) {
        match decode_manifest(&raw, &key) {
            Ok(manifest) => return Ok((manifest, key, raw)),
            Err(_) => {
                let _ = std::fs::remove_file(manifest_cache_path(depot_id, manifest_id));
            }
        }
    }
    let request_code = match client
        .get_manifest_request_code(
            AppId(app_id),
            DepotId(depot_id),
            ManifestId(manifest_id),
            Some(branch),
            None,
        )
        .await
    {
        Ok(Some(code)) => code,
        Ok(None) => 0,
        Err(error) => return Err(steam_error(error)),
    };
    let _ = servers;
    let raw_vec = download_manifest_with_host_tokens(
        client,
        cdn,
        pool,
        app_id,
        depot_id,
        manifest_id,
        request_code,
    )
    .await?;
    let manifest = decode_manifest(&raw_vec, &key)?;
    save_cached_raw(depot_id, manifest_id, &raw_vec);
    Ok((manifest, key, raw_vec))
}

/// Rotates through the CDN pool, requesting an auth token for the host that is
/// actually picked instead of reusing the first host's token everywhere.
async fn download_manifest_with_host_tokens(
    client: &SteamClient<LoggedIn>,
    cdn: &CdnClient,
    pool: &CdnServerPool,
    app_id: u32,
    depot_id: u32,
    manifest_id: u64,
    request_code: u64,
) -> Result<Vec<u8>, String> {
    let mut last_err = None;
    for _ in 0..pool.len() {
        let (server, wait) = pool.pick();
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        let token = client
            .get_cdn_auth_token(AppId(app_id), DepotId(depot_id), &server.host)
            .await
            .ok()
            .and_then(|token| token.token);
        match cdn
            .download_manifest(
                server,
                DepotId(depot_id),
                ManifestId(manifest_id),
                request_code,
                token.as_deref(),
            )
            .await
        {
            Ok(data) => {
                pool.report_success(server);
                return Ok(data.to_vec());
            }
            Err(error) => {
                let retry_after = match &error {
                    steamroom::error::Error::CdnStatus { retry_after, .. } => *retry_after,
                    _ => None,
                }
                .map(std::time::Duration::from_secs);
                pool.report_failure(server, retry_after);
                last_err = Some(error);
            }
        }
    }
    match last_err {
        Some(error) => Err(steam_error(error)),
        None => Err("@t:steamDirect.noCdn".to_string()),
    }
}

/// Loads a cached manifest without the network, for delta updates and offline
/// verification. `None` means the cache has no usable copy.
pub(crate) fn cached_manifest(
    depot_id: u32,
    manifest_id: u64,
    key: &DepotKey,
) -> Option<DepotManifest> {
    let raw = load_cached_raw(depot_id, manifest_id)?;
    decode_manifest(&raw, key).ok()
}

/// Steam keeps historical depot manifests in `<steam>/depotcache`. A
/// Steam-owned install has no launcher record, so this cache is often the only
/// way to recover the old file list for a first direct update.
pub(crate) fn steam_cached_manifest(
    steam: &std::path::Path,
    depot_id: u32,
    manifest_id: u64,
    key: &DepotKey,
) -> Option<DepotManifest> {
    let path = steam
        .join("depotcache")
        .join(format!("{depot_id}_{manifest_id}.manifest"));
    let raw = std::fs::read(path).ok()?;
    let manifest = decode_manifest(&raw, key).ok()?;
    // Promote it to the launcher cache so offline verify can use it later.
    save_cached_raw(depot_id, manifest_id, &raw);
    Some(manifest)
}
