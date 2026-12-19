//! File integrity check and repair for a Steam install.
//!
//! The ACF names the manifest ID of every installed depot. A direct install
//! has the raw manifests cached and the depot keys in its record, so verify
//! works offline; a Steam-owned install fetches the manifest/key through PICS
//! when the cache is cold. Files are checked by size and SHA-1. Repair reuses
//! the normal depot job with verify enabled, so only bad or missing files are
//! fetched and delta reuse still applies.

use std::collections::HashMap;
use std::future::Future;
use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use sha1::{Digest, Sha1};
use steamroom::depot::manifest::DepotManifest;
use steamroom::depot::DepotKey;
use steamroom::enums::DepotFileFlags;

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
    /// Symlink entries that cannot be created on this platform (Windows).
    pub unsupported: usize,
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
    Unreadable,
}

async fn cancel_or<T>(
    cancel: Option<&Arc<CancelToken>>,
    future: impl Future<Output = T>,
) -> Result<T, String> {
    match cancel {
        Some(cancel) => {
            tokio::select! {
                biased;
                _ = cancel.wait() => Err("@t:dl.cancelled".to_string()),
                value = future => Ok(value),
            }
        }
        None => Ok(future.await),
    }
}

/// Progress sink for the hashing pass. It stays silent for a plain verify with
/// no cancel token, and emits `steam-direct-progress` during repair (whose
/// download card already exists) while checking cancellation between chunks.
struct VerifySink {
    app: Option<tauri::AppHandle>,
    app_id: String,
    name: String,
    phase: &'static str,
    cancel: Option<Arc<CancelToken>>,
    total_bytes: u64,
    total_files: u64,
    done_bytes: u64,
    files_done: u64,
    last_emit: Instant,
}

impl VerifySink {
    fn new(
        app: Option<&tauri::AppHandle>,
        app_id: &str,
        name: &str,
        phase: &'static str,
        cancel: Option<Arc<CancelToken>>,
        manifests: &[&DepotManifest],
    ) -> Self {
        let mut total_bytes = 0u64;
        let mut total_files = 0u64;
        for manifest in manifests {
            for file in &manifest.files {
                let flags = DepotFileFlags::from_bits_retain(file.flags);
                if flags.is_directory() || transfer::is_user_config_file(file) {
                    continue;
                }
                total_files += 1;
                total_bytes = total_bytes.saturating_add(file.size);
            }
        }
        Self {
            app: app.cloned(),
            app_id: app_id.to_string(),
            name: name.to_string(),
            phase,
            cancel,
            total_bytes,
            total_files,
            done_bytes: 0,
            files_done: 0,
            last_emit: Instant::now(),
        }
    }

    fn check_cancel(&self) -> Result<(), String> {
        if self
            .cancel
            .as_deref()
            .map(CancelToken::is_cancelled)
            .unwrap_or(false)
        {
            return Err("@t:dl.cancelled".to_string());
        }
        Ok(())
    }

    fn advance(&mut self, bytes: u64, file: &str, file_done: bool) -> Result<(), String> {
        self.check_cancel()?;
        self.done_bytes = self.done_bytes.saturating_add(bytes);
        if file_done {
            self.files_done = self.files_done.saturating_add(1);
        }
        if self.cancel.is_some()
            && ((file_done && self.files_done >= self.total_files)
                || self.last_emit.elapsed() >= Duration::from_millis(250))
        {
            super::emit_progress(
                self.app.as_ref(),
                &self.app_id,
                &self.name,
                self.phase,
                self.done_bytes.min(self.total_bytes),
                self.total_bytes.max(1),
                0,
                self.files_done,
                self.total_files,
                file,
            );
            self.last_emit = Instant::now();
        }
        Ok(())
    }
}

fn check_file_with<F>(
    path: &Path,
    expected_size: u64,
    expected_sha: Option<[u8; 20]>,
    mut on_read: F,
) -> Result<FileState, String>
where
    F: FnMut(u64) -> Result<(), String>,
{
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(FileState::Missing)
        }
        Err(_) => return Ok(FileState::Unreadable),
    };
    if meta.is_dir() || meta.file_type().is_symlink() {
        return Ok(FileState::Corrupt);
    }
    if meta.len() != expected_size {
        return Ok(FileState::Corrupt);
    }
    let Some(expected) = expected_sha.filter(|sha| *sha != [0u8; 20]) else {
        return Ok(FileState::Ok);
    };
    let Ok(mut file) = std::fs::File::open(path) else {
        // Read-only files are fine; a permission/sharing error is not proof of
        // corruption and must not offer a destructive repair.
        return Ok(FileState::Unreadable);
    };
    let mut hasher = Sha1::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(read) => {
                hasher.update(&buf[..read]);
                on_read(read as u64)?;
            }
            Err(_) => return Ok(FileState::Unreadable),
        }
    }
    let digest: [u8; 20] = hasher.finalize().into();
    if digest == expected {
        Ok(FileState::Ok)
    } else {
        Ok(FileState::Corrupt)
    }
}

#[cfg(unix)]
fn link_target_ok(path: &Path, expected: Option<&str>) -> bool {
    let Some(expected) = expected else {
        return true;
    };
    let Ok(actual) = std::fs::read_link(path) else {
        return false;
    };
    let actual = actual.to_string_lossy();
    actual == expected || actual.replace('\\', "/") == expected.replace('\\', "/")
}

fn verify_manifests_inner(
    game_dir: &Path,
    manifests: &[&DepotManifest],
    mut sink: Option<&mut VerifySink>,
) -> Result<
    (
        SteamDirectVerifyReport,
        Vec<bool>,
        Vec<u64>,
        Vec<HashMap<String, u64>>,
    ),
    String,
> {
    let mut report = SteamDirectVerifyReport::default();
    let mut bad_depots = vec![false; manifests.len()];
    let mut bad_bytes = vec![0u64; manifests.len()];
    let mut bad_work: Vec<HashMap<String, u64>> = vec![HashMap::new(); manifests.len()];
    for (depot_index, manifest) in manifests.iter().enumerate() {
        for file in &manifest.files {
            let flags = DepotFileFlags::from_bits_retain(file.flags);
            // Directory entries are placeholders for empty folders, not files
            // to hash; treating them as files marked every existing folder
            // corrupt. User-config files are edited by the game/user and Steam
            // neither updates nor flags them. Regular files create their parent
            // folders themselves.
            if flags.is_directory() || transfer::is_user_config_file(file) {
                continue;
            }
            if let Some(sink) = sink.as_deref() {
                sink.check_cancel()?;
            }
            report.files += 1;
            let rel = file.normalized_path();
            let mut consumed = 0u64;
            let mut advance = |bytes: u64, done: bool| -> Result<(), String> {
                if let Some(sink) = sink.as_deref_mut() {
                    sink.advance(bytes, &rel, done)?;
                }
                Ok(())
            };
            let path = match library::validate_manifest_file(
                game_dir,
                &rel,
                file.link_target.as_deref(),
            ) {
                Ok(path) => path,
                Err(_) => {
                    report.corrupt += 1;
                    bad_depots[depot_index] = true;
                    bad_bytes[depot_index] = bad_bytes[depot_index].saturating_add(file.size);
                    bad_work[depot_index].insert(file.filename.clone(), file.size);
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel.clone());
                    }
                    advance(file.size, true)?;
                    continue;
                }
            };
            if flags.is_symlink() || file.link_target.is_some() {
                #[cfg(not(unix))]
                {
                    // steamroom-client cannot create symlinks on Windows and
                    // silently skips them; repair cannot fix them, so count
                    // them separately instead of reporting a permanent error.
                    report.unsupported += 1;
                    advance(file.size, true)?;
                    continue;
                }
                #[cfg(unix)]
                {
                    match std::fs::symlink_metadata(&path) {
                        Ok(_) if link_target_ok(&path, file.link_target.as_deref()) => {
                            report.checked += 1;
                        }
                        Ok(_) => {
                            report.corrupt += 1;
                            bad_depots[depot_index] = true;
                            bad_bytes[depot_index] =
                                bad_bytes[depot_index].saturating_add(file.size);
                            bad_work[depot_index].insert(file.filename.clone(), file.size);
                            if report.bad_files.len() < 200 {
                                report.bad_files.push(rel.clone());
                            }
                        }
                        Err(_) => {
                            report.missing += 1;
                            bad_depots[depot_index] = true;
                            bad_bytes[depot_index] =
                                bad_bytes[depot_index].saturating_add(file.size);
                            bad_work[depot_index].insert(file.filename.clone(), file.size);
                            if report.bad_files.len() < 200 {
                                report.bad_files.push(rel.clone());
                            }
                        }
                    }
                    advance(file.size, true)?;
                    continue;
                }
            }
            let state = check_file_with(&path, file.size, file.sha_content, |delta| {
                consumed = consumed.saturating_add(delta);
                advance(delta, false)
            })?;
            match state {
                FileState::Ok => report.checked += 1,
                FileState::Missing => {
                    report.missing += 1;
                    bad_depots[depot_index] = true;
                    bad_bytes[depot_index] = bad_bytes[depot_index].saturating_add(file.size);
                    bad_work[depot_index].insert(file.filename.clone(), file.size);
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel.clone());
                    }
                }
                FileState::Corrupt => {
                    report.corrupt += 1;
                    bad_depots[depot_index] = true;
                    bad_bytes[depot_index] = bad_bytes[depot_index].saturating_add(file.size);
                    bad_work[depot_index].insert(file.filename.clone(), file.size);
                    if report.bad_files.len() < 200 {
                        report.bad_files.push(rel.clone());
                    }
                }
                FileState::Unreadable => {
                    // A locked or unreadable file is not proven corrupt; count
                    // it with the unsupported entries instead of triggering a
                    // repair that would overwrite it.
                    report.unsupported += 1;
                }
            }
            let remaining = file.size.saturating_sub(consumed);
            advance(remaining, true)?;
        }
    }
    Ok((report, bad_depots, bad_bytes, bad_work))
}

#[cfg(test)]
fn verify_manifests(game_dir: &Path, manifests: &[DepotManifest]) -> SteamDirectVerifyReport {
    let refs: Vec<&DepotManifest> = manifests.iter().collect();
    verify_manifests_inner(game_dir, &refs, None)
        .map(|(report, _, _, _)| report)
        .unwrap_or_default()
}

async fn resolve_depots(
    app: Option<&tauri::AppHandle>,
    steam: &Path,
    app_id: u32,
    acf: &library::AcfInfo,
    record: Option<&library::SteamDirectRecord>,
    allow_active_job: bool,
    cancel: Option<&Arc<CancelToken>>,
) -> Result<Vec<ResolvedDepot>, String> {
    let mut resolved: Vec<ResolvedDepot> = Vec::new();
    let mut pending: Vec<(u32, u64, Option<DepotKey>)> = Vec::new();
    for old in &acf.depots {
        let (Ok(depot_id), Ok(manifest_id)) =
            (old.depot_id.parse::<u32>(), old.manifest_id.parse::<u64>())
        else {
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
            if let Some(manifest) =
                content::steam_cached_manifest(steam, depot_id, manifest_id, key_value)
            {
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
        // Only the network resolution needs the CM slot; hashing the game
        // afterwards must not block other read-only commands.
        let _read = cancel_or(cancel, super::READ_CM_LOCK.lock()).await?;
        // A transfer may have been registered while this read waited for the
        // lock; opening a second CM session would close the active transfer.
        if !allow_active_job {
            super::ensure_idle()?;
        }
        let client = cancel_or(cancel, auth::connect_any(app)).await??;
        let (servers, pool) = cancel_or(cancel, content::cdn_pool(&client)).await??;
        let cdn = steamroom::cdn::CdnClient::new().map_err(steam_error)?;
        let branch = acf.branch().to_string();
        for (depot_id, manifest_id, key) in pending {
            let (manifest, depot_key, _raw) = cancel_or(
                cancel,
                content::get_manifest(
                    &client,
                    &cdn,
                    &pool,
                    &servers,
                    app_id,
                    depot_id,
                    manifest_id,
                    &branch,
                    key,
                ),
            )
            .await??;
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
    if acf.depots.is_empty() {
        return Err("@t:steamDirect.noDepots".to_string());
    }
    let game_dir = acf.game_dir()?;
    let record = library::find_record(&app_id_text);
    let name = if acf.name.trim().is_empty() {
        format!("Steam App {app_id}")
    } else {
        acf.name.clone()
    };
    let job_registered = cancel.is_some();
    let resolved = Arc::new(
        resolve_depots(
            app,
            &steam,
            app_id,
            &acf,
            record.as_ref(),
            job_registered,
            cancel.as_ref(),
        )
        .await?,
    );
    let manifests_for_sink: Vec<&DepotManifest> =
        resolved.iter().map(|depot| &depot.manifest).collect();
    let sink = VerifySink::new(
        app,
        &app_id_text,
        &name,
        "verify",
        cancel.clone(),
        &manifests_for_sink,
    );
    let dir_for_hash = game_dir.clone();
    let resolved_for_hash = Arc::clone(&resolved);
    let (mut report, bad_depots, bad_bytes, bad_work) = tokio::task::spawn_blocking(move || {
        let manifests: Vec<&DepotManifest> = resolved_for_hash
            .iter()
            .map(|depot| &depot.manifest)
            .collect();
        let mut sink = Some(sink);
        verify_manifests_inner(&dir_for_hash, &manifests, sink.as_mut())
    })
    .await
    .map_err(|error| error.to_string())??;
    if !repair || (report.missing == 0 && report.corrupt == 0) {
        return Ok(report);
    }
    let _ = transfer::ensure_closed()?;
    let cleanup = transfer::StagingGuard::new(&game_dir);
    let cancel = cancel.unwrap_or_else(|| Arc::new(CancelToken::new()));
    if cancel.is_cancelled() {
        return Err("@t:dl.cancelled".to_string());
    }
    let repair_bytes = bad_bytes
        .iter()
        .copied()
        .sum::<u64>()
        .saturating_sub(transfer::staging_bytes(&game_dir));
    if repair_bytes > 0 {
        if let Some(free) = library::available_space_checked(&acf.library_root) {
            if repair_bytes > free {
                return Err("@t:dl.diskFull".to_string());
            }
        }
    }
    let client = {
        // Wait for any read-only CM command that started before this repair
        // job was registered; new read commands are rejected by ensure_idle.
        let _read = cancel_or(Some(&cancel), super::READ_CM_LOCK.lock()).await?;
        cancel_or(Some(&cancel), auth::connect_any(app)).await??
    };
    let (servers, _pool) = cancel_or(Some(&cancel), content::cdn_pool(&client)).await??;
    let bad_depots_total_bytes: u64 = bad_bytes.iter().copied().sum();
    let total_files: u64 = bad_work
        .iter()
        .enumerate()
        .filter(|(index, _)| bad_depots.get(*index).copied().unwrap_or(false))
        .map(|(_, work)| work.len() as u64)
        .sum();
    let bad_count = report.missing + report.corrupt;
    let mut base_bytes = 0u64;
    let mut base_files = 0u64;
    for (index, depot) in resolved.iter().enumerate() {
        if !bad_depots.get(index).copied().unwrap_or(false) {
            continue;
        }
        if cancel.is_cancelled() {
            return Err("@t:dl.cancelled".to_string());
        }
        let job = transfer::job_manifest(&depot.manifest, None, &game_dir, true);
        let run = transfer::download_one_depot(
            app,
            &app_id_text,
            &name,
            depot.depot_id,
            job.as_ref(),
            &depot.key,
            &game_dir,
            None,
            transfer::DepotProgressPlan::Files(bad_work[index].clone()),
            &servers,
            &client,
            &cancel,
            base_bytes,
            base_files,
            bad_depots_total_bytes.max(1),
            "repair",
        )
        .await?;
        base_bytes = base_bytes.saturating_add(run.bytes);
        base_files = base_files.saturating_add(run.files);
    }
    let final_total = bad_depots_total_bytes.max(base_bytes).max(1);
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
    cleanup.finish();
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use steamroom::depot::manifest::ManifestFile;

    fn sha1_of(bytes: &[u8]) -> [u8; 20] {
        let mut hasher = Sha1::new();
        hasher.update(bytes);
        hasher.finalize().into()
    }

    #[test]
    fn directory_entries_are_not_reported_as_corrupt_files() {
        let root =
            std::env::temp_dir().join(format!("efxlve-steam-direct-verify-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(game.join("sub")).unwrap();
        std::fs::write(game.join("sub").join("file.bin"), b"hello").unwrap();

        let mut dir = ManifestFile::new("sub".into(), 0);
        dir.flags = DepotFileFlags::DIRECTORY.bits();
        let mut file = ManifestFile::new("sub\\file.bin".into(), 5);
        file.sha_content = Some(sha1_of(b"hello"));
        let manifest = DepotManifest::new(vec![dir, file]);

        let report = verify_manifests(&game, &[manifest]);
        assert_eq!(report.files, 1);
        assert_eq!(report.checked, 1);
        assert_eq!(report.missing, 0);
        assert_eq!(report.corrupt, 0);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_missing_file_is_still_reported_after_directory_filtering() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-verify-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(&game).unwrap();
        let mut file = ManifestFile::new("missing.bin".into(), 5);
        file.sha_content = Some(sha1_of(b"hello"));
        let report = verify_manifests(&game, &[DepotManifest::new(vec![file])]);
        assert_eq!(report.files, 1);
        assert_eq!(report.missing, 1);
        assert_eq!(report.corrupt, 0);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn repair_work_lists_only_missing_or_corrupt_files() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-verify-work-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("good.bin"), b"hello").unwrap();
        std::fs::write(game.join("bad.bin"), b"broken").unwrap();
        let mut good = ManifestFile::new("good.bin".into(), 5);
        good.sha_content = Some(sha1_of(b"hello"));
        let mut bad = ManifestFile::new("bad.bin".into(), 5);
        bad.sha_content = Some(sha1_of(b"world"));
        let manifest = DepotManifest::new(vec![good, bad]);
        let refs = [&manifest];
        let (report, bad_depots, bad_bytes, bad_work) =
            verify_manifests_inner(&game, &refs, None).unwrap();
        assert_eq!(report.checked, 1);
        assert_eq!(report.corrupt, 1);
        assert_eq!(bad_depots, vec![true]);
        assert_eq!(bad_bytes, vec![5]);
        assert_eq!(bad_work[0].get("bad.bin"), Some(&5));
        assert!(!bad_work[0].contains_key("good.bin"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn user_config_files_do_not_trigger_a_repair() {
        let root = std::env::temp_dir().join(format!(
            "efxlve-steam-direct-verify-userconfig-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Game");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("settings.ini"), b"changed by the game").unwrap();
        let mut config = ManifestFile::new("settings.ini".into(), 7);
        config.flags = DepotFileFlags::USER_CONFIG.bits();
        config.sha_content = Some(sha1_of(b"default"));
        let manifest = DepotManifest::new(vec![config]);
        let report = verify_manifests(&game, &[manifest]);
        assert_eq!(report.files, 0);
        assert_eq!(report.checked, 0);
        assert_eq!(report.corrupt, 0);
        assert_eq!(report.missing, 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
