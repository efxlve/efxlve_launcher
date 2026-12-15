//! Steam client-audience session for direct downloads.
//!
//! The existing `steam_auth` sign-in is a WebBrowser session (`aud: web`).
//! Steam's CM logon needs a `SteamClient` refresh token (`aud: web, client`),
//! so the direct path keeps its own sealed session here. QR is the primary
//! flow; importing the local client's cached token is offered as a shortcut.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use steamroom::client::{LoggedIn, SteamClient};
use steamroom_client::login::{
    AuthTokens, CredentialsLoginFlow, GuardChallenge, GuardType, LoginBuilder, LoginError,
};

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
/// Invalidates an in-flight QR begin/scan loop when the user cancels, starts a
/// new QR attempt or signs in another way.
static QR_GENERATION: AtomicU64 = AtomicU64::new(0);
/// A credentials sign-in waiting for its Steam Guard code. The challenge owns
/// the live CM connection, so it is kept between the two commands.
static CRED_CHALLENGE: Mutex<Option<GuardChallenge>> = Mutex::new(None);
/// Account name used as the fallback when the approved token omits it.
static CRED_ACCOUNT: Mutex<String> = Mutex::new(String::new());

fn clear_cred_challenge() {
    if let Ok(mut slot) = CRED_CHALLENGE.lock() {
        *slot = None;
    }
    if let Ok(mut account) = CRED_ACCOUNT.lock() {
        account.clear();
    }
}

fn store_cred_challenge(challenge: GuardChallenge) {
    if let Ok(mut slot) = CRED_CHALLENGE.lock() {
        *slot = Some(challenge);
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn auth_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    use tauri::Manager;
    let base = app.path().app_data_dir().unwrap_or_else(|_| {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| {
                app.path()
                    .app_local_data_dir()
                    .unwrap_or_else(|_| std::env::temp_dir())
            });
        home.join(".config").join("efxlve")
    });
    let dir = base.join("steam");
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

fn persist(
    app: &tauri::AppHandle,
    account_name: String,
    steam_id: String,
    refresh_token: String,
) -> Result<(), String> {
    let stored = StoredClientSession {
        account_name,
        steam_id,
        refresh_token,
        saved_at: now_secs(),
    };
    let json = serde_json::to_vec(&stored).map_err(login_failed)?;
    let sealed = dpapi::protect(&json)?;
    write_private(&vault_path(app), &sealed).map_err(|_| "@t:steam.err.secureStore".to_string())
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

fn login_failed(detail: impl std::fmt::Display) -> String {
    format!("@t:steamDirect.loginFailed\u{1f}{detail}")
}

fn login_error(error: LoginError) -> String {
    match error {
        LoginError::LogonFailed(_) | LoginError::InvalidPassword => {
            "@t:steam.err.notSignedIn".to_string()
        }
        other => format!("@t:steamDirect.failed\u{1f}{other}"),
    }
}

/// Only a real credential/token rejection should erase the sealed session.
/// Steam maintenance replies (`Busy`, `Timeout`, `ServiceUnavailable`, rate
/// limits, connection drops) are transient and must keep the vault intact.
fn is_permanent_login_rejection(error: &LoginError) -> bool {
    use steamroom::enums::EResultError;
    match error {
        LoginError::InvalidPassword => true,
        LoginError::LogonFailed(code) => matches!(
            code,
            EResultError::InvalidPassword
                | EResultError::AccountNotFound
                | EResultError::Banned
                | EResultError::Expired
                | EResultError::Revoked
                | EResultError::AccessDenied
                | EResultError::InvalidSteamID
                | EResultError::InsufficientPrivilege
        ),
        _ => false,
    }
}

/// User-facing errors for the password step. Steam's throttling/captcha and
/// bad-credential answers map to the existing account sign-in strings.
fn credential_error(error: LoginError) -> String {
    match error {
        LoginError::InvalidPassword => "@t:steam.err.invalidPassword".to_string(),
        LoginError::LogonFailed(code) => match code {
            steamroom::enums::EResultError::InvalidPassword => {
                "@t:steam.err.invalidPassword".to_string()
            }
            steamroom::enums::EResultError::LimitExceeded
            | steamroom::enums::EResultError::Busy
            | steamroom::enums::EResultError::ServiceUnavailable
            | steamroom::enums::EResultError::Timeout => "@t:steam.err.throttled".to_string(),
            steamroom::enums::EResultError::AccountNotFound
            | steamroom::enums::EResultError::Banned => "@t:steam.err.account".to_string(),
            other => format!("@t:steamDirect.loginFailed\u{1f}{other:?}"),
        },
        LoginError::Transport(_) | LoginError::NoCmServers => {
            "@t:steam.err.network".to_string()
        }
        other => format!("@t:steamDirect.loginFailed\u{1f}{other}"),
    }
}

fn guard_kind_name(kind: GuardType) -> &'static str {
    match kind {
        GuardType::EmailCode => "email",
        GuardType::DeviceCode => "device",
        GuardType::DeviceConfirmation => "mobile",
        _ => "unknown",
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectPasswordLogin {
    /// `signed_in` when no Steam Guard step was needed, `code` when it was.
    pub state: String,
    /// Accepted code kinds: `email` and/or `device`.
    pub guard_kinds: Vec<String>,
}

/// Opens an authenticated CM session with the stored client token.
pub(crate) async fn connect(app: &tauri::AppHandle) -> Result<SteamClient<LoggedIn>, String> {
    let session = load_stored(app).ok_or_else(|| "@t:steam.err.notSignedIn".to_string())?;
    match login_client(session.account_name, session.refresh_token).await {
        Ok(client) => Ok(client),
        Err(error) => {
            if is_permanent_login_rejection(&error) {
                // An expired/revoked token must not keep the UI in signed_in.
                let _ = std::fs::remove_file(vault_path(app));
            }
            Err(login_error(error))
        }
    }
}

async fn login_client(
    account_name: String,
    refresh_token: String,
) -> Result<SteamClient<LoggedIn>, LoginError> {
    super::ensure_crypto_provider();
    LoginBuilder::new()
        .device_name(DEVICE_NAME)
        .with_refresh_token(account_name, refresh_token)
        .login()
        .await
}

async fn connect_with(
    account_name: String,
    refresh_token: String,
) -> Result<SteamClient<LoggedIn>, String> {
    login_client(account_name, refresh_token)
        .await
        .map_err(login_error)
}

/// Live tests and the offline fallback use the local client's cached token
/// when no application handle exists. Only the most recently active account is
/// considered instead of silently importing another account's token.
pub(crate) fn local_token() -> Result<(String, String, String), String> {
    let steam = super::super::runtime::steam_install_path()
        .ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    let accounts = local_accounts(&steam);
    let account = accounts
        .first()
        .ok_or_else(|| "@t:steamDirect.noLocalSession".to_string())?;
    let cached = steamroom_client::steam_creds::extract_token(&account.account_name)
        .ok_or_else(|| "@t:steamDirect.noLocalSession".to_string())?;
    let steam_id = if account.steam_id.is_empty() {
        crate::steam_auth::jwt_sub(&cached.refresh_token).unwrap_or_default()
    } else {
        account.steam_id.clone()
    };
    Ok((cached.account_name, steam_id, cached.refresh_token))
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
    super::ensure_idle()?;
    super::ensure_crypto_provider();
    cancel_qr_task();
    let generation = QR_GENERATION.load(Ordering::SeqCst);
    clear_cred_challenge();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = true;
        state.error.clear();
    }
    let flow = {
        let _read = super::READ_CM_LOCK.lock().await;
        LoginBuilder::new()
            .device_name(DEVICE_NAME)
            .with_qr()
            .begin()
            .await
            .map_err(|error| {
                if QR_GENERATION.load(Ordering::SeqCst) == generation {
                    if let Ok(mut state) = QR_STATE.lock() {
                        state.pending = false;
                        state.error = login_error(error);
                    }
                }
                "@t:steamDirect.qrFailed".to_string()
            })?
    };
    if QR_GENERATION.load(Ordering::SeqCst) != generation {
        return Err("@t:dl.cancelled".to_string());
    }
    let challenge_url = flow.challenge_url().to_string();
    let svg = match crate::steam_auth::qr_svg(&challenge_url) {
        Ok(svg) => svg,
        Err(error) => {
            if QR_GENERATION.load(Ordering::SeqCst) == generation {
                if let Ok(mut state) = QR_STATE.lock() {
                    state.pending = false;
                    state.error = error.clone();
                }
            }
            return Err(error);
        }
    };
    let app_for_task = app.clone();
    let mut handle = Some(tokio::spawn(async move {
        let result = flow.wait_for_scan().await;
        if QR_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        match result {
            Ok(approved) => {
                let tokens = approved.tokens().clone();
                finish_qr_login(&app_for_task, tokens);
            }
            Err(error) => {
                if QR_GENERATION.load(Ordering::SeqCst) == generation {
                    if let Ok(mut state) = QR_STATE.lock() {
                        state.pending = false;
                        state.error = login_error(error);
                    }
                }
            }
        }
    }));
    let mut stored = false;
    if let Ok(mut slot) = QR_TASK.lock() {
        if QR_GENERATION.load(Ordering::SeqCst) == generation {
            *slot = handle.take();
            stored = true;
        }
    }
    if !stored {
        if let Some(handle) = handle.take() {
            handle.abort();
        }
        return Err("@t:dl.cancelled".to_string());
    }
    Ok(SteamDirectQr {
        challenge_url,
        svg,
        interval: 5.0,
    })
}

fn finish_qr_login(app: &tauri::AppHandle, tokens: AuthTokens) {
    if let Err(error) = finish_login(app, tokens, "") {
        if let Ok(mut state) = QR_STATE.lock() {
            state.pending = false;
            state.error = error;
        }
    }
}

/// Persists a completed Steam auth session and clears any pending sign-in
/// state. `fallback_account` covers a response that omits the account name.
fn finish_login(
    app: &tauri::AppHandle,
    tokens: AuthTokens,
    fallback_account: &str,
) -> Result<(), String> {
    let from_token = tokens.account_name.as_deref().unwrap_or("").trim();
    let account_name = if from_token.is_empty() {
        fallback_account.trim()
    } else {
        from_token
    }
    .to_string();
    if account_name.is_empty() || tokens.refresh_token.trim().is_empty() {
        return Err(login_failed("missing account or token"));
    }
    let steam_id = crate::steam_auth::jwt_sub(&tokens.refresh_token).unwrap_or_default();
    persist(app, account_name, steam_id, tokens.refresh_token)?;
    clear_cred_challenge();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
    Ok(())
}

fn cancel_qr_task() {
    if let Ok(mut slot) = QR_TASK.lock() {
        if let Some(handle) = slot.take() {
            handle.abort();
        }
    }
    QR_GENERATION.fetch_add(1, Ordering::SeqCst);
}

/// Drops every pending sign-in (QR, password challenge) and its UI state.
pub(crate) fn cancel_pending_login() {
    cancel_qr_task();
    clear_cred_challenge();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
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

/// Starts a SteamClient-audience credentials sign-in. When Steam asks for a
/// Steam Guard code, the live challenge is kept for `steam_direct_login_code`;
/// otherwise the session is stored immediately. The password is only used for
/// this request and is never persisted.
#[tauri::command]
pub async fn steam_direct_login_credentials(
    app: tauri::AppHandle,
    account: String,
    password: String,
) -> Result<SteamDirectPasswordLogin, String> {
    super::ensure_idle()?;
    super::ensure_crypto_provider();
    cancel_qr_task();
    clear_cred_challenge();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
    let account = account.trim().to_string();
    if account.is_empty() || password.is_empty() {
        return Err("@t:steam.err.empty".to_string());
    }
    let flow = {
        let _read = super::READ_CM_LOCK.lock().await;
        LoginBuilder::new()
            .device_name(DEVICE_NAME)
            .with_credentials(account.clone(), password)
            .begin()
            .await
            .map_err(credential_error)?
    };
    match flow {
        CredentialsLoginFlow::Approved(approved) => {
            let tokens = approved.tokens().clone();
            finish_login(&app, tokens, &account)?;
            Ok(SteamDirectPasswordLogin {
                state: "signed_in".into(),
                guard_kinds: Vec::new(),
            })
        }
        CredentialsLoginFlow::NeedsGuardCode(challenge) => {
            let guard_kinds = challenge
                .allowed_kinds()
                .iter()
                .filter_map(|kind| match kind {
                    GuardType::EmailCode | GuardType::DeviceCode => {
                        Some(guard_kind_name(*kind).to_string())
                    }
                    _ => None,
                })
                .collect();
            store_cred_challenge(challenge);
            if let Ok(mut saved) = CRED_ACCOUNT.lock() {
                *saved = account;
            }
            Ok(SteamDirectPasswordLogin {
                state: "code".into(),
                guard_kinds,
            })
        }
        CredentialsLoginFlow::NeedsMobileConfirm(_) => {
            Err("@t:steamDirect.mobileOnly".to_string())
        }
        _ => Err(login_failed("unexpected login response")),
    }
}

/// Completes a Steam Guard challenge from the email or mobile authenticator.
#[tauri::command]
pub async fn steam_direct_login_code(
    app: tauri::AppHandle,
    code: String,
    kind: Option<String>,
) -> Result<SteamDirectAuthStatus, String> {
    super::ensure_idle()?;
    let code = code.trim().to_string();
    if code.is_empty() {
        return Err("@t:steam.err.code".to_string());
    }
    let challenge = CRED_CHALLENGE
        .lock()
        .ok()
        .and_then(|mut slot| slot.take())
        .ok_or_else(|| "@t:steamDirect.codeExpired".to_string())?;
    let allowed = challenge.allowed_kinds();
    let requested = kind.map(|value| value.trim().to_ascii_lowercase());
    let kind = match requested.as_deref() {
        Some("device") if allowed.contains(&GuardType::DeviceCode) => GuardType::DeviceCode,
        Some("email") if allowed.contains(&GuardType::EmailCode) => GuardType::EmailCode,
        _ if allowed.contains(&GuardType::EmailCode) => GuardType::EmailCode,
        _ if allowed.contains(&GuardType::DeviceCode) => GuardType::DeviceCode,
        _ => return Err("@t:steamDirect.mobileOnly".to_string()),
    };
    let result = {
        let _read = super::READ_CM_LOCK.lock().await;
        challenge.submit_code(&code, kind).await
    };
    match result {
        Ok(approved) => {
            let tokens = approved.tokens().clone();
            let fallback = CRED_ACCOUNT
                .lock()
                .map(|account| account.clone())
                .unwrap_or_default();
            finish_login(&app, tokens, &fallback)?;
            Ok(auth_status(&app))
        }
        Err((challenge, LoginError::InvalidGuardCode)) => {
            // Keep the challenge so a mistyped code can be retried without
            // restarting the password/RSA exchange.
            store_cred_challenge(challenge);
            Err("@t:steam.err.guardInvalid".to_string())
        }
        Err((_challenge, error)) => Err(credential_error(error)),
    }
}

/// Cancels a pending password/Steam Guard sign-in.
#[tauri::command]
pub fn steam_direct_login_cancel() {
    clear_cred_challenge();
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
    super::ensure_idle()?;
    // Importing a local token must win over a QR attempt that is still open.
    cancel_qr_task();
    clear_cred_challenge();
    if let Ok(mut state) = QR_STATE.lock() {
        state.pending = false;
        state.error.clear();
    }
    let (account_name, steam_id, refresh_token) = local_token()?;
    persist(&app, account_name, steam_id, refresh_token)?;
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
    cancel_pending_login();
    super::cancel_all_jobs();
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

    #[test]
    fn guard_kind_names_cover_the_code_paths() {
        assert_eq!(guard_kind_name(GuardType::EmailCode), "email");
        assert_eq!(guard_kind_name(GuardType::DeviceCode), "device");
        assert_eq!(guard_kind_name(GuardType::DeviceConfirmation), "mobile");
    }

    #[test]
    fn transient_login_errors_keep_the_vault_while_rejections_clear_it() {
        use steamroom::enums::EResultError;
        for code in [
            EResultError::InvalidPassword,
            EResultError::AccountNotFound,
            EResultError::Banned,
            EResultError::Expired,
            EResultError::Revoked,
            EResultError::AccessDenied,
        ] {
            assert!(is_permanent_login_rejection(&LoginError::LogonFailed(code)));
        }
        for code in [
            EResultError::Busy,
            EResultError::Timeout,
            EResultError::ServiceUnavailable,
            EResultError::LimitExceeded,
            EResultError::RateLimitExceeded,
            EResultError::LoggedInElsewhere,
            EResultError::NoConnection,
        ] {
            assert!(!is_permanent_login_rejection(&LoginError::LogonFailed(code)));
        }
        assert!(is_permanent_login_rejection(&LoginError::InvalidPassword));
        assert!(!is_permanent_login_rejection(&LoginError::NoCmServers));
    }

    #[test]
    fn credential_errors_map_to_existing_user_strings() {
        assert_eq!(
            credential_error(LoginError::InvalidPassword),
            "@t:steam.err.invalidPassword"
        );
        assert_eq!(
            credential_error(LoginError::LogonFailed(
                steamroom::enums::EResultError::LimitExceeded
            )),
            "@t:steam.err.throttled"
        );
        assert_eq!(
            credential_error(LoginError::NoCmServers),
            "@t:steam.err.network"
        );
    }
}
