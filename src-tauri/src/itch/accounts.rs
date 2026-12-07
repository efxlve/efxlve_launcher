//! itch.io profile lifecycle.
//!
//! butlerd stores the credentials in its SQLite database; the launcher keeps a
//! list of saved profiles and which one is active. Logging into a second
//! account does not copy tokens: `Profile.LoginWithAPIKey` adds another profile
//! to the same database and `Profile.UseSavedLogin` switches between them.

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::binary;
use super::daemon::{Butlerd, ItchState};

/// Stable error the frontend recognises as "connect itch.io first".
pub const NOT_LOGGED_IN: &str = "NOT_LOGGED_IN";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItchUser {
    pub id: i64,
    pub username: String,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedItchAccount {
    pub profile_id: i64,
    pub user: ItchUser,
    #[serde(default)]
    pub last_used: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItchAccount {
    #[serde(default)]
    pub active_profile_id: Option<i64>,
    #[serde(default)]
    pub accounts: Vec<SavedItchAccount>,
    /// Legacy single-account file shape, read once and migrated on load.
    #[serde(default, skip_serializing)]
    pub profile_id: Option<i64>,
    #[serde(default, skip_serializing)]
    pub user: Option<ItchUser>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItchStatus {
    pub binary: bool,
    pub logged_in: bool,
    pub user: Option<ItchUser>,
    pub profile_id: Option<i64>,
    pub butler_version: Option<String>,
    pub accounts: Vec<SavedItchAccount>,
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn account_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("itch")
        .join("account.json")
}

fn normalize(account: &mut ItchAccount) {
    if account.accounts.is_empty() {
        if let (Some(profile_id), Some(user)) = (account.profile_id, account.user.clone()) {
            account.accounts.push(SavedItchAccount {
                profile_id,
                user,
                last_used: now_secs(),
            });
        }
    }
    let mut seen = std::collections::HashSet::new();
    account
        .accounts
        .retain(|entry| seen.insert(entry.profile_id));
    account
        .accounts
        .sort_by(|a, b| b.last_used.cmp(&a.last_used));
    if !account
        .accounts
        .iter()
        .any(|entry| Some(entry.profile_id) == account.active_profile_id)
    {
        account.active_profile_id = account.accounts.first().map(|entry| entry.profile_id);
    }
    account.profile_id = None;
    account.user = None;
}

pub fn load_account(app: &AppHandle) -> ItchAccount {
    let mut account: ItchAccount = std::fs::read_to_string(account_path(app))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    let needs_save = account.profile_id.is_some()
        || account.user.is_some()
        || (account.active_profile_id.is_none() && !account.accounts.is_empty());
    normalize(&mut account);
    if needs_save {
        save_account(app, &account);
    }
    account
}

fn save_account(app: &AppHandle, account: &ItchAccount) {
    let path = account_path(app);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(account) {
        let _ = std::fs::write(path, text);
    }
}

pub fn clear_account(app: &AppHandle) {
    let _ = std::fs::remove_file(account_path(app));
}

pub fn status(app: &AppHandle) -> ItchStatus {
    let account = load_account(app);
    let active = account
        .accounts
        .iter()
        .find(|entry| Some(entry.profile_id) == account.active_profile_id)
        .cloned();
    ItchStatus {
        binary: binary::resolve_binary(app).is_some(),
        logged_in: active.is_some(),
        user: active.as_ref().map(|entry| entry.user.clone()),
        profile_id: active.as_ref().map(|entry| entry.profile_id),
        butler_version: binary::installed_version(app),
        accounts: account.accounts,
    }
}

fn parse_profile(profile: &Value) -> Option<(i64, ItchUser)> {
    let profile_id = profile.get("id").and_then(Value::as_i64)?;
    let user = profile
        .get("user")
        .cloned()
        .and_then(|value| serde_json::from_value::<ItchUser>(value).ok())?;
    Some((profile_id, user))
}

/// Adds or updates one profile and optionally makes it the active account.
fn upsert_profile(
    app: &AppHandle,
    profile: &Value,
    make_active: bool,
) -> Result<ItchUser, String> {
    let (profile_id, user) =
        parse_profile(profile).ok_or_else(|| "itch.io returned an incomplete profile".to_string())?;
    let mut account = load_account(app);
    if let Some(existing) = account
        .accounts
        .iter_mut()
        .find(|entry| entry.profile_id == profile_id)
    {
        existing.user = user.clone();
        existing.last_used = now_secs();
    } else {
        account.accounts.push(SavedItchAccount {
            profile_id,
            user: user.clone(),
            last_used: now_secs(),
        });
    }
    if make_active || account.active_profile_id.is_none() {
        account.active_profile_id = Some(profile_id);
    }
    account
        .accounts
        .sort_by(|a, b| b.last_used.cmp(&a.last_used));
    save_account(app, &account);
    Ok(user)
}

pub async fn login_with_api_key(
    app: &AppHandle,
    state: &ItchState,
    api_key: String,
) -> Result<ItchUser, String> {
    let api_key = api_key.trim().to_string();
    if api_key.is_empty() {
        return Err("An itch.io API key is required".to_string());
    }
    let client = state.client(app).await?;
    let result = client
        .call_timeout(
            "Profile.LoginWithAPIKey",
            json!({ "apiKey": api_key }),
            Duration::from_secs(30),
        )
        .await?;
    let profile = result
        .get("profile")
        .ok_or_else(|| "itch.io did not return a profile".to_string())?;
    upsert_profile(app, profile, true)
}

/// Switches the live butlerd profile and makes it the active launcher account.
pub async fn switch_account(
    app: &AppHandle,
    state: &ItchState,
    profile_id: i64,
) -> Result<(), String> {
    let client = state.client(app).await?;
    let result = client
        .call_timeout(
            "Profile.UseSavedLogin",
            json!({ "profileId": profile_id }),
            Duration::from_secs(15),
        )
        .await?;
    let profile = result
        .get("profile")
        .ok_or_else(|| "itch.io did not return the selected profile".to_string())?;
    upsert_profile(app, profile, true)?;
    Ok(())
}

pub async fn remove_account(
    app: &AppHandle,
    state: &ItchState,
    profile_id: i64,
) -> Result<(), String> {
    remove_account_internal(app, state, profile_id, true).await
}

pub async fn logout(app: &AppHandle, state: &ItchState) -> Result<(), String> {
    match load_account(app).active_profile_id {
        Some(active) => remove_account_internal(app, state, active, true).await,
        None => {
            clear_account(app);
            Ok(())
        }
    }
}

async fn remove_account_internal(
    app: &AppHandle,
    state: &ItchState,
    profile_id: i64,
    forget: bool,
) -> Result<(), String> {
    let client = state.client(app).await.ok();
    if let Some(client) = &client {
        if forget {
            let _ = client
                .call_timeout(
                    "Profile.Forget",
                    json!({ "profileId": profile_id }),
                    Duration::from_secs(10),
                )
                .await;
        }
    }

    let mut account = load_account(app);
    account.accounts.retain(|entry| entry.profile_id != profile_id);
    let was_active = account.active_profile_id == Some(profile_id);
    if was_active {
        account.active_profile_id = account.accounts.first().map(|entry| entry.profile_id);
    }

    // Write the removal before `try_saved`: its upsert reloads the file, so a
    // later save would otherwise write the removed profile back.
    if account.accounts.is_empty() {
        clear_account(app);
    } else {
        save_account(app, &account);
    }

    if was_active {
        if let (Some(next), Some(client)) = (account.active_profile_id, client.as_ref()) {
            let _ = try_saved(app, client, next).await;
        }
    }
    Ok(())
}

/// Tries one saved profile and, on success, makes it active.
async fn try_saved(app: &AppHandle, client: &Butlerd, profile_id: i64) -> Option<ItchUser> {
    let result = client
        .call_timeout(
            "Profile.UseSavedLogin",
            json!({ "profileId": profile_id }),
            Duration::from_secs(8),
        )
        .await
        .ok()?;
    let profile = result.get("profile")?;
    upsert_profile(app, profile, true).ok()
}

/// Restores an active profile, falls back to another saved one, then adopts
/// whatever butlerd still remembers.
pub async fn ensure_profile(app: &AppHandle, client: &Butlerd) -> Result<i64, String> {
    let account = load_account(app);
    if let Some(active) = account.active_profile_id {
        if try_saved(app, client, active).await.is_some() {
            return Ok(active);
        }
    }
    for entry in account
        .accounts
        .iter()
        .filter(|entry| Some(entry.profile_id) != account.active_profile_id)
    {
        if try_saved(app, client, entry.profile_id).await.is_some() {
            return Ok(entry.profile_id);
        }
    }

    // The launcher cache may be gone while butlerd still has profiles. Adopt
    // them into our list, then try the most recent one.
    let result = client
        .call_timeout("Profile.List", json!({}), Duration::from_secs(15))
        .await?;
    let profiles = result
        .get("profiles")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for profile in &profiles {
        let _ = upsert_profile(app, profile, false);
    }
    let refreshed = load_account(app);
    for entry in &refreshed.accounts {
        if try_saved(app, client, entry.profile_id).await.is_some() {
            return Ok(entry.profile_id);
        }
    }
    Err(NOT_LOGGED_IN.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(username: &str) -> ItchUser {
        ItchUser {
            id: 1,
            username: username.to_string(),
            display_name: None,
            cover_url: None,
            url: None,
        }
    }

    #[test]
    fn the_old_account_json_still_deserializes() {
        let mut account: ItchAccount = serde_json::from_str(
            r#"{"profileId":7,"user":{"id":1,"username":"old"}}"#,
        )
        .expect("legacy account file");
        normalize(&mut account);
        assert_eq!(account.active_profile_id, Some(7));
        assert_eq!(account.accounts[0].user.username, "old");
    }

    #[test]
    fn a_legacy_single_account_becomes_the_first_saved_account() {
        let mut account = ItchAccount {
            profile_id: Some(7),
            user: Some(user("old")),
            ..ItchAccount::default()
        };
        normalize(&mut account);
        assert_eq!(account.active_profile_id, Some(7));
        assert_eq!(account.accounts.len(), 1);
        assert_eq!(account.accounts[0].profile_id, 7);
        assert!(account.profile_id.is_none());
        assert!(account.user.is_none());
    }

    #[test]
    fn the_most_recently_used_account_becomes_active() {
        let mut account = ItchAccount {
            accounts: vec![
                SavedItchAccount {
                    profile_id: 1,
                    user: user("one"),
                    last_used: 10,
                },
                SavedItchAccount {
                    profile_id: 2,
                    user: user("two"),
                    last_used: 20,
                },
            ],
            ..ItchAccount::default()
        };
        normalize(&mut account);
        assert_eq!(account.active_profile_id, Some(2));
        assert_eq!(account.accounts[0].profile_id, 2);
    }

    #[test]
    fn duplicate_profiles_are_kept_once_and_serialization_drops_legacy_fields() {
        let mut account = ItchAccount {
            accounts: vec![
                SavedItchAccount {
                    profile_id: 1,
                    user: user("one"),
                    last_used: 10,
                },
                SavedItchAccount {
                    profile_id: 1,
                    user: user("one again"),
                    last_used: 20,
                },
            ],
            ..ItchAccount::default()
        };
        normalize(&mut account);
        assert_eq!(account.accounts.len(), 1);
        let value = serde_json::to_value(&account).expect("serialize");
        assert!(value.get("profileId").is_none());
        assert!(value.get("accounts").is_some());
        assert_eq!(value["activeProfileId"], 1);
    }
}
