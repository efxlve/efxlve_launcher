//! Sealed Rockstar Games account session and machine fingerprint.
//!
//! The launcher sign-in yields a long-lived `ScAuthToken`, a remember-me token,
//! the short-lived ROS ticket and the short-lived Social Club bearer used by
//! SCAPI. Everything (including the Social Club cookies that renew the bearer)
//! is wrapped with Windows DPAPI next to the other companion data: nothing here
//! is written in plain text. The machine fingerprint is not a secret, but it
//! must stay stable between ticket mints, so it lives in its own small JSON file.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;

/// The fingerprint must stay identical between every ticket mint, even when the
/// small JSON cache cannot be written; keep the first value in memory too.
static FINGERPRINT: Mutex<Option<Fingerprint>> = Mutex::new(None);

use super::accounts::data_dir;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct RockstarTokens {
    #[serde(default)]
    pub sc_auth_token: String,
    #[serde(default)]
    pub remembered_machine_token: String,
    #[serde(default)]
    pub login_guid: String,
    #[serde(default)]
    pub sc_bearer: String,
    /// Social Club cookies captured with the bearer (session + WAF tokens) so
    /// an expired bearer can be renewed without opening the sign-in page.
    #[serde(default)]
    pub sc_cookies: Vec<(String, String)>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub rockstar_id: String,
    #[serde(default)]
    pub ticket: String,
    #[serde(default)]
    pub ticket_expires_at: u64,
    #[serde(default)]
    pub saved_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct Fingerprint {
    pub device_name: String,
    pub machine_name: String,
    pub os_version: String,
    pub volume_serial: String,
    pub cpu_info: String,
}

fn vault_path() -> PathBuf {
    data_dir().join("rockstar_session.bin")
}

fn fingerprint_path() -> PathBuf {
    data_dir().join("rockstar_fingerprint.json")
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn random_hex(bytes: usize) -> String {
    use rand::RngCore;
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    buf.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Stable machine fingerprint for the ROS ticket and gateway calls.
pub(crate) fn fingerprint() -> Fingerprint {
    let mut cached = FINGERPRINT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(fp) = cached.clone() {
        return fp;
    }
    if let Ok(text) = std::fs::read_to_string(fingerprint_path()) {
        if let Ok(fp) = serde_json::from_str::<Fingerprint>(&text) {
            if !fp.volume_serial.is_empty() && !fp.cpu_info.is_empty() {
                *cached = Some(fp.clone());
                return fp;
            }
        }
    }
    let host = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "EFXLV-PC".to_string());
    let device = host
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(16)
        .collect::<String>();
    let device = if device.is_empty() {
        "EFXLV-PC".to_string()
    } else {
        format!("EFXLV-{}", device.to_uppercase())
    };
    let fp = Fingerprint {
        device_name: device.clone(),
        machine_name: device,
        os_version: "10.0.19045".to_string(),
        volume_serial: random_hex(4),
        cpu_info: random_hex(8),
    };
    if let Some(parent) = fingerprint_path().parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&fp) {
        let _ = std::fs::write(fingerprint_path(), text);
    }
    *cached = Some(fp.clone());
    fp
}

/// The `{"fp": {...}}` JSON both the gateway and the ticket call expect.
pub(crate) fn fingerprint_state() -> String {
    serde_json::json!({ "fp": fingerprint() }).to_string()
}

#[cfg(windows)]
pub(crate) fn save(tokens: &RockstarTokens) {
    if tokens.sc_auth_token.is_empty() && tokens.ticket.is_empty() {
        return;
    }
    let mut stored = tokens.clone();
    stored.saved_at = now_secs();
    let Ok(json) = serde_json::to_vec(&stored) else {
        return;
    };
    let Ok(sealed) = crate::steam_auth::vault::dpapi::protect(&json) else {
        return;
    };
    let path = vault_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, sealed);
}

#[cfg(not(windows))]
pub(crate) fn save(_tokens: &RockstarTokens) {}

#[cfg(windows)]
pub(crate) fn load() -> Option<RockstarTokens> {
    let sealed = std::fs::read(vault_path()).ok()?;
    let json = crate::steam_auth::vault::dpapi::unprotect(&sealed).ok()?;
    let stored: RockstarTokens = serde_json::from_slice(&json).ok()?;
    if stored.sc_auth_token.is_empty() && stored.ticket.is_empty() {
        return None;
    }
    Some(stored)
}

#[cfg(not(windows))]
pub(crate) fn load() -> Option<RockstarTokens> {
    None
}

pub(crate) fn clear() {
    let _ = std::fs::remove_file(vault_path());
}
