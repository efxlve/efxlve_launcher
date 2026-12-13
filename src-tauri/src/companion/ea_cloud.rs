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

use std::time::Duration;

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

    let response = client
        .post(lock_url(&identity.player_id, &key))
        .header(AUTH_HEADER, &access)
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

    let read = match manifest_url(&sync_xml) {
        Some(url) => fetch_manifest(&client, &url).await,
        None => Err("EA cloud save lock: the answer carried no manifest".to_string()),
    };
    let released = release(&client, &identity.player_id, &lock, &access).await;
    let files = read?;

    Ok(CloudStatus {
        supported: true,
        reason: String::new(),
        bytes: files.iter().map(|file| file.size).sum(),
        files,
        released,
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
}
