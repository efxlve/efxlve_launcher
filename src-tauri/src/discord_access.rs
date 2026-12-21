//! Optional Discord access relay for the launcher's embedded Discord page (Windows only).
//!
//! Some networks block Discord at two layers: poisoned plain DNS and SNI/DPI
//! resets on the first TLS packet. With the setting on, the launcher downloads
//! the SHA-256-pinned ByeDPI release (`ciadpi.exe`, MIT), starts it as a
//! loopback SOCKS5 proxy, plus a tiny loopback HTTP CONNECT relay and a PAC
//! server. The relay resolves Discord hostnames over DNS-over-HTTPS
//! (Cloudflare with a Google fallback), hands the resolved IPv4 address to
//! ByeDPI, and ByeDPI reshapes the first TLS packet. Only the Discord domains
//! in the PAC script use the relay; every other webview request stays direct.
//!
//! WebView2 reads its proxy configuration when the environment is created, so
//! the setting applies on the next launcher start: startup writes the PAC URL
//! into `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` before the main window exists.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// Status returned to Settings → Social.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscordAccessStatus {
    /// Windows is the only platform with the downloaded ByeDPI binary.
    pub supported: bool,
    /// Saved preference; it applies on the next launcher start.
    pub enabled: bool,
    /// The local relay is running and WebView2 was configured for this run.
    pub active: bool,
    /// The saved preference differs from what this run is using.
    pub restart_required: bool,
    /// Startup failure reason when the setting is on but the relay did not start.
    pub error: Option<String>,
}

static ACTIVE: AtomicBool = AtomicBool::new(false);
static STARTUP_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// Domains (and their subdomains) the embedded Discord client needs.
pub(crate) const PROXY_DOMAINS: &[&str] = &[
    "discord.com",
    "discord.gg",
    "discordapp.com",
    "discordapp.net",
    "discord.media",
    "discordcdn.com",
    "discord.dev",
    "discord.gift",
    "discordstatus.com",
    "dis.gd",
];

/// True for the Discord hostnames routed through the local relay.
pub(crate) fn is_proxied_host(host: &str) -> bool {
    let host = host.trim().trim_matches('.').to_ascii_lowercase();
    PROXY_DOMAINS
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
}

/// Builds a translation-descriptor error (`@t:<key>` plus optional positional
/// argument) that the frontend's `localizeMessage` renders in the active
/// language. Technical detail travels as the last argument.
fn translated_error(key: &str, detail: Option<&str>) -> String {
    match detail.map(str::trim).filter(|value| !value.is_empty()) {
        Some(detail) => format!("@t:{key}\u{1f}{detail}"),
        None => format!("@t:{key}"),
    }
}

/// PAC script that sends only Discord hosts to the local relay and leaves
/// everything else (stores, Spotify, media pages, the launcher origin) direct.
pub(crate) fn pac_script(relay_port: u16) -> String {
    pac_script_with_fallback(relay_port, None)
}

/// PAC script variant that keeps the user's own system proxy/PAC result for
/// non-Discord hosts while routing Discord through the relay.
pub(crate) fn pac_script_with_fallback(relay_port: u16, fallback_js: Option<&str>) -> String {
    let conditions = PROXY_DOMAINS
        .iter()
        .map(|domain| format!("host === \"{domain}\" || shExpMatch(host, \"*.{domain}\")"))
        .collect::<Vec<_>>()
        .join(" || ");
    let Some(fallback) = fallback_js.map(str::trim).filter(|script| !script.is_empty()) else {
        return format!(
            "function FindProxyForURL(url, host) {{\n  host = host.toLowerCase();\n  if ({conditions}) return \"PROXY 127.0.0.1:{relay_port}\";\n  return \"DIRECT\";\n}}\n"
        );
    };
    format!(
        "{fallback}\nfunction FindProxyForURL(url, host) {{\n  host = String(host).toLowerCase();\n  if ({conditions}) return \"PROXY 127.0.0.1:{relay_port}\";\n  return __efxlveSystemProxy(url, host);\n}}\n"
    )
}

/// Escapes a string for embedding in JavaScript source.
fn js_quote(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            _ => out.push(ch),
        }
    }
    out.push('"');
    out
}

fn normalize_proxy_addr(raw: &str) -> Option<String> {
    let addr = raw.trim().trim_end_matches('/');
    if addr.is_empty() || addr.chars().any(|ch| ch.is_whitespace() || ch == ';') {
        return None;
    }
    let has_port = if let Some(rest) = addr.strip_prefix('[') {
        rest.split_once("]:")
            .is_some_and(|(host, port)| !host.is_empty() && port.parse::<u16>().is_ok())
    } else {
        addr.rsplit_once(':')
            .is_some_and(|(host, port)| !host.is_empty() && port.parse::<u16>().is_ok())
    };
    if !has_port {
        return None;
    }
    Some(addr.to_string())
}

struct ProxyEntries {
    http: Option<String>,
    https: Option<String>,
    socks: Option<String>,
    plain: Option<String>,
}

fn parse_proxy_entries(raw: &str) -> ProxyEntries {
    let mut entries = ProxyEntries {
        http: None,
        https: None,
        socks: None,
        plain: None,
    };
    for part in raw.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let (scheme, raw_addr) = if let Some((scheme, rest)) = part.split_once('=') {
            let scheme = scheme.trim().to_ascii_lowercase();
            if let Some((inner, addr)) = rest.trim().split_once("://") {
                (inner.to_ascii_lowercase(), addr)
            } else {
                (scheme, rest.trim())
            }
        } else if let Some((scheme, addr)) = part.split_once("://") {
            (scheme.to_ascii_lowercase(), addr)
        } else {
            (String::new(), part)
        };
        let Some(addr) = normalize_proxy_addr(raw_addr) else {
            continue;
        };
        let is_socks = matches!(scheme.as_str(), "socks" | "socks4" | "socks5" | "socks5h");
        let expression = if is_socks {
            format!("SOCKS5 {addr}")
        } else {
            format!("PROXY {addr}")
        };
        match scheme.as_str() {
            "https" => entries.https = Some(expression),
            "http" => entries.http = Some(expression),
            "socks" | "socks4" | "socks5" | "socks5h" => entries.socks = Some(expression),
            "" => entries.plain = Some(expression),
            _ => {}
        }
    }
    entries
}

/// Turns a Windows `ProxyServer` registry value into a PAC proxy expression
/// (`PROXY host:port` or `SOCKS5 host:port`), preferring the HTTPS entry over
/// HTTP and plain entries for HTTPS requests.
pub(crate) fn parse_proxy_server(raw: &str) -> Option<String> {
    let entries = parse_proxy_entries(raw);
    entries
        .https
        .or(entries.http)
        .or(entries.plain)
        .or(entries.socks)
}

/// A PAC fallback that sends non-Discord hosts through the static system proxy
/// unless they match the Windows `ProxyOverride` bypass list. HTTP and HTTPS
/// entries can differ; plain `host:port` applies to both.
pub(crate) fn static_proxy_fallback_js(proxy_raw: &str, override_raw: Option<&str>) -> String {
    let entries = parse_proxy_entries(proxy_raw);
    let https_expr = entries
        .https
        .clone()
        .or_else(|| entries.http.clone())
        .or_else(|| entries.plain.clone())
        .or_else(|| entries.socks.clone())
        .unwrap_or_else(|| "DIRECT".to_string());
    let http_expr = entries
        .http
        .or_else(|| entries.plain.clone())
        .or_else(|| entries.https.clone())
        .or_else(|| entries.socks.clone())
        .unwrap_or_else(|| "DIRECT".to_string());
    let mut conditions: Vec<String> = Vec::new();
    for raw in override_raw.unwrap_or("").split(';') {
        let entry = raw.trim().to_ascii_lowercase();
        if entry.is_empty() {
            continue;
        }
        if entry == "<local>" {
            conditions.push("host.indexOf('.') === -1".to_string());
        } else if entry.contains('*') || entry.contains('?') {
            conditions.push(format!("shExpMatch(host, {})", js_quote(&entry)));
        } else {
            let domain = entry.trim_start_matches('.');
            if domain.is_empty() {
                continue;
            }
            conditions.push(format!(
                "(host === {0} || dnsDomainIs(host, {1}))",
                js_quote(domain),
                js_quote(&format!(".{domain}"))
            ));
        }
    }
    let bypass = if conditions.is_empty() {
        "false".to_string()
    } else {
        conditions.join(" || ")
    };
    format!(
        "function __efxlveSystemProxy(url, host) {{\n  if ({bypass}) return \"DIRECT\";\n  if (String(url).toLowerCase().indexOf(\"https:\") === 0) return {};\n  return {};\n}}\n",
        js_quote(&https_expr),
        js_quote(&http_expr)
    )
}

/// Wraps a fetched system `AutoConfigURL` PAC script in its own scope so a
/// leading `"use strict"` or top-level variable names cannot break our
/// `FindProxyForURL` declaration.
pub(crate) fn fetched_pac_fallback_js(script: &str) -> String {
    format!(
        "var __efxlveSystemProxy = (function () {{\n{script}\n  var __efxlveSystemPac = (typeof FindProxyForURL === \"function\") ? FindProxyForURL : null;\n  return function (url, host) {{\n    if (__efxlveSystemPac) {{\n      try {{ return __efxlveSystemPac(url, host); }} catch (error) {{}}\n    }}\n    return \"DIRECT\";\n  }};\n}})();\n"
    )
}

/// Extracts one value's data column from `reg query <key>` output.
pub(crate) fn reg_value_from_output(output: &str, name: &str) -> Option<String> {
    output.lines().find_map(|line| {
        let trimmed = line.trim_start();
        let (key, rest) = trimmed.split_once(char::is_whitespace)?;
        if !key.eq_ignore_ascii_case(name) {
            return None;
        }
        let (kind, data) = rest.trim_start().split_once(char::is_whitespace)?;
        if !kind.starts_with("REG_") {
            return None;
        }
        Some(data.trim_start().to_string())
    })
}

/// Appends the PAC switch to the WebView2 browser arguments while keeping
/// switches already there (for example the `--disable-gpu` crash fallback).
pub(crate) fn with_pac_arg(existing: Option<&str>, pac_port: u16) -> String {
    let arg = format!("--proxy-pac-url=http://127.0.0.1:{pac_port}/proxy.pac");
    // Replace any inherited PAC argument so startup never silently reuses a
    // foreign or dead PAC URL while reporting the relay as active.
    let mut tokens: Vec<&str> = existing
        .unwrap_or("")
        .split_whitespace()
        .filter(|token| !token.starts_with("--proxy-pac-url="))
        .collect();
    tokens.push(arg.as_str());
    tokens.join(" ")
}

/// Parses the first line of an HTTP proxy request: `CONNECT host:port HTTP/1.1`.
pub(crate) fn parse_connect_request(head: &str) -> Option<(String, u16)> {
    let line = head.lines().next()?.trim_end_matches('\r');
    let mut parts = line.split_whitespace();
    if !parts.next()?.eq_ignore_ascii_case("CONNECT") {
        return None;
    }
    let target = parts.next()?;
    let (host, port) = target.rsplit_once(':')?;
    let port: u16 = port.parse().ok()?;
    if port == 0 || host.is_empty() || host.len() > 253 {
        return None;
    }
    if host
        .bytes()
        .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_')))
    {
        return None;
    }
    Some((host.trim_end_matches('.').to_ascii_lowercase(), port))
}

/// Parsed first request line of the local HTTP proxy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ProxyRequest {
    /// HTTPS tunnel: `CONNECT host:port HTTP/1.1`.
    Connect { host: String, port: u16 },
    /// Plain HTTP proxy request with the rewritten origin-form head.
    Http { host: String, port: u16, origin_head: String },
}

fn valid_proxy_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// Parses either a CONNECT tunnel or an absolute-form plain HTTP request.
pub(crate) fn parse_proxy_request(head: &str) -> Option<ProxyRequest> {
    let line = head.lines().next()?.trim_end_matches('\r');
    let mut parts = line.split_whitespace();
    let method = parts.next()?;
    if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = parse_connect_request(head)?;
        return Some(ProxyRequest::Connect { host, port });
    }
    let target = parts.next()?;
    let version = parts.next()?;
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return None;
    }
    if !method.bytes().all(|b| b.is_ascii_alphabetic() || matches!(b, b'-' | b'_')) {
        return None;
    }
    let lower_target = target.to_ascii_lowercase();
    // Only plain HTTP may use the absolute-form proxy path; HTTPS must arrive
    // as CONNECT so this relay never writes plaintext to a TLS port.
    if !lower_target.starts_with("http://") {
        return None;
    }
    let url = url::Url::parse(target).ok()?;
    if url.scheme() != "http" {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    if !valid_proxy_host(&host) {
        return None;
    }
    let port = url.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    let mut origin = url.path().to_string();
    if origin.is_empty() {
        origin.push('/');
    }
    if let Some(query) = url.query() {
        origin.push('?');
        origin.push_str(query);
    }
    let line_end = head.find("\r\n").unwrap_or(head.len());
    let rest = if line_end < head.len() { &head[line_end + 2..] } else { "" };
    // Forward one HTTP exchange only: strip proxy/hop-by-hop headers and close
    // the origin connection so a keep-alive follow-up cannot reach a different
    // host over the same upstream socket.
    let mut origin_head = format!("{method} {origin} {version}\r\n");
    for line in rest.split("\r\n") {
        if line.is_empty() {
            continue;
        }
        let name = line.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
        if matches!(
            name.as_str(),
            "proxy-connection" | "proxy-authorization" | "connection" | "keep-alive"
        ) {
            continue;
        }
        origin_head.push_str(line);
        origin_head.push_str("\r\n");
    }
    origin_head.push_str("Connection: close\r\n\r\n");
    Some(ProxyRequest::Http { host, port, origin_head })
}

/// SOCKS5 CONNECT request for an IPv4 literal (ByeDPI then needs no DNS lookup).
pub(crate) fn socks5_connect_request(ip: std::net::Ipv4Addr, port: u16) -> [u8; 10] {
    let octets = ip.octets();
    [
        0x05,
        0x01,
        0x00,
        0x01,
        octets[0],
        octets[1],
        octets[2],
        octets[3],
        (port >> 8) as u8,
        port as u8,
    ]
}

/// IPv4 `A` records from a DNS-over-HTTPS JSON answer (Cloudflare and Google
/// share this shape: `{ "Answer": [{ "type": 1, "data": "1.2.3.4" }] }`).
pub(crate) fn parse_doh_answers(json: &str) -> Vec<std::net::Ipv4Addr> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(answers) = value.get("Answer").and_then(|a| a.as_array()) {
        for answer in answers {
            if answer.get("type").and_then(|t| t.as_u64()) != Some(1) {
                continue;
            }
            let Some(data) = answer.get("data").and_then(|d| d.as_str()) else {
                continue;
            };
            if let Ok(ip) = data.parse::<std::net::Ipv4Addr>() {
                if !out.contains(&ip) {
                    out.push(ip);
                }
            }
        }
    }
    out
}

/// An ephemeral port on 127.0.0.1 for a loopback listener.
pub(crate) fn free_loopback_port() -> Result<u16, String> {
    let listener =
        std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|error| error.to_string())
}

/// Called once from setup, before the main window (and its WebView2 environment)
/// is created. A failure leaves the webview untouched (no dead proxy config).
pub fn apply_startup(app: &tauri::AppHandle) {
    // A crashed or killed launcher can leave the relay process behind. Clean it
    // up on every start, including when the switch has since been turned off.
    #[cfg(windows)]
    backend::cleanup_stale(app);

    let enabled = crate::load_settings(app)
        .discord_access_enabled
        .unwrap_or(false);
    if !enabled {
        return;
    }

    #[cfg(windows)]
    match backend::start(app) {
        Ok(()) => ACTIVE.store(true, Ordering::SeqCst),
        Err(error) => {
            crate::perf::write_line_global(&format!(
                "boot: discord access relay could not start: {error}"
            ));
            if let Ok(mut slot) = STARTUP_ERROR.lock() {
                *slot = Some(error);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

/// Stops the relay process when the launcher exits. A crashed launcher
/// leaves no usable proxy configuration behind: the next start kills the stale
/// process by its private path before extracting and launching it again.
pub fn shutdown() {
    #[cfg(windows)]
    backend::shutdown();
}

#[tauri::command]
pub fn discord_access_status(app: tauri::AppHandle) -> DiscordAccessStatus {
    let enabled = crate::load_settings(&app)
        .discord_access_enabled
        .unwrap_or(false);
    let active = ACTIVE.load(Ordering::SeqCst);
    let error = if enabled {
        STARTUP_ERROR.lock().ok().and_then(|slot| slot.clone())
    } else {
        None
    };
    DiscordAccessStatus {
        supported: cfg!(windows),
        enabled,
        active,
        restart_required: cfg!(windows) && enabled != active,
        error,
    }
}

/// Saves the toggle. WebView2 proxy switches are fixed at startup, so the
/// running session keeps its current mode until the launcher restarts. Turning
/// the setting on downloads and verifies the pinned ByeDPI binary now so the
/// next start can use it without embedding it in the launcher executable.
#[tauri::command]
pub async fn discord_access_set(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<DiscordAccessStatus, String> {
    if !cfg!(windows) {
        return Ok(discord_access_status(app));
    }
    #[cfg(windows)]
    if enabled {
        backend::ensure_ciadpi(&app).await?;
        if let Ok(mut slot) = STARTUP_ERROR.lock() {
            *slot = None;
        }
    }
    let mut settings = crate::load_settings(&app);
    settings.discord_access_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
    Ok(discord_access_status(app))
}

#[cfg(windows)]
mod backend {
    use super::*;
    use std::collections::HashMap;
    use std::io;
    use std::net::{Ipv4Addr, SocketAddr, TcpListener as StdTcpListener, TcpStream as StdTcpStream};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};
    use tauri::Manager;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::timeout;

    /// ByeDPI release fetched on demand when the setting is enabled. The
    /// archive and the extracted executable are both pinned by SHA-256.
    const BYEDPI_VERSION: &str = "v0.17.3";
    const BYEDPI_ZIP_NAME: &str = "byedpi-17.3-x86_64-w64.zip";
    pub(super) const BYEDPI_ZIP_SHA256: &str =
        "70d2c94147193cb915f9c6eb5144b8d404dacbcfa90bda2383b6b211afafa456";
    pub(super) const CIADPI_SHA256: &str =
        "eb53ceeeb981cc6735ac24bb1e51e725280b86630e80fdf19ddc4ee4a5b54ef4";
    const BYEDPI_DOWNLOAD_LIMIT: usize = 2 * 1024 * 1024;
    const PAC_FETCH_LIMIT: usize = 512 * 1024;
    const CIADPI_LICENSE: &str = include_str!("../assets/byedpi/LICENSE");
    static DOWNLOAD_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    /// ByeDPI desync parameters proven for Discord behind Turkish ISPs: split
    /// and reorder the first TLS/HTTP packet, with `--auto=torst` trying the
    /// listed group after a reset or timeout trigger.
    const CIADPI_ARGS: &[&str] = &[
        "--split",
        "1",
        "--disorder",
        "3+s",
        "--mod-http=h,d",
        "--auto=torst",
        "--tlsrec",
        "1+s",
    ];
    const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
    const HEAD_LIMIT: usize = 8192;
    const DOH_TIMEOUT: Duration = Duration::from_secs(3);
    const DNS_TTL: Duration = Duration::from_secs(600);
    /// A plain-DNS fallback can carry a poisoned ISP answer, so never pin it
    /// for the full DoH cache lifetime.
    const FALLBACK_DNS_TTL: Duration = Duration::from_secs(15);
    /// Cloudflare and Google DoH endpoints; IP literals first so a poisoned
    /// system resolver cannot break the lookup itself.
    const DOH_ENDPOINTS: &[&str] = &[
        "https://1.1.1.1/dns-query",
        "https://8.8.8.8/resolve",
        "https://cloudflare-dns.com/dns-query",
        "https://dns.google/resolve",
    ];

    static CHILD: Mutex<Option<Child>> = Mutex::new(None);
    static PID_FILE: Mutex<Option<std::path::PathBuf>> = Mutex::new(None);

    #[derive(Clone)]
    struct DnsCacheEntry {
        ips: Vec<Ipv4Addr>,
        expires_at: Instant,
    }

    type DnsCache = HashMap<String, DnsCacheEntry>;
    type DnsResult = Result<Vec<Ipv4Addr>, String>;
    type DnsBroadcast = tokio::sync::broadcast::Sender<DnsResult>;

    fn dns_cache() -> &'static Mutex<DnsCache> {
        static CACHE: OnceLock<Mutex<DnsCache>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn dns_inflight() -> &'static Mutex<HashMap<String, DnsBroadcast>> {
        static INFLIGHT: OnceLock<Mutex<HashMap<String, DnsBroadcast>>> = OnceLock::new();
        INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// Removes the in-flight entry when the leader request is cancelled.
    struct InflightGuard<'a> {
        host: &'a str,
        armed: bool,
    }

    impl Drop for InflightGuard<'_> {
        fn drop(&mut self) {
            if self.armed {
                if let Ok(mut map) = dns_inflight().lock() {
                    map.remove(self.host);
                }
            }
        }
    }

    pub(super) fn start(app: &tauri::AppHandle) -> Result<(), String> {
        let start_error =
            |detail: String| super::translated_error("settings.discordAccessErrStart", Some(&detail));
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|error| start_error(format!("data folder: {error}")))?
            .join("discord-access");
        std::fs::create_dir_all(&dir)
            .map_err(|error| start_error(format!("create {}: {error}", dir.display())))?;
        let exe_path = dir.join("ciadpi.exe");
        write_license_file(&dir);
        verify_installed_ciadpi(&exe_path)?;

        let byedpi_port = free_loopback_port().map_err(&start_error)?;
        spawn_ciadpi(&exe_path, byedpi_port).map_err(&start_error)?;

        let started = (|| -> Result<(), String> {
            wait_for_port(byedpi_port, Duration::from_secs(3)).map_err(&start_error)?;

            let relay_listener = StdTcpListener::bind(("127.0.0.1", 0))
                .map_err(|error| start_error(format!("relay bind: {error}")))?;
            let relay_port = relay_listener
                .local_addr()
                .map_err(|error| start_error(format!("relay addr: {error}")))?
                .port();
            relay_listener
                .set_nonblocking(true)
                .map_err(|error| start_error(format!("relay nonblocking: {error}")))?;

            let pac_listener = StdTcpListener::bind(("127.0.0.1", 0))
                .map_err(|error| start_error(format!("PAC bind: {error}")))?;
            let pac_port = pac_listener
                .local_addr()
                .map_err(|error| start_error(format!("PAC addr: {error}")))?
                .port();
            pac_listener
                .set_nonblocking(true)
                .map_err(|error| start_error(format!("PAC nonblocking: {error}")))?;

            // Publish the PAC argument before spawning the relay/PAC tasks so
            // no task starts while the process environment is being mutated.
            let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                with_pac_arg(existing.as_deref(), pac_port),
            );

            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(relay_listener) {
                    Ok(listener) => serve_relay(listener, byedpi_port).await,
                    Err(error) => crate::perf::write_line_global(&format!(
                        "discord-access: relay listener failed: {error}"
                    )),
                }
            });
            tauri::async_runtime::spawn(async move {
                match TcpListener::from_std(pac_listener) {
                    Ok(listener) => serve_pac(listener, relay_port).await,
                    Err(error) => crate::perf::write_line_global(&format!(
                        "discord-access: PAC listener failed: {error}"
                    )),
                }
            });

            crate::perf::write_line_global(&format!(
                "boot: discord access relay active (byedpi 127.0.0.1:{byedpi_port}, relay 127.0.0.1:{relay_port}, pac 127.0.0.1:{pac_port})"
            ));
            spawn_monitor(app.clone(), exe_path.clone(), byedpi_port);
            Ok(())
        })();

        if started.is_err() {
            shutdown();
        }
        started
    }

    fn kill_current_child() {
        if let Ok(mut slot) = CHILD.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut slot) = PID_FILE.lock() {
            if let Some(path) = slot.take() {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    pub(super) fn shutdown() {
        super::ACTIVE.store(false, std::sync::atomic::Ordering::SeqCst);
        kill_current_child();
    }

    /// Watches the relay process after startup. If ByeDPI exits on its own
    /// (antivirus, crash), it is restarted on the same loopback port up to a
    /// small fixed number of times; only when every attempt fails does the
    /// status drop to inactive with an error. Status changes are emitted so an
    /// open Settings page reflects them without a manual refresh.
    fn spawn_monitor(app: tauri::AppHandle, exe_path: std::path::PathBuf, byedpi_port: u16) {
        use std::sync::atomic::Ordering;
        use tauri::Emitter;
        const MAX_RESTARTS: u32 = 2;
        tauri::async_runtime::spawn(async move {
            let mut restarts: u32 = 0;
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if !super::ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                let exit = match CHILD.lock() {
                    Ok(mut slot) => match slot.as_mut() {
                        Some(child) => match child.try_wait() {
                            Ok(Some(status)) => Some(status.to_string()),
                            Ok(None) => None,
                            Err(error) => Some(format!("status error: {error}")),
                        },
                        None => Some("process handle missing".to_string()),
                    },
                    Err(_) => None,
                };
                let Some(reason) = exit else { continue };
                // Reap the dead process before a replacement takes its port.
                kill_current_child();
                if !super::ACTIVE.load(Ordering::SeqCst) {
                    break;
                }
                crate::perf::write_line_global(&format!(
                    "discord-access: ByeDPI exited unexpectedly: {reason}"
                ));
                let mut recovered = false;
                let mut last_error = reason;
                while restarts < MAX_RESTARTS {
                    restarts += 1;
                    let exe_for_spawn = exe_path.clone();
                    let attempt = tokio::task::spawn_blocking(move || -> Result<(), String> {
                        if !super::ACTIVE.load(Ordering::SeqCst) {
                            return Err("launcher is shutting down".to_string());
                        }
                        spawn_ciadpi(&exe_for_spawn, byedpi_port)?;
                        wait_for_port(byedpi_port, Duration::from_secs(3))
                    })
                    .await
                    .unwrap_or_else(|error| Err(format!("restart task failed: {error}")));
                    match attempt {
                        Ok(()) => {
                            recovered = true;
                            break;
                        }
                        Err(error) => {
                            crate::perf::write_line_global(&format!(
                                "discord-access: ByeDPI restart attempt {restarts}/{MAX_RESTARTS} failed: {error}"
                            ));
                            last_error = error;
                            kill_current_child();
                        }
                    }
                }
                if recovered {
                    if !super::ACTIVE.load(Ordering::SeqCst) {
                        // Shutdown raced the restart; do not leave a new child behind.
                        kill_current_child();
                        break;
                    }
                    if let Ok(mut slot) = super::STARTUP_ERROR.lock() {
                        *slot = None;
                    }
                    crate::perf::write_line_global(&format!(
                        "discord-access: ByeDPI restarted (attempt {restarts}/{MAX_RESTARTS})"
                    ));
                    let _ = app.emit("discord-access-status", super::discord_access_status(app.clone()));
                    continue;
                }
                super::ACTIVE.store(false, Ordering::SeqCst);
                let stopped = super::translated_error(
                    "settings.discordAccessErrStopped",
                    Some(&last_error),
                );
                if let Ok(mut slot) = super::STARTUP_ERROR.lock() {
                    *slot = Some(stopped);
                }
                crate::perf::write_line_global(&format!(
                    "discord-access: relay stopped after {MAX_RESTARTS} restart attempts: {last_error}"
                ));
                let _ = app.emit("discord-access-status", super::discord_access_status(app.clone()));
                break;
            }
        });
    }

    /// Kills the relay process an earlier run left behind (crash, updater exit,
    /// dev reload) before deciding whether this run starts a new one.
    pub(super) fn cleanup_stale(app: &tauri::AppHandle) {
        if let Ok(dir) = app.path().app_data_dir() {
            kill_stale(&dir.join("discord-access").join("ciadpi.exe"));
        }
    }

    /// Stops a `ciadpi.exe` left by an earlier run. Only the PID recorded by our
    /// own launch is inspected, so a cold start with the feature unused does no
    /// process scan, and other tools' ByeDPI processes are never touched.
    fn kill_stale(exe_path: &Path) {
        if !exe_path.exists() {
            return;
        }
        let pid_path = exe_path.with_file_name("ciadpi.pid");
        let Ok(text) = std::fs::read_to_string(&pid_path) else {
            return;
        };
        let Ok(pid) = text.trim().parse::<u32>() else {
            let _ = std::fs::remove_file(&pid_path);
            return;
        };
        let target = exe_path.to_string_lossy().to_ascii_lowercase();
        let pid = sysinfo::Pid::from_u32(pid);
        let mut system = sysinfo::System::new();
        system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        if let Some(process) = system.process(pid) {
            let matches = process
                .exe()
                .map(|exe| exe.to_string_lossy().to_ascii_lowercase() == target)
                .unwrap_or(false);
            if matches {
                let _ = process.kill();
            }
        }
        let _ = std::fs::remove_file(&pid_path);
    }

    fn write_license_file(dir: &Path) {
        let license_path = dir.join("LICENSE-byedpi.txt");
        if std::fs::read_to_string(&license_path).ok().as_deref() != Some(CIADPI_LICENSE) {
            let _ = std::fs::write(&license_path, CIADPI_LICENSE);
        }
    }

    pub(super) fn sha256_hex(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(bytes))
    }

    fn ciadpi_hash_matches(bytes: &[u8]) -> bool {
        sha256_hex(bytes).eq_ignore_ascii_case(CIADPI_SHA256)
    }

    pub(super) fn verify_installed_ciadpi(exe_path: &Path) -> Result<(), String> {
        let bytes = std::fs::read(exe_path)
            .map_err(|_| super::translated_error("settings.discordAccessNeedRepair", None))?;
        if !ciadpi_hash_matches(&bytes) {
            return Err(super::translated_error("settings.discordAccessNeedRepair", None));
        }
        Ok(())
    }

    pub(super) fn extract_ciadpi_from_zip(bytes: &[u8]) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let archive_error = |detail: String| {
            super::translated_error("settings.discordAccessErrArchive", Some(&detail))
        };
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
            .map_err(|error| archive_error(format!("archive is unreadable: {error}")))?;
        for index in 0..archive.len() {
            let mut entry = archive
                .by_index(index)
                .map_err(|error| archive_error(format!("archive entry is unreadable: {error}")))?;
            let name = entry.name().replace('\\', "/");
            let file_name = name.rsplit('/').next().unwrap_or("");
            if !file_name.eq_ignore_ascii_case("ciadpi.exe") {
                continue;
            }
            if entry.size() as usize > BYEDPI_DOWNLOAD_LIMIT {
                return Err(archive_error("executable is too large".to_string()));
            }
            let mut out = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut out)
                .map_err(|error| archive_error(format!("reading executable: {error}")))?;
            if out.len() > BYEDPI_DOWNLOAD_LIMIT {
                return Err(archive_error("executable is too large".to_string()));
            }
            return Ok(out);
        }
        Err(archive_error("archive does not contain ciadpi.exe".to_string()))
    }

    fn install_ciadpi(dir: &Path, exe_path: &Path, bytes: &[u8]) -> Result<(), String> {
        let install_error = |detail: String| {
            super::translated_error("settings.discordAccessErrInstall", Some(&detail))
        };
        // Unique staging file per attempt so two callers (or a stale process)
        // can never share the same temporary path.
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let tmp = dir.join(format!("ciadpi.exe.download.{}.{stamp}", std::process::id()));
        std::fs::write(&tmp, bytes)
            .map_err(|error| install_error(format!("write staging file: {error}")))?;
        let mut last_error = String::new();
        for _ in 0..10 {
            if std::fs::rename(&tmp, exe_path).is_ok() {
                return Ok(());
            }
            let _ = std::fs::remove_file(exe_path);
            if std::fs::rename(&tmp, exe_path).is_ok() {
                return Ok(());
            }
            last_error = io::Error::last_os_error().to_string();
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = std::fs::remove_file(&tmp);
        Err(install_error(last_error))
    }

    /// Downloads the pinned ByeDPI release archive, verifies its SHA-256,
    /// extracts `ciadpi.exe`, verifies the executable's own SHA-256 and stores
    /// it in the app data folder. Nothing executable ships inside the launcher.
    pub(super) async fn ensure_ciadpi(app: &tauri::AppHandle) -> Result<(), String> {
        let _download = DOWNLOAD_LOCK.lock().await;
        let download_error = |detail: String| {
            super::translated_error("settings.discordAccessErrDownload", Some(&detail))
        };
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|error| {
                super::translated_error(
                    "settings.discordAccessErrInstall",
                    Some(&format!("data folder: {error}")),
                )
            })?
            .join("discord-access");
        std::fs::create_dir_all(&dir).map_err(|error| {
            super::translated_error(
                "settings.discordAccessErrInstall",
                Some(&format!("create {}: {error}", dir.display())),
            )
        })?;
        let exe_path = dir.join("ciadpi.exe");
        write_license_file(&dir);
        if let Ok(bytes) = std::fs::read(&exe_path) {
            if ciadpi_hash_matches(&bytes) {
                return Ok(());
            }
        }
        let url = format!(
            "https://github.com/hufrea/byedpi/releases/download/{BYEDPI_VERSION}/{BYEDPI_ZIP_NAME}"
        );
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|error| download_error(format!("client: {error}")))?;
        let mut response = client
            .get(&url)
            .send()
            .await
            .map_err(|error| download_error(error.to_string()))?;
        if !response.status().is_success() {
            return Err(download_error(format!("HTTP {}", response.status())));
        }
        if response
            .content_length()
            .is_some_and(|length| length as usize > BYEDPI_DOWNLOAD_LIMIT)
        {
            return Err(download_error("archive is too large".to_string()));
        }
        let mut bytes: Vec<u8> = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| download_error(error.to_string()))?
        {
            if bytes.len() + chunk.len() > BYEDPI_DOWNLOAD_LIMIT {
                return Err(download_error("archive is too large".to_string()));
            }
            bytes.extend_from_slice(&chunk);
        }
        if !sha256_hex(&bytes).eq_ignore_ascii_case(BYEDPI_ZIP_SHA256) {
            return Err(super::translated_error("settings.discordAccessErrChecksum", None));
        }
        let exe = extract_ciadpi_from_zip(&bytes)?;
        if !ciadpi_hash_matches(&exe) {
            return Err(super::translated_error("settings.discordAccessErrChecksum", None));
        }
        install_ciadpi(&dir, &exe_path, &exe)
    }

    fn spawn_ciadpi(exe_path: &Path, port: u16) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        // ByeDPI v0.17.3 stops desyncing the first TLS packet when stdout and
        // stderr are the NUL device (`Stdio::null()`); a real file handle (or
        // a pipe) works. Keep its output in a log file next to the binary.
        // Keep a bounded log: start fresh instead of appending forever across
        // every launch of the launcher.
        let log_path = exe_path.with_file_name("ciadpi.log");
        let log = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&log_path)
            .map_err(|error| format!("open {}: {error}", log_path.display()))?;
        let log_err = log
            .try_clone()
            .map_err(|error| format!("clone {} handle: {error}", log_path.display()))?;
        let port_text = port.to_string();
        let mut command = Command::new(exe_path);
        command
            .arg("--ip")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(&port_text)
            .args(CIADPI_ARGS)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(log_err))
            .creation_flags(CREATE_NO_WINDOW);
        let child = command
            .spawn()
            .map_err(|error| format!("start {}: {error}", exe_path.display()))?;
        let pid_path = exe_path.with_file_name("ciadpi.pid");
        let _ = std::fs::write(&pid_path, child.id().to_string());
        if let Ok(mut slot) = PID_FILE.lock() {
            *slot = Some(pid_path);
        }
        if let Ok(mut slot) = CHILD.lock() {
            if let Some(mut old) = slot.take() {
                let _ = old.kill();
                let _ = old.wait();
            }
            *slot = Some(child);
        }
        Ok(())
    }

    /// Waits until ByeDPI accepts connections on its loopback port; an early
    /// exit (antivirus block, missing runtime) fails startup instead of leaving
    /// a dead proxy in the webview configuration.
    fn wait_for_port(port: u16, limit: Duration) -> Result<(), String> {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        let deadline = Instant::now() + limit;
        loop {
            if let Ok(mut slot) = CHILD.lock() {
                if let Some(child) = slot.as_mut() {
                    if let Ok(Some(status)) = child.try_wait() {
                        return Err(format!("ByeDPI exited before listening: {status}"));
                    }
                }
            }
            if StdTcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
                return Ok(());
            }
            if Instant::now() >= deadline {
                return Err("ByeDPI did not start listening".to_string());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    const INTERNET_SETTINGS_KEY: &str =
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    /// Reads the Windows proxy configuration and returns a PAC fallback
    /// function for non-Discord hosts, or `None` when the system proxy is off.
    async fn system_proxy_fallback(http: &reqwest::Client) -> Option<String> {
        // `reg.exe` is blocking; keep it off the async runtime worker thread.
        let output = tokio::task::spawn_blocking(|| crate::winreg::query(INTERNET_SETTINGS_KEY, None))
            .await
            .ok()
            .flatten()?;
        let auto_config = super::reg_value_from_output(&output, "AutoConfigURL")
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        if let Some(url) = auto_config {
            let fetched = timeout(Duration::from_secs(2), async {
                let mut response = http.get(&url).send().await.ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let mut body: Vec<u8> = Vec::new();
                while let Some(chunk) = response.chunk().await.ok()? {
                    if body.len() + chunk.len() > PAC_FETCH_LIMIT {
                        return None;
                    }
                    body.extend_from_slice(&chunk);
                }
                String::from_utf8(body).ok()
            })
            .await
            .ok()
            .flatten();
            if let Some(script) = fetched {
                let script = script.trim();
                if !script.is_empty() && script.contains("FindProxyForURL") {
                    return Some(super::fetched_pac_fallback_js(script));
                }
            }
        }
        let enabled = super::reg_value_from_output(&output, "ProxyEnable")
            .map(|value| value.trim() == "1" || value.trim().eq_ignore_ascii_case("0x1"))
            .unwrap_or(false);
        if !enabled {
            return None;
        }
        let server_raw = super::reg_value_from_output(&output, "ProxyServer")?;
        if super::parse_proxy_server(&server_raw).is_none() {
            return None;
        }
        let overrides = super::reg_value_from_output(&output, "ProxyOverride");
        Some(super::static_proxy_fallback_js(&server_raw, overrides.as_deref()))
    }

    async fn serve_pac(listener: TcpListener, relay_port: u16) {
        // Preserve the user's own proxy/PAC result for every non-Discord host
        // so enabling the relay never bypasses a corporate/VPN proxy.
        let fallback = match reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
        {
            Ok(http) => system_proxy_fallback(&http).await,
            Err(_) => None,
        };
        let body = match fallback.as_deref() {
            Some(script) => super::pac_script_with_fallback(relay_port, Some(script)),
            None => super::pac_script(relay_port),
        };
        loop {
            match listener.accept().await {
                Ok((mut stream, _)) => {
                    let body = body.clone();
                    tokio::spawn(async move {
                        let _ = read_http_head(&mut stream).await;
                        let response = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(response.as_bytes()).await;
                        let _ = stream.shutdown().await;
                    });
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }

    async fn serve_relay(listener: TcpListener, byedpi_port: u16) {
        let client = match reqwest::Client::builder()
            .no_proxy()
            .timeout(DOH_TIMEOUT)
            .build()
        {
            Ok(client) => client,
            Err(error) => {
                crate::perf::write_line_global(&format!(
                    "discord-access: DoH client failed: {error}"
                ));
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let client = client.clone();
                    tokio::spawn(async move {
                        handle_relay_conn(stream, byedpi_port, client).await;
                    });
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }

    async fn handle_relay_conn(
        mut client_stream: TcpStream,
        byedpi_port: u16,
        http: reqwest::Client,
    ) {
        let Some(head) = read_http_head(&mut client_stream).await else {
            let _ = write_proxy_error(&mut client_stream, "400 Bad Request").await;
            return;
        };
        let Some(request) = super::parse_proxy_request(&head) else {
            let _ = write_proxy_error(&mut client_stream, "405 Method Not Allowed").await;
            return;
        };
        let (host, port, origin_head) = match &request {
            super::ProxyRequest::Connect { host, port } => (host.as_str(), *port, None),
            super::ProxyRequest::Http { host, port, origin_head } => {
                (host.as_str(), *port, Some(origin_head.as_str()))
            }
        };
        // The relay only dials Discord hostnames, so a process that finds the
        // loopback port cannot use it as a general-purpose proxy.
        if !super::is_proxied_host(host) {
            let _ = write_proxy_error(&mut client_stream, "403 Forbidden").await;
            return;
        }
        let ips = match resolve_ipv4s(&http, host).await {
            Ok(ips) => ips,
            Err(error) => {
                crate::perf::write_line_global(&format!("discord-access: {error}"));
                let _ = write_proxy_error(&mut client_stream, "502 Bad Gateway").await;
                return;
            }
        };
        let mut upstream = None;
        let mut last_error = String::new();
        for ip in ips {
            match connect_via_byedpi(byedpi_port, ip, port).await {
                Ok(stream) => {
                    upstream = Some(stream);
                    break;
                }
                Err(error) => last_error = format!("{ip}: {error}"),
            }
        }
        let Some(mut upstream) = upstream else {
            crate::perf::write_line_global(&format!(
                "discord-access: {host}:{port} via {last_error}"
            ));
            let _ = write_proxy_error(&mut client_stream, "502 Bad Gateway").await;
            return;
        };
        if let Some(origin_head) = origin_head {
            // Plain HTTP goes straight to the origin in origin-form; the
            // response streams back through the same tunnel path below.
            if upstream.write_all(origin_head.as_bytes()).await.is_err() {
                return;
            }
        } else {
            if client_stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .is_err()
            {
                return;
            }
        }
        let _ = tokio::io::copy_bidirectional(&mut client_stream, &mut upstream).await;
    }

    async fn write_proxy_error(stream: &mut TcpStream, status: &str) -> io::Result<()> {
        let response = format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        stream.write_all(response.as_bytes()).await?;
        let _ = stream.shutdown().await;
        Ok(())
    }

    /// Returns how many peeked bytes complete the header when `peeked` is
    /// appended to `head` (no delimiter is assumed to be in `head` yet).
    pub(super) fn header_end_in_peek(head: &[u8], peeked: &[u8]) -> Option<usize> {
        const END: &[u8; 4] = b"\r\n\r\n";
        // Check a delimiter straddling the already-drained head and the peek
        // window first: otherwise a later delimiter inside peeked bytes (body
        // or a pipelined request) would win over the real header end at byte 1.
        let tail_len = head.len().min(3);
        if tail_len > 0 {
            let tail = &head[head.len() - tail_len..];
            let prefix_len = peeked.len().min(3);
            let mut bridge = Vec::with_capacity(tail_len + prefix_len);
            bridge.extend_from_slice(tail);
            bridge.extend_from_slice(&peeked[..prefix_len]);
            for pos in 0..bridge.len().saturating_sub(3) {
                if &bridge[pos..pos + 4] == END && pos < tail_len && pos + 4 > tail_len {
                    return Some(pos + 4 - tail_len);
                }
            }
        }
        if let Some(pos) = peeked.windows(4).position(|window| window == END) {
            return Some(pos + 4);
        }
        None
    }

    /// Reads an HTTP request head with `peek` so no early tunnel bytes are
    /// consumed. Complete chunks are drained at once while any trailing bytes
    /// stay in the socket for the tunnel or forwarded request.
    async fn read_http_head(stream: &mut TcpStream) -> Option<String> {
        let mut head: Vec<u8> = Vec::with_capacity(512);
        let mut peek = vec![0u8; HEAD_LIMIT];
        let deadline = tokio::time::Instant::now() + CONNECT_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                return None;
            }
            let n = match timeout(left, stream.peek(&mut peek)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => return None,
            };
            let window = &peek[..n];
            if let Some(need) = header_end_in_peek(&head, window) {
                if head.len() + need > HEAD_LIMIT {
                    return None;
                }
                let mut ending = vec![0u8; need];
                let left = deadline.saturating_duration_since(tokio::time::Instant::now());
                if left.is_zero() {
                    return None;
                }
                match timeout(left, stream.read_exact(&mut ending)).await {
                    Ok(Ok(_)) => {
                        head.extend_from_slice(&ending);
                        return String::from_utf8(head).ok();
                    }
                    _ => return None,
                }
            }
            if head.len() + n > HEAD_LIMIT {
                return None;
            }
            // No delimiter yet: every peeked byte is still part of the head.
            let mut chunk = vec![0u8; n];
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                return None;
            }
            match timeout(left, stream.read_exact(&mut chunk)).await {
                Ok(Ok(_)) => head.extend_from_slice(&chunk),
                _ => return None,
            }
        }
    }

    /// Runs the SOCKS5 handshake against ByeDPI for an already resolved IPv4
    /// address (ByeDPI's SOCKS5 server would otherwise resolve the hostname
    /// through the possibly poisoned system resolver).
    async fn connect_via_byedpi(
        byedpi_port: u16,
        ip: Ipv4Addr,
        port: u16,
    ) -> Result<TcpStream, String> {
        let mut stream = timeout(
            CONNECT_TIMEOUT,
            TcpStream::connect(("127.0.0.1", byedpi_port)),
        )
        .await
        .map_err(|_| "ByeDPI connect timeout".to_string())?
        .map_err(|error| format!("ByeDPI connect: {error}"))?;
        timeout(CONNECT_TIMEOUT, async {
            stream.write_all(&[0x05, 0x01, 0x00]).await?;
            let mut greeting = [0u8; 2];
            stream.read_exact(&mut greeting).await?;
            if greeting != [0x05, 0x00] {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "SOCKS5 greeting rejected",
                ));
            }
            stream
                .write_all(&super::socks5_connect_request(ip, port))
                .await?;
            let mut reply = [0u8; 4];
            stream.read_exact(&mut reply).await?;
            if reply[0] != 0x05 || reply[1] != 0x00 {
                return Err(io::Error::new(
                    io::ErrorKind::ConnectionRefused,
                    format!("SOCKS5 connect failed ({})", reply[1]),
                ));
            }
            let skip = match reply[3] {
                0x01 => 4 + 2,
                0x03 => {
                    let mut len = [0u8; 1];
                    stream.read_exact(&mut len).await?;
                    usize::from(len[0]) + 2
                }
                0x04 => 16 + 2,
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "SOCKS5 bad address type",
                    ))
                }
            };
            let mut discard = vec![0u8; skip];
            stream.read_exact(&mut discard).await?;
            Ok::<(), io::Error>(())
        })
        .await
        .map_err(|_| "ByeDPI handshake timeout".to_string())?
        .map_err(|error| format!("ByeDPI handshake: {error}"))?;
        Ok(stream)
    }

    /// Resolves through DNS-over-HTTPS and keeps every IPv4 answer so the relay
    /// can fall back across edge IPs. Concurrent connections for one host share
    /// a single lookup (singleflight), so a cold Discord page does not fan out
    /// 15–20 parallel DoH requests. Falls back to the system resolver only when
    /// every DoH endpoint is unreachable, and caches that answer briefly so a
    /// poisoned plain-DNS reply cannot stick around.
    async fn resolve_ipv4s(http: &reqwest::Client, host: &str) -> Result<Vec<Ipv4Addr>, String> {
        if let Some(ips) = cached_ips(host) {
            return Ok(ips);
        }
        let follower = {
            let Ok(mut map) = dns_inflight().lock() else {
                return resolve_ipv4s_uncached(http, host).await;
            };
            if let Some(tx) = map.get(host) {
                Some(tx.subscribe())
            } else {
                let (tx, _) = tokio::sync::broadcast::channel(1);
                map.insert(host.to_string(), tx);
                None
            }
        };
        if let Some(mut follower) = follower {
            return match follower.recv().await {
                Ok(result) => result,
                // The leader was cancelled before answering; take over.
                Err(_) => resolve_ipv4s_uncached(http, host).await,
            };
        }
        let mut guard = InflightGuard { host, armed: true };
        let result = resolve_ipv4s_uncached(http, host).await;
        if let Ok(mut map) = dns_inflight().lock() {
            if let Some(tx) = map.remove(host) {
                guard.armed = false;
                let _ = tx.send(result.clone());
            }
        }
        result
    }

    async fn resolve_ipv4s_uncached(
        http: &reqwest::Client,
        host: &str,
    ) -> Result<Vec<Ipv4Addr>, String> {
        for endpoint in DOH_ENDPOINTS {
            let lookup = async {
                let response = http
                    .get(*endpoint)
                    .query(&[("name", host), ("type", "A")])
                    .header("accept", "application/dns-json")
                    .send()
                    .await
                    .ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let body = response.text().await.ok()?;
                let ips = super::parse_doh_answers(&body);
                if ips.is_empty() { None } else { Some(ips) }
            };
            if let Some(ips) = lookup.await {
                remember_ips(host, &ips, DNS_TTL);
                return Ok(ips);
            }
        }
        if let Ok(addrs) = tokio::net::lookup_host((host, 443u16)).await {
            let ips: Vec<Ipv4Addr> = addrs
                .filter_map(|addr| match addr {
                    SocketAddr::V4(v4) => Some(*v4.ip()),
                    SocketAddr::V6(_) => None,
                })
                .collect();
            if !ips.is_empty() {
                remember_ips(host, &ips, FALLBACK_DNS_TTL);
                return Ok(ips);
            }
        }
        Err(format!("could not resolve {host}"))
    }

    fn cached_ips(host: &str) -> Option<Vec<Ipv4Addr>> {
        let cache = dns_cache().lock().ok()?;
        let entry = cache.get(host)?;
        if Instant::now() >= entry.expires_at {
            return None;
        }
        Some(entry.ips.clone())
    }

    fn remember_ips(host: &str, ips: &[Ipv4Addr], ttl: Duration) {
        if let Ok(mut cache) = dns_cache().lock() {
            if cache.len() > 128 {
                cache.clear();
            }
            cache.insert(
                host.to_string(),
                DnsCacheEntry {
                    ips: ips.to_vec(),
                    expires_at: Instant::now() + ttl,
                },
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxied_hosts_cover_discord_domains_and_subdomains() {
        for host in [
            "discord.com",
            "gateway.discord.gg",
            "cdn.discordapp.com",
            "media.discordapp.net",
            "images-ext-1.discordapp.net",
            "updates.discord.com",
            "DISCORD.COM.",
        ] {
            assert!(is_proxied_host(host), "{host} should use the relay");
        }
        for host in [
            "notdiscord.com",
            "discord.com.example.org",
            "steamcommunity.com",
            "localhost",
            "127.0.0.1",
        ] {
            assert!(!is_proxied_host(host), "{host} should stay direct");
        }
    }

    #[test]
    fn pac_script_routes_only_discord_hosts_to_the_relay() {
        let pac = pac_script(41234);
        assert!(pac.starts_with("function FindProxyForURL(url, host) {"));
        assert!(pac.contains("host === \"discord.com\""));
        assert!(pac.contains("shExpMatch(host, \"*.discordapp.net\")"));
        assert!(pac.contains("return \"PROXY 127.0.0.1:41234\";"));
        assert!(pac.contains("return \"DIRECT\";"));
        assert_eq!(pac.matches("PROXY 127.0.0.1:41234").count(), 1);
    }

    #[test]
    fn webview_pac_argument_appends_and_never_duplicates() {
        let expected = "--proxy-pac-url=http://127.0.0.1:5555/proxy.pac";
        assert_eq!(with_pac_arg(None, 5555), expected);
        assert_eq!(with_pac_arg(Some("   "), 5555), expected);
        assert_eq!(
            with_pac_arg(Some("--disable-gpu"), 5555),
            format!("--disable-gpu {expected}")
        );
        assert_eq!(
            with_pac_arg(Some("--disable-gpu --proxy-pac-url=http://10.0.0.1/old.pac"), 5555),
            format!("--disable-gpu {expected}")
        );
    }

    #[test]
    fn connect_request_parser_accepts_connect_host_port_only() {
        assert_eq!(
            parse_connect_request("CONNECT Gateway.Discord.gg:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
            Some(("gateway.discord.gg".to_string(), 443))
        );
        assert_eq!(parse_connect_request("GET / HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT discord.com HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT discord.com:0 HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT bad/host:443 HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request(""), None);
    }

    #[test]
    fn proxy_request_parser_accepts_plain_http_and_rewrites_origin_form() {
        let head = "GET http://Discord.gg/invite/abc?x=1 HTTP/1.1\r\nHost: discord.gg\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: Basic abc\r\nConnection: keep-alive\r\nUser-Agent: test\r\n\r\n";
        let parsed = parse_proxy_request(head).expect("absolute-form GET");
        match parsed {
            ProxyRequest::Http { host, port, origin_head } => {
                assert_eq!(host, "discord.gg");
                assert_eq!(port, 80);
                assert_eq!(
                    origin_head,
                    "GET /invite/abc?x=1 HTTP/1.1\r\nHost: discord.gg\r\nUser-Agent: test\r\nConnection: close\r\n\r\n"
                );
            }
            other => panic!("expected Http request, got {other:?}"),
        }
        assert_eq!(
            parse_proxy_request("CONNECT gateway.discord.gg:443 HTTP/1.1\r\n\r\n"),
            Some(ProxyRequest::Connect { host: "gateway.discord.gg".to_string(), port: 443 })
        );
        // Absolute-form HTTPS would bypass CONNECT and leak plaintext to a TLS
        // port, so it must be rejected; clients have to use CONNECT for HTTPS.
        assert_eq!(
            parse_proxy_request("POST https://discord.com/api/v9 HTTP/1.1\r\nHost: discord.com\r\n\r\n"),
            None
        );
        // Plain origin-form requests, non-absolute targets and malformed hosts are rejected.
        assert_eq!(parse_proxy_request("GET /invite/abc HTTP/1.1\r\nHost: discord.gg\r\n\r\n"), None);
        assert_eq!(parse_proxy_request("GET ftp://discord.gg/x HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_proxy_request("GET http://discord.gg/path HTTP/1.1\r\n\r\n").is_some(), true);
        assert_eq!(parse_proxy_request("GET http://[::1]/ HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_proxy_request(""), None);
    }

    #[test]
    fn socks5_connect_request_encodes_ipv4_and_port() {
        let ip = std::net::Ipv4Addr::new(162, 159, 136, 232);
        assert_eq!(
            socks5_connect_request(ip, 443),
            [0x05, 0x01, 0x00, 0x01, 162, 159, 136, 232, 0x01, 0xBB]
        );
    }

    #[test]
    fn doh_answers_keep_only_ipv4_a_records() {
        let json = r#"{
            "Status": 312,
            "Answer": [
                {"name": "discord.com.", "type": 5, "data": "edge.discord.com."},
                {"name": "discord.com.", "type": 1, "data": "162.159.136.232"},
                {"name": "discord.com.", "type": 1, "data": "162.159.136.232"},
                {"name": "discord.com.", "type": 1, "data": "162.159.135.232"},
                {"name": "discord.com.", "type": 28, "data": "2606:4700::1"}
            ]
        }"#;
        let ips = parse_doh_answers(json);
        assert_eq!(
            ips,
            vec![
                std::net::Ipv4Addr::new(162, 159, 136, 232),
                std::net::Ipv4Addr::new(162, 159, 135, 232)
            ]
        );
        assert!(parse_doh_answers("not json").is_empty());
        assert!(parse_doh_answers(r#"{"Status": 3}"#).is_empty());
    }

    #[test]
    fn pac_script_keeps_the_system_proxy_for_other_hosts() {
        let fallback = static_proxy_fallback_js("proxy.corp:8080", Some("<local>;*.corp.local"));
        let pac = pac_script_with_fallback(41234, Some(&fallback));
        assert!(pac.contains("function __efxlveSystemProxy(url, host)"));
        assert!(pac.contains("function FindProxyForURL(url, host)"));
        assert!(!pac.contains("FindProxyForURL = function"));
        assert!(pac.contains("shExpMatch(host, \"*.corp.local\")"));
        assert!(pac.contains("host.indexOf('.') === -1"));
        assert!(pac.contains("return \"PROXY proxy.corp:8080\";"));
        assert!(pac.contains("return __efxlveSystemProxy(url, host);"));
        assert!(pac.contains("return \"PROXY 127.0.0.1:41234\";"));
        assert!(
            pac.find("return \"PROXY 127.0.0.1:41234\";").unwrap()
                < pac.find("return __efxlveSystemProxy(url, host);").unwrap()
        );

        let split_schemes = static_proxy_fallback_js("http=127.0.0.1:8080;https=127.0.0.1:8443", None);
        assert!(split_schemes.contains("return \"PROXY 127.0.0.1:8443\";"));
        assert!(split_schemes.contains("return \"PROXY 127.0.0.1:8080\";"));
        assert!(split_schemes.contains("indexOf(\"https:\") === 0"));

        let fetched = fetched_pac_fallback_js("\"use strict\"; function FindProxyForURL(url, host) { return \"PROXY wpad:3128\"; }");
        let pac = pac_script_with_fallback(41234, Some(&fetched));
        assert!(pac.contains("var __efxlveSystemProxy = (function () {"));
        assert!(pac.contains("__efxlveSystemPac"));
        assert!(pac.contains("function FindProxyForURL(url, host)"));
        assert!(!pac.contains("FindProxyForURL = function"));
    }

    #[test]
    fn system_proxy_registry_parsing_prefers_https_and_respects_bypass() {
        assert_eq!(parse_proxy_server("127.0.0.1:8888").as_deref(), Some("PROXY 127.0.0.1:8888"));
        assert_eq!(
            parse_proxy_server("http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080").as_deref(),
            Some("PROXY 127.0.0.1:8443")
        );
        assert_eq!(
            parse_proxy_server("socks=127.0.0.1:1080").as_deref(),
            Some("SOCKS5 127.0.0.1:1080")
        );
        assert_eq!(parse_proxy_server("http://proxy.local:3128/").as_deref(), Some("PROXY proxy.local:3128"));
        assert_eq!(parse_proxy_server("not a proxy"), None);

        let output = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    proxy.corp:8080\r\n    ProxyOverride    REG_SZ    <local>;*.corp.local\r\n    AutoConfigURL    REG_SZ    http://wpad.corp/wpad.dat\r\n";
        assert_eq!(reg_value_from_output(output, "ProxyEnable").as_deref(), Some("0x1"));
        assert_eq!(reg_value_from_output(output, "ProxyServer").as_deref(), Some("proxy.corp:8080"));
        assert_eq!(reg_value_from_output(output, "ProxyOverride").as_deref(), Some("<local>;*.corp.local"));
        assert_eq!(reg_value_from_output(output, "AutoConfigURL").as_deref(), Some("http://wpad.corp/wpad.dat"));
        assert_eq!(reg_value_from_output(output, "Missing"), None);
    }

    #[test]
    fn header_end_detects_delimiters_inside_and_across_peek_boundaries() {
        let head = b"GET / HTTP/1.1\r\nHost: discord.gg\r";
        let peeked = b"\n\r\nbody";
        assert_eq!(backend::header_end_in_peek(head, peeked), Some(3));
        let entire = b"GET / HTTP/1.1\r\nHost: discord.gg\r\n\r\nbody";
        assert_eq!(backend::header_end_in_peek(&[], entire), Some(36));
        assert_eq!(backend::header_end_in_peek(b"GET / HTTP/1.1\r\nHost: dis", b"cord.gg\r\n\r\n"), Some(11));
        // Header delimiter at byte 1 of the peek wins over a later one in the body.
        assert_eq!(
            backend::header_end_in_peek(b"GET / HTTP/1.1\r\nHost: discord.gg\r\n\r", b"\nbody\r\n\r\n"),
            Some(1)
        );
        assert_eq!(backend::header_end_in_peek(b"GET / HTTP/1.1\r\n", b"Host: disco"), None);
    }

    #[test]
    fn pinned_byedpi_digests_are_full_sha256_hex() {
        for digest in [backend::BYEDPI_ZIP_SHA256, backend::CIADPI_SHA256] {
            assert_eq!(digest.len(), 64);
            assert!(digest.chars().all(|ch| ch.is_ascii_hexdigit()));
        }
        assert_eq!(
            backend::sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn release_zip_extraction_finds_ciadpi_and_rejects_others() {
        use std::io::Write;
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("ciadpi.exe", options).unwrap();
        writer.write_all(b"fake-exe").unwrap();
        writer.start_file("README.txt", options).unwrap();
        writer.write_all(b"readme").unwrap();
        let archive = writer.finish().unwrap().into_inner();
        assert_eq!(backend::extract_ciadpi_from_zip(&archive).unwrap(), b"fake-exe");

        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        writer.start_file("other.exe", options).unwrap();
        writer.write_all(b"other").unwrap();
        let archive = writer.finish().unwrap().into_inner();
        let error = backend::extract_ciadpi_from_zip(&archive).unwrap_err();
        assert!(error.starts_with("@t:settings.discordAccessErrArchive\u{1f}"), "{error}");
    }

    #[test]
    fn installed_ciadpi_must_match_the_pinned_digest() {
        let path = std::env::temp_dir().join(format!(
            "efxlve-ciadpi-test-{}-{}.exe",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let missing = backend::verify_installed_ciadpi(&path).unwrap_err();
        assert_eq!(missing, "@t:settings.discordAccessNeedRepair");
        std::fs::write(&path, b"corrupted").unwrap();
        let corrupted = backend::verify_installed_ciadpi(&path).unwrap_err();
        assert_eq!(corrupted, "@t:settings.discordAccessNeedRepair");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn translated_errors_carry_locale_keys_and_optional_detail() {
        assert_eq!(
            translated_error("settings.discordAccessNeedRepair", None),
            "@t:settings.discordAccessNeedRepair"
        );
        assert_eq!(
            translated_error("settings.discordAccessNeedRepair", Some("   ")),
            "@t:settings.discordAccessNeedRepair"
        );
        assert_eq!(
            translated_error("settings.discordAccessErrStopped", Some("exit code 1")),
            "@t:settings.discordAccessErrStopped\u{1f}exit code 1"
        );
    }

    #[test]
    fn free_loopback_port_returns_a_usable_ephemeral_port() {
        let port = free_loopback_port().expect("ephemeral port");
        assert!(port > 0);
    }
}
