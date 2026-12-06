//! itch.io profile lifecycle.
//!
//! butlerd stores the actual credentials in its SQLite database; the launcher
//! only remembers the itch.io profile id and the public user snapshot. That is
//! enough to call `Profile.UseSavedLogin` on the next start.
//!
//! Login uses a personal API key for now. The OAuth + PKCE flow needs a
//! registered itch.io OAuth application; `Profile.LoginWithOAuthCode` can be
//! added once the launcher owns a client id.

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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItchAccount {
    pub profile_id: Option<i64>,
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
}

fn account_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("itch")
        .join("account.json")
}

pub fn load_account(app: &AppHandle) -> ItchAccount {
    std::fs::read_to_string(account_path(app))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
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
    ItchStatus {
        binary: binary::resolve_binary(app).is_some(),
        logged_in: account.profile_id.is_some() && account.user.is_some(),
        user: account.user,
        profile_id: account.profile_id,
        butler_version: binary::installed_version(app),
    }
}

/// Stores the profile returned by a login call.
fn remember_profile(app: &AppHandle, profile: &Value) -> Result<ItchUser, String> {
    let Some(profile_id) = profile.get("id").and_then(Value::as_i64) else {
        return Err("itch.io returned a profile without an id".to_string());
    };
    let user = profile
        .get("user")
        .cloned()
        .and_then(|value| serde_json::from_value::<ItchUser>(value).ok())
        .ok_or_else(|| "itch.io returned a profile without a user".to_string())?;
    save_account(
        app,
        &ItchAccount {
            profile_id: Some(profile_id),
            user: Some(user.clone()),
        },
    );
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
    remember_profile(app, profile)
}

pub async fn logout(app: &AppHandle, state: &ItchState) -> Result<(), String> {
    let account = load_account(app);
    if let Some(profile_id) = account.profile_id {
        if let Ok(client) = state.client(app).await {
            let _ = client
                .call_timeout(
                    "Profile.Forget",
                    json!({ "profileId": profile_id }),
                    Duration::from_secs(10),
                )
                .await;
        }
    }
    clear_account(app);
    Ok(())
}

/// Restores the saved itch.io profile, or adopts the first profile butlerd
/// remembers (for example after the launcher cache was lost).
pub async fn ensure_profile(app: &AppHandle, client: &Butlerd) -> Result<i64, String> {
    let account = load_account(app);
    if let Some(profile_id) = account.profile_id {
        match client
            .call_timeout(
                "Profile.UseSavedLogin",
                json!({ "profileId": profile_id }),
                Duration::from_secs(8),
            )
            .await
        {
            Ok(result) => {
                if let Some(profile) = result.get("profile") {
                    let _ = remember_profile(app, profile);
                }
                return Ok(profile_id);
            }
            Err(_) => {
                // The token may be gone, or the network may be down. Ask the
                // daemon for another remembered profile before giving up.
            }
        }
    }

    let result = client
        .call_timeout("Profile.List", json!({}), Duration::from_secs(15))
        .await?;
    let profile = result
        .get("profiles")
        .and_then(Value::as_array)
        .and_then(|profiles| profiles.first())
        .cloned();
    let Some(profile) = profile else {
        return Err(NOT_LOGGED_IN.to_string());
    };
    remember_profile(app, &profile)?;
    profile
        .get("id")
        .and_then(Value::as_i64)
        .ok_or_else(|| NOT_LOGGED_IN.to_string())
}


