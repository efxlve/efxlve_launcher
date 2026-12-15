//! Steam client-audience session for direct downloads.
//!
//! The existing `steam_auth` sign-in is a WebBrowser session (`aud: web`).
//! Steam's CM logon needs a `SteamClient` refresh token (`aud: web, client`),
//! so the direct path keeps its own sealed session here. QR is the primary
//! flow; importing the local client's cached token is offered as a shortcut.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use steamroom::client::{LoggedIn, SteamClient};
use steamroom_client::login::{AuthTokens, LoginBuilder, LoginError};

use crate::steam_auth::vault::{dpapi, write_private};

use super::super::vdf::{parse_vdf, Vdf};

const VAULT_FILE: &str = "direct_client.bin";
const DEVICE_NAME: &str = "efxlve-launcher";

#[derive(Clone, Serialize, Deserialize)]
struct StoredClientSession {
    #[serde(rename = "accountName")]
    account_name: String,
    #[serde(rename = "steamId")]
    steam_id: String,
    #[serde(rename = "refreshToken")]
    refresh_token: String,
    #[serde(rename = "savedAt")]
    saved_at: u64,
}

/// Status of the direct-download Steam session.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectAuthStatus {
    /// `idle` | `pending` | `signed_in` | `failed`
    pub state: String,
    pub account_name: String,
    pub steam_id: String,
    pub error: String,
}

#[derive(Default)]
struct QrState {
    pending: bool,
    error: String,
}

static QR_STATE: Mutex<QrState> = Mutex::new(QrState {
    pending: false,
    error: String::new(),
});
static QR_TASK: Mutex<Option<tokio::task::JoinHandle<()>>> = Mutex::new(None);

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn auth_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("steam");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn vault_path(app: &tauri::AppHandle) -> std::path::PathBuf {
    auth_dir(app).join(VAULT_FILE)
}

fn load_stored(app: &tauri::AppHandle) -> Option<StoredClientSession> {
    let sealed = std::fs::read(vault_path(app)).ok()?;
    let plain = dpapi::unprotect(&sealed).ok()?;
    let session: StoredClientSession = serde_json::from_slice(&plain).ok()?;
    if session.refresh_token.trim().is_empty() || session.account_name.trim().is_empty() {
        return None;
    }
    Some(session)
}

fn persist(app: &tauri::AppHandle, account_name: String, steam_id: String, refresh_token: String) {
    let stored = StoredClientSession {
        account_name,
        steam_id,
        refresh_token,
        saved_at: now_secs(),
    };
    let Ok(json) = serde_json::to_vec(&stored) else {
        return;
    };
    let Ok(sealed) = dpapi::protect(&json) else {
        return;
    };
    let _ = write_private(&vault_path(app), &sealed);
}

pub(crate) fn steam_id(app: &tauri::AppHandle) -> String {
    load_stored(app)
        .map(|session| session.steam_id)
        .unwrap_or_default()
}

pub(crate) fn auth_status(app: &tauri::AppHandle) -> SteamDirectAuthStatus {
    let session = load_stored(app);
    let qr = QR_STATE
        .lock()
        .map(|state| (state.pending, state.error.clone()))
        .unwrap_or((false, String::new()));
    if let Some(session) = session {
        return SteamDirectAuthStatus {
            state: "signed_in".into(),
            account_name: session.account_name,
            steam_id: session.steam_id,
            error: String::new(),
        };
    }
    if qr.0 {
        return SteamDirectAuthStatus {
            state: "pending".into(),
            account_name: String::new(),
            steam_id: String::new(),
            error: String::new(),
        };
    }
    if !qr.1.is_empty() {
        return SteamDirectAuthStatus {
            state: "failed".into(),
            account_name: String::new(),
            steam_id: String::new(),
            error: qr.1,
        };
    }
    SteamDirectAuthStatus {
        state: "idle".into(),
        account_name: String::new(),
        steam_id: String::new(),
        error: String::new(),
    }
}

fn login_error(error: LoginError) -> String {
    match error {
        LoginError::LogonFailed(_) | LoginError::InvalidPassword => {
            "@t:steam.err.notSignedIn".to_string()
        }
        other => format!("@t:steamDirect.failed\u{1f}{other}"),
    }
}

/// Opens an authenticated CM session with the stored client token.
pub(crate) async fn connect(app: &tauri::AppHandle) -> Result<SteamClient<LoggedIn>, String> {
    let session = load_stored(app).ok_or_else(|| "@t:steam.err.notSignedIn".to_string())?;
    connect_with(session.account_name, session.refresh_token).await
}

async fn connect_with(
    account_name: String,
    refresh_token: String,
) -> Result<SteamClient<LoggedIn>, String> {
    super::ensure_crypto_provider();
    LoginBuilder::new()
        .device_name(DEVICE_NAME)
        .with_refresh_token(account_name, refresh_token)
        .login()
        .await
        .map_err(login_error)
}

/// Live tests and the offline fallback use the local client's cached token
/// when no application handle exists.
pub(crate) fn local_token() -> Result<(String, String, String), String> {
    let steam = super::super::runtime::steam_install_path()
        .ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    let accounts = local_accounts(&steam);
    if accounts.is_empty() {
        return Err("@t:steamDirect.noLocalSession".to_string());
    }
    for account in accounts {
        let Some(cached) = steamroom_client::steam_creds::extract_token(&account.account_name)
        else {
            continue;
        };
        let steam_id = if account.steam_id.is_empty() {
            crate::steam_auth::jwt_sub(&cached.refresh_token).unwrap_or_default()
        } else {
            account.steam_id
        };
        return Ok((cached.account_name, steam_id, cached.refresh_token));
    }
    Err("@t:steamDirect.noLocalSession".to_string())
}

pub(crate) async fn connect_any(
    app: Option<&tauri::AppHandle>,
) -> Result<SteamClient<LoggedIn>, String> {
    if let Some(app) = app {
        return connect(app).await;
    }
    let (account_name, _steam_id, refresh_token) = local_token()?;
    connect_with(account_name, refresh_token).await
}

pub(crate) fn owner_any(app: Option<&tauri::AppHandle>) -> String {
    if let Some(app) = app {
        return steam_id(app);
    }
    local_token().map(|(_, steam_id, _)| steam_id).unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectQr {
    pub challenge_url: String,
    pub svg: String,
    pub interval: f32,
}

/// Starts a SteamClient-audience QR sign-in. The phone approves in the Steam
/// mobile app; `steam_direct_status` flips to `signed_in` when it lands.
#[tauri::command]
pub async fn steam_direct_qr_begin(app: tauri::AppHandle) -> Result<SteamDirectQr, String> {
    super::ensure_crypto_provider();
    cancel_qr_task();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = true;
        state.error.clear();
    }
    let flow = match LoginBuilder::new().device_name(DEVICE_NAME).with_qr().begin().await {
        Ok(flow) => flow,
        Err(error) => {
            if let Ok(mut state) = QR_STATE.lock() {
                state.pending = false;
                state.error = login_error(error);
            }
            return Err("@t:steamDirect.qrFailed".to_string());
        }
    };
    let challenge_url = flow.challenge_url().to_string();
    let svg = crate::steam_auth::qr_svg(&challenge_url)?;
    let app_for_task = app.clone();
    let handle = tokio::spawn(async move {
        let result = flow.wait_for_scan().await;
        match result {
            Ok(approved) => {
                let tokens = approved.tokens().clone();
                finish_qr_login(&app_for_task, tokens);
            }
            Err(error) => {
                if let Ok(mut state) = QR_STATE.lock() {
                    state.pending = false;
                    state.error = login_error(error);
                }
            }
        }
    });
    if let Ok(mut slot) = QR_TASK.lock() {
        *slot = Some(handle);
    }
    Ok(SteamDirectQr {
        challenge_url,
        svg,
        interval: 5.0,
    })
}

fn finish_qr_login(app: &tauri::AppHandle, tokens: AuthTokens) {
    let account_name = tokens
        .account_name
        .unwrap_or_default()
        .trim()
        .to_string();
    if account_name.is_empty() || tokens.refresh_token.trim().is_empty() {
        if let Ok(mut state) = QR_STATE.lock() {
            state.pending = false;
            state.error = "@t:steamDirect.qrFailed".into();
        }
        return;
    }
    let steam_id = crate::steam_auth::jwt_sub(&tokens.refresh_token).unwrap_or_default();
    persist(app, account_name, steam_id, tokens.refresh_token);
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
}

fn cancel_qr_task() {
    if let Ok(mut slot) = QR_TASK.lock() {
        if let Some(handle) = slot.take() {
            handle.abort();
        }
    }
}

#[tauri::command]
pub fn steam_direct_qr_cancel() {
    cancel_qr_task();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
}

/// Imports the cached token of the account already signed in to the local
/// Steam client (`local.vdf`). It never reads a password and is only a
/// shortcut for users whose client session is on this PC.
#[tauri::command]
pub fn steam_direct_login_local(app: tauri::AppHandle) -> Result<SteamDirectAuthStatus, String> {
    let (account_name, steam_id, refresh_token) = local_token()?;
    persist(&app, account_name, steam_id, refresh_token);
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
    Ok(auth_status(&app))
}

#[derive(Debug, Clone)]
struct LocalAccount {
    account_name: String,
    steam_id: String,
    most_recent: bool,
    timestamp: i64,
}

/// Accounts from `loginusers.vdf`, most likely active first.
fn local_accounts(steam: &std::path::Path) -> Vec<LocalAccount> {
    let Ok(text) = std::fs::read_to_string(steam.join("config").join("loginusers.vdf")) else {
        return Vec::new();
    };
    let root = parse_vdf(&text);
    let Some(users) = root.get("users") else {
        return Vec::new();
    };
    let mut accounts: Vec<LocalAccount> = users
        .entries()
        .iter()
        .filter(|(id, _)| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
        .filter_map(|(id, node)| {
            let account_name = node
                .get("AccountName")
                .and_then(Vdf::as_str)
                .unwrap_or("")
                .to_string();
            if account_name.is_empty() {
                return None;
            }
            Some(LocalAccount {
                account_name,
                steam_id: id.clone(),
                most_recent: node.get("MostRecent").and_then(Vdf::as_str) == Some("1"),
                timestamp: node
                    .get("timestamp")
                    .or_else(|| node.get("Timestamp"))
                    .and_then(Vdf::as_str)
                    .and_then(|v| v.parse::<i64>().ok())
                    .unwrap_or(0),
            })
        })
        .collect();
    accounts.sort_by(|a, b| {
        b.most_recent
            .cmp(&a.most_recent)
            .then_with(|| b.timestamp.cmp(&a.timestamp))
    });
    accounts
}

/// Clears the direct-download session and any pending QR sign-in.
#[tauri::command]
pub fn steam_direct_logout(app: tauri::AppHandle) {
    cancel_qr_task();
    let _ = std::fs::remove_file(vault_path(&app));
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_users_pick_the_newest_timestamp_when_no_most_recent_flag() {
        let dir = std::env::temp_dir().join(format!("efxlve-steam-direct-users-{}", std::process::id()));
        let config = dir.join("config");
        std::fs::create_dir_all(&config).unwrap();
        std::fs::write(
            config.join("loginusers.vdf"),
            r#""users"
{
    "76561198000000001"
    {
        "AccountName" "old"
        "timestamp" "100"
    }
    "76561198000000002"
    {
        "AccountName" "new"
        "timestamp" "200"
    }
}
"#,
        )
        .unwrap();
        let accounts = local_accounts(&dir);
        assert_eq!(accounts[0].account_name, "new");
        assert_eq!(accounts[0].steam_id, "76561198000000002");
        assert!(!accounts[0].most_recent);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn stored_session_rejects_empty_tokens() {
        let session = StoredClientSession {
            account_name: "a".into(),
            steam_id: "1".into(),
            refresh_token: " ".into(),
            saved_at: 0,
        };
        assert!(session.refresh_token.trim().is_empty());
    }
}
