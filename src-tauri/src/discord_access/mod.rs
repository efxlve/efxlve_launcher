//! Optional Discord access relay for the launcher's embedded Discord page (Windows only).
//!
//! Some networks block Discord at two layers: poisoned plain DNS and SNI/DPI
//! resets on the first TLS packet. With the setting on, the launcher downloads
//! the SHA-256-pinned ByeDPI release (`ciadpi.exe`, MIT), starts it as a
//! loopback SOCKS5 proxy, plus a tiny loopback HTTP CONNECT relay and a PAC
//! server. The relay resolves Discord hostnames over DNS-over-HTTPS
//! (Cloudflare and Google JSON, plus AdGuard, OpenDNS and NextDNS RFC 8484
//! fallbacks), hands the resolved IPv4 address to ByeDPI, and ByeDPI reshapes
//! the first TLS packet using the verified strategy profile for this network.
//! Only the Discord domains in the PAC script use the relay; every other
//! webview request stays direct (preserving any configured system proxy).
//!
//! WebView2 reads its proxy configuration when the environment is created, so
//! the setting applies on the next launcher start: startup writes the PAC URL
//! into `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` before the main window exists.


use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

mod byedpi;
mod pac;
mod relay;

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
    /// Saved ByeDPI desync profile id (when the relay is enabled).
    pub profile: Option<String>,
    /// Result of an explicit connection probe when returned from `discord_access_set`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probe_ok: Option<bool>,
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

/// Called once from setup, before the main window (and its WebView2 environment)
/// is created. A failure leaves the webview untouched (no dead proxy config).
pub fn apply_startup(app: &tauri::AppHandle) {
    // A crashed or killed launcher can leave the relay process behind. Clean it
    // up on every start, including when the switch has since been turned off.
    #[cfg(windows)]
    byedpi::cleanup_stale(app);

    let settings = crate::load_settings(app);
    let enabled = settings.discord_access_enabled.unwrap_or(false);
    if !enabled {
        // Relaunching after turning Discord access off inherits the parent
        // process environment; clear our dead loopback PAC switch before
        // WebView2 initializes.
        #[cfg(windows)]
        pac::clear_loopback_pac_env();
        return;
    }

    #[cfg(windows)]
    match byedpi::start(app, settings.discord_access_profile.as_deref()) {
        Ok((exe_path, byedpi_port)) => {
            ACTIVE.store(true, Ordering::SeqCst);
            byedpi::spawn_monitor(app.clone(), exe_path, byedpi_port);
        }
        Err(error) => {
            pac::clear_loopback_pac_env();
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
    byedpi::shutdown();
}

/// Removes this launcher's loopback PAC switch from WebView2 browser arguments
/// before spawning a restarted launcher instance.
#[cfg(windows)]
pub fn clear_loopback_pac_env() {
    pac::clear_loopback_pac_env();
}

#[tauri::command]
pub fn discord_access_status(app: tauri::AppHandle) -> DiscordAccessStatus {
    let settings = crate::load_settings(&app);
    let enabled = settings.discord_access_enabled.unwrap_or(false);
    let active = ACTIVE.load(Ordering::SeqCst);
    let error = if enabled {
        STARTUP_ERROR.lock().ok().and_then(|slot| slot.clone())
    } else {
        None
    };
    let profile = if enabled {
        Some(byedpi::profile_by_id(settings.discord_access_profile.as_deref()).id.to_string())
    } else {
        None
    };
    DiscordAccessStatus {
        supported: cfg!(windows),
        enabled,
        active,
        restart_required: cfg!(windows) && enabled != active,
        error,
        profile,
        probe_ok: None,
    }
}

/// Saves the toggle. WebView2 proxy switches are fixed at startup, so the
/// running session keeps its current mode until the launcher restarts. Turning
/// the setting on downloads and verifies the pinned ByeDPI binary, then probes
/// a short list of desync strategies against Discord so the saved profile fits
/// the user's ISP. Passing `reprobe = true` re-runs the probe and hot-swaps an
/// already-active relay without needing a restart.
#[tauri::command]
pub async fn discord_access_set(
    app: tauri::AppHandle,
    enabled: bool,
    reprobe: Option<bool>,
) -> Result<DiscordAccessStatus, String> {
    if !cfg!(windows) {
        let _ = reprobe;
        return Ok(discord_access_status(app));
    }
    let mut probe_ok: Option<bool> = None;
    let mut settings = crate::load_settings(&app);
    #[cfg(windows)]
    if enabled {
        byedpi::ensure_ciadpi(&app).await?;
        if let Ok(mut slot) = STARTUP_ERROR.lock() {
            *slot = None;
        }
        let should_probe = reprobe.unwrap_or(false) || settings.discord_access_profile.is_none();
        if should_probe {
            let found = byedpi::probe_best_profile(&app, settings.discord_access_profile.as_deref()).await;
            if let Some(profile_id) = found {
                settings.discord_access_profile = Some(profile_id.to_string());
                byedpi::apply_profile_if_active(&app, profile_id).await;
                probe_ok = Some(true);
            } else {
                probe_ok = Some(false);
            }
        }
    }
    settings.discord_access_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
    let mut status = discord_access_status(app);
    status.probe_ok = probe_ok;
    Ok(status)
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

}
