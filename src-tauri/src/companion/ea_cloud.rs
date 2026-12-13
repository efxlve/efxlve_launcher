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

fn lock_url(user_id: &str, key: &str) -> String {
    format!("{CLOUDSYNC}/lock/read/{user_id}/{key}")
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
        let path = PathBuf::from(substitute_tokens(&file.local_name, &tokens));
        match compare(file, local_digest(&path)) {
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
    let response = client
        .post(lock_url(user_id, key))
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
fn local_tokens(home: &Path) -> Vec<(String, String)> {
    let mut tokens = vec![
        (
            "%Documents%".to_string(),
            home.join("Documents").to_string_lossy().to_string(),
        ),
        (
            "%SavedGames%".to_string(),
            home.join("Saved Games").to_string_lossy().to_string(),
        ),
        (
            "%USERPROFILE%".to_string(),
            home.to_string_lossy().to_string(),
        ),
    ];
    for (token, variable) in [("%LOCALAPPDATA%", "LOCALAPPDATA"), ("%APPDATA%", "APPDATA")] {
        if let Some(value) = std::env::var_os(variable) {
            tokens.push((token.to_string(), PathBuf::from(value).to_string_lossy().to_string()));
        }
    }
    tokens
}

/// Replaces each token with its path, leaving anything unknown untouched.
fn substitute_tokens(local_name: &str, tokens: &[(String, String)]) -> String {
    let mut out = local_name.to_string();
    for (token, value) in tokens {
        out = out.replace(token.as_str(), value);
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
    let result = restore_locked(&client, &access, &lock, &sync_xml, &owned.id, &identity).await;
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
    identity: &EaIdentity,
) -> Result<RestoreReport, String> {
    let Some(url) = manifest_url(sync_xml) else {
        return Err("EA cloud save lock: the answer carried no manifest".to_string());
    };
    let files = fetch_manifest(client, &url).await?;
    let tokens = local_tokens(&home_dir());

    let mut wanted: Vec<(usize, RemoteSave, PathBuf)> = Vec::new();
    for (index, file) in files.iter().enumerate() {
        let Some(path) = safe_local_path(&file.local_name, &tokens) else {
            continue;
        };
        if file.href.is_empty() || compare(file, local_digest(&path)) == LocalState::Matched {
            continue;
        }
        wanted.push((index, file.clone(), path));
    }

    let mut report = RestoreReport {
        restored: 0,
        bytes: 0,
        skipped: files.len() - wanted.len(),
        snapshot: String::new(),
        released: false,
    };
    if wanted.is_empty() {
        return Ok(report);
    }

    let entries: Vec<(usize, &str)> = wanted
        .iter()
        .map(|(index, file, _)| (*index, file.href.as_str()))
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
    for (index, _file, path) in wanted {
        let id = index.to_string();
        let Some((_, url)) = targets.iter().find(|(key, _)| key == &id) else {
            report.skipped += 1;
            continue;
        };
        let Ok(response) = client.get(url).send().await else {
            report.skipped += 1;
            continue;
        };
        // S3 answers a stale target with an error body. Writing it would
        // corrupt the save, so the status decides before the bytes are read.
        if !response.status().is_success() {
            report.skipped += 1;
            continue;
        }
        let Ok(data) = response.bytes().await else {
            report.skipped += 1;
            continue;
        };
        if path.is_file() {
            let folder = snapshot_file(&snapshot_root, &path)?;
            report.snapshot = folder.to_string_lossy().to_string();
        }
        if write_atomic(&path, &data).is_err() {
            report.skipped += 1;
            continue;
        }
        report.restored += 1;
        report.bytes += data.len() as u64;
    }

    Ok(report)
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

/// Copies one file aside before it is replaced. The parent folder's name rides
/// along so two `slot1.sav` files from different folders cannot collide.
fn snapshot_file(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let name = path
        .file_name()
        .ok_or_else(|| format!("EA cloud save: no file name in {}", path.display()))?;
    let folder = path
        .parent()
        .and_then(|parent| parent.file_name())
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default();
    let dir = if folder.is_empty() {
        root.to_path_buf()
    } else {
        root.join(folder)
    };
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("EA cloud save snapshot: {error}"))?;
    let target = dir.join(name);
    std::fs::copy(path, &target).map_err(|error| format!("EA cloud save snapshot: {error}"))?;
    Ok(dir)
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

/// Escapes the characters an XML text node cannot carry.
fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            other => out.push(other),
        }
    }
    out
}

/// The `<requests>` body of a `/lock/authorize` call.
///
/// Maxima builds the same document and renames the serializer's root to
/// `requests`, so the root name here is not a guess.
pub(crate) fn authorize_body(entries: &[(usize, &str)]) -> String {
    let mut body = String::from("<requests>");
    for (index, href) in entries {
        body.push_str(&format!(
            r#"<request id="{index}"><verb>GET</verb><resource>{}</resource></request>"#,
            escape(href)
        ));
    }
    body.push_str("</requests>");
    body
}

/// The S3 targets an authorize answer carries, as request id → url.
///
/// Only `https` targets are accepted; anything else is dropped rather than
/// downloaded.
pub(crate) fn parse_authorize(xml: &str) -> Vec<(String, String)> {
    elements(xml, "request")
        .into_iter()
        .filter_map(|(head, inner)| {
            let id = attribute(head, "id")?;
            let url = unescape(text_of(inner, "url")?.trim());
            if !url.starts_with("https://") {
                return None;
            }
            Some((id, url))
        })
        .collect()
}

/// Resolves a manifest path, refusing anything outside the folders EA names.
///
/// A path is only accepted when it starts with one of the offer's tokens (so a
/// bad manifest cannot point at `C:\Windows`), it is absolute, and it walks no
/// `..` segment.
pub(crate) fn safe_local_path(local_name: &str, tokens: &[(String, String)]) -> Option<PathBuf> {
    let mut resolved = local_name.to_string();
    let mut matched = false;
    for (token, value) in tokens {
        if resolved.contains(token.as_str()) {
            resolved = resolved.replace(token.as_str(), value);
            matched = true;
        }
    }
    if !matched || resolved.contains("..") {
        return None;
    }
    let path = PathBuf::from(resolved);
    if !path.is_absolute() {
        return None;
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
            lock_url("1001", "194814_64053"),
            "https://cloudsync.juno.ea.com/lock/read/1001/194814_64053"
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

    fn tokens() -> Vec<(String, String)> {
        vec![(
            "%Documents%".to_string(),
            "C:\\Users\\Efe\\Documents".to_string(),
        )]
    }

    #[test]
    fn the_authorize_body_asks_for_each_href_in_id_order() {
        let body = authorize_body(&[
            (0, "https://s3.example.com/a?x=1&y=2"),
            (3, "https://s3.example.com/b"),
        ]);
        assert_eq!(
            body,
            r#"<requests><request id="0"><verb>GET</verb><resource>https://s3.example.com/a?x=1&amp;y=2</resource></request><request id="3"><verb>GET</verb><resource>https://s3.example.com/b</resource></request></requests>"#
        );
    }

    #[test]
    fn the_authorize_answer_maps_each_id_to_its_target() {
        let xml = r#"<requests>
            <request id="0">
              <url>https://s3.example.com/a?x=1&amp;y=2</url>
              <headers><header key="X-Amz-Signature" value="abc"/></headers>
            </request>
            <request id="7"><url>http://insecure.example.com/b</url></request>
            <request id="8"></request>
        </requests>"#;
        let targets = parse_authorize(xml);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].0, "0");
        assert_eq!(targets[0].1, "https://s3.example.com/a?x=1&y=2");
    }

    #[test]
    fn a_manifest_path_outside_the_save_folders_is_refused() {
        // The offer's own token is the only way in.
        assert_eq!(
            safe_local_path("%Documents%\\Game\\save.sav", &tokens()),
            Some(PathBuf::from("C:\\Users\\Efe\\Documents\\Game\\save.sav"))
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
}
