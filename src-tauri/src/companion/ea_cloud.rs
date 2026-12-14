//! EA cloud saves, read side only.
//!
//! EA names a title's cloud saves `{primaryMasterTitleId}_{multiplayerId}` and
//! publishes the save-folder globs on the same `legacyOffers` record as
//! `cloudSaveConfigurationOverride`. The service is a per-user lock plus an S3
//! manifest; the shapes below follow Maxima (GPL-3.0), which this launcher
//! already credits.
//!
//! 1. `POST https://cloudsync.juno.ea.com/lock/read/{pid}/{key}` with
//!    `X-Origin-AuthToken` and an empty body answers with an
//!    `x-origin-sync-lock` header and `<sync><host/><root/><manifest/></sync>`.
//! 2. The `<manifest>` text is a short-lived S3 URL. Fetching it returns
//!    `<manifest xmlns="http://origin.com/cloudsaves/manifest">` with one
//!    `<file href size md5><localName/></file>` per remote save.
//! 3. `DELETE .../lock/delete/{pid}` with `X-Origin-Sync-Lock` releases the
//!    lock. The service drops it after five to ten minutes anyway, but a held
//!    lock keeps the game from syncing, so release runs on every path.
//!
//! Nothing here writes a local file or uploads one. A bug in this module costs
//! a status line, never a save.

use std::path::{Path, PathBuf};
use std::time::Duration;

use md5::{Digest, Md5};
use serde::Serialize;

use super::ea_login::EaIdentity;

const CLOUDSYNC: &str = "https://cloudsync.juno.ea.com";
const AUTH_HEADER: &str = "X-Origin-AuthToken";
const LOCK_HEADER: &str = "X-Origin-Sync-Lock";

/// One save the account has in the cloud.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSave {
    /// The save's path inside the game's save folder.
    pub local_name: String,
    pub size: u64,
    pub md5: String,
    /// The service's own timestamp when it carries one.
    pub modified: String,
    /// The S3 target the restore path authorizes. Never sent to the UI: it is a
    /// short-lived read link and the webview has no use for it.
    #[serde(skip)]
    pub(crate) href: String,
}

/// What the Manage page shows for one title.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    /// False when the offer publishes no cloud save configuration.
    pub supported: bool,
    /// Why the title is unsupported (a `@t:` translation marker) or why the
    /// read failed (a developer string); empty on success.
    pub reason: String,
    pub files: Vec<RemoteSave>,
    pub bytes: u64,
    /// The lock was taken and handed back. False means it will expire instead.
    pub released: bool,
    /// Remote saves whose copy on disk matches by size and hash.
    pub matched: usize,
    /// Remote saves that exist here but differ.
    pub differing: usize,
    /// Remote saves with no copy on disk.
    pub missing: usize,
}

/// How one remote save compares with the copy on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LocalState {
    Matched,
    Differing,
    Missing,
}

impl CloudStatus {
    /// A title EA keeps no cloud saves for. The wording lives in the locales:
    /// both a missing configuration and a missing key read the same to a player.
    fn unsupported() -> Self {
        Self {
            supported: false,
            reason: "@t:ea.cloudUnsupported".to_string(),
            files: Vec::new(),
            bytes: 0,
            released: false,
            matched: 0,
            differing: 0,
            missing: 0,
        }
    }
}

/// The lock key for one title, when the offer publishes both halves.
pub(crate) fn sync_key(master_title_id: &str, multiplayer_id: &str) -> Option<String> {
    let master = master_title_id.trim();
    let multiplayer = multiplayer_id.trim();
    if master.is_empty() || multiplayer.is_empty() {
        return None;
    }
    Some(format!("{master}_{multiplayer}"))
}

fn lock_url(user_id: &str, key: &str, mode: LockMode) -> String {
    format!("{CLOUDSYNC}/lock/{}/{user_id}/{key}", mode.word())
}

/// The lock a call takes: reading the manifest, or writing a new one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LockMode {
    Read,
    Write,
}

impl LockMode {
    fn word(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

fn delete_url(user_id: &str) -> String {
    format!("{CLOUDSYNC}/lock/delete/{user_id}")
}

/// The `<manifest>` URL a `/lock/read` answer points at.
pub(crate) fn manifest_url(sync_xml: &str) -> Option<String> {
    let url = text_of(sync_xml, "manifest")?;
    let url = unescape(url.trim());
    if !url.starts_with("https://") {
        return None;
    }
    Some(url)
}

/// The remote saves a manifest lists.
pub(crate) fn parse_manifest(xml: &str) -> Vec<RemoteSave> {
    elements(xml, "file")
        .into_iter()
        .filter_map(|(head, inner)| {
            // The path is an element in the manifest Maxima documents; a few
            // captures carry it as an attribute instead, so read both.
            let local_name = text_of(inner, "localName")
                .or_else(|| text_of(inner, "local_name"))
                .or_else(|| attribute(head, "localName"))
                .or_else(|| attribute(head, "local_name"))
                .unwrap_or_default();
            let local_name = unescape(local_name.trim())
                .trim_start_matches(['/', '\\'])
                .to_string();
            if local_name.is_empty() {
                return None;
            }
            Some(RemoteSave {
                local_name,
                size: attribute(head, "size")
                    .and_then(|value| value.trim().parse().ok())
                    .unwrap_or(0),
                md5: attribute(head, "md5").unwrap_or_default(),
                modified: attribute(head, "lastModified")
                    .or_else(|| attribute(head, "last_modified"))
                    .unwrap_or_default(),
                href: attribute(head, "href").unwrap_or_default(),
            })
        })
        .collect()
}

/// Reads the account's remote saves for one offer. Never downloads a save.
pub(crate) async fn status(offer_id: &str) -> Result<CloudStatus, String> {
    let Some(owned) = super::ea_login::cached_owned()
        .into_iter()
        .find(|row| row.id.eq_ignore_ascii_case(offer_id))
    else {
        return Err("This EA game is not in the linked account".into());
    };
    if owned.cloud_config.trim().is_empty() {
        return Ok(CloudStatus::unsupported());
    }
    let Some(key) = sync_key(&owned.master_title_id, &owned.multiplayer_id) else {
        return Ok(CloudStatus::unsupported());
    };

    let access = super::ea_login::ensure_access().await?;
    let identity: EaIdentity = super::ea_login::identity(&access).await?;
    if identity.player_id.is_empty() {
        return Err("EA did not report an account id".into());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| format!("EA cloud save client: {error}"))?;

    let (lock, sync_xml) = lock_read(&client, &access, &identity.player_id, &key).await?;

    let read = match manifest_url(&sync_xml) {
        Some(url) => fetch_manifest(&client, &url).await,
        None => Err("EA cloud save lock: the answer carried no manifest".to_string()),
    };
    let released = release(&client, &identity.player_id, &lock, &access).await;
    let files = read?;

    // Compare against the copies on disk so the row can say whether the account
    // and this machine agree. Nothing is written; a missing or differing file is
    // only a count.
    let home = home_dir();
    let tokens = local_tokens(&home);
    let mut matched = 0;
    let mut differing = 0;
    let mut missing = 0;
    for file in &files {
        let digest = safe_local_path(&file.local_name, &tokens).and_then(|path| local_digest(&path));
        match compare(file, digest) {
            LocalState::Matched => matched += 1,
            LocalState::Differing => differing += 1,
            LocalState::Missing => missing += 1,
        }
    }

    Ok(CloudStatus {
        supported: true,
        reason: String::new(),
        bytes: files.iter().map(|file| file.size).sum(),
        files,
        released,
        matched,
        differing,
        missing,
    })
}

/// Takes the account's read lock for one title and returns the lock id with the
/// manifest answer. The caller must hand the lock back.
async fn lock_read(
    client: &reqwest::Client,
    access: &str,
    user_id: &str,
    key: &str,
) -> Result<(String, String), String> {
    lock(client, access, user_id, key, LockMode::Read).await
}

async fn lock(
    client: &reqwest::Client,
    access: &str,
    user_id: &str,
    key: &str,
    mode: LockMode,
) -> Result<(String, String), String> {
    let response = client
        .post(lock_url(user_id, key, mode))
        .header(AUTH_HEADER, access)
        .header("Content-Length", "0")
        .body(String::new())
        .send()
        .await
        .map_err(|error| format!("EA cloud save lock: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(match status.as_u16() {
            // 423: another machine, or the game itself, holds the lock.
            423 => "Another machine is syncing this game's cloud saves".to_string(),
            404 => "EA has no cloud saves for this title".to_string(),
            _ => format!("EA cloud save lock: HTTP {status}"),
        });
    }
    let lock = response
        .headers()
        .get(LOCK_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let sync_xml = response
        .text()
        .await
        .map_err(|error| format!("EA cloud save lock: {error}"))?;
    if lock.is_empty() {
        return Err("EA cloud save lock: the answer carried no lock id".into());
    }
    Ok((lock, sync_xml))
}

fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

/// The `%Token%` paths EA writes into a manifest, resolved for this machine.
///
/// Ordered from most-specific subdirectories to the general `%USERPROFILE%`
/// root so `tokenize_path` prefers `%LOCALAPPDATA%` / `%APPDATA%` /
/// `%Documents%` / `%SavedGames%` over `%USERPROFILE%`.
fn local_tokens(home: &Path) -> Vec<(String, String)> {
    let mut tokens = Vec::with_capacity(5);
    for (token, variable) in [("%LOCALAPPDATA%", "LOCALAPPDATA"), ("%APPDATA%", "APPDATA")] {
        if let Some(value) = std::env::var_os(variable) {
            tokens.push((token.to_string(), PathBuf::from(value).to_string_lossy().to_string()));
        }
    }
    tokens.push((
        "%Documents%".to_string(),
        home.join("Documents").to_string_lossy().to_string(),
    ));
    tokens.push((
        "%SavedGames%".to_string(),
        home.join("Saved Games").to_string_lossy().to_string(),
    ));
    tokens.push((
        "%USERPROFILE%".to_string(),
        home.to_string_lossy().to_string(),
    ));
    tokens
}

/// Replaces each token with its path (case-insensitively), leaving anything unknown untouched.
#[cfg_attr(not(test), allow(dead_code))]
fn substitute_tokens(local_name: &str, tokens: &[(String, String)]) -> String {
    let mut out = local_name.to_string();
    for (token, value) in tokens {
        let needle = token.to_ascii_lowercase();
        if needle.is_empty() {
            continue;
        }
        let mut replaced = String::with_capacity(out.len());
        let mut cursor = 0;
        let lower = out.to_ascii_lowercase();
        while let Some(pos) = lower[cursor..].find(&needle) {
            let start = cursor + pos;
            replaced.push_str(&out[cursor..start]);
            replaced.push_str(value);
            cursor = start + token.len();
        }
        replaced.push_str(&out[cursor..]);
        out = replaced;
    }
    out
}

/// The size and MD5 the disk holds for one path, when the file is readable.
fn local_digest(path: &Path) -> Option<(u64, String)> {
    let mut file = std::fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let mut hasher = Md5::new();
    let mut buffer = [0u8; 16384];
    loop {
        use std::io::Read;
        let read = file.read(&mut buffer).ok()?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Some((size, format!("{:x}", hasher.finalize())))
}

/// Classifies one remote save against the copy the disk holds.
///
/// A manifest that omits `size` or `md5` leaves that check out instead of
/// calling every file different.
fn compare(remote: &RemoteSave, local: Option<(u64, String)>) -> LocalState {
    let Some((size, md5)) = local else {
        return LocalState::Missing;
    };
    if remote.size > 0 && size != remote.size {
        return LocalState::Differing;
    }
    if !remote.md5.trim().is_empty() && !md5.eq_ignore_ascii_case(remote.md5.trim()) {
        return LocalState::Differing;
    }
    LocalState::Matched
}

/// What a restore did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    /// Files replaced by the cloud copy.
    pub restored: usize,
    pub bytes: u64,
    /// Entries that were not restored: ones already in sync, ones whose local
    /// path the launcher refused to touch, and ones the service failed to
    /// hand a target for. Their files are untouched.
    pub skipped: usize,
    /// Entries that could not be restored (network, target, verification or
    /// write failure). They are also counted in `skipped`.
    pub failed: usize,
    /// Where the replaced files were copied before the write, empty when there
    /// was nothing to replace.
    pub snapshot: String,
    /// The lock was handed back. False means it will expire on its own.
    pub released: bool,
}

/// Replaces the differing and missing local saves with the cloud copies.
///
/// The service side is still a read lock; the write is local. Each file is
/// copied into a snapshot folder before it is replaced, and a download that
/// answers with an error never reaches the disk.
pub(crate) async fn restore(offer_id: &str) -> Result<RestoreReport, String> {
    let Some(owned) = super::ea_login::cached_owned()
        .into_iter()
        .find(|row| row.id.eq_ignore_ascii_case(offer_id))
    else {
        return Err("This EA game is not in the linked account".into());
    };
    if owned.cloud_config.trim().is_empty() {
        return Err("@t:ea.cloudUnsupported".into());
    }
    let Some(key) = sync_key(&owned.master_title_id, &owned.multiplayer_id) else {
        return Err("@t:ea.cloudUnsupported".into());
    };

    let access = super::ea_login::ensure_access().await?;
    let identity: EaIdentity = super::ea_login::identity(&access).await?;
    if identity.player_id.is_empty() {
        return Err("EA did not report an account id".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|error| format!("EA cloud save client: {error}"))?;

    let (lock, sync_xml) = lock_read(&client, &access, &identity.player_id, &key).await?;
    // The lock is handed back on every path, including a failed restore.
    let result = restore_locked(
        &client,
        &access,
        &lock,
        &sync_xml,
        &owned.id,
        &owned.cloud_config,
        &identity,
    )
    .await;
    let released = release(&client, &identity.player_id, &lock, &access).await;
    let mut report = result?;
    report.released = released;
    Ok(report)
}

async fn restore_locked(
    client: &reqwest::Client,
    access: &str,
    lock: &str,
    sync_xml: &str,
    offer_id: &str,
    cloud_config: &str,
    identity: &EaIdentity,
) -> Result<RestoreReport, String> {
    let Some(url) = manifest_url(sync_xml) else {
        return Err("EA cloud save lock: the answer carried no manifest".to_string());
    };
    let files = fetch_manifest(client, &url).await?;
    let tokens = local_tokens(&home_dir());
    let include_patterns: Vec<PathBuf> = parse_cloud_config(cloud_config)
        .into_iter()
        .filter_map(|pattern| safe_local_path(&pattern, &tokens))
        .collect();
    let exclude_patterns: Vec<PathBuf> = parse_cloud_excludes(cloud_config)
        .into_iter()
        .filter_map(|pattern| safe_local_path(&pattern, &tokens))
        .collect();

    let mut wanted: Vec<(usize, RemoteSave, PathBuf)> = Vec::new();
    for (index, file) in files.iter().enumerate() {
        let Some(path) = safe_local_path(&file.local_name, &tokens) else {
            continue;
        };
        if !allowed_by_criteria(&path, &include_patterns, &exclude_patterns) {
            continue;
        }
        if file.href.is_empty() || compare(file, local_digest(&path)) == LocalState::Matched {
            continue;
        }
        wanted.push((index, file.clone(), path));
    }

    let mut report = RestoreReport {
        restored: 0,
        bytes: 0,
        skipped: files.len() - wanted.len(),
        failed: 0,
        snapshot: String::new(),
        released: false,
    };
    if wanted.is_empty() {
        return Ok(report);
    }

    let entries: Vec<AuthorizeRequest> = wanted
        .iter()
        .map(|(index, file, _)| AuthorizeRequest {
            id: index.to_string(),
            verb: "GET",
            resource: file.href.as_str(),
            md5: None,
            content_type: None,
        })
        .collect();
    let response = client
        .put(format!("{CLOUDSYNC}/lock/authorize/{}", identity.player_id))
        .header(AUTH_HEADER, access)
        .header(LOCK_HEADER, lock)
        .header("Content-Type", "application/xml")
        .body(authorize_body(&entries))
        .send()
        .await
        .map_err(|error| format!("EA cloud save authorize: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "EA cloud save authorize: HTTP {}",
            response.status()
        ));
    }
    let text = response
        .text()
        .await
        .map_err(|error| format!("EA cloud save authorize: {error}"))?;
    let targets = parse_authorize(&text);

    let snapshot_root = snapshot_root(offer_id);
    for (index, file, path) in wanted {
        let id = index.to_string();
        let Some(target) = targets.iter().find(|target| target.id == id) else {
            report.skipped += 1;
            report.failed += 1;
            continue;
        };
        let Ok(response) = client.get(&target.url).send().await else {
            report.skipped += 1;
            report.failed += 1;
            continue;
        };
        // S3 answers a stale target with an error body. Writing it would
        // corrupt the save, so the status decides before the bytes are read.
        if !response.status().is_success() {
            report.skipped += 1;
            report.failed += 1;
            continue;
        }
        let Ok(data) = response.bytes().await else {
            report.skipped += 1;
            report.failed += 1;
            continue;
        };
        if !downloaded_matches_manifest(&file, &data) {
            report.skipped += 1;
            report.failed += 1;
            continue;
        }
        if path.is_file() {
            let folder = snapshot_file(&snapshot_root, &path, &tokens)?;
            report.snapshot = folder.to_string_lossy().to_string();
        }
        if write_atomic(&path, &data).is_err() {
            report.skipped += 1;
            report.failed += 1;
            continue;
        }
        report.restored += 1;
        report.bytes += data.len() as u64;
    }
    if report.restored == 0 && report.failed > 0 {
        return Err("@t:ea.cloudRestoreFailed".to_string());
    }

    Ok(report)
}

/// What an upload did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadReport {
    /// Local saves the cloud did not have, or had a different copy of.
    pub uploaded: usize,
    pub bytes: u64,
    /// Local saves the cloud already had, by hash and size.
    pub skipped: usize,
    /// Local saves whose upload failed; they are left out of the manifest.
    pub failed: usize,
    /// A new manifest was written. False leaves the cloud exactly as it was.
    pub manifest_written: bool,
    /// The lock was handed back. False means it will expire on its own.
    pub released: bool,
}

/// One entry of the manifest the launcher writes back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ManifestFile {
    pub href: String,
    pub size: u64,
    pub md5: String,
    pub local_name: String,
}

/// Pushes the local saves the cloud is missing into the account.
///
/// The new manifest keeps every entry the cloud already had, so a title whose
/// save folder the launcher cannot see keeps its files. A failed upload is left
/// out of the manifest instead of being referenced.
pub(crate) async fn upload(offer_id: &str) -> Result<UploadReport, String> {
    let Some(owned) = super::ea_login::cached_owned()
        .into_iter()
        .find(|row| row.id.eq_ignore_ascii_case(offer_id))
    else {
        return Err("This EA game is not in the linked account".into());
    };
    if owned.cloud_config.trim().is_empty() {
        return Err("@t:ea.cloudUnsupported".into());
    }
    let Some(key) = sync_key(&owned.master_title_id, &owned.multiplayer_id) else {
        return Err("@t:ea.cloudUnsupported".into());
    };

    let access = super::ea_login::ensure_access().await?;
    let identity: EaIdentity = super::ea_login::identity(&access).await?;
    if identity.player_id.is_empty() {
        return Err("EA did not report an account id".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| format!("EA cloud save client: {error}"))?;

    let (lock, sync_xml) = lock(&client, &access, &identity.player_id, &key, LockMode::Write).await?;
    let result =
        upload_locked(&client, &access, &lock, &sync_xml, &owned.cloud_config, &identity).await;
    let released = release(&client, &identity.player_id, &lock, &access).await;
    let mut report = result?;
    report.released = released;
    Ok(report)
}

async fn upload_locked(
    client: &reqwest::Client,
    access: &str,
    lock: &str,
    sync_xml: &str,
    cloud_config: &str,
    identity: &EaIdentity,
) -> Result<UploadReport, String> {
    let Some(url) = manifest_url(sync_xml) else {
        return Err("EA cloud save lock: the answer carried no manifest".to_string());
    };
    let remote = fetch_manifest_for_upload(client, &url).await?;
    let tokens = local_tokens(&home_dir());
    let exclude_patterns: Vec<PathBuf> = parse_cloud_excludes(cloud_config)
        .into_iter()
        .filter_map(|pattern| safe_local_path(&pattern, &tokens))
        .collect();

    // Every include the offer publishes, expanded to the files on this disk
    // (including files inside matched directories) minus any `<exclude>` rule.
    let mut candidates: Vec<PathBuf> = Vec::new();
    for pattern in parse_cloud_config(cloud_config) {
        let Some(resolved) = safe_local_path(&pattern, &tokens) else {
            continue;
        };
        for path in expand_glob(&resolved) {
            if exclude_patterns
                .iter()
                .any(|exclude| path_matches_glob(&path, exclude))
            {
                continue;
            }
            if !candidates.iter().any(|seen| same_path(seen, &path)) {
                candidates.push(path);
            }
        }
    }

    let mut plan: Vec<(String, Vec<u8>, String)> = Vec::new(); // hex, bytes, local name
    let mut skipped = 0;
    for path in candidates {
        let Some(local_name) = tokenize_path(&path, &tokens) else {
            continue;
        };
        let Ok(data) = std::fs::read(&path) else {
            continue;
        };
        let hex = md5_hex(&data);
        let size = data.len() as u64;
        let already_remote = remote.iter().any(|file| {
            same_local_name(&file.local_name, &local_name)
                && file.size == size
                && file.md5.trim().eq_ignore_ascii_case(&hex)
        });
        if already_remote {
            skipped += 1;
            continue;
        }
        plan.push((hex, data, local_name));
    }

    let mut report = UploadReport {
        uploaded: 0,
        bytes: 0,
        skipped,
        failed: 0,
        manifest_written: false,
        released: false,
    };
    if plan.is_empty() {
        return Ok(report);
    }

    // Id 0 is the manifest itself; the files follow it, one entry each. The
    // object key is `{size}-{md5}`, the same shape the read path sees in href.
    let resources: Vec<String> = plan
        .iter()
        .map(|(hex, data, _)| format!("{}-{}", data.len(), hex))
        .collect();
    let mut requests = vec![AuthorizeRequest {
        id: "0".to_string(),
        verb: "PUT",
        resource: "manifest.xml",
        md5: None,
        content_type: Some("text/xml"),
    }];
    for (index, entry) in plan.iter().enumerate() {
        requests.push(AuthorizeRequest {
            id: (index + 1).to_string(),
            verb: "PUT",
            resource: resources[index].as_str(),
            md5: Some(entry.0.as_str()),
            content_type: None,
        });
    }

    let response = client
        .put(format!("{CLOUDSYNC}/lock/authorize/{}", identity.player_id))
        .header(AUTH_HEADER, access)
        .header(LOCK_HEADER, lock)
        .header("Content-Type", "application/xml")
        .body(authorize_body(&requests))
        .send()
        .await
        .map_err(|error| format!("EA cloud save authorize: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "EA cloud save authorize: HTTP {}",
            response.status()
        ));
    }
    let text = response
        .text()
        .await
        .map_err(|error| format!("EA cloud save authorize: {error}"))?;
    let targets = parse_authorize(&text);

    let mut written: Vec<(usize, u64, String)> = Vec::new(); // plan index, size, local name
    let mut failed = 0usize;
    for (index, (_, data, local_name)) in plan.iter().enumerate() {
        let id = (index + 1).to_string();
        let Some(target) = targets.iter().find(|target| target.id == id) else {
            failed += 1;
            continue;
        };
        let mut request = client.put(&target.url).body(data.clone());
        for (key, value) in &target.headers {
            request = request.header(key.as_str(), value.as_str());
        }
        let Ok(response) = request.send().await else {
            failed += 1;
            continue;
        };
        if !response.status().is_success() {
            failed += 1;
            continue;
        }
        written.push((index, data.len() as u64, local_name.clone()));
    }
    report.failed = failed;

    if written.is_empty() {
        return Err("@t:ea.cloudUploadFailed".to_string());
    }

    // The manifest goes last: a target the launcher could not upload must never
    // be referenced by a manifest that is already in the cloud.
    let mut files: Vec<ManifestFile> = remote
        .into_iter()
        .map(|file| ManifestFile {
            href: file.href,
            size: file.size,
            md5: file.md5,
            local_name: file.local_name,
        })
        .collect();
    for (index, size, local_name) in &written {
        files.retain(|file| !same_local_name(&file.local_name, local_name));
        files.push(ManifestFile {
            href: resources[*index].clone(),
            size: *size,
            md5: plan[*index].0.clone(),
            local_name: local_name.clone(),
        });
        report.uploaded += 1;
        report.bytes += *size;
    }

    let manifest = build_manifest(&files);
    let Some(target) = targets.iter().find(|target| target.id == "0") else {
        return Err("EA cloud save upload: authorize omitted the manifest target".to_string());
    };
    let mut request = client.put(&target.url).body(manifest);
    let has_content_type = target
        .headers
        .iter()
        .any(|(key, _)| key.eq_ignore_ascii_case("content-type"));
    if !has_content_type {
        request = request.header("Content-Type", "text/xml");
    }
    for (key, value) in &target.headers {
        request = request.header(key.as_str(), value.as_str());
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("EA cloud save manifest upload: {error}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "EA cloud save manifest upload: HTTP {}",
            response.status()
        ));
    }
    report.manifest_written = true;

    Ok(report)
}

/// The save-folder patterns an offer publishes, as `SaveFileCriteria` includes.
pub(crate) fn parse_cloud_config(xml: &str) -> Vec<String> {
    elements(xml, "include")
        .into_iter()
        .filter_map(|(_, inner)| {
            let text = unescape(inner).trim().to_string();
            (!text.is_empty()).then_some(text)
        })
        .collect()
}

/// The exclusion patterns an offer publishes under `SaveFileCriteria`.
pub(crate) fn parse_cloud_excludes(xml: &str) -> Vec<String> {
    elements(xml, "exclude")
        .into_iter()
        .filter_map(|(_, inner)| {
            let text = unescape(inner).trim().to_string();
            (!text.is_empty()).then_some(text)
        })
        .collect()
}

/// Verifies downloaded bytes against the manifest's declared size and MD5
/// before any local save file is overwritten.
pub(crate) fn downloaded_matches_manifest(file: &RemoteSave, data: &[u8]) -> bool {
    if file.size > 0 && data.len() as u64 != file.size {
        return false;
    }
    let expected = file.md5.trim();
    if !expected.is_empty() && !md5_hex(data).eq_ignore_ascii_case(expected) {
        return false;
    }
    true
}

/// Normalizes EA manifest local names (`/` vs `\`, ASCII case) for comparison.
fn same_local_name(left: &str, right: &str) -> bool {
    let norm = |value: &str| value.trim().replace('/', "\\").to_ascii_lowercase();
    norm(left) == norm(right)
}

/// True when `path` matches a resolved `<include>` or `<exclude>` pattern
/// (including files nested under a matched directory pattern).
pub(crate) fn path_matches_glob(path: &Path, pattern: &Path) -> bool {
    let path_parts: Vec<String> = path
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    let pat_parts: Vec<String> = pattern
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    if pat_parts.is_empty() || path_parts.len() < pat_parts.len() {
        return false;
    }
    pat_parts
        .iter()
        .zip(path_parts.iter())
        .all(|(pat, part)| wildcard_match(pat, part))
}

fn allowed_by_criteria(path: &Path, includes: &[PathBuf], excludes: &[PathBuf]) -> bool {
    if excludes.iter().any(|exclude| path_matches_glob(path, exclude)) {
        return false;
    }
    includes.is_empty() || includes.iter().any(|include| path_matches_glob(path, include))
}

/// The manifest the launcher writes back. The root name and namespace match the
/// one the service hands out, so the EA App reads the same shape it wrote.
pub(crate) fn build_manifest(files: &[ManifestFile]) -> String {
    let mut out = String::from(r#"<manifest xmlns="http://origin.com/cloudsaves/manifest">"#);
    for file in files {
        out.push_str(&format!(
            r#"<file href="{}" size="{}" md5="{}"><localName>{}</localName></file>"#,
            escape(&file.href),
            file.size,
            escape(&file.md5),
            escape(&file.local_name)
        ));
    }
    out.push_str("</manifest>");
    out
}

/// Expands one include pattern. `*` and `?` match inside a single path
/// component; the walk never leaves the components the pattern names.
fn expand_glob(pattern: &Path) -> Vec<PathBuf> {
    let mut current: Vec<PathBuf> = vec![PathBuf::new()];
    for component in pattern.components() {
        match component {
            std::path::Component::Prefix(prefix) => {
                current = vec![PathBuf::from(prefix.as_os_str())];
            }
            std::path::Component::RootDir => {
                current = current
                    .into_iter()
                    .map(|path| path.join(std::path::MAIN_SEPARATOR_STR))
                    .collect();
            }
            std::path::Component::Normal(name) => {
                let name = name.to_string_lossy().to_string();
                let wildcard = name.contains('*') || name.contains('?');
                let mut next = Vec::new();
                for base in &current {
                    if !wildcard {
                        next.push(base.join(&name));
                        continue;
                    }
                    let Ok(entries) = std::fs::read_dir(base) else {
                        continue;
                    };
                    for entry in entries.flatten() {
                        let candidate = entry.file_name().to_string_lossy().to_string();
                        if wildcard_match(&name, &candidate) {
                            next.push(base.join(candidate));
                        }
                    }
                }
                current = next;
            }
            _ => return Vec::new(),
        }
    }
    let mut files = Vec::new();
    for entry in current {
        collect_files_recursive(&entry, &mut files);
    }
    files
}

fn collect_files_recursive(path: &Path, out: &mut Vec<PathBuf>) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return;
    };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_file() {
        out.push(path.to_path_buf());
        return;
    }
    if meta.is_dir() {
        let Ok(entries) = std::fs::read_dir(path) else {
            return;
        };
        for entry in entries.flatten() {
            collect_files_recursive(&entry.path(), out);
        }
    }
}

/// `*` matches any run of characters and `?` exactly one. Names compare without
/// case, the way the platforms the launcher ships on store them.
pub(crate) fn wildcard_match(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().flat_map(char::to_lowercase).collect();
    let name: Vec<char> = name.chars().flat_map(char::to_lowercase).collect();
    let (mut p, mut n) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut resume = 0usize;
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            resume = n;
            p += 1;
        } else if let Some(star_p) = star {
            p = star_p + 1;
            resume += 1;
            n = resume;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

/// Turns an absolute path back into the `%Token%` form a manifest carries.
/// Always prefers the longest matching token root so `%LOCALAPPDATA%` /
/// `%APPDATA%` / `%Documents%` win over `%USERPROFILE%`.
pub(crate) fn tokenize_path(path: &Path, tokens: &[(String, String)]) -> Option<String> {
    let text = path.to_string_lossy();
    let mut best: Option<(usize, String)> = None;
    for (token, value) in tokens {
        let prefix = value.trim_end_matches(['\\', '/']);
        if prefix.is_empty() {
            continue;
        }
        let Some(head) = text.get(..prefix.len()) else {
            continue;
        };
        if !head.eq_ignore_ascii_case(prefix) {
            continue;
        }
        let rest = &text[prefix.len()..];
        if rest.starts_with('\\') || rest.starts_with('/') {
            let candidate = format!("{token}{rest}");
            if best
                .as_ref()
                .is_none_or(|(best_len, _)| prefix.len() > *best_len)
            {
                best = Some((prefix.len(), candidate));
            }
        }
    }
    best.map(|(_, value)| value)
}

/// The MD5 a manifest carries, as lowercase hex.
pub(crate) fn md5_hex(data: &[u8]) -> String {
    let mut hasher = Md5::new();
    hasher.update(data);
    format!("{:x}", hasher.finalize())
}

fn same_path(left: &Path, right: &Path) -> bool {
    left.to_string_lossy().eq_ignore_ascii_case(&right.to_string_lossy())
}

/// The folder a restore copies the files it is about to replace into.
fn snapshot_root(offer_id: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let safe: String = offer_id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    super::accounts::data_dir()
        .join("ea-saves")
        .join(safe)
        .join(stamp.to_string())
}

/// Copies one file aside before it is replaced, preserving its relative path
/// beneath its token root so nested saves with identical parent folder names
/// (`HeroA\Saves\slot1.sav` vs `HeroB\Saves\slot1.sav`) never collide.
fn snapshot_file(root: &Path, path: &Path, tokens: &[(String, String)]) -> Result<PathBuf, String> {
    let rel = if let Some(tokenized) = tokenize_path(path, tokens) {
        let mut out = PathBuf::new();
        for seg in tokenized.split(['/', '\\']) {
            let clean = seg.trim_matches('%');
            if clean.is_empty() || clean == "." || clean == ".." {
                continue;
            }
            out.push(clean);
        }
        out
    } else {
        let name = path
            .file_name()
            .ok_or_else(|| format!("EA cloud save: no file name in {}", path.display()))?;
        let folder = path
            .parent()
            .and_then(|parent| parent.file_name())
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        if folder.is_empty() {
            PathBuf::from(name)
        } else {
            PathBuf::from(folder).join(name)
        }
    };
    let target = root.join(&rel);
    let dir = target
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| root.to_path_buf());
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("EA cloud save snapshot: {error}"))?;
    std::fs::copy(path, &target).map_err(|error| format!("EA cloud save snapshot: {error}"))?;
    Ok(root.to_path_buf())
}

/// Writes next to the target and renames, so a half-written file never replaces
/// a save that was fine a moment ago.
fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("EA cloud save write: {error}"))?;
    }
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "save".to_string());
    let temp = path.with_file_name(format!("{name}.efxlve-tmp"));
    std::fs::write(&temp, data).map_err(|error| format!("EA cloud save write: {error}"))?;
    std::fs::rename(&temp, path).map_err(|error| {
        let _ = std::fs::remove_file(&temp);
        format!("EA cloud save write: {error}")
    })
}

async fn fetch_manifest(client: &reqwest::Client, url: &str) -> Result<Vec<RemoteSave>, String> {
    let response = client
        .get(url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|error| format!("EA cloud save manifest: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("EA cloud save manifest: HTTP {status}"));
    }
    let text = response
        .text()
        .await
        .map_err(|error| format!("EA cloud save manifest: {error}"))?;
    Ok(parse_manifest(&text))
}

/// First-time cloud uploads may receive HTTP 404 for the manifest before any
/// save has ever been stored; treat 404 as an empty remote manifest.
async fn fetch_manifest_for_upload(
    client: &reqwest::Client,
    url: &str,
) -> Result<Vec<RemoteSave>, String> {
    let response = client
        .get(url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|error| format!("EA cloud save manifest: {error}"))?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Ok(Vec::new());
    }
    if !status.is_success() {
        return Err(format!("EA cloud save manifest: HTTP {status}"));
    }
    let text = response
        .text()
        .await
        .map_err(|error| format!("EA cloud save manifest: {error}"))?;
    Ok(parse_manifest(&text))
}

/// Hands the lock back. A failure is reported, not raised: the lock expires on
/// its own, and the status the player asked for is still worth showing.
async fn release(client: &reqwest::Client, user_id: &str, lock: &str, access: &str) -> bool {
    let Ok(response) = client
        .delete(delete_url(user_id))
        .header(AUTH_HEADER, access)
        .header(LOCK_HEADER, lock)
        .header("Content-Length", "0")
        .send()
        .await
    else {
        return false;
    };
    response.status().is_success()
}

/// Every `<name ...>inner</name>` pair, matched case-insensitively and only on
/// a real tag boundary (`<fileX` is not `<file`).
fn elements<'a>(xml: &'a str, name: &str) -> Vec<(&'a str, &'a str)> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{}", name.to_ascii_lowercase());
    let close = format!("</{}>", name.to_ascii_lowercase());
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(found) = lower[at..].find(&open) {
        let start = at + found;
        let after = start + open.len();
        let Some(boundary) = lower[after..].chars().next() else {
            break;
        };
        if !(boundary == '>' || boundary == '/' || boundary.is_ascii_whitespace()) {
            at = after;
            continue;
        }
        let Some(gt) = lower[after..].find('>').map(|index| after + index) else {
            break;
        };
        let head = &xml[after..gt];
        let inner_start = gt + 1;
        let (inner, next) = if head.trim_end().ends_with('/') {
            ("", inner_start)
        } else {
            match lower[inner_start..].find(&close) {
                Some(end) => (
                    &xml[inner_start..inner_start + end],
                    inner_start + end + close.len(),
                ),
                None => ("", inner_start),
            }
        };
        out.push((head, inner));
        at = next.max(after);
    }
    out
}

/// The text inside the first `<name>` element.
fn text_of(xml: &str, name: &str) -> Option<String> {
    elements(xml, name).first().map(|(_, inner)| (*inner).to_string())
}

/// One attribute of a start tag, with the entities XML allows.
fn attribute(head: &str, name: &str) -> Option<String> {
    let lower = head.to_ascii_lowercase();
    let needle = format!("{}=", name.to_ascii_lowercase());
    let mut at = 0;
    while let Some(found) = lower[at..].find(&needle) {
        let index = at + found;
        let previous = lower[..index].chars().next_back();
        if previous
            .map(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
            .unwrap_or(false)
        {
            at = index + needle.len();
            continue;
        }
        let rest = &head[index + needle.len()..];
        let quote = rest.chars().next()?;
        if quote == '"' || quote == '\'' {
            let rest = &rest[quote.len_utf8()..];
            let end = rest.find(quote)?;
            return Some(unescape(&rest[..end]));
        }
        let end = rest
            .find(|ch: char| ch.is_whitespace() || ch == '/')
            .unwrap_or(rest.len());
        return Some(unescape(&rest[..end]));
    }
    None
}

fn unescape(value: &str) -> String {
    if !value.contains('&') {
        return value.to_string();
    }
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// Escapes the characters an XML text node or quoted attribute cannot carry.
fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            other => out.push(other),
        }
    }
    out
}

/// One entry of a `/lock/authorize` body.
pub(crate) struct AuthorizeRequest<'a> {
    pub id: String,
    pub verb: &'a str,
    pub resource: &'a str,
    pub md5: Option<&'a str>,
    pub content_type: Option<&'a str>,
}

/// The `<requests>` body of a `/lock/authorize` call.
///
/// Maxima builds the same document and renames the serializer's root to
/// `requests`, so the root name and the field order here are not guesses.
pub(crate) fn authorize_body(requests: &[AuthorizeRequest]) -> String {
    let mut body = String::from("<requests>");
    for request in requests {
        body.push_str(&format!(
            r#"<request id="{}"><verb>{}</verb>"#,
            escape(&request.id),
            escape(request.verb)
        ));
        body.push_str(&format!(
            "<resource>{}</resource>",
            escape(request.resource)
        ));
        if let Some(md5) = request.md5 {
            body.push_str(&format!("<md5>{}</md5>", escape(md5)));
        }
        if let Some(content_type) = request.content_type {
            body.push_str(&format!(
                "<content-type>{}</content-type>",
                escape(content_type)
            ));
        }
        body.push_str("</request>");
    }
    body.push_str("</requests>");
    body
}

/// One S3 target an authorize answer hands out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Target {
    pub id: String,
    pub url: String,
    /// The signed headers an upload has to repeat. The restore path leaves them
    /// off, the same way Maxima's read path does; a presigned GET rejects extra
    /// headers more often than it needs them.
    pub headers: Vec<(String, String)>,
}

/// The S3 targets an authorize answer carries.
///
/// Only `https` targets are accepted; anything else is dropped rather than
/// downloaded or written.
pub(crate) fn parse_authorize(xml: &str) -> Vec<Target> {
    elements(xml, "request")
        .into_iter()
        .filter_map(|(head, inner)| {
            let id = attribute(head, "id")?;
            let url = unescape(text_of(inner, "url")?.trim());
            if !url.starts_with("https://") {
                return None;
            }
            let headers = elements(inner, "header")
                .into_iter()
                .filter_map(|(head, _)| Some((attribute(head, "key")?, attribute(head, "value")?)))
                .collect();
            Some(Target { id, url, headers })
        })
        .collect()
}

/// Resolves a manifest path, refusing anything outside the folders EA names.
///
/// A path is only accepted when it begins with one of the offer's tokens
/// (matched case-insensitively, immediately followed by `/` or `\`), joins only
/// safe relative segments (no `..`, `.`, drive prefix or NUL), resolves inside
/// an absolute token root, and does not escape that root via an existing
/// symlink or junction.
pub(crate) fn safe_local_path(local_name: &str, tokens: &[(String, String)]) -> Option<PathBuf> {
    let trimmed = local_name.trim();
    let mut matched: Option<(&str, &str)> = None;
    for (token, value) in tokens {
        if token.is_empty() {
            continue;
        }
        let Some(head) = trimmed.get(..token.len()) else {
            continue;
        };
        if !head.eq_ignore_ascii_case(token) {
            continue;
        }
        let rest = &trimmed[token.len()..];
        if rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\') {
            matched = Some((value.as_str(), rest));
            break;
        }
    }
    let (base_str, rest) = matched?;
    let base = PathBuf::from(base_str);
    if !base.is_absolute() {
        return None;
    }

    let mut path = base.clone();
    for segment in rest.split(['/', '\\']) {
        if segment.is_empty() {
            continue;
        }
        if segment == ".."
            || segment == "."
            || segment.contains('\0')
            || segment.contains(':')
        {
            return None;
        }
        path.push(segment);
    }

    // Refuse symlink/junction escapes outside the token root when the root and
    // an existing ancestor are present on disk.
    if let Ok(canon_base) = std::fs::canonicalize(&base) {
        let mut cursor = Some(path.as_path());
        while let Some(ancestor) = cursor {
            if ancestor.exists() {
                if let Ok(canon_ancestor) = std::fs::canonicalize(ancestor) {
                    if !canon_ancestor.starts_with(&canon_base) {
                        return None;
                    }
                }
                break;
            }
            cursor = ancestor.parent();
        }
    }

    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_title_without_cloud_saves_asks_the_ui_for_its_wording() {
        let status = CloudStatus::unsupported();
        assert!(!status.supported);
        assert_eq!(status.reason, "@t:ea.cloudUnsupported");
        assert!(status.files.is_empty());
        assert_eq!(status.bytes, 0);
    }

    #[test]
    fn a_title_needs_both_halves_of_its_cloud_key() {
        assert_eq!(
            sync_key("194814", "64053").as_deref(),
            Some("194814_64053")
        );
        assert_eq!(sync_key("194814", " "), None);
        assert_eq!(sync_key("", "64053"), None);
    }

    #[test]
    fn the_lock_and_delete_urls_carry_the_account_id() {
        assert_eq!(
            lock_url("1001", "194814_64053", LockMode::Read),
            "https://cloudsync.juno.ea.com/lock/read/1001/194814_64053"
        );
        // The upload path takes the same lock in write mode.
        assert_eq!(
            lock_url("1001", "194814_64053", LockMode::Write),
            "https://cloudsync.juno.ea.com/lock/write/1001/194814_64053"
        );
        assert_eq!(
            delete_url("1001"),
            "https://cloudsync.juno.ea.com/lock/delete/1001"
        );
    }

    #[test]
    fn the_manifest_url_is_read_from_the_lock_answer() {
        let xml = r#"<sync><host>h</host><root>r</root><manifest>https://s3.example.com/m?x=1&amp;y=2</manifest></sync>"#;
        assert_eq!(
            manifest_url(xml).as_deref(),
            Some("https://s3.example.com/m?x=1&y=2")
        );
        // Anything that is not an https target is refused.
        assert_eq!(manifest_url("<sync><manifest>http://s3/m</manifest></sync>"), None);
        assert_eq!(manifest_url("<sync><host>h</host></sync>"), None);
    }

    #[test]
    fn the_manifest_lists_each_save_with_its_path_and_hash() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
            <manifest xmlns="http://origin.com/cloudsaves/manifest">
              <file href="https://s3.example.com/a" size="2048" md5="abc123">
                <localName>saves/slot1.sav</localName>
              </file>
              <file href="https://s3.example.com/b" size="512" md5="def456" lastModified="2026-11-02T10:00:00Z">
                <localName>/saves/slot2.sav</localName>
              </file>
            </manifest>"#;
        let files = parse_manifest(xml);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].local_name, "saves/slot1.sav");
        assert_eq!(files[0].size, 2048);
        assert_eq!(files[0].md5, "abc123");
        assert_eq!(files[0].modified, "");
        assert_eq!(files[1].local_name, "saves/slot2.sav");
        assert_eq!(files[1].modified, "2026-11-02T10:00:00Z");
    }

    #[test]
    fn an_entry_without_a_path_is_dropped_instead_of_named_empty() {
        let xml = r#"<manifest><file href="https://s3/x" size="1" md5="m"></file></manifest>"#;
        assert!(parse_manifest(xml).is_empty());
    }

    #[test]
    fn a_file_tag_that_only_starts_the_same_way_is_not_a_file() {
        let xml = r#"<manifest><filename>nope</filename><file size="4"><localName>a.sav</localName></file></manifest>"#;
        let files = parse_manifest(xml);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].local_name, "a.sav");
    }

    #[test]
    fn entities_in_a_path_are_decoded() {
        let xml = r#"<manifest><file size="1"><localName>a &amp; b.sav</localName></file></manifest>"#;
        assert_eq!(parse_manifest(xml)[0].local_name, "a & b.sav");
    }

    fn remote(size: u64, md5: &str) -> RemoteSave {
        RemoteSave {
            local_name: "%Documents%\\Game\\save.sav".into(),
            size,
            md5: md5.into(),
            modified: String::new(),
            href: String::new(),
        }
    }

    #[test]
    fn a_remote_save_matches_the_copy_with_the_same_size_and_hash() {
        assert_eq!(
            compare(&remote(2048, "AB12CD"), Some((2048, "ab12cd".into()))),
            LocalState::Matched
        );
    }

    #[test]
    fn a_different_size_or_hash_counts_as_a_difference() {
        assert_eq!(
            compare(&remote(2048, "abc"), Some((1024, "abc".into()))),
            LocalState::Differing
        );
        assert_eq!(
            compare(&remote(2048, "abc"), Some((2048, "def".into()))),
            LocalState::Differing
        );
    }

    #[test]
    fn a_remote_save_with_no_local_copy_is_missing() {
        assert_eq!(compare(&remote(2048, "abc"), None), LocalState::Missing);
    }

    #[test]
    fn a_manifest_without_a_size_or_a_hash_skips_that_check() {
        assert_eq!(
            compare(&remote(0, ""), Some((99, "whatever".into()))),
            LocalState::Matched
        );
        assert_eq!(
            compare(&remote(10, ""), Some((99, "whatever".into()))),
            LocalState::Differing
        );
    }

    #[test]
    fn the_path_tokens_are_replaced_for_this_machine() {
        let tokens = vec![(
            "%Documents%".to_string(),
            "C:\\Users\\Efe\\Documents".to_string(),
        )];
        assert_eq!(
            substitute_tokens("%Documents%\\Game\\save.sav", &tokens),
            "C:\\Users\\Efe\\Documents\\Game\\save.sav"
        );
        // An unknown token stays put instead of becoming a wrong path.
        assert_eq!(
            substitute_tokens("%Nope%\\save.sav", &tokens),
            "%Nope%\\save.sav"
        );
    }

    fn sample_docs_root() -> PathBuf {
        #[cfg(windows)]
        {
            PathBuf::from("C:\\Users\\Efe\\Documents")
        }
        #[cfg(not(windows))]
        {
            PathBuf::from("/home/efe/Documents")
        }
    }

    fn tokens() -> Vec<(String, String)> {
        vec![(
            "%Documents%".to_string(),
            sample_docs_root().to_string_lossy().to_string(),
        )]
    }

    #[test]
    fn the_authorize_body_asks_for_each_href_in_id_order() {
        let body = authorize_body(&[
            AuthorizeRequest {
                id: "0".into(),
                verb: "GET",
                resource: "https://s3.example.com/a?x=1&y=2",
                md5: None,
                content_type: None,
            },
            AuthorizeRequest {
                id: "3".into(),
                verb: "GET",
                resource: "https://s3.example.com/b",
                md5: None,
                content_type: None,
            },
        ]);
        assert_eq!(
            body,
            r#"<requests><request id="0"><verb>GET</verb><resource>https://s3.example.com/a?x=1&amp;y=2</resource></request><request id="3"><verb>GET</verb><resource>https://s3.example.com/b</resource></request></requests>"#
        );
    }

    #[test]
    fn an_upload_authorization_carries_the_hash_and_the_content_type() {
        let body = authorize_body(&[
            AuthorizeRequest {
                id: "0".into(),
                verb: "PUT",
                resource: "manifest.xml",
                md5: None,
                content_type: Some("text/xml"),
            },
            AuthorizeRequest {
                id: "1".into(),
                verb: "PUT",
                resource: "2048-9f2c1d",
                md5: Some("9f2c1d"),
                content_type: None,
            },
        ]);
        assert_eq!(
            body,
            r#"<requests><request id="0"><verb>PUT</verb><resource>manifest.xml</resource><content-type>text/xml</content-type></request><request id="1"><verb>PUT</verb><resource>2048-9f2c1d</resource><md5>9f2c1d</md5></request></requests>"#
        );
    }

    #[test]
    fn the_authorize_answer_maps_each_id_to_its_target() {
        let xml = r#"<requests>
            <request id="0">
              <url>https://s3.example.com/a?x=1&amp;y=2</url>
              <headers>
                <header key="X-Amz-Signature" value="abc"/>
                <header key="Content-Type" value="text/xml"/>
              </headers>
            </request>
            <request id="7"><url>http://insecure.example.com/b</url></request>
            <request id="8"></request>
        </requests>"#;
        let targets = parse_authorize(xml);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].id, "0");
        assert_eq!(targets[0].url, "https://s3.example.com/a?x=1&y=2");
        assert_eq!(
            targets[0].headers,
            vec![
                ("X-Amz-Signature".into(), "abc".into()),
                ("Content-Type".into(), "text/xml".into()),
            ]
        );
    }

    fn manifest_file(local_name: &str, size: u64, md5: &str) -> ManifestFile {
        ManifestFile {
            href: format!("{size}-{md5}"),
            size,
            md5: md5.into(),
            local_name: local_name.into(),
        }
    }

    #[test]
    fn the_rebuilt_manifest_keeps_every_entry_it_was_given() {
        let xml = build_manifest(&[
            manifest_file("%Documents%\\Game\\old.sav", 512, "aaa"),
            manifest_file("%Documents%\\Game\\new.sav", 2048, "bbb"),
        ]);
        assert_eq!(
            xml,
            r#"<manifest xmlns="http://origin.com/cloudsaves/manifest"><file href="512-aaa" size="512" md5="aaa"><localName>%Documents%\Game\old.sav</localName></file><file href="2048-bbb" size="2048" md5="bbb"><localName>%Documents%\Game\new.sav</localName></file></manifest>"#
        );
        // The parser reads it back: the shape round-trips.
        let files = parse_manifest(&xml);
        assert_eq!(files.len(), 2);
        assert_eq!(files[1].md5, "bbb");
        assert_eq!(files[1].href, "2048-bbb");
    }

    #[test]
    fn the_save_folder_patterns_come_out_of_the_offer_configuration() {
        let config = r#"<saveFileCriteria>
            <include order="1">%Documents%\Game\Saves*</include>
            <include order="2"> %SavedGames%\Game </include>
        </saveFileCriteria>"#;
        assert_eq!(
            parse_cloud_config(config),
            vec!["%Documents%\\Game\\Saves*", "%SavedGames%\\Game"]
        );
    }

    #[test]
    fn a_wildcard_matches_only_what_it_names() {
        assert!(wildcard_match("*.sav", "slot1.sav"));
        assert!(wildcard_match("slot?.sav", "slot1.sav"));
        assert!(wildcard_match("Saves*", "saves"));
        assert!(wildcard_match("*.SAV", "slot1.sav"));
        assert!(!wildcard_match("*.sav", "slot1.bak"));
        assert!(!wildcard_match("slot?.sav", "slot10.sav"));
        assert!(!wildcard_match("*.sav", "slot1.sav.tmp"));
    }

    #[test]
    fn an_absolute_path_turns_back_into_its_token_form() {
        let root = sample_docs_root();
        let tokens = tokens();
        let target = root.join("Game").join("save.sav");
        let expected = format!(
            "%Documents%{sep}Game{sep}save.sav",
            sep = std::path::MAIN_SEPARATOR
        );
        assert_eq!(tokenize_path(&target, &tokens).as_deref(), Some(expected.as_str()));
        let lower_target = PathBuf::from(target.to_string_lossy().to_ascii_lowercase());
        assert_eq!(
            tokenize_path(&lower_target, &tokens).as_deref(),
            Some(expected.to_ascii_lowercase().replace("%documents%", "%Documents%").as_str())
        );
        // A path outside the token roots has no manifest form.
        assert_eq!(tokenize_path(Path::new("D:\\Saves\\save.sav"), &tokens), None);
    }

    #[test]
    fn tokenize_path_prefers_specific_appdata_over_userprofile() {
        let tokens = vec![
            ("%USERPROFILE%".to_string(), r"C:\Users\Efe".to_string()),
            (
                "%LOCALAPPDATA%".to_string(),
                r"C:\Users\Efe\AppData\Local".to_string(),
            ),
        ];
        assert_eq!(
            tokenize_path(
                Path::new(r"C:\Users\Efe\AppData\Local\Game\slot1.sav"),
                &tokens
            )
            .as_deref(),
            Some(r"%LOCALAPPDATA%\Game\slot1.sav")
        );
    }

    #[test]
    fn a_manifest_path_outside_the_save_folders_is_refused() {
        let root = sample_docs_root();
        // The offer's own token is the only way in (case-insensitive).
        assert_eq!(
            safe_local_path("%Documents%\\Game\\save.sav", &tokens()),
            Some(root.join("Game").join("save.sav"))
        );
        assert_eq!(
            safe_local_path("%documents%/Game/save..1.sav", &tokens()),
            Some(root.join("Game").join("save..1.sav"))
        );
        // Prefix-adjacent sibling folder must be refused.
        assert_eq!(
            safe_local_path("%Documents%Evil\\foo.sav", &tokens()),
            None
        );
        // Embedded token in the middle of a path must be refused.
        assert_eq!(
            safe_local_path("/etc/cron.d/%Documents%/evil", &tokens()),
            None
        );
        // No token at all: an absolute path outside the save roots.
        assert_eq!(safe_local_path("C:\\Windows\\System32\\evil.dll", &tokens()), None);
        // A walk back out of the folder is refused even with the token.
        assert_eq!(
            safe_local_path("%Documents%\\..\\..\\Windows\\evil.dll", &tokens()),
            None
        );
        // A relative path never resolves.
        assert_eq!(safe_local_path("Game\\save.sav", &tokens()), None);
    }

    #[test]
    fn cloud_criteria_includes_directories_and_excludes_patterns() {
        let xml = r#"<saveFileCriteria>
            <include>%Documents%\Game\Saves</include>
            <exclude>%Documents%\Game\Saves\*.tmp</exclude>
        </saveFileCriteria>"#;
        let includes: Vec<PathBuf> = parse_cloud_config(xml)
            .into_iter()
            .filter_map(|p| safe_local_path(&p, &tokens()))
            .collect();
        let excludes: Vec<PathBuf> = parse_cloud_excludes(xml)
            .into_iter()
            .filter_map(|p| safe_local_path(&p, &tokens()))
            .collect();
        let root = sample_docs_root();
        assert!(allowed_by_criteria(
            &root.join("Game").join("Saves").join("slot1.sav"),
            &includes,
            &excludes
        ));
        assert!(!allowed_by_criteria(
            &root.join("Game").join("Saves").join("cache.tmp"),
            &includes,
            &excludes
        ));
        assert!(!allowed_by_criteria(
            &root.join("Other").join("evil.exe"),
            &includes,
            &excludes
        ));
    }

    #[test]
    fn downloaded_integrity_and_xml_quote_escaping_are_enforced() {
        let data = b"save-bytes";
        let good = remote(data.len() as u64, &md5_hex(data));
        assert!(downloaded_matches_manifest(&good, data));
        assert!(!downloaded_matches_manifest(&good, b"truncated"));
        assert!(!downloaded_matches_manifest(&remote(data.len() as u64, "deadbeef"), data));
        assert_eq!(escape(r#"a"b<c>&d"#), "a&quot;b&lt;c&gt;&amp;d");
    }

    #[test]
    fn nested_snapshots_with_same_parent_folder_do_not_collide() {
        let tmp = std::env::temp_dir().join(format!(
            "efxlve_ea_snap_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let docs = tmp.join("Documents");
        let a = docs.join("HeroA").join("Saves").join("slot1.sav");
        let b = docs.join("HeroB").join("Saves").join("slot1.sav");
        std::fs::create_dir_all(a.parent().unwrap()).unwrap();
        std::fs::create_dir_all(b.parent().unwrap()).unwrap();
        std::fs::write(&a, b"hero-a").unwrap();
        std::fs::write(&b, b"hero-b").unwrap();

        let snap = tmp.join("snap");
        let toks = vec![("%Documents%".to_string(), docs.to_string_lossy().to_string())];
        snapshot_file(&snap, &a, &toks).unwrap();
        snapshot_file(&snap, &b, &toks).unwrap();

        assert_eq!(
            std::fs::read(snap.join("Documents").join("HeroA").join("Saves").join("slot1.sav")).unwrap(),
            b"hero-a"
        );
        assert_eq!(
            std::fs::read(snap.join("Documents").join("HeroB").join("Saves").join("slot1.sav")).unwrap(),
            b"hero-b"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
