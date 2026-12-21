//! PAC script routing, Windows proxy discovery and the loopback PAC server.

use super::PROXY_DOMAINS;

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
        "function __efxlveSystemProxy(url, host) {{\n  if ({bypass}) return \"DIRECT\";\n  var scheme = String(url).toLowerCase();\n  if (scheme.indexOf(\"https:\") === 0 || scheme.indexOf(\"wss:\") === 0) return {};\n  return {};\n}}\n",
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

/// Removes an inherited loopback PAC switch left behind by an earlier run of
/// this launcher (for example after the user disables Discord access and clicks
/// Restart), while keeping unrelated flags and external PAC URLs intact.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn without_loopback_pac_arg(existing: Option<&str>) -> Option<String> {
    let raw = existing?;
    let kept: Vec<&str> = raw
        .split_whitespace()
        .filter(|token| {
            !(token.starts_with("--proxy-pac-url=http://127.0.0.1:")
                && token.ends_with("/proxy.pac"))
        })
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(" "))
    }
}

#[cfg(windows)]
pub(crate) fn clear_loopback_pac_env() {
    let Ok(existing) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") else {
        return;
    };
    match without_loopback_pac_arg(Some(&existing)) {
        Some(cleaned) if cleaned == existing => {}
        Some(cleaned) => std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", cleaned),
        None => std::env::remove_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"),
    }
}

#[cfg(windows)]
use std::time::Duration;
#[cfg(windows)]
use tokio::io::AsyncWriteExt;
#[cfg(windows)]
use tokio::net::TcpListener;
#[cfg(windows)]
use tokio::time::timeout;

#[cfg(windows)]
const INTERNET_SETTINGS_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
#[cfg(windows)]
const PAC_FETCH_LIMIT: usize = 512 * 1024;

#[cfg(windows)]
/// Reads the Windows proxy configuration and returns a PAC fallback
/// function for non-Discord hosts, or `None` when the system proxy is off.
async fn system_proxy_fallback(http: &reqwest::Client) -> Option<String> {
    // `reg.exe` is blocking; keep it off the async runtime worker thread.
    let output = tokio::task::spawn_blocking(|| crate::winreg::query(INTERNET_SETTINGS_KEY, None))
        .await
        .ok()
        .flatten()?;
    let auto_config = reg_value_from_output(&output, "AutoConfigURL")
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
                return Some(fetched_pac_fallback_js(script));
            }
        }
    }
    let enabled = reg_value_from_output(&output, "ProxyEnable")
        .map(|value| value.trim() == "1" || value.trim().eq_ignore_ascii_case("0x1"))
        .unwrap_or(false);
    if !enabled {
        return None;
    }
    let server_raw = reg_value_from_output(&output, "ProxyServer")?;
    if parse_proxy_server(&server_raw).is_none() {
        return None;
    }
    let overrides = reg_value_from_output(&output, "ProxyOverride");
    Some(static_proxy_fallback_js(&server_raw, overrides.as_deref()))
}

#[cfg(windows)]
pub(super) async fn serve_pac(listener: TcpListener, relay_port: u16) {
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
        Some(script) => pac_script_with_fallback(relay_port, Some(script)),
        None => pac_script(relay_port),
    };
    loop {
        match listener.accept().await {
            Ok((mut stream, _)) => {
                let body = body.clone();
                tokio::spawn(async move {
                    let _ = super::relay::read_http_head(&mut stream).await;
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

#[cfg(test)]
mod tests {
    use super::*;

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
        assert_eq!(
            without_loopback_pac_arg(Some("--proxy-pac-url=http://127.0.0.1:5555/proxy.pac")),
            None
        );
        assert_eq!(
            without_loopback_pac_arg(Some("--disable-gpu --proxy-pac-url=http://127.0.0.1:5555/proxy.pac")).as_deref(),
            Some("--disable-gpu")
        );
        assert_eq!(
            without_loopback_pac_arg(Some("--proxy-pac-url=http://corp.local/wpad.dat")).as_deref(),
            Some("--proxy-pac-url=http://corp.local/wpad.dat")
        );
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
        assert!(split_schemes.contains("scheme.indexOf(\"https:\") === 0 || scheme.indexOf(\"wss:\") === 0"));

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

}
