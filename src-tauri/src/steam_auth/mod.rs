//! Steam account sign-in and the owned-games read.
//!
//! Callers still use `steam_auth::steam_login_begin` and the other commands.
//!
//! | File | Owns |
//! |---|---|
//! | `wire.rs` | protobuf request bodies and response parsers |
//! | `vault.rs` | DPAPI-sealed refresh tokens |
//! | `session.rs` | the sign-in commands and HTTPS calls |
//!
//! The password is never stored or logged. Refresh tokens are sealed with
//! DPAPI. Access tokens stay in memory. UI errors are `@t:steam.err.*` keys.
//! Sign-in requests the `SteamClient` platform type, so one refresh token
//! carries `aud: ["web", "client"]` and serves both Web API calls and Steam
//! Direct CM logons.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::Emitter;
use zeroize::Zeroize;

pub const API_BASE: &str = "https://api.steampowered.com/IAuthenticationService";
pub const OWNED_GAMES_URL: &str = "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/";
/// The client's own app list also contains free licenses the account claimed but
/// never launched, which `GetOwnedGames` leaves out.
pub const CLIENT_APP_LIST_URL: &str =
    "https://api.steampowered.com/IClientCommService/GetClientAppList/v1/";
pub const FAMILY_GROUP_URL: &str =
    "https://api.steampowered.com/IFamilyGroupsService/GetFamilyGroupForUser/v1/";
pub const SHARED_LIBRARY_URL: &str =
    "https://api.steampowered.com/IFamilyGroupsService/GetSharedLibraryApps/v1/";
pub const HTTP_TIMEOUT_SECS: u64 = 12;
/// `EAuthTokenPlatformType.SteamClient`. Steam issues refresh tokens for this
/// platform with `aud: ["web", "client"]`, so one launcher sign-in works for
/// both Web API calls and Steam CM logon (direct downloads).
pub const PLATFORM_TYPE_STEAM_CLIENT: i64 = 1;
pub const WEBSITE_ID: &str = "Community";
/// The device name Steam shows in its own "authorized devices" list.
pub const DEVICE_NAME: &str = "efxlve-launcher";

/// `EAuthSessionGuardType` values we react to.
pub const GUARD_EMAIL_CODE: i64 = 2;
pub const GUARD_DEVICE_CODE: i64 = 3;
pub const GUARD_DEVICE_CONFIRMATION: i64 = 4;
pub const GUARD_EMAIL_CONFIRMATION: i64 = 5;

/// One in-flight sign-in kept between the `begin` / `code` / `status` commands.
#[derive(Clone, Default)]
pub struct PendingLogin {
    account_name: String,
    client_id: String,
    request_id: String,
    steam_id: String,
    /// Guard types Steam offered (`allowed_confirmations`).
    guard_types: Vec<i64>,
    /// Email domain hint for email Steam Guard codes.
    email_hint: String,
    /// Poll interval suggested by Steam, in seconds.
    interval: f32,
    /// Whether the refresh token should be sealed to disk.
    remember: bool,
    /// True once a guard code has been submitted; polling stays silent until then.
    code_sent: bool,
    /// True for the QR flow: the phone approves, so there is no local code step.
    qr: bool,
}

impl PendingLogin {
    fn needs_code(&self) -> bool {
        self.guard_types.contains(&GUARD_EMAIL_CODE)
            || self.guard_types.contains(&GUARD_DEVICE_CODE)
    }

    fn needs_confirmation(&self) -> bool {
        self.guard_types.contains(&GUARD_DEVICE_CONFIRMATION)
            || self.guard_types.contains(&GUARD_EMAIL_CONFIRMATION)
    }

    /// Code type to send: the mobile authenticator wins when both are offered.
    fn code_type(&self) -> i64 {
        if self.guard_types.contains(&GUARD_DEVICE_CODE) {
            GUARD_DEVICE_CODE
        } else {
            GUARD_EMAIL_CODE
        }
    }

    fn status(&self) -> SteamLoginStatus {
        let state = if self.qr || self.code_sent {
            "pending"
        } else if self.needs_code() {
            "code"
        } else if self.needs_confirmation() {
            "confirm"
        } else {
            "pending"
        };
        SteamLoginStatus {
            state: state.into(),
            account_name: self.account_name.clone(),
            steam_id: self.steam_id.clone(),
            email_hint: self.email_hint.clone(),
            interval: self.interval,
            confirm: self.needs_confirmation(),
        }
    }
}

/// A signed-in Steam account. The refresh token stays in memory while the app
/// runs and is sealed to disk only when "keep this session" was checked.
pub struct SteamSession {
    account_name: String,
    steam_id: String,
    refresh_token: String,
    access_token: Option<String>,
    /// Unix seconds when the access token stops working (0 = unknown).
    access_token_exp: u64,
}

impl SteamSession {
    fn access_token_valid(&self) -> Option<&str> {
        let token = self.access_token.as_deref()?;
        if self.access_token_exp > 0 && now_secs() + 60 >= self.access_token_exp {
            return None;
        }
        Some(token)
    }
}

/// The active Steam account for sibling modules such as Steam Direct. This is
/// the single sign-in source shared by web calls and CM logons.
#[derive(Clone)]
pub(crate) struct SharedSteamAccount {
    pub(crate) account_name: String,
    pub(crate) steam_id: String,
    pub(crate) refresh_token: String,
}

pub(crate) fn active_account(app: &tauri::AppHandle) -> Option<SharedSteamAccount> {
    ensure_disk_checked(app);
    let state = lock();
    state
        .session
        .as_ref()
        .filter(|session| !session.refresh_token.trim().is_empty())
        .map(|session| SharedSteamAccount {
            account_name: session.account_name.clone(),
            steam_id: session.steam_id.clone(),
            refresh_token: session.refresh_token.clone(),
        })
}

/// Stores a token from a legacy direct-only vault into the canonical account
/// vault, so Accounts and Steam Direct share one session.
pub(crate) fn adopt_client_session(
    app: &tauri::AppHandle,
    account_name: String,
    steam_id: String,
    mut refresh_token: String,
) -> Result<(), String> {
    if account_name.trim().is_empty()
        || refresh_token.trim().is_empty()
        || !valid_steam_id(&steam_id)
    {
        refresh_token.zeroize();
        return Err("@t:steam.err.account".to_string());
    }
    let mut session = SteamSession {
        account_name,
        steam_id,
        refresh_token,
        access_token: None,
        access_token_exp: 0,
    };
    let mut state = lock();
    if let Err(error) = persist_session(app, &session) {
        session.refresh_token.zeroize();
        return Err(error);
    }
    state.pending = None;
    state.disk_checked = true;
    state.session = Some(session);
    drop(state);
    // Accounts UI may have hydrated before the legacy token was migrated.
    let _ = app.emit("steam-auth-changed", ());
    Ok(())
}

/// Drops the active account session only when it is still the exact session
/// whose refresh token Steam rejected. A concurrent account switch or fresh
/// sign-in must never lose its vault because an older CM logon failed.
/// Returns whether the matching session was removed.
pub(crate) fn invalidate_active_session(
    app: &tauri::AppHandle,
    expected_steam_id: &str,
    expected_refresh_token: &str,
) -> bool {
    let mut state = lock();
    let matches = state.session.as_ref().is_some_and(|session| {
        session.steam_id == expected_steam_id
            && session.refresh_token == expected_refresh_token
    });
    if !matches {
        return false;
    }
    if let Some(mut session) = state.session.take() {
        session.refresh_token.zeroize();
        if let Some(token) = session.access_token.as_mut() {
            token.zeroize();
        }
    }
    let dir = auth_dir(app);
    remove_vault_session(app, expected_steam_id);
    let mut accounts = load_meta(&dir);
    accounts.retain(|account| account.steam_id != expected_steam_id);
    let _ = vault::write_meta(&dir, &accounts);
    drop(state);
    clear_legacy_direct_vault(app);
    let _ = app.emit("steam-auth-changed", ());
    true
}

pub(crate) fn clear_legacy_direct_vault(app: &tauri::AppHandle) {
    let _ = std::fs::remove_file(auth_dir(app).join("direct_client.bin"));
}

#[derive(Default)]
pub struct AuthState {
    pending: Option<PendingLogin>,
    session: Option<SteamSession>,
    /// Whether `<app_data>/steam/auth.bin` has been checked this process.
    disk_checked: bool,
}

pub static AUTH: Mutex<AuthState> = Mutex::new(AuthState {
    pending: None,
    session: None,
    disk_checked: false,
});

/// Poison-resistant lock: a panic elsewhere must not take sign-in down.
pub fn lock() -> std::sync::MutexGuard<'static, AuthState> {
    AUTH.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/* ---------- Public shapes shared with the frontend ---------- */

/// Sign-in state returned by `begin`, `code` and `status`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamLoginStatus {
    /// `idle` | `code` | `confirm` | `pending` | `signed_in`
    pub state: String,
    pub account_name: String,
    pub steam_id: String,
    pub email_hint: String,
    pub interval: f32,
    /// Steam also accepts a one-tap approval in the mobile app (or an email
    /// link) for this session, so the code is optional.
    pub confirm: bool,
}

impl SteamLoginStatus {
    fn idle() -> Self {
        Self {
            state: "idle".into(),
            account_name: String::new(),
            steam_id: String::new(),
            email_hint: String::new(),
            interval: 0.0,
            confirm: false,
        }
    }

    fn signed_in(session: &SteamSession) -> Self {
        Self {
            state: "signed_in".into(),
            account_name: session.account_name.clone(),
            steam_id: session.steam_id.clone(),
            email_hint: String::new(),
            interval: 0.0,
            confirm: false,
        }
    }
}

/// One owned Steam game (`IPlayerService/GetOwnedGames`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SteamOwnedGame {
    pub app_id: String,
    pub name: String,
    /// Total playtime in minutes, in Steam's own unit.
    pub playtime_forever: i64,
    pub playtime_two_weeks: i64,
    pub icon_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamOwnedGames {
    pub game_count: i64,
    pub games: Vec<SteamOwnedGame>,
}

/// One game shared with the account through Steam Families
/// (`IFamilyGroupsService/GetSharedLibraryApps`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SteamSharedGame {
    pub app_id: String,
    pub name: String,
    /// True when this is the account's own copy inside the family group.
    pub owned: bool,
    /// Steam ids of the members whose copy is being shared.
    pub owner_steam_ids: Vec<String>,
}

mod session;
pub(crate) mod vault;
mod wire;

// session.rs: http_client, field, field_str, field_i64, ApiCall, post_form, get_rsa_key, encrypt_password, finalize_web_login, generate_access_token, fetch_owned_games, owned_games_query, fetch_client_apps, fetch_family_group, fetch_shared_apps, family_shared_with, SteamQrLogin, steam_login_qr_begin, qr_svg, steam_login_begin, steam_login_code, steam_login_status, steam_logout, steam_get_saved_accounts, steam_switch_account, steam_remove_saved_account, steam_owned_games, steam_family_shared_apps, refresh_access_token
#[allow(unused_imports)]
pub use session::*;

#[allow(unused_imports)]
pub use vault::{
    StoredSession,
    auth_dir,
    SteamSavedAccount,
    vault_path,
    valid_steam_id,
    meta_path,
    load_meta,
    save_meta,
    persist_session,
    deactivate_vault,
    read_vault_session,
    remove_vault_session,
    load_stored_session,
    migrate_legacy_session,
    ensure_disk_checked,
    random_session_id,
    percent_decode,
    cookie_access_token,
    settoken_transfer,
};

#[allow(unused_imports)]
pub use wire::{
    put_varint,
    put_string,
    put_bytes,
    put_number,
    put_fixed64,
    protobuf_payload,
    decode_base64_bytes,
    encode_begin_request,
    encode_qr_begin_request,
    encode_poll_request,
    encode_guard_code_request,
    encode_generate_request,
    eresult_error,
    parse_begin_response,
    PollOutcome,
    parse_poll_response,
    parse_owned_games,
    parse_client_apps,
    token_exp_secs,
    jwt_sub,
    jwt_claim,
    token_has_client_audience,
};

#[cfg(test)]
mod tests;
