//! File integrity check and repair for a Steam install.
//!
//! The ACF names the manifest ID of every installed depot. A direct install
//! has the raw manifests cached and the depot keys in its record, so verify
//! works offline; a Steam-owned install fetches the manifest/key through PICS
//! when the cache is cold. Files are checked by size and SHA-1. Repair reuses
//! the normal depot job with verify enabled, so only bad or missing files are
//! fetched and delta reuse still applies.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use sha1::{Digest, Sha1};
use steamroom::depot::manifest::DepotManifest;
use steamroom::depot::DepotKey;

use super::super::runtime::steam_install_path;
use super::{auth, content, library, steam_error, transfer, CancelToken};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectVerifyReport {
    pub files: usize,
    pub checked: usize,
    pub missing: usize,
    pub corrupt: usize,
    pub repaired: usize,
    pub bad_files: Vec<String>,
}

struct ResolvedDepot {
    depot_id: u32,
    manifest: DepotManifest,
    key: DepotKey,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FileState {
    Ok,
    Missing,
    Corrupt,
}

fn check_file(path: &Path, expected_size: u64, expected_sha: Option<[u8; 20]>) -> FileState {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return FileState::Missing,
        Err(_) => return FileState::Corrupt,
    };
    if meta.is_dir() {
        return FileState::Corrupt;
    }
    if meta.len() != expected_size {
        return FileState::Corrupt;
    }
    let Some(expected) = expected_sha else {
        return FileState::Ok;
    };
    let Ok(mut file) = std::fs::File::open(path) else {
        // Read-only files are fine; a permission error is a real failure.
        return FileState::Corrupt;
    };
    let mut hasher = Sha1::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(read) => hasher.update(&buf[..read]),
            Err(_) => return FileState::Corrupt,
        }
    }
    let digest: [u8; 20] = hasher.finalize().into();
    if digest == expected {
        FileState::Ok
    } else {
        FileState::Corrupt
    }
}

fn verify_manifests(game_dir: &Path, manifests: &[DepotManifest]) -> SteamDirectVerifyReport {
    let mut report = SteamDirectVerifyReport::default();
    for manifest in manifests {
        for file in &manifest.files {
            report.files += 1;
            let rel = file.normalized_path();
            let path = match library::safe_install_path(game_dir, &rel) {
                Ok(path) => path,
                Err(_) => {
                    report.corrupt += 1;
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel);
                    }
                    continue;
                }
            };
            if file.link_target.is_some() {
                match std::fs::symlink_metadata(&path) {
                    Ok(_) => report.checked += 1,
                    Err(_) => {
                        report.missing += 1;
                        if report.bad_files.len() < 200 {
                            report.bad_files.push(rel);
                        }
                    }
                }
                continue;
            }
            match check_file(&path, file.size, file.sha_content) {
                FileState::Ok => report.checked += 1,
                FileState::Missing => {
                    report.missing += 1;
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel);
                    }
                }
                FileState::Corrupt => {
                    report.corrupt += 1;
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel);
                    }
                }
            }
        }
    }
    report
}

async fn resolve_depots(
    app: Option<&tauri::AppHandle>,
    app_id: u32,
    acf: &library::AcfInfo,
    record: Option<&library::SteamDirectRecord>,
) -> Result<Vec<ResolvedDepot>, String> {
    let mut resolved: Vec<ResolvedDepot> = Vec::new();
    let mut pending: Vec<(u32, u64, Option<DepotKey>)> = Vec::new();
    for old in &acf.depots {
        let (Ok(depot_id), Ok(manifest_id)) = (
            old.depot_id.parse::<u32>(),
            old.manifest_id.parse::<u64>(),
        ) else {
            continue;
        };
        let key = record
            .and_then(|record| record.depot_keys.get(&old.depot_id))
            .and_then(|value| transfer::hex_key(value));
        if let Some(key_value) = key.as_ref() {
            if let Some(manifest) = content::cached_manifest(depot_id, manifest_id, key_value) {
                resolved.push(ResolvedDepot {
                    depot_id,
                    manifest,
                    key: key_value.clone(),
                });
                continue;
            }
        }
        pending.push((depot_id, manifest_id, key));
    }
    if !pending.is_empty() {
        let client = auth::connect_any(app).await?;
        let (servers, pool) = content::cdn_pool(&client).await?;
        let cdn = steamroom::cdn::CdnClient::new().map_err(steam_error)?;
        for (depot_id, manifest_id, key) in pending {
            let (manifest, depot_key, _raw) = content::get_manifest(
                &client,
                &cdn,
                &pool,
                &servers,
                app_id,
                depot_id,
                manifest_id,
                "public",
                key,
            )
            .await?;
            resolved.push(ResolvedDepot {
                depot_id,
                manifest,
                key: depot_key,
            });
        }
    }
    resolved.sort_by_key(|depot| depot.depot_id);
    Ok(resolved)
}

/// Verifies (and optionally repairs) one installed Steam app.
pub(crate) async fn verify_app(
    app: Option<&tauri::AppHandle>,
    app_id: u32,
    repair: bool,
    cancel: Option<Arc<CancelToken>>,
) -> Result<SteamDirectVerifyReport, String> {
    let app_id_text = app_id.to_string();
    let steam = steam_install_path().ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    let acf = library::find_installed(&steam, &app_id_text)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let game_dir = acf.game_dir()?;
    let record = library::find_record(&app_id_text);
    let resolved = resolve_depots(app, app_id, &acf, record.as_ref()).await?;
    let manifests: Vec<DepotManifest> = resolved
        .iter()
        .map(|depot| depot.manifest.clone())
        .collect();
    let dir_for_hash = game_dir.clone();
    let mut report = tokio::task::spawn_blocking(move || verify_manifests(&dir_for_hash, &manifests))
        .await
        .map_err(|error| error.to_string())?;
    if !repair || (report.missing == 0 && report.corrupt == 0) {
        return Ok(report);
    }
    let _ = transfer::ensure_closed()?;
    let _cleanup = transfer::StagingGuard::new(&game_dir);
    let cancel = cancel.unwrap_or_else(|| Arc::new(CancelToken::new()));
    if cancel.is_cancelled() {
        return Err("@t:dl.cancelled".to_string());
    }
    let client = auth::connect_any(app).await?;
    let (servers, _pool) = content::cdn_pool(&client).await?;
    let total_bytes: u64 = resolved
        .iter()
        .map(|depot| transfer::manifest_install_bytes(&depot.manifest))
        .sum();
    let total_files: u64 = resolved
        .iter()
        .map(|depot| depot.manifest.files.len() as u64)
        .sum();
    let bad_count = report.missing + report.corrupt;
    let name = if acf.name.trim().is_empty() {
        format!("Steam App {app_id}")
    } else {
        acf.name.clone()
    };
    let mut base_bytes = 0u64;
    let mut base_files = 0u64;
    let mut auth_cache: HashMap<u32, Option<String>> = HashMap::new();
    for depot in &resolved {
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let cdn_auth = if let Some(token) = auth_cache.get(&depot.depot_id) {
            token.clone()
        } else {
            let token = transfer::cdn_auth_for(
                &client,
                app_id,
                depot.depot_id,
                &servers,
            )
            .await;
            auth_cache.insert(depot.depot_id, token.clone());
            token
        };
        let run = transfer::download_one_depot(
            app,
            &app_id_text,
            &name,
            depot.depot_id,
            &depot.manifest,
            &depot.key,
            &game_dir,
            None,
            &servers,
            cdn_auth,
            &cancel,
            base_bytes,
            base_files,
            total_bytes.max(1),
            "repair",
        )
        .await?;
        base_bytes = base_bytes.saturating_add(run.bytes);
        base_files = base_files.saturating_add(run.files);
    }
    let final_total = total_bytes.max(base_bytes).max(1);
    super::emit_progress(
        app,
        &app_id_text,
        &name,
        "finalizing",
        final_total,
        final_total,
        0,
        total_files,
        total_files,
        "",
    );
    report.repaired = bad_count;
    Ok(report)
}
