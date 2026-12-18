//! Rockstar Games account sign-in and owned-library import.
//!
//! The real sign-in form is opened in a child webview with the small
//! `rgscQuery` bridge the launcher page expects. When the login succeeds the
//! bridge hands back the auth code, which is exchanged at
//! `rgl.rockstargames.com` for the launcher token. A ROS ticket then reads the
//! account's package list. The Social Club bearer cookie (when present) is
//! kept for achievements.
//!
//! All of this is an undocumented first-party flow; failures are isolated to
//! this module and fall back to local install detection.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewBuilder, WebviewUrl};

use super::accounts;
use super::rockstar;
use super::rockstar_vault::{self, RockstarTokens};

const LABEL: &str = "rockstar-login";
const SIGN_IN_URL: &str = "https://signin.rockstargames.com/signin/user-form?cid=launcher&lang=en-US";
const LAUNCHER_SITE: &str = "https://rgl.rockstargames.com";
const GATEWAY: &str = "https://rgl.rockstargames.com/api/connect/gateway";
const ROS_BASE: &str = "https://rgl-prod.ros.rockstargames.com/launcher/11/launcherservices/";
const TICKET_MARGIN_SECS: u64 = 15 * 60;

static SESSION: Mutex<Option<RockstarTokens>> = Mutex::new(None);
/// One code exchange at a time; the login page can repeat its redirect call.
static ACCEPTING: AtomicBool = AtomicBool::new(false);

const BRIDGE_SCRIPT: &str = r#"
(function () {
  if (window.__efxlveRgsc) return 'again';
  if (!/(^|\.)rockstargames\.com$/i.test(location.hostname)) return;
  window.__efxlveRgsc = true;
  var fp = __EFXLV_FINGERPRINT__;
  var seq = 0;
  function later(cb, v) { setTimeout(function () { try { if (cb) cb(v); } catch (e) {} }, 0); }
  var answers = {
    GetWindowConfig: { serviceInfo: { rosPlatform: 'pc' }, platformInfo: {} },
    GetDeviceId: { fingerprintKvp: fp },
    GetVersionInfo: { isDebugSdk: false },
    GetProfileList: { profiles: [] },
    GetCommandLineArguments: { arguments: [] }
  };
  window.rgscQueryCancel = function () {};
  window.rgscQuery = function (q) {
    q = q || {};
    var p = q.params || {};
    if (q.method === 'CallAuthResult' && p.authCode) {
      later(q.onSuccess, {});
      setTimeout(function () {
        location.replace('https://efxlve.local/rockstar-session?code=' + encodeURIComponent(p.authCode));
      }, 50);
    } else if ((q.method === 'CallAuthResult' && p.result === 3) || (q.method === 'CallSetWindowState' && p.state === 3)) {
      later(q.onSuccess, {});
      setTimeout(function () { location.replace('https://efxlve.local/rockstar-session?cancel=1'); }, 50);
    } else if (q.method === 'CallLaunchExternalBrowser' && p.url) {
      window.open(p.url, '_blank');
      later(q.onSuccess, {});
    } else {
      later(q.onSuccess, Object.prototype.hasOwnProperty.call(answers, q.method) ? answers[q.method] : {});
    }
    return ++seq;
  };
  window.rgscAddSubscription = function (s) {
    s = s || {};
    if (s.method === 'OnStartAuth') {
      later(s.onSuccess, {
        launchPlatform: 0,
        titleLaunchInfo: { activeTitleName: 'launcher', externalPlatformInfo: {} },
        profile: null,
        errorMessage: null
      });
    }
    return ++seq;
  };
  // Keep the launcher settings button hidden and pin the close control on top
  // of the page without replacing or rewriting the sign-in document.
  function decorate() {
    var head = document.head || document.documentElement;
    if (head && !document.getElementById('efxlve-close-style')) {
      var css = document.createElement('style');
      css.id = 'efxlve-close-style';
      css.textContent = '[data-ui-name="launcherSettings"]{display:none!important}';
      head.appendChild(css);
    }
    if (!document.body || document.getElementById('efxlve-rockstar-close')) return;
    var close = document.createElement('button');
    close.id = 'efxlve-rockstar-close';
    close.type = 'button';
    close.textContent = '\u2715';
    close.title = 'Close';
    close.style.cssText = 'position:fixed;top:10px;right:10px;z-index:2147483647;width:32px;height:32px;border:0;border-radius:50%;background:rgba(20,20,20,.72);color:#fff;font-size:15px;line-height:32px;cursor:pointer;padding:0;';
    close.addEventListener('click', function () {
      location.replace('https://efxlve.local/rockstar-session?cancel=1');
    });
    document.body.appendChild(close);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', decorate);
  } else {
    decorate();
  }
  return 'ok';
})();
"#;

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(rockstar::USER_AGENT)
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Debug, serde::Deserialize)]
struct GatewayReply {
    #[serde(rename = "ScAuthToken", default)]
    sc_auth_token: String,
    #[serde(rename = "RememberedMachineToken", default)]
    remembered_machine_token: String,
    #[serde(rename = "LoginGuid", default)]
    login_guid: String,
}

fn memory_session() -> Option<RockstarTokens> {
    SESSION
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

fn store_session(tokens: &RockstarTokens) {
    *SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(tokens.clone());
    rockstar_vault::save(tokens);
}

pub(crate) fn clear_session() {
    *SESSION.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

pub(crate) fn saved_name() -> String {
    memory_session()
        .or_else(rockstar_vault::load)
        .map(|tokens| tokens.name)
        .unwrap_or_default()
}

fn cookie_value<'a>(cookies: &'a [(String, String)], wanted: &str) -> Option<&'a str> {
    cookies
        .iter()
        .find(|(name, value)| name.eq_ignore_ascii_case(wanted) && !value.is_empty())
        .map(|(_, value)| value.as_str())
}

/// The Social Club bearer lives either in the `BearerToken` cookie or in the
/// JSON value of a `TSc*` cookie (`access_token`).
pub(crate) fn extract_bearer(cookies: &[(String, String)]) -> String {
    if let Some(value) = cookie_value(cookies, "BearerToken") {
        return value.to_string();
    }
    for (name, value) in cookies {
        if !name.to_ascii_lowercase().starts_with("tsc") {
            continue;
        }
        let decoded = super::signin::percent_decode(value);
        if let Ok(json) = serde_json::from_str::<serde_json::Value>(&decoded) {
            if let Some(token) = json
                .get("access_token")
                .or_else(|| json.get("accessToken"))
                .and_then(|v| v.as_str())
                .filter(|token| !token.is_empty())
            {
                return token.to_string();
            }
        }
    }
    String::new()
}

fn extract_refresh(cookies: &[(String, String)]) -> String {
    cookie_value(cookies, "RMT").unwrap_or("").to_string()
}

async fn gateway(code: &str, fingerprint_state: &str) -> Result<GatewayReply, String> {
    let mut url = url::Url::parse(GATEWAY).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("code", code)
        .append_pair("fingerprint", fingerprint_state);
    let response = client()?
        .get(url)
        .header("Accept", "application/json")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Origin", LAUNCHER_SITE)
        .header("Referer", format!("{LAUNCHER_SITE}/"))
        .send()
        .await
        .map_err(|_| "@t:accounts.rockstarLoginFailed".to_string())?;
    if !response.status().is_success() {
        return Err("@t:accounts.rockstarLoginFailed".into());
    }
    let reply: GatewayReply = response
        .json()
        .await
        .map_err(|_| "@t:accounts.rockstarLoginFailed".to_string())?;
    if reply.sc_auth_token.is_empty() {
        return Err("@t:accounts.rockstarLoginFailed".into());
    }
    Ok(reply)
}

/// Marks the linked Rockstar account as needing a fresh sign-in and returns the
/// localised session-expired error.
fn session_expired() -> String {
    let _ = accounts::mark_needs_login("rockstar", true);
    "@t:accounts.rockstarSessionExpired".to_string()
}

fn http_failure(what: &str, status: reqwest::StatusCode) -> String {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        session_expired()
    } else {
        format!("{what} answered HTTP {}", status.as_u16())
    }
}

async fn mint_ticket(tokens: &RockstarTokens, fingerprint_state: &str) -> Result<RockstarTokens, String> {
    let url = format!("{ROS_BASE}auth.asmx/CreateTicketScAuthToken2");
    let response = client()?
        .post(url)
        .header("SCS-MFAMachineFingerPrint", fingerprint_state)
        .form(&[
            ("ticket", ""),
            ("platformName", "pcros"),
            ("scAuthToken", tokens.sc_auth_token.as_str()),
            ("rememberedMachineToken", tokens.remembered_machine_token.as_str()),
        ])
        .send()
        .await
        .map_err(|e| format!("Rockstar ticket request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(http_failure("Rockstar ticket service", response.status()));
    }
    let text = response
        .text()
        .await
        .map_err(|e| format!("Rockstar ticket response failed: {e}"))?;
    let reply = rockstar::parse_ticket(&text)
        .ok_or_else(|| "Rockstar ticket response could not be read".to_string())?;
    let mut next = tokens.clone();
    next.ticket = reply.ticket;
    next.ticket_expires_at = now_secs().saturating_add(reply.secs_until_expiration);
    if !reply.nickname.is_empty() {
        next.name = reply.nickname;
    }
    if !reply.rockstar_id.is_empty() {
        next.rockstar_id = reply.rockstar_id;
    }
    Ok(next)
}

/// A valid ROS ticket, minted from the sealed launcher token when the cached
/// one is close to expiry.
pub(crate) async fn ensure_ticket() -> Result<String, String> {
    let Some(tokens) = current_tokens() else {
        return Err(session_expired());
    };
    if !tokens.ticket.is_empty()
        && tokens.ticket_expires_at > now_secs().saturating_add(TICKET_MARGIN_SECS)
    {
        return Ok(tokens.ticket);
    }
    if tokens.sc_auth_token.is_empty() {
        return Err(session_expired());
    }
    let fingerprint_state = rockstar_vault::fingerprint_state();
    let minted = mint_ticket(&tokens, &fingerprint_state).await?;
    store_session(&minted);
    Ok(minted.ticket)
}

/// The live session first, then the sealed copy; shared with the achievement
/// reader so it also works when the vault is unavailable (non-Windows preview).
pub(crate) fn current_tokens() -> Option<RockstarTokens> {
    memory_session().or_else(rockstar_vault::load)
}

async fn fetch_account_xml(ticket: &str) -> Result<String, String> {
    let url = format!("{ROS_BASE}app.asmx/GetAppsAndPackages");
    let response = client()?
        .post(url)
        .form(&[("ticket", ticket)])
        .send()
        .await
        .map_err(|e| format!("Rockstar account request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(http_failure("Rockstar account service", response.status()));
    }
    response
        .text()
        .await
        .map_err(|e| format!("Rockstar account response failed: {e}"))
}

pub(crate) async fn fetch_account(ticket: &str) -> Result<rockstar::AccountApps, String> {
    let xml = fetch_account_xml(ticket).await?;
    // A maintenance page or an error document still arrives as HTTP 200; an
    // empty parse would otherwise wipe the cached catalogue as zero games.
    let lower = xml.to_ascii_lowercase();
    let has_apps = lower.contains("<apps") || lower.contains("<rgluipackages");
    let has_result = lower.contains("<result");
    if (!has_result && !has_apps) || (lower.contains("<error") && !has_apps) {
        return Err("Rockstar account response was not the owned-packages XML".into());
    }
    Ok(rockstar::parse_account(&xml))
}

/// Refreshes the owned catalogue from the sealed session.
pub(crate) async fn sync_owned() -> Result<usize, String> {
    let ticket = ensure_ticket().await?;
    let account = match fetch_account(&ticket).await {
        Ok(account) => account,
        Err(err) if err == "@t:accounts.rockstarSessionExpired" => {
            let _ = accounts::mark_needs_login("rockstar", true);
            return Err(err);
        }
        Err(err) => return Err(err),
    };
    let owned = rockstar::owned_from_account(&account);
    rockstar::save_owned(&owned);
    let _ = accounts::mark_needs_login("rockstar", false);
    Ok(owned.len())
}

/// Reads the Social Club cookies (bearer/refresh) from the shared WebView2
/// profile. The cookie query pumps the window message queue while it waits, so
/// it deadlocks on the main thread or inside `on_navigation`; ask the main
/// webview from a blocking worker instead.
async fn socialclub_cookies(app: &AppHandle) -> Vec<(String, String)> {
    let handle = app.clone();
    let read = tauri::async_runtime::spawn_blocking(move || {
        let Ok(cookie_url) = url::Url::parse("https://socialclub.rockstargames.com/") else {
            return Vec::new();
        };
        let Some(webview) = handle.get_webview("main") else {
            return Vec::new();
        };
        webview
            .cookies_for_url(cookie_url)
            .map(|list| {
                list.into_iter()
                    .map(|cookie| (cookie.name().to_string(), cookie.value().to_string()))
                    .collect()
            })
            .unwrap_or_default()
    });
    read.await.unwrap_or_default()
}

async fn accept_code(app: &AppHandle, code: &str, cookies: Vec<(String, String)>) {
    let result = async {
        let fingerprint_state = rockstar_vault::fingerprint_state();
        let reply = gateway(code, &fingerprint_state).await?;
        let mut tokens = RockstarTokens {
            sc_auth_token: reply.sc_auth_token,
            remembered_machine_token: reply.remembered_machine_token,
            login_guid: reply.login_guid,
            sc_bearer: extract_bearer(&cookies),
            ..Default::default()
        };
        let _rmt = extract_refresh(&cookies);
        let minted = mint_ticket(&tokens, &fingerprint_state).await?;
        tokens = minted;
        let ticket = tokens.ticket.clone();
        let account = fetch_account(&ticket).await?;
        let owned = rockstar::owned_from_account(&account);
        rockstar::save_owned(&owned);
        if tokens.name.is_empty() {
            tokens.name = "Rockstar Games".to_string();
        }
        let name = tokens.name.clone();
        store_session(&tokens);
        let _ = accounts::link_named("rockstar", &name);
        let _ = accounts::mark_needs_login("rockstar", false);
        Ok::<usize, String>(owned.len())
    }
    .await;
    match result {
        Ok(count) => {
            let _ = app.emit(
                "companion-signed-in",
                serde_json::json!({ "store": "rockstar", "count": count }),
            );
        }
        Err(message) => {
            let _ = app.emit("companion-signin-failed", message);
        }
    }
    hide_login(app);
}

fn centered(window: &tauri::Window) -> (f64, f64, f64, f64) {
    let mut width = 560.0f64;
    let mut height = 760.0f64;
    let mut x = 60.0f64;
    let mut y = 40.0f64;
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        let logical_w = size.width as f64 / scale;
        let logical_h = size.height as f64 / scale;
        width = width.min(logical_w - 24.0).max(320.0);
        height = height.min(logical_h - 24.0).max(360.0);
        x = ((logical_w - width) / 2.0).max(0.0);
        y = ((logical_h - height) / 2.0).max(0.0);
    }
    (x, y, width, height)
}

fn build_bridge_script() -> String {
    let fp = serde_json::to_string(&rockstar_vault::fingerprint())
        .unwrap_or_else(|_| "{}".to_string());
    BRIDGE_SCRIPT.replace("__EFXLV_FINGERPRINT__", &fp)
}

/// Opens the Rockstar Games sign-in page over the main window.
pub async fn open_login(app: AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "@t:win.mainWindowNotFound".to_string())?;
    if let Some(webview) = window.get_webview(LABEL) {
        let _ = webview.close();
    }
    ACCEPTING.store(false, Ordering::SeqCst);
    let (x, y, width, height) = centered(&window);
    let url = url::Url::parse(SIGN_IN_URL).map_err(|e| e.to_string())?;
    let app_nav = app.clone();
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url))
        .background_color(tauri::webview::Color(0, 0, 0, 255))
        .initialization_script(&build_bridge_script())
        .on_navigation(move |target| {
            if target.scheme() == "https"
                && target.host_str() == Some("efxlve.local")
                && target.path() == "/rockstar-session"
            {
                let query: std::collections::HashMap<_, _> = target.query_pairs().into_owned().collect();
                if query.get("cancel").map(|value| value.as_str()) == Some("1") {
                    let handle = app_nav.clone();
                    let scheduled = handle.clone();
                    let _ = handle.run_on_main_thread(move || hide_login(&scheduled));
                    return false;
                }
                if let Some(code) = query.get("code").filter(|code| !code.is_empty()).cloned() {
                    if ACCEPTING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
                        return false;
                    }
                    let handle = app_nav.clone();
                    tauri::async_runtime::spawn(async move {
                        let cookies = socialclub_cookies(&handle).await;
                        accept_code(&handle, &code, cookies).await;
                        ACCEPTING.store(false, Ordering::SeqCst);
                    });
                } else {
                    let handle = app_nav.clone();
                    let scheduled = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        let _ = scheduled.emit("companion-signin-failed", "@t:accounts.rockstarLoginFailed");
                        hide_login(&scheduled);
                    });
                }
                return false;
            }
            true
        });
    crate::child_webview::add_child(&window, builder, x, y, width, height, true)
        .await
        .map(|_| ())
}

pub fn hide_login(app: &AppHandle) {
    let Some(window) = app.get_window("main") else {
        return;
    };
    if let Some(webview) = window.get_webview(LABEL) {
        let _ = webview.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[test]
    fn bearer_is_read_from_the_cookie_or_tsc_json() {
        let direct = vec![("BearerToken".to_string(), "abc".to_string())];
        assert_eq!(extract_bearer(&direct), "abc");
        let json = r#"{"access_token":"xyz","refresh_token":"r"}"#;
        let encoded: String = url::form_urlencoded::byte_serialize(json.as_bytes()).collect();
        let tsc = vec![("TScabc".to_string(), encoded)];
        assert_eq!(extract_bearer(&tsc), "xyz");
        assert_eq!(extract_bearer(&[]), "");
        // Keep base64 imported in this module's test build for future cookie
        // payloads; the current sign-in JSON is plain percent-encoded.
        let _ = base64::engine::general_purpose::STANDARD.encode(b"x");
    }

    #[test]
    fn sign_in_loads_the_real_form_without_rewriting_the_document() {
        assert!(SIGN_IN_URL.starts_with("https://signin.rockstargames.com/signin/user-form?"));
        for forbidden in ["document.write", "document.open", "document.close", "replaceState"] {
            assert!(!BRIDGE_SCRIPT.contains(forbidden), "{forbidden}");
        }
        for required in [
            "rgscQuery",
            "rgscAddSubscription",
            "CallAuthResult",
            "rockstar-session?code=",
            "rockstar-session?cancel=1",
            "efxlve-rockstar-close",
            "launcherSettings",
        ] {
            assert!(BRIDGE_SCRIPT.contains(required), "{required}");
        }
    }
}
