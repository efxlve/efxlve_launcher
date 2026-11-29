//! Read-only GOG Galaxy cloud save access.
//!
//! Cloud storage is scoped to each game's own OAuth client. The account's
//! refresh token is exchanged with the build manifest's `clientId` and
//! `clientSecret`, then that game token lists the save files. Files arrive
//! gzip-compressed. This module lists and restores only; it never uploads or
//! deletes a cloud file.

use std::io::Read;
use std::path::{Path, PathBuf};

use reqwest::header::{ACCEPT, AUTHORIZATION, USER_AGENT};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::api_client::{fetch_build_metadata, fetch_latest_build};
use super::GogError;

const CLOUD_BASE: &str = "https://cloudstorage.gog.com";
/// The cloud storage API answers this client and rejects a plain launcher UA.
const CLOUD_UA: &str = "GOGGalaxyCommunicationService/2.0.13.27 (Windows_32bit) dont_sync_marker/true installation_source/gog";
/// MD5 of an empty gzip stream: GOG writes this entry to mark a deletion.
const DELETED_HASH: &str = "aadd86936a80ee8a369579c3926f1b3c";

/// One save location a game keeps in the GOG cloud.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogCloudLocation {
    pub name: String,
    /// Local folder this location maps to; `None` when no save path is known.
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub file_count: u32,
    /// Newest ISO-8601 timestamp among the files in this location.
    #[serde(default)]
    pub last_modified: Option<String>,
}

/// Read-only cloud save summary for one game.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogCloudSaves {
    pub available: bool,
    #[serde(default)]
    pub locations: Vec<GogCloudLocation>,
}

/// Result of restoring one cloud location into its local folder.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogCloudRestoreResult {
    pub restored: u32,
    pub path: String,
}

#[derive(Debug, Clone)]
struct CloudEntry {
    name: String,
    hash: String,
    last_modified: Option<String>,
}

/// An authenticated cloud view for one game.
pub struct CloudSession {
    access_token: String,
    user_id: String,
    client_id: String,
    entries: Vec<CloudEntry>,
    /// Location name and the local folder it resolves to, in display order.
    locations: Vec<(String, Option<PathBuf>)>,
}

fn cloud_client() -> Result<reqwest::Client, GogError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| GogError::Http(e.to_string()))
}

fn env_path(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Resolves the `<?VARIABLE?>` placeholders GOG uses in save paths.
fn variable_value(name: &str, install_path: Option<&str>) -> Option<String> {
    match name {
        "INSTALL" => install_path.map(str::to_string).filter(|path| !path.trim().is_empty()),
        "DOCUMENTS" => Some(
            PathBuf::from(env_path("USERPROFILE").or_else(|| env_path("HOME"))?)
                .join("Documents")
                .to_string_lossy()
                .to_string(),
        ),
        "SAVED_GAMES" => {
            #[cfg(windows)]
            {
                Some(
                    PathBuf::from(env_path("USERPROFILE")?)
                        .join("Saved Games")
                        .to_string_lossy()
                        .to_string(),
                )
            }
            #[cfg(not(windows))]
            {
                Some(
                    PathBuf::from(env_path("HOME")?)
                        .join(".local")
                        .join("share")
                        .to_string_lossy()
                        .to_string(),
                )
            }
        }
        "APPLICATION_DATA_LOCAL" => {
            #[cfg(windows)]
            {
                env_path("LOCALAPPDATA")
            }
            #[cfg(not(windows))]
            {
                Some(
                    PathBuf::from(env_path("XDG_DATA_HOME").or_else(|| env_path("HOME"))?)
                        .join(if env_path("XDG_DATA_HOME").is_some() {
                            ""
                        } else {
                            ".local/share"
                        })
                        .to_string_lossy()
                        .to_string(),
                )
            }
        }
        "APPLICATION_DATA_LOCAL_LOW" => {
            #[cfg(windows)]
            {
                Some(
                    PathBuf::from(env_path("USERPROFILE")?)
                        .join("AppData")
                        .join("LocalLow")
                        .to_string_lossy()
                        .to_string(),
                )
            }
            #[cfg(not(windows))]
            {
                variable_value("APPLICATION_DATA_LOCAL", install_path)
            }
        }
        "APPLICATION_DATA_ROAMING" => {
            #[cfg(windows)]
            {
                env_path("APPDATA")
            }
            #[cfg(not(windows))]
            {
                Some(
                    PathBuf::from(env_path("XDG_CONFIG_HOME").or_else(|| env_path("HOME"))?)
                        .join(if env_path("XDG_CONFIG_HOME").is_some() {
                            ""
                        } else {
                            ".config"
                        })
                        .to_string_lossy()
                        .to_string(),
                )
            }
        }
        "APPLICATION_SUPPORT" => {
            #[cfg(target_os = "macos")]
            {
                Some(
                    PathBuf::from(env_path("HOME")?)
                        .join("Library")
                        .join("Application Support")
                        .to_string_lossy()
                        .to_string(),
                )
            }
            #[cfg(not(target_os = "macos"))]
            {
                None
            }
        }
        _ => None,
    }
}

/// Expands a GOG save path template into an absolute local path.
fn resolve_location(template: &str, install_path: Option<&str>) -> Option<PathBuf> {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("<?") {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 2..];
        let end = tail.find("?>")?;
        let value = variable_value(&tail[..end], install_path)?;
        out.push_str(&value);
        rest = &tail[end + 2..];
    }
    out.push_str(rest);
    let path = PathBuf::from(out.replace('\\', "/"));
    path.is_absolute().then_some(path)
}

/// Percent-encodes each segment of a cloud path; slashes stay separators.
fn encode_cloud_path(path: &str) -> String {
    let mut out = String::new();
    for (index, segment) in path.split('/').enumerate() {
        if index > 0 {
            out.push('/');
        }
        for byte in segment.bytes() {
            match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    out.push(byte as char);
                }
                _ => out.push_str(&format!("%{byte:02X}")),
            }
        }
    }
    out
}

/// A cloud entry path must stay below the chosen save folder.
fn safe_relative_path(path: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in path.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains(':') {
            return None;
        }
        out.push(part);
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// Exchanges the account refresh token for a token scoped to the game's client.
async fn game_token(
    refresh_token: &str,
    client_id: &str,
    client_secret: &str,
) -> Result<Option<(String, String)>, GogError> {
    let res = cloud_client()?
        .get("https://auth.gog.com/token")
        .query(&[
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("without_new_session", "1"),
        ])
        .send()
        .await
        .map_err(|e| GogError::Http(e.to_string()))?;
    if !res.status().is_success() {
        let status = res.status();
        let val: Value = res.json().await.unwrap_or_default();
        // A valid session without a license for this game simply has no cloud.
        if val["error"].as_str() == Some("no_license") || status.as_u16() == 404 {
            return Ok(None);
        }
        if status.as_u16() == 401 {
            return Err(GogError::NotAuthenticated);
        }
        return Err(GogError::Http(format!("token {status}")));
    }
    let val: Value = res
        .json()
        .await
        .map_err(|e| GogError::ParseError(e.to_string()))?;
    let access = val["access_token"].as_str().unwrap_or_default();
    let user_id = val["user_id"].as_str().unwrap_or_default();
    if access.is_empty() || user_id.is_empty() {
        return Err(GogError::ParseError(
            "game token lacks access_token or user_id".to_string(),
        ));
    }
    Ok(Some((access.to_string(), user_id.to_string())))
}

async fn list_entries(
    access_token: &str,
    user_id: &str,
    client_id: &str,
) -> Result<Vec<CloudEntry>, GogError> {
    let url = format!("{CLOUD_BASE}/v1/{user_id}/{client_id}");
    let res = cloud_client()?
        .get(&url)
        .header(AUTHORIZATION, format!("Bearer {access_token}"))
        .header(USER_AGENT, CLOUD_UA)
        .header("X-Object-Meta-User-Agent", CLOUD_UA)
        .header(ACCEPT, "application/json")
        .send()
        .await
        .map_err(|e| GogError::Http(e.to_string()))?;
    if !res.status().is_success() {
        let status = res.status();
        if status.as_u16() == 404 {
            return Ok(Vec::new());
        }
        let val: Value = res.json().await.unwrap_or_default();
        // The game has a client id but GOG never enabled cloud saves for it.
        if val["error"].as_str() == Some("not_enabled_for_client") {
            return Ok(Vec::new());
        }
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(GogError::NotAuthenticated);
        }
        return Err(GogError::Http(format!("cloud list {status}")));
    }
    let val: Value = res
        .json()
        .await
        .map_err(|e| GogError::ParseError(e.to_string()))?;
    let mut out = Vec::new();
    if let Some(list) = val.as_array() {
        for item in list {
            let name = item["name"].as_str().unwrap_or_default().to_string();
            if name.is_empty() {
                continue;
            }
            out.push(CloudEntry {
                name,
                hash: item["hash"].as_str().unwrap_or_default().to_string(),
                last_modified: item["last_modified"].as_str().map(str::to_string),
            });
        }
    }
    Ok(out)
}

/// Save location names and templates the game publishes in its remote config.
async fn configured_locations(client_id: &str) -> Vec<(String, String)> {
    let Ok(client) = cloud_client() else {
        return Vec::new();
    };
    let url = format!(
        "https://remote-config.gog.com/components/galaxy_client/clients/{client_id}?component_version=2.0.45"
    );
    let Ok(res) = client.get(&url).send().await else {
        return Vec::new();
    };
    if !res.status().is_success() {
        return Vec::new();
    }
    let Ok(val) = res.json::<Value>().await else {
        return Vec::new();
    };
    let cloud = &val["content"]["Windows"]["cloudStorage"];
    if !cloud["enabled"].as_bool().unwrap_or(false) {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Some(locations) = cloud["locations"].as_array() {
        for location in locations {
            let name = location["name"].as_str().unwrap_or("").trim();
            let template = location["location"].as_str().unwrap_or("").trim();
            if !name.is_empty() && !template.is_empty() {
                out.push((name.to_string(), template.to_string()));
            }
        }
    }
    out
}

/// Opens a read-only cloud view. `None` means GOG publishes no cloud
/// credentials for this game, so it has no cloud saves to read.
pub async fn open_session(
    refresh_token: &str,
    game_id: &str,
    install_path: Option<&str>,
) -> Result<Option<CloudSession>, GogError> {
    let Some(build) = fetch_latest_build(game_id).await? else {
        return Ok(None);
    };
    let Some(manifest) = fetch_build_metadata(&build).await? else {
        return Ok(None);
    };
    let client_id = manifest["clientId"].as_str().unwrap_or("").trim();
    if client_id.is_empty() {
        return Ok(None);
    }
    let client_secret = manifest["clientSecret"].as_str().unwrap_or("");

    let Some((access_token, user_id)) =
        game_token(refresh_token, client_id, client_secret).await?
    else {
        return Ok(None);
    };
    let entries = list_entries(&access_token, &user_id, client_id).await?;
    let mut locations: Vec<(String, Option<PathBuf>)> = configured_locations(client_id)
        .await
        .into_iter()
        .map(|(name, template)| {
            let path = resolve_location(&template, install_path);
            (name, path)
        })
        .collect();

    // Keep cloud folders the remote config did not name, so nothing is hidden.
    // They are listed but not restorable because no local target is known.
    for entry in &entries {
        if let Some((dir, _)) = entry.name.split_once('/') {
            if !locations.iter().any(|(name, _)| name == dir) {
                locations.push((dir.to_string(), None));
            }
        }
    }

    Ok(Some(CloudSession {
        access_token,
        user_id,
        client_id: client_id.to_string(),
        entries,
        locations,
    }))
}

impl CloudSession {
    /// Summary split by save location. Empty/deleted marker files are skipped.
    pub fn summary(&self) -> GogCloudSaves {
        let mut locations = Vec::new();
        for (name, path) in &self.locations {
            let prefix = format!("{name}/");
            let mut file_count = 0u32;
            let mut newest: Option<&str> = None;
            for entry in &self.entries {
                if !entry.name.starts_with(&prefix) || entry.hash == DELETED_HASH {
                    continue;
                }
                // Only entries with a usable relative path can be restored.
                if safe_relative_path(&entry.name[prefix.len()..]).is_none() {
                    continue;
                }
                file_count += 1;
                if let (Some(stamp), Some(entry_stamp)) = (newest, entry.last_modified.as_deref()) {
                    if entry_stamp > stamp {
                        newest = Some(entry_stamp);
                    }
                } else if newest.is_none() {
                    newest = entry.last_modified.as_deref();
                }
            }
            if file_count == 0 {
                continue;
            }
            locations.push(GogCloudLocation {
                name: name.clone(),
                path: path
                    .as_ref()
                    .map(|path| path.to_string_lossy().to_string()),
                file_count,
                last_modified: newest.map(str::to_string),
            });
        }
        GogCloudSaves {
            available: !locations.is_empty(),
            locations,
        }
    }

    /// Local folder one cloud location restores into, when it is known.
    pub fn restore_target(&self, name: &str) -> Option<PathBuf> {
        self.locations
            .iter()
            .find(|(location, _)| location == name)
            .and_then(|(_, path)| path.clone())
    }

    /// Downloads and decompresses every file of one location below `target`.
    pub async fn restore_location(
        &self,
        name: &str,
        target: &Path,
    ) -> Result<GogCloudRestoreResult, GogError> {
        let prefix = format!("{name}/");
        std::fs::create_dir_all(target).map_err(|e| GogError::Io(e.to_string()))?;
        let client = cloud_client()?;
        let mut restored = 0u32;
        for entry in &self.entries {
            if !entry.name.starts_with(&prefix) || entry.hash == DELETED_HASH {
                continue;
            }
            let relative = &entry.name[prefix.len()..];
            let Some(relative) = safe_relative_path(relative) else {
                continue;
            };
            let url = format!(
                "{CLOUD_BASE}/v1/{}/{}/{}/{}",
                self.user_id,
                self.client_id,
                encode_cloud_path(name),
                encode_cloud_path(&relative.to_string_lossy().replace('\\', "/"))
            );
            let res = client
                .get(&url)
                .header(AUTHORIZATION, format!("Bearer {}", self.access_token))
                .header(USER_AGENT, CLOUD_UA)
                .header("X-Object-Meta-User-Agent", CLOUD_UA)
                .send()
                .await
                .map_err(|e| GogError::Http(e.to_string()))?;
            if !res.status().is_success() {
                return Err(GogError::Http(format!(
                    "cloud download {} {}",
                    res.status(),
                    relative.display()
                )));
            }
            let body = res
                .bytes()
                .await
                .map_err(|e| GogError::Http(e.to_string()))?;
            let data = if body.starts_with(&[0x1f, 0x8b]) {
                let mut decoded = Vec::new();
                flate2::read::GzDecoder::new(&body[..])
                    .read_to_end(&mut decoded)
                    .map_err(|e| GogError::Io(e.to_string()))?;
                decoded
            } else {
                body.to_vec()
            };
            let destination = target.join(&relative);
            if let Some(parent) = destination.parent() {
                std::fs::create_dir_all(parent).map_err(|e| GogError::Io(e.to_string()))?;
            }
            std::fs::write(&destination, &data).map_err(|e| GogError::Io(e.to_string()))?;
            restored += 1;
        }
        Ok(GogCloudRestoreResult {
            restored,
            path: target.to_string_lossy().to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_templates_expand_into_absolute_paths() {
        let install = std::env::temp_dir().join("efxlve_gog_install");
        let install_text = install.to_string_lossy().to_string();
        let resolved = resolve_location("<?INSTALL?>/cloud_saves", Some(&install_text));
        assert_eq!(resolved.as_deref(), Some(install.join("cloud_saves").as_path()));
        // A template with an unknown variable is not guessed.
        assert_eq!(resolve_location("<?NOPE?>/saves", Some(&install_text)), None);
    }

    #[test]
    fn cloud_paths_cannot_escape_the_save_folder() {
        assert_eq!(
            safe_relative_path("slot1/save.dat"),
            Some(PathBuf::from("slot1").join("save.dat"))
        );
        assert_eq!(safe_relative_path("../save.dat"), None);
        assert_eq!(safe_relative_path(r"..\save.dat"), None);
        assert_eq!(safe_relative_path("C:/Windows/save.dat"), None);
        assert_eq!(safe_relative_path("."), None);
    }

    #[test]
    fn cloud_path_segments_are_encoded() {
        assert_eq!(encode_cloud_path("__default/a b/c.dat"), "__default/a%20b/c.dat");
    }
}
