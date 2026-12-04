//! Epic Games integration through the Legendary CLI.
//!
//! `commands/` is the IPC surface. `transfers/` installs, launches, and
//! uninstalls. Account files live in `accounts.rs`. Start at `commands/mod.rs`
//! or `transfers/mod.rs`.

pub mod accounts;
pub mod backup;
pub mod cache;
pub mod clip_recorder;
pub mod clip_audio;
pub mod clip_dxgi;
pub mod clip_mf;
pub mod client;
pub mod collections;
pub mod commands;
pub mod critic;
pub mod download_resume;
pub mod downloader;
pub mod hltb;
pub mod import_installed;
pub mod library_playtime;
pub mod models;
pub mod move_game;
pub mod paths;
pub mod playtime;
pub mod playtime_session;
pub mod profile;
pub mod screenshots;
pub mod sdl;
pub mod skip;
pub mod steamgrid;
pub mod transfers;
pub mod web_login;
pub mod wiki;

use thiserror::Error;

/// Stable error code the frontend recognises as the "login required" state.
/// Commands return this instead of `LegendaryError::NotAuthenticated`.
pub const NOT_AUTHENTICATED: &str = "NOT_AUTHENTICATED";

#[derive(Debug, Error)]
pub enum LegendaryError {
    #[error("@t:err.notAuthenticated")]
    NotAuthenticated,
    #[error("@t:err.commandFailed\u{1f}{exit}\u{1f}{stderr_tail}")]
    CommandFailed {
        exit: i32,
        stderr_tail: String,
        /// Full output for diagnostics (not sent to the UI, written to a file).
        stderr_full: String,
    },
    #[error("@t:err.parse\u{1f}{0}")]
    ParseError(String),
    #[error("@t:err.binaryMissing")]
    BinaryMissing,
    /// The legendary.exe the user picked does not answer `-V`.
    #[error("@t:dl.legendaryPathInvalid")]
    CustomBinaryInvalid,
    #[error("@t:err.downloadFailed\u{1f}{0}")]
    DownloadFailed(String),
    #[error("@t:err.timeout")]
    Timeout,
    #[error("@t:err.io\u{1f}{0}")]
    Io(String),
}

impl From<std::io::Error> for LegendaryError {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::NotFound {
            LegendaryError::BinaryMissing
        } else {
            LegendaryError::Io(e.to_string())
        }
    }
}

/// Transient error fingerprints: states worth retrying.
/// Each attempt runs a fresh `legendary` process with a fresh login, and partial
/// metadata is written to disk, so the remaining work shrinks every round.
pub(crate) fn transient_reason(text: &str) -> Option<&'static str> {
    if text.contains("429") || text.contains("Too Many Requests") {
        Some("rate_limit")
    } else if text.contains("401 Client Error") || text.contains("Unauthorized") {
        // The token can expire mid-sync on long runs; a new process logs in fresh.
        Some("session")
    } else if [
        "Max retries",
        "Failed to establish",
        "NameResolution",
        "Connection aborted",
        "ConnectTimeout",
        "NewConnectionError",
        "Temporary failure",
        "timed out",
    ]
    .iter()
    .any(|m| text.contains(m))
    {
        Some("network")
    } else {
        None
    }
}

impl LegendaryError {
    /// User-facing message descriptor (technical detail preserved as an argument).
    pub fn friendly(self) -> String {
        match &self {
            LegendaryError::CommandFailed { stderr_tail, .. } => {
                match transient_reason(stderr_tail) {
                    Some("rate_limit") => "@t:err.rateLimited".to_string(),
                    Some("session") => "@t:err.sessionExpired".to_string(),
                    Some(_) => format!("@t:err.network\u{1f}{stderr_tail}"),
                    None if stderr_tail.contains("Login failed") => {
                        "@t:err.loginFailed".to_string()
                    }
                    None => self.to_string(),
                }
            }
            _ => self.to_string(),
        }
    }
}

/// Error mapping for Tauri commands.
pub fn cmd_error(e: LegendaryError) -> String {
    match e {
        LegendaryError::NotAuthenticated => NOT_AUTHENTICATED.to_string(),
        other => other.friendly(),
    }
}
