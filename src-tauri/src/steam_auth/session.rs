//! Steam sign-in commands: password, QR, guard code, account switch.
//!
//! The password is wiped after RSA encryption. Raw Steam errors stay in this
//! process; the UI receives a translation key.

use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::Manager;
use zeroize::Zeroize;

use super::vault::*;
use super::wire::*;
use super::*;

/* ---------- HTTP plumbing ---------- */

pub fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent("efxlve-launcher")
        .build()
        .map_err(|_| "@t:steam.err.network".to_string())
}

/// JSON field lookup that tolerates both Steam spellings (`client_id` and
/// `clientId`): Valve's serializer has changed between services before.
pub fn field<'a>(value: &'a Value, snake: &str, camel: &str) -> Option<&'a Value> {
    value.get(snake).or_else(|| value.get(camel))
}

/// Accepts a JSON string or number and normalizes it to a string (uint64
/// fields arrive as strings in protobuf JSON).
pub fn field_str(value: &Value, snake: &str, camel: &str) -> String {
    match field(value, snake, camel) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub fn field_i64(value: &Value, snake: &str, camel: &str) -> i64 {
    match field(value, snake, camel) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

/// Response body of one service call: the `response` object plus the
/// `x-eresult` header Steam uses for validation errors.
pub struct ApiCall {
    pub(super) eresult: i64,
    pub(super) body: Value,
}

impl ApiCall {
    pub(super) fn response(&self) -> &Value {
        self.body.get("response").unwrap_or(&Value::Null)
    }
}

pub async fn post_form(
    client: &reqwest::Client,
    method: &str,
    form: &[(String, String)],
) -> Result<ApiCall, String> {
    // `format=json` is mandatory here: a protobuf request otherwise gets a
    // binary protobuf response (`application/octet-stream`), which the JSON
    // parser below would reject even on success.
    let url = format!("{API_BASE}/{method}/v1/?format=json");
    let response = client
        .post(url)
        .form(form)
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    let status = response.status();
    let eresult = response
        .headers()
        .get("x-eresult")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(if status.is_success() { 1 } else { 2 });
    let body = response.text().await.unwrap_or_default();
    let payload: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if let Some(error) = http_status_error(status) {
        return Err(error);
    }
    Ok(ApiCall {
        eresult,
        body: payload,
    })
}

/// Maps a failed HTTP status to the UI error key. Only 401 proves the access
/// token is dead; 403/429/5xx can come from a WAF, VPN/WARP gateway or rate
/// limit while the session is still valid, so they must never sign the player
/// out (the same rule `status_ends_session` applies to the GET endpoints).
pub(super) fn http_status_error(status: reqwest::StatusCode) -> Option<String> {
    if status.is_success() {
        return None;
    }
    Some(if status_ends_session(status) {
        "@t:steam.err.sessionExpired".to_string()
    } else {
        // The status code is kept in the message so a user screenshot is
        // enough to diagnose; no Steam payload ever reaches the UI.
        format!("@t:steam.err.steam\u{1f}HTTP {status}")
    })
}

/// `GetPasswordRSAPublicKey` answers on GET only (Steam rejects it as POST).
pub async fn get_rsa_key(
    client: &reqwest::Client,
    account_name: &str,
) -> Result<(String, String, String), String> {
    let response = client
        .get(format!("{API_BASE}/GetPasswordRSAPublicKey/v1/"))
        .query(&[("account_name", account_name)])
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    if !response.status().is_success() {
        return Err("@t:steam.err.steam".to_string());
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    let body = payload.get("response").unwrap_or(&Value::Null);
    let modulus = field_str(body, "publickey_mod", "publickeyMod");
    let exponent = field_str(body, "publickey_exp", "publickeyExp");
    let timestamp = field_str(body, "timestamp", "timestamp");
    if modulus.is_empty() || exponent.is_empty() || timestamp.is_empty() {
        return Err("@t:steam.err.steam".to_string());
    }
    Ok((modulus, exponent, timestamp))
}

/// Encrypts the password with RSA PKCS#1 v1.5, exactly like SteamKit does.
pub fn encrypt_password(
    password: &str,
    modulus_hex: &str,
    exponent_hex: &str,
) -> Result<String, String> {
    use rsa::{BigUint, Pkcs1v15Encrypt, RsaPublicKey};
    let n = BigUint::parse_bytes(modulus_hex.as_bytes(), 16)
        .ok_or_else(|| "@t:steam.err.crypto".to_string())?;
    let e = BigUint::parse_bytes(exponent_hex.as_bytes(), 16)
        .ok_or_else(|| "@t:steam.err.crypto".to_string())?;
    let key = RsaPublicKey::new(n, e).map_err(|_| "@t:steam.err.crypto".to_string())?;

    // The plaintext copy is wiped even if encryption fails.
    let mut secret = password.as_bytes().to_vec();
    let encrypted = key.encrypt(&mut rand::thread_rng(), Pkcs1v15Encrypt, secret.as_slice());
    secret.zeroize();
    let encrypted = encrypted.map_err(|_| "@t:steam.err.crypto".to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(encrypted))
}

/// Mints a web access token the official way: `finalizelogin` → `settoken`
/// sets a `steamLoginSecure` cookie whose value carries `<steamid>||<token>`.
/// This is the primary path for the account's refresh token;
/// `GenerateAccessTokenForApp` stays as a fallback for tokens that accept it.
pub async fn finalize_web_login(
    client: &reqwest::Client,
    refresh_token: &str,
    steam_id: &str,
) -> Result<String, String> {
    let form = vec![
        ("nonce".to_string(), refresh_token.to_string()),
        ("sessionid".to_string(), random_session_id()),
        (
            "redir".to_string(),
            "https://steamcommunity.com/login/home/?goto=".to_string(),
        ),
    ];
    let response = client
        .post("https://login.steampowered.com/jwt/finalizelogin")
        .header("Origin", "https://steamcommunity.com")
        .header("Referer", "https://steamcommunity.com/")
        .form(&form)
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    if !response.status().is_success() {
        // A DPI box, VPN/WARP gateway or WAF can answer with 4xx/5xx while
        // the refresh token is still valid; never sign the user out for this.
        return Err("@t:steam.err.network".to_string());
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    if let Some(error) = payload.get("error").and_then(Value::as_i64) {
        if error != 0 {
            return Err(eresult_error(error));
        }
    }
    let (url, params) =
        settoken_transfer(&payload).ok_or_else(|| "@t:steam.err.steam".to_string())?;

    let mut transfer_form = vec![("steamID".to_string(), steam_id.to_string())];
    transfer_form.extend(params);
    // Redirects are disabled on purpose: the `steamLoginSecure` cookie is set
    // on the redirect response itself, which a following client would hide.
    let no_redirect = reqwest::Client::builder()
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent("efxlve-launcher")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "@t:steam.err.network".to_string())?;
    let response = no_redirect
        .post(url)
        .form(&transfer_form)
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    // An intercepted or rewritten transfer response carries no cookie; treat
    // it as a temporary network failure and retry on the next refresh.
    let cookie = response
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .find(|cookie| cookie.to_ascii_lowercase().starts_with("steamloginsecure="))
        .ok_or_else(|| "@t:steam.err.network".to_string())?;
    cookie_access_token(cookie).ok_or_else(|| "@t:steam.err.network".to_string())
}

/// Short-lived access token for Web API calls (works for hours, never written
/// to disk).
pub async fn generate_access_token(
    client: &reqwest::Client,
    refresh_token: &str,
    steam_id: &str,
) -> Result<String, String> {
    let form = protobuf_payload(&encode_generate_request(refresh_token, steam_id));
    let call = post_form(client, "GenerateAccessTokenForApp", &form).await?;
    if call.eresult != 1 {
        return Err(eresult_error(call.eresult));
    }
    let token = field_str(call.response(), "access_token", "accessToken");
    if token.is_empty() {
        return Err("@t:steam.err.sessionExpired".to_string());
    }
    Ok(token)
}

/// Only a 401 proves the access token is dead: WAFs, VPN/WARP gateways and
/// rate limits answer with 403/429/5xx while the session is still valid.
pub(super) fn status_ends_session(status: reqwest::StatusCode) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED
}

/// Query for the signed-in account's owned games. `include_played_free_games`
/// only returns free games the account has launched; `include_free_sub` adds
/// the free licenses claimed with "Add to Library" (Destiny 2 and other rows
/// that were missing), and `skip_unvetted_apps=false` keeps profile-limited
/// titles. The `steamid` parameter is mandatory with an access token: Steam's
/// gateway rejects the request with "Missing required routing parameter"
/// without it.
pub fn owned_games_query<'a>(access_token: &'a str, steam_id: &'a str) -> Vec<(&'a str, &'a str)> {
    vec![
        ("access_token", access_token),
        ("steamid", steam_id),
        ("include_appinfo", "1"),
        ("include_played_free_games", "1"),
        ("include_free_sub", "1"),
        ("skip_unvetted_apps", "false"),
        ("format", "json"),
    ]
}

/// Every owned game (installed or not), with Steam's own playtime.
pub async fn fetch_owned_games(
    client: &reqwest::Client,
    access_token: &str,
    steam_id: &str,
) -> Result<SteamOwnedGames, String> {
    let response = client
        .get(OWNED_GAMES_URL)
        .query(&owned_games_query(access_token, steam_id))
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(if status_ends_session(status) {
            "@t:steam.err.sessionExpired".to_string()
        } else {
            "@t:steam.err.network".to_string()
        });
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    Ok(parse_owned_games(
        payload.get("response").unwrap_or(&Value::Null),
    ))
}

/// The client's own app list, which still contains free licenses the account
/// claimed but never launched. Best effort: a stopped or old client may reject
/// the call, and the player-service list above remains the source of truth.
pub async fn fetch_client_apps(
    client: &reqwest::Client,
    access_token: &str,
) -> Result<Vec<SteamOwnedGame>, String> {
    let response = client
        .get(CLIENT_APP_LIST_URL)
        .query(&[
            ("access_token", access_token),
            ("fields", "games"),
            ("filters", "none"),
            ("language", "english"),
            ("format", "json"),
        ])
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    if !response.status().is_success() {
        return Err("@t:steam.err.network".to_string());
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    Ok(parse_client_apps(
        payload.get("response").unwrap_or(&Value::Null),
    ))
}

/* ---------- Commands ---------- */

/// Sign-in shape for the QR flow: the challenge URL plus an inline SVG QR code.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamQrLogin {
    pub challenge_url: String,
    /// Ready-to-embed SVG markup (black modules on white, for reliable scanning).
    pub svg: String,
    pub interval: f32,
}

/// Opens a QR sign-in: the phone scans the code, approves, and the poll below
/// completes the session. No password is involved.
#[tauri::command]
pub async fn steam_login_qr_begin(remember: Option<bool>) -> Result<SteamQrLogin, String> {
    let client = http_client()?;
    let call = post_form(
        &client,
        "BeginAuthSessionViaQR",
        &protobuf_payload(&encode_qr_begin_request()),
    )
    .await?;
    if call.eresult != 1 {
        return Err(eresult_error(call.eresult));
    }
    let response = call.response();
    let client_id = field_str(response, "client_id", "clientId");
    let request_id = field_str(response, "request_id", "requestId");
    let challenge_url = field_str(response, "challenge_url", "challengeUrl");
    if client_id.is_empty() || request_id.is_empty() || challenge_url.is_empty() {
        return Err("@t:steam.err.steam".to_string());
    }
    let mut guard_types = Vec::new();
    if let Some(confirmations) =
        field(response, "allowed_confirmations", "allowedConfirmations").and_then(Value::as_array)
    {
        for entry in confirmations {
            guard_types.push(field_i64(entry, "confirmation_type", "confirmationType"));
        }
    }
    let interval = field(response, "interval", "interval")
        .and_then(Value::as_f64)
        .unwrap_or(5.0) as f32;
    let remember = remember.unwrap_or(true);
    lock().pending = Some(PendingLogin {
        account_name: String::new(),
        client_id,
        request_id,
        steam_id: String::new(),
        guard_types,
        email_hint: String::new(),
        interval,
        remember,
        code_sent: true,
        qr: true,
    });
    Ok(SteamQrLogin {
        svg: qr_svg(&challenge_url)?,
        challenge_url,
        interval,
    })
}

/// QR code as inline SVG. Kept black-on-white: inverted codes are not scanned
/// reliably by every mobile client.
pub fn qr_svg(url: &str) -> Result<String, String> {
    let code = qrcode::QrCode::new(url.as_bytes()).map_err(|_| "@t:steam.err.steam".to_string())?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(180, 180)
        .quiet_zone(true)
        .build())
}

/// Step 1–2: fetch the RSA key, encrypt the password, open the auth session.
#[tauri::command]
pub async fn steam_login_begin(
    account_name: String,
    mut password: String,
    remember: Option<bool>,
) -> Result<SteamLoginStatus, String> {
    let account_name = account_name.trim().to_string();
    if account_name.is_empty() || password.is_empty() {
        return Err("@t:steam.err.invalidPassword".to_string());
    }
    let remember = remember.unwrap_or(true);
    let client = http_client()?;

    let (modulus, exponent, timestamp) = match get_rsa_key(&client, &account_name).await {
        Ok(key) => key,
        Err(err) => {
            password.zeroize();
            return Err(err);
        }
    };
    // `encrypt_password` wipes its own plaintext copy; this command's copy is
    // wiped as soon as the ciphertext exists — success or failure.
    let encrypted = match encrypt_password(&password, &modulus, &exponent) {
        Ok(encrypted) => encrypted,
        Err(err) => {
            password.zeroize();
            return Err(err);
        }
    };
    password.zeroize();

    // Nested `device_details` forces the protobuf payload form; the other auth
    // calls need it too, because `request_id` is a raw byte field.
    let request = encode_begin_request(&account_name, &encrypted, &timestamp, remember);
    let call = post_form(
        &client,
        "BeginAuthSessionViaCredentials",
        &protobuf_payload(&request),
    )
    .await?;
    if call.eresult != 1 {
        return Err(eresult_error(call.eresult));
    }
    let pending = parse_begin_response(&account_name, remember, call.response())?;
    let status = pending.status();
    lock().pending = Some(pending);
    Ok(status)
}

/// Step 3: submit the Steam Guard code (email or mobile authenticator).
#[tauri::command]
pub async fn steam_login_code(code: String) -> Result<SteamLoginStatus, String> {
    let code = code.trim().to_string();
    if code.is_empty() {
        return Err("@t:steam.err.guardInvalid".to_string());
    }
    let pending = lock()
        .pending
        .clone()
        .ok_or_else(|| "@t:steam.err.noSession".to_string())?;
    let client = http_client()?;
    let request = encode_guard_code_request(
        &pending.client_id,
        &pending.steam_id,
        &code,
        pending.code_type(),
    );
    let call = post_form(
        &client,
        "UpdateAuthSessionWithSteamGuardCode",
        &protobuf_payload(&request),
    )
    .await?;
    if call.eresult != 1 {
        return Err(eresult_error(call.eresult));
    }
    let mut state = lock();
    let Some(pending) = state.pending.as_mut() else {
        return Err("@t:steam.err.noSession".to_string());
    };
    pending.code_sent = true;
    Ok(pending.status())
}

/// Step 4 (and current session check): polls a pending login, or reports the
/// stored session. A status call never polls when no login is in flight.
#[tauri::command]
pub async fn steam_login_status(app: tauri::AppHandle) -> Result<SteamLoginStatus, String> {
    ensure_disk_checked(&app);
    let pending = lock().pending.clone();
    let Some(pending) = pending else {
        let state = lock();
        return Ok(match state.session.as_ref() {
            Some(session) => SteamLoginStatus::signed_in(session),
            None => SteamLoginStatus::idle(),
        });
    };

    let client = http_client()?;
    let request_id = decode_base64_bytes(&pending.request_id);
    if request_id.is_empty() {
        return Err("@t:steam.err.sessionNotFound".to_string());
    }
    let request = encode_poll_request(&pending.client_id, &request_id);
    let call = post_form(
        &client,
        "PollAuthSessionStatus",
        &protobuf_payload(&request),
    )
    .await?;
    if call.eresult != 1 {
        // 22 (Pending) is not an error: the user has not approved yet.
        if call.eresult == 22 {
            return Ok(pending.status());
        }
        return Err(eresult_error(call.eresult));
    }
    match parse_poll_response(call.response(), &pending) {
        PollOutcome::Approved {
            account_name,
            steam_id,
            refresh_token,
            access_token,
        } => {
            let mut session = SteamSession {
                account_name,
                steam_id,
                refresh_token,
                access_token: if access_token.is_empty() {
                    None
                } else {
                    Some(access_token)
                },
                access_token_exp: 0,
            };
            if let Some(token) = session.access_token.clone() {
                session.access_token_exp = token_exp_secs(&token);
            }
            let status = SteamLoginStatus::signed_in(&session);
            // Hold the account lock across vault/meta updates so a concurrent
            // direct CM rejection cannot race a fresh login's persisted token.
            let mut state = lock();
            if pending.remember {
                // A disk failure is non-fatal: the in-memory session still works
                // for this run and the next sign-in retries persistence.
                let _ = persist_session(&app, &session);
            } else {
                // A one-off session must not resurrect an older sealed token.
                deactivate_vault(&app);
            }
            state.pending = None;
            state.session = Some(session);
            drop(state);
            // A new account session owns the direct-download path too, so an
            // older account's running transfer must not keep using its CM login.
            crate::steam::cancel_all_jobs();
            clear_legacy_direct_vault(&app);
            Ok(status)
        }
        PollOutcome::Waiting { new_client_id } => {
            let mut state = lock();
            let Some(live) = state.pending.as_mut() else {
                return Err("@t:steam.err.expired".to_string());
            };
            if !new_client_id.is_empty() {
                live.client_id = new_client_id;
            }
            Ok(live.status())
        }
    }
}

/// Signs out: clears memory and marks the vault entry inactive (the sealed
/// account stays, so it can be switched back to later).
#[tauri::command]
pub fn steam_logout(app: tauri::AppHandle) {
    let mut state = lock();
    state.pending = None;
    if let Some(mut session) = state.session.take() {
        session.refresh_token.zeroize();
        if let Some(token) = session.access_token.as_mut() {
            token.zeroize();
        }
    }
    state.disk_checked = true;
    deactivate_vault(&app);
    drop(state);
    crate::steam::cancel_all_jobs();
    clear_legacy_direct_vault(&app);
}

/// Saved Steam accounts (sealed refresh tokens; passwords are never stored).
#[tauri::command]
pub fn steam_get_saved_accounts(app: tauri::AppHandle) -> Vec<SteamSavedAccount> {
    migrate_legacy_session(&app);
    load_meta(&auth_dir(&app))
}

/// Switches the launcher session to another saved Steam account.
#[tauri::command]
pub fn steam_switch_account(
    app: tauri::AppHandle,
    steam_id: String,
) -> Result<SteamLoginStatus, String> {
    if !valid_steam_id(&steam_id) {
        return Err("@t:steam.err.account".to_string());
    }
    let Some(session) = read_vault_session(&app, &steam_id) else {
        return Err("@t:steam.err.notSignedIn".to_string());
    };
    let status = SteamLoginStatus::signed_in(&session);
    let mut state = lock();
    let mut accounts = load_meta(&auth_dir(&app));
    for account in accounts.iter_mut() {
        account.is_active = account.steam_id == steam_id;
        if account.is_active {
            account.last_used = now_secs();
        }
    }
    save_meta(&auth_dir(&app), &accounts);
    state.pending = None;
    state.session = Some(session);
    state.disk_checked = true;
    drop(state);
    crate::steam::cancel_all_jobs();
    clear_legacy_direct_vault(&app);
    Ok(status)
}

/// Removes one saved account; the active session is dropped when it matches.
#[tauri::command]
pub fn steam_remove_saved_account(app: tauri::AppHandle, steam_id: String) {
    // Refuse anything that is not a SteamID64 before it becomes a file path.
    if !valid_steam_id(&steam_id) {
        return;
    }
    let mut state = lock();
    remove_vault_session(&app, &steam_id);
    let mut accounts = load_meta(&auth_dir(&app));
    accounts.retain(|account| account.steam_id != steam_id);
    save_meta(&auth_dir(&app), &accounts);
    let is_active = state
        .session
        .as_ref()
        .map(|session| session.steam_id == steam_id)
        .unwrap_or(false);
    if is_active {
        if let Some(mut session) = state.session.take() {
            session.refresh_token.zeroize();
        }
    }
    drop(state);
    if is_active {
        crate::steam::cancel_all_jobs();
        clear_legacy_direct_vault(&app);
    }
}

/// Every owned game on the signed-in account. The access token is refreshed
/// transparently; expired tokens are retried once with a fresh one.
#[tauri::command]
pub async fn steam_owned_games(app: tauri::AppHandle, force: Option<bool>) -> Result<SteamOwnedGames, String> {
    ensure_disk_checked(&app);

    let (steam_id, cached) = {
        let state = lock();
        let Some(session) = state.session.as_ref() else {
            return Err("@t:steam.err.notSignedIn".to_string());
        };
        (
            session.steam_id.clone(),
            session.access_token_valid().map(str::to_string),
        )
    };

    // Steam's list only changes when the user buys something, and the call takes
    // seconds: a day-long disk cache makes every start after the first instant.
    // The manual refresh passes `force` to bypass it.
    let previous = read_owned_cache_entry(&app, &steam_id);
    if !force.unwrap_or(false) {
        if let Some(ref entry) = previous {
            if cache_is_fresh(entry) {
                return Ok(entry.games.clone());
            }
        }
    }

    let client = http_client()?;
    let mut token = match cached {
        Some(token) => token,
        None => refresh_access_token(&client).await?,
    };

    let mut games = match fetch_owned_games(&client, &token, &steam_id).await {
        Err(err) if err == "@t:steam.err.sessionExpired" => {
            token = refresh_access_token(&client).await?;
            fetch_owned_games(&client, &token, &steam_id).await?
        }
        other => other?,
    };
    // The player service omits free licenses the account claimed but never
    // launched. The client's own app list still has them. Merge best-effort,
    // with a sanity cap so a catalog-sized response can never flood the library.
    // When the client is closed, keep the extras discovered by an earlier pass:
    // a Steam-closed refresh must not drop free licenses from the library.
    let cap = games.games.len().saturating_mul(2).saturating_add(5_000);
    let client_list = match fetch_client_apps(&client, &token).await {
        Ok(extra) if !extra.is_empty() && extra.len() <= cap => Some(extra),
        _ => None,
    };
    let mut client_extras: Vec<SteamOwnedGame> = Vec::new();
    if let Some(extra) = client_list {
        let mut known: std::collections::HashSet<String> =
            games.games.iter().map(|g| g.app_id.clone()).collect();
        for game in extra {
            if known.insert(game.app_id.clone()) {
                client_extras.push(game.clone());
                games.games.push(game);
            }
        }
    } else if let Some(ref entry) = previous {
        client_extras = entry.client_extras.clone();
        let mut known: std::collections::HashSet<String> =
            games.games.iter().map(|g| g.app_id.clone()).collect();
        for game in &client_extras {
            if known.insert(game.app_id.clone()) {
                games.games.push(game.clone());
            }
        }
    }
    games
        .games
        .sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games.game_count = games.games.len() as i64;
    write_owned_cache(&app, &steam_id, &games, &client_extras);
    Ok(games)
}

/* ---------- Owned-list disk cache ---------- */

/// A day is short enough that a purchase shows up on the next start, long
/// enough that the network call happens twice a day instead of every launch.
const OWNED_CACHE_TTL_SECS: u64 = 60 * 60 * 24;

/// Bumped when the owned-list request changes shape. A list cached by an older
/// query (without client-applications, or with the wrong client name field)
/// must not keep hiding the missing games.
const OWNED_CACHE_VERSION: u32 = 3;

#[derive(serde::Serialize, serde::Deserialize)]
struct OwnedCache {
    #[serde(default)]
    version: u32,
    steam_id: String,
    at: u64,
    games: SteamOwnedGames,
    /// Client-list games missing from the player-service list. They survive a
    /// refresh performed while the Steam client is closed.
    #[serde(default)]
    client_extras: Vec<SteamOwnedGame>,
}

fn owned_cache_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("steam").join("owned_games.json"))
}

fn read_owned_cache_entry(app: &tauri::AppHandle, steam_id: &str) -> Option<OwnedCache> {
    let path = owned_cache_path(app)?;
    let raw = std::fs::read(path).ok()?;
    let cache: OwnedCache = serde_json::from_slice(&raw).ok()?;
    (cache.version == OWNED_CACHE_VERSION && cache.steam_id == steam_id).then_some(cache)
}

fn cache_is_fresh(cache: &OwnedCache) -> bool {
    let Ok(now) = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) else {
        return false;
    };
    now.as_secs().saturating_sub(cache.at) < OWNED_CACHE_TTL_SECS
}

fn write_owned_cache(
    app: &tauri::AppHandle,
    steam_id: &str,
    games: &SteamOwnedGames,
    client_extras: &[SteamOwnedGame],
) {
    let Some(path) = owned_cache_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let cache = OwnedCache {
        version: OWNED_CACHE_VERSION,
        steam_id: steam_id.to_string(),
        at: now,
        games: games.clone(),
        client_extras: client_extras.to_vec(),
    };
    if let Ok(raw) = serde_json::to_vec(&cache) {
        let _ = std::fs::write(path, raw);
    }
}

/// Games family members share with the signed-in account. The caller's own
/// copies are excluded (`include_own=false`): `GetOwnedGames` already lists
/// them. Empty when the account is in no Steam family.
#[tauri::command]
pub async fn steam_family_shared_apps(
    app: tauri::AppHandle,
    force: Option<bool>,
) -> Result<Vec<SteamSharedGame>, String> {
    ensure_disk_checked(&app);

    let cached = {
        let state = lock();
        let Some(session) = state.session.as_ref() else {
            return Err("@t:steam.err.notSignedIn".to_string());
        };
        session.access_token_valid().map(str::to_string)
    };

    // Same reasoning as the owned list: family sharing changes rarely and the
    // call is a network round trip on the boot path.
    if !force.unwrap_or(false) {
        if let Some(shared) = read_shared_cache(&app) {
            return Ok(shared);
        }
    }

    let client = http_client()?;
    let token = match cached {
        Some(token) => token,
        None => refresh_access_token(&client).await?,
    };

    let shared = match family_shared_with(&client, &token).await {
        Err(err) if err == "@t:steam.err.sessionExpired" => {
            let fresh = refresh_access_token(&client).await?;
            family_shared_with(&client, &fresh).await?
        }
        other => other?,
    };
    write_shared_cache(&app, &shared);
    Ok(shared)
}

fn shared_cache_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("steam").join("family_shared.json"))
}

#[derive(serde::Serialize, serde::Deserialize)]
struct SharedCache {
    at: u64,
    games: Vec<SteamSharedGame>,
}

fn read_shared_cache(app: &tauri::AppHandle) -> Option<Vec<SteamSharedGame>> {
    let path = shared_cache_path(app)?;
    let raw = std::fs::read(path).ok()?;
    let cache: SharedCache = serde_json::from_slice(&raw).ok()?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    (now.saturating_sub(cache.at) < OWNED_CACHE_TTL_SECS).then_some(cache.games)
}

fn write_shared_cache(app: &tauri::AppHandle, games: &[SteamSharedGame]) {
    let Some(path) = shared_cache_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let cache = SharedCache {
        at: now,
        games: games.to_vec(),
    };
    if let Ok(raw) = serde_json::to_vec(&cache) {
        let _ = std::fs::write(path, raw);
    }
}

async fn family_shared_with(
    client: &reqwest::Client,
    access_token: &str,
) -> Result<Vec<SteamSharedGame>, String> {
    let group = fetch_family_group(client, access_token).await?;
    if group.is_empty() {
        return Ok(Vec::new());
    }
    fetch_shared_apps(client, access_token, &group).await
}

/// The caller's Steam Families group id (empty when they are in none).
pub async fn fetch_family_group(
    client: &reqwest::Client,
    access_token: &str,
) -> Result<String, String> {
    let response = client
        .get(FAMILY_GROUP_URL)
        .query(&[("access_token", access_token), ("format", "json")])
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(if status_ends_session(status) {
            "@t:steam.err.sessionExpired".to_string()
        } else {
            "@t:steam.err.network".to_string()
        });
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    Ok(parse_family_group_id(
        payload.get("response").unwrap_or(&Value::Null),
    ))
}

/// Games other family members share with the account.
pub async fn fetch_shared_apps(
    client: &reqwest::Client,
    access_token: &str,
    family_group_id: &str,
) -> Result<Vec<SteamSharedGame>, String> {
    let response = client
        .get(SHARED_LIBRARY_URL)
        .query(&[
            ("access_token", access_token),
            ("family_groupid", family_group_id),
            ("include_own", "false"),
            ("include_excluded", "false"),
            ("format", "json"),
        ])
        .send()
        .await
        .map_err(|_| "@t:steam.err.network".to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(if status_ends_session(status) {
            "@t:steam.err.sessionExpired".to_string()
        } else {
            "@t:steam.err.network".to_string()
        });
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "@t:steam.err.steam".to_string())?;
    Ok(parse_shared_apps(payload.get("response").unwrap_or(&Value::Null)))
}

/// Mints (and caches in memory) a new access token for the session. The sealed
/// refresh token stays on disk untouched; access tokens are never persisted.
pub async fn refresh_access_token(client: &reqwest::Client) -> Result<String, String> {
    let (refresh_token, steam_id) = {
        let state = lock();
        let Some(session) = state.session.as_ref() else {
            return Err("@t:steam.err.notSignedIn".to_string());
        };
        (session.refresh_token.clone(), session.steam_id.clone())
    };
    let token = match finalize_web_login(client, &refresh_token, &steam_id).await {
        Ok(token) => token,
        Err(primary) => generate_access_token(client, &refresh_token, &steam_id)
            .await
            .map_err(|_| primary)?,
    };
    let mut state = lock();
    if let Some(session) = state.session.as_mut() {
        session.access_token_exp = token_exp_secs(&token);
        session.access_token = Some(token.clone());
    } else {
        return Err("@t:steam.err.notSignedIn".to_string());
    }
    Ok(token)
}

/// Active Steam64 id for the in-app QR/credentials session, if signed in.
pub fn current_steam_id(app: &tauri::AppHandle) -> Option<String> {
    ensure_disk_checked(app);
    lock().session.as_ref().map(|s| s.steam_id.clone())
}

/// Active `(steam_id, access_token)` for the in-app Steam session, minting a
/// fresh token from the sealed refresh token when expired or missing.
pub async fn current_access_token(app: &tauri::AppHandle) -> Option<(String, String)> {
    ensure_disk_checked(app);
    let (steam_id, cached) = {
        let state = lock();
        let session = state.session.as_ref()?;
        (
            session.steam_id.clone(),
            session.access_token_valid().map(str::to_string),
        )
    };
    if let Some(token) = cached {
        return Some((steam_id, token));
    }
    let client = http_client().ok()?;
    let fresh = refresh_access_token(&client).await.ok()?;
    Some((steam_id, fresh))
}
