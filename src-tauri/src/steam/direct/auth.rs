//! Shared Steam account session for direct downloads.
//!
//! Accounts sign in through `steam_auth` with the SteamClient platform type,
//! whose refresh token carries `aud: ["web", "client"]`. That single stored
//! session is reused here for CM logon. Older `direct_client.bin` sessions are
//! migrated into the account vault on first use; a saved account token from an
//! older launcher build (web-only) reports `reauth` until the user signs in
//! again in Accounts.

use prost::Message;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use steamroom::client::msg::ClientMsg;
use steamroom::client::{LoggedIn, Ready, SteamClient};
use steamroom::connection::{CmServer, Protocol};
use steamroom::generated::{c_msg_ip_address, CMsgClientLogon, CMsgIpAddress};
use steamroom::messages::EMsg;
use steamroom::transport::tcp::TcpTransport;
use steamroom::transport::websocket::WebSocketTransport;
use steamroom::types::SteamId;
use steamroom_client::login::{ClientOs, LoginError};

use crate::steam_auth::vault::dpapi;
use crate::steam_auth::SharedSteamAccount;

use super::super::vdf::{parse_vdf, Vdf};

const LEGACY_VAULT_FILE: &str = "direct_client.bin";
/// Upper bound for fetching the CM server list; defaults take over on timeout.
const CM_FETCH_TIMEOUT: Duration = Duration::from_secs(5);
/// One CM server handshake must not hold the next server or the WebSocket
/// fallback hostage on blocked ports.
const CM_SERVER_TIMEOUT: Duration = Duration::from_secs(4);
/// Total budget per protocol phase before trying the next protocol.
const CM_PROTOCOL_BUDGET: Duration = Duration::from_secs(10);
const DEVICE_NAME: &str = "efxlve-launcher";

/// The pre-unification direct-only session file. It is read once for migration
/// and deleted after its token is adopted into the account vault.
#[derive(Deserialize)]
struct LegacyClientSession {
    #[serde(rename = "accountName")]
    account_name: String,
    #[serde(rename = "steamId", default)]
    steam_id: String,
    #[serde(rename = "refreshToken")]
    refresh_token: String,
}

/// Status of the direct-download Steam session.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectAuthStatus {
    /// `idle` | `reauth` | `signed_in`
    pub state: String,
    pub account_name: String,
    pub steam_id: String,
}

fn legacy_vault_path(app: &tauri::AppHandle) -> std::path::PathBuf {
    crate::steam_auth::auth_dir(app).join(LEGACY_VAULT_FILE)
}

fn load_legacy(app: &tauri::AppHandle) -> Option<LegacyClientSession> {
    let sealed = std::fs::read(legacy_vault_path(app)).ok()?;
    let plain = zeroize::Zeroizing::new(dpapi::unprotect(&sealed).ok()?);
    let mut session: LegacyClientSession = serde_json::from_slice(&plain).ok()?;
    if session.steam_id.trim().is_empty() {
        session.steam_id = crate::steam_auth::jwt_sub(&session.refresh_token).unwrap_or_default();
    }
    if session.refresh_token.trim().is_empty()
        || session.account_name.trim().is_empty()
        || !crate::steam_auth::valid_steam_id(&session.steam_id)
    {
        return None;
    }
    Some(session)
}

enum DirectSession {
    Ready(SharedSteamAccount),
    NeedsReauth {
        account_name: String,
        steam_id: String,
    },
    SignedOut,
}

/// Resolves the shared account session for Steam Direct. A legacy direct token
/// for the same account upgrades an older web-only sign-in (or a direct-only
/// install) into the canonical account vault and is then removed.
fn resolve_session(app: &tauri::AppHandle) -> DirectSession {
    if let Some(account) = crate::steam_auth::active_account(app) {
        if crate::steam_auth::token_has_client_audience(&account.refresh_token) {
            return DirectSession::Ready(account);
        }
        if let Some(legacy) = load_legacy(app) {
            if legacy.steam_id == account.steam_id
                && crate::steam_auth::token_has_client_audience(&legacy.refresh_token)
                && crate::steam_auth::adopt_client_session(
                    app,
                    account.account_name.clone(),
                    account.steam_id.clone(),
                    legacy.refresh_token.clone(),
                )
                .is_ok()
            {
                let _ = std::fs::remove_file(legacy_vault_path(app));
                return DirectSession::Ready(SharedSteamAccount {
                    account_name: account.account_name,
                    steam_id: account.steam_id,
                    refresh_token: legacy.refresh_token,
                });
            }
        }
        return DirectSession::NeedsReauth {
            account_name: account.account_name,
            steam_id: account.steam_id,
        };
    }
    let Some(legacy) = load_legacy(app) else {
        return DirectSession::SignedOut;
    };
    if !crate::steam_auth::token_has_client_audience(&legacy.refresh_token) {
        return DirectSession::SignedOut;
    }
    if crate::steam_auth::adopt_client_session(
        app,
        legacy.account_name.clone(),
        legacy.steam_id.clone(),
        legacy.refresh_token.clone(),
    )
    .is_ok()
    {
        let _ = std::fs::remove_file(legacy_vault_path(app));
        DirectSession::Ready(SharedSteamAccount {
            account_name: legacy.account_name,
            steam_id: legacy.steam_id,
            refresh_token: legacy.refresh_token,
        })
    } else {
        DirectSession::SignedOut
    }
}

pub(crate) fn steam_id(app: &tauri::AppHandle) -> String {
    match resolve_session(app) {
        DirectSession::Ready(account) => account.steam_id,
        DirectSession::NeedsReauth { steam_id, .. } => steam_id,
        DirectSession::SignedOut => String::new(),
    }
}

pub(crate) fn auth_status(app: &tauri::AppHandle) -> SteamDirectAuthStatus {
    match resolve_session(app) {
        DirectSession::Ready(account) => SteamDirectAuthStatus {
            state: "signed_in".into(),
            account_name: account.account_name,
            steam_id: account.steam_id,
        },
        DirectSession::NeedsReauth {
            account_name,
            steam_id,
        } => SteamDirectAuthStatus {
            state: "reauth".into(),
            account_name,
            steam_id,
        },
        DirectSession::SignedOut => SteamDirectAuthStatus {
            state: "idle".into(),
            account_name: String::new(),
            steam_id: String::new(),
        },
    }
}

fn login_error(error: LoginError) -> String {
    match error {
        LoginError::LogonFailed(code) if is_permanent_logon_code(code) => {
            "@t:steam.err.notSignedIn".to_string()
        }
        // Busy/timeout/rate-limit/logged-in-elsewhere/no-connection and a
        // rejected CM logon (InvalidPassword, AccessDenied, InsufficientPrivilege)
        // are transient: the shared vault stays intact and the UI must not claim
        // the user was signed out.
        LoginError::LogonFailed(code) => format!("@t:steamDirect.failed\u{1f}{code:?}"),
        LoginError::InvalidPassword => "@t:steamDirect.failed\u{1f}InvalidPassword".to_string(),
        LoginError::Transport(_) | LoginError::NoCmServers => "@t:steam.err.network".to_string(),
        other => format!("@t:steamDirect.failed\u{1f}{other}"),
    }
}

/// Only a definitive account/token revocation may erase the shared session.
/// Steam CM also answers a still-valid token with `InvalidPassword`,
/// `AccessDenied` or `InsufficientPrivilege` during maintenance, rate limits,
/// concurrent logons or updates; treating those as permanent erased the vault
/// and repeatedly signed the player out of Steam.
fn is_permanent_logon_code(code: steamroom::enums::EResultError) -> bool {
    use steamroom::enums::EResultError;
    matches!(
        code,
        EResultError::AccountNotFound
            | EResultError::Banned
            | EResultError::Expired
            | EResultError::Revoked
            | EResultError::InvalidSteamID
    )
}

/// Only a real token revocation should erase the sealed session. Transient CM
/// refusals (`InvalidPassword`, `AccessDenied`, `InsufficientPrivilege`) and
/// Steam maintenance replies (`Busy`, `Timeout`, `ServiceUnavailable`, rate
/// limits, connection drops) keep the vault intact.
fn is_permanent_login_rejection(error: &LoginError) -> bool {
    match error {
        LoginError::LogonFailed(code) => is_permanent_logon_code(*code),
        _ => false,
    }
}

/// Opens an authenticated CM session with the shared account token.
pub(crate) async fn connect(app: &tauri::AppHandle) -> Result<SteamClient<LoggedIn>, String> {
    let account = match resolve_session(app) {
        DirectSession::Ready(account) => account,
        DirectSession::NeedsReauth { .. } => {
            return Err("@t:steamDirect.reauthNotice".to_string());
        }
        DirectSession::SignedOut => {
            return Err("@t:steam.err.notSignedIn".to_string());
        }
    };
    let expected_id = account.steam_id.clone();
    let expected_token = account.refresh_token.clone();
    match login_client(account.account_name, account.refresh_token).await {
        Ok(client) => Ok(client),
        Err(error) => {
            if is_permanent_login_rejection(&error) {
                // Only remove the session whose exact token Steam rejected;
                // a concurrent account switch or fresh login must survive.
                crate::steam_auth::invalidate_active_session(app, &expected_id, &expected_token);
            }
            Err(login_error(error))
        }
    }
}

/// A unique non-zero logon ID for one CM session. Steam allows only one
/// session per account, public IP and logon ID; the newer logon replaces the
/// older one. The official Steam client derives its logon ID from the machine's
/// private IP, while steamroom's token logon leaves `obfuscated_private_ip`
/// unset, so a launcher CM session could replace the user's Steam client and
/// knock it offline. A random non-zero value keeps every launcher session
/// distinct from the Steam client and from other launcher sessions.
fn fresh_logon_id() -> u32 {
    loop {
        let value = rand::random::<u32>();
        if value != 0 {
            return value;
        }
    }
}

#[cfg(target_os = "windows")]
fn platform_client_os() -> ClientOs {
    ClientOs::WINDOWS_11
}

/// `EOSType::MacOSUnknown`; Steam records the OS family without guessing a
/// Windows version on non-Windows builds.
#[cfg(target_os = "macos")]
fn platform_client_os() -> ClientOs {
    ClientOs::new(-102)
}

/// `EOSType::LinuxUnknown`.
#[cfg(all(unix, not(target_os = "macos")))]
fn platform_client_os() -> ClientOs {
    ClientOs::new(-203)
}

#[cfg(not(any(target_os = "windows", target_os = "macos", unix)))]
fn platform_client_os() -> ClientOs {
    ClientOs::new(-1)
}

/// Builds the token logon request with an explicit logon ID in both the modern
/// `obfuscated_private_ip` field and its legacy `uint32` twin, as SteamKit and
/// the Steam client send it.
fn logon_message(account_name: &str, refresh_token: &str, logon_id: u32) -> CMsgClientLogon {
    CMsgClientLogon {
        protocol_version: Some(steamroom::client::PROTOCOL_VERSION),
        cell_id: Some(0),
        client_os_type: Some(platform_client_os().value() as u32),
        machine_name: Some(DEVICE_NAME.to_string()),
        machine_name_userchosen: Some(DEVICE_NAME.to_string()),
        account_name: Some(account_name.to_string()),
        access_token: Some(refresh_token.to_string()),
        obfuscated_private_ip: Some(CMsgIpAddress {
            ip: Some(c_msg_ip_address::Ip::V4(logon_id)),
        }),
        deprecated_obfustucated_private_ip: Some(logon_id),
        ..Default::default()
    }
}

/// Discovers CM servers and opens a ready connection, trying every TCP server
/// before falling back to WebSocket servers. Each attempt has its own timeout
/// and each protocol a total budget so blocked TCP ports reach the WebSocket
/// fallback instead of hanging for minutes.
async fn connect_ready() -> Result<SteamClient<Ready>, LoginError> {
    let servers = tokio::time::timeout(CM_FETCH_TIMEOUT, CmServer::fetch())
        .await
        .ok()
        .and_then(|result| result.ok())
        .unwrap_or_else(CmServer::defaults);
    let mut last_error = None;
    for protocol in [Protocol::Tcp, Protocol::WebSocket] {
        let deadline = tokio::time::Instant::now() + CM_PROTOCOL_BUDGET;
        for server in servers
            .iter()
            .filter(|server| server.protocol == protocol)
        {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let attempt = CM_SERVER_TIMEOUT.min(remaining);
            match tokio::time::timeout(attempt, try_connect_ready(server)).await {
                Ok(Ok(client)) => return Ok(client),
                Ok(Err(error)) => last_error = Some(error),
                Err(_) => {
                    last_error = Some(LoginError::Transport(steamroom::Error::Connection(
                        steamroom::error::ConnectionError::Io(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "CM server connection timed out",
                        )),
                    )));
                }
            }
        }
    }
    Err(last_error.unwrap_or(LoginError::NoCmServers))
}

async fn try_connect_ready(server: &CmServer) -> Result<SteamClient<Ready>, LoginError> {
    match server.protocol {
        Protocol::Tcp => {
            let transport = TcpTransport::connect(server).await?;
            let (client, _rx) = SteamClient::connect(transport).await?;
            Ok(client.encrypt().await?.prepare().await?)
        }
        Protocol::WebSocket => {
            let transport = WebSocketTransport::connect(server).await?;
            let (client, _rx) = SteamClient::connect_ws(transport).await?;
            Ok(client.prepare().await?)
        }
    }
}

async fn login_client(
    account_name: String,
    refresh_token: String,
) -> Result<SteamClient<LoggedIn>, LoginError> {
    super::ensure_crypto_provider();
    let client = connect_ready().await?;
    let logon = logon_message(&account_name, &refresh_token, fresh_logon_id());
    let body = logon.encode_to_vec();
    let mut msg = ClientMsg::with_body(EMsg::CLIENT_LOGON, &body);
    msg.header.steamid = Some(SteamId::from_parts(1, 1, 1, 0).raw());
    msg.header.client_sessionid = Some(0);
    match client.login(msg).await {
        Ok((client, _response)) => Ok(client),
        Err(steamroom::Error::Connection(
            steamroom::error::ConnectionError::LogonFailed(code),
        )) => Err(LoginError::LogonFailed(code)),
        Err(error) => Err(LoginError::Transport(error)),
    }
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
    local_token()
        .map(|(_, steam_id, _)| steam_id)
        .unwrap_or_default()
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

#[cfg(test)]
mod tests {
    use super::*;

    /// Live check that the launcher's own token logon path (with a fresh logon
    /// ID) is accepted by Steam CM for two consecutive sessions. Run with the
    /// Steam client open or closed: `cargo test live_token_logon -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "live Steam CM token logon using the local client's cached token"]
    async fn live_token_logon_with_unique_ids() {
        let (account_name, _steam_id, refresh_token) = local_token().expect("local Steam token");
        let first = login_client(account_name.clone(), refresh_token.clone())
            .await
            .expect("first token logon");
        drop(first);
        let second = login_client(account_name, refresh_token)
            .await
            .expect("second token logon");
        drop(second);
    }

    #[test]
    fn logon_carries_a_nonzero_logon_id_in_both_fields() {
        assert_ne!(fresh_logon_id(), 0);
        let logon = logon_message("account", "refresh-token", 0x1234_5678);
        assert_eq!(logon.account_name.as_deref(), Some("account"));
        assert_eq!(logon.access_token.as_deref(), Some("refresh-token"));
        assert_eq!(logon.machine_name.as_deref(), Some(DEVICE_NAME));
        assert_eq!(logon.machine_name_userchosen.as_deref(), Some(DEVICE_NAME));
        assert_eq!(logon.client_os_type, Some(platform_client_os().value() as u32));
        assert_eq!(logon.deprecated_obfustucated_private_ip, Some(0x1234_5678));
        let encoded = logon.encode_to_vec();
        let logon_id = logon
            .obfuscated_private_ip
            .and_then(|ip| ip.ip)
            .and_then(|ip| match ip {
                c_msg_ip_address::Ip::V4(value) => Some(value),
                _ => None,
            });
        assert_eq!(logon_id, Some(0x1234_5678));
        assert!(!encoded.is_empty());
    }

    #[test]
    fn login_users_pick_the_newest_timestamp_when_no_most_recent_flag() {
        let dir =
            std::env::temp_dir().join(format!("efxlve-steam-direct-users-{}", std::process::id()));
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
    fn transient_login_errors_keep_the_vault_while_rejections_clear_it() {
        use steamroom::enums::EResultError;
        // Definitive account/token revocation clears the sealed session.
        for code in [
            EResultError::AccountNotFound,
            EResultError::Banned,
            EResultError::Expired,
            EResultError::Revoked,
        ] {
            assert!(is_permanent_login_rejection(&LoginError::LogonFailed(code)));
        }
        // Steam CM refusals that happen during updates, rate limits or
        // concurrent logons must never erase the shared Steam login.
        for code in [
            EResultError::InvalidPassword,
            EResultError::AccessDenied,
            EResultError::InsufficientPrivilege,
            EResultError::Busy,
            EResultError::Timeout,
            EResultError::ServiceUnavailable,
            EResultError::LimitExceeded,
            EResultError::RateLimitExceeded,
            EResultError::LoggedInElsewhere,
            EResultError::NoConnection,
        ] {
            assert!(!is_permanent_login_rejection(&LoginError::LogonFailed(
                code
            )));
        }
        assert!(!is_permanent_login_rejection(&LoginError::InvalidPassword));
        assert!(!is_permanent_login_rejection(&LoginError::NoCmServers));
    }

    #[test]
    fn transient_logon_failures_are_not_reported_as_signed_out() {
        use steamroom::enums::EResultError;
        assert!(login_error(LoginError::InvalidPassword).starts_with("@t:steamDirect.failed"));
        assert!(login_error(LoginError::LogonFailed(EResultError::InvalidPassword))
            .starts_with("@t:steamDirect.failed"));
        assert!(login_error(LoginError::LogonFailed(EResultError::AccessDenied))
            .starts_with("@t:steamDirect.failed"));
        assert!(login_error(LoginError::LogonFailed(EResultError::InsufficientPrivilege))
            .starts_with("@t:steamDirect.failed"));
        assert_eq!(
            login_error(LoginError::LogonFailed(EResultError::Expired)),
            "@t:steam.err.notSignedIn"
        );
        assert_eq!(
            login_error(LoginError::LogonFailed(EResultError::Revoked)),
            "@t:steam.err.notSignedIn"
        );
        let busy = login_error(LoginError::LogonFailed(EResultError::Busy));
        assert!(busy.starts_with("@t:steamDirect.failed\u{1f}"));
        assert_eq!(login_error(LoginError::NoCmServers), "@t:steam.err.network");
    }
}
