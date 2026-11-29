//! Data models for GOG.COM integration (OAuth2, Galaxy REST API, and gogdl CLI).

use serde::{Deserialize, Serialize};

/// Tokens persisted in the sealed `auth.vault`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GogAuthTokens {
    pub access_token: String,
    pub refresh_token: String,
    #[serde(default)]
    pub expires_in: u64,
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default, rename = "loginTime")]
    pub login_time: Option<f64>,
}

/// GOG user profile details retrieved from users.gog.com.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GogUserProfile {
    pub user_id: String,
    pub username: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

/// A release entry returned by galaxy-library.gog.com.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct GogReleaseItem {
    pub release_key: String,
    #[serde(default)]
    pub external_id: String,
    #[serde(default)]
    pub platform_id: String,
    #[serde(default)]
    pub certificate: Option<String>,
}

/// Release listing wrapper with pagination tokens.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct GogReleasesResponse {
    #[serde(default)]
    pub releases: Vec<GogReleaseItem>,
    #[serde(default)]
    pub next_page_token: Option<String>,
}

/// Presentation and store summary for a GOG game.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GogGameSummary {
    pub game_id: String,
    pub title: String,
    #[serde(default)]
    pub developer: Option<String>,
    #[serde(default)]
    pub publisher: Option<String>,
    pub is_installed: bool,
    #[serde(default)]
    pub install_path: Option<String>,
    #[serde(default)]
    pub install_size: u64,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub hero_url: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub cloud_saves_supported: bool,
    #[serde(default)]
    pub dlc_count: usize,
}

/// Authentication status queried by the frontend.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GogAuthStatus {
    pub logged_in: bool,
    pub user_id: Option<String>,
    pub username: Option<String>,
}

/// Disk cached library snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GogCachedLibrary {
    pub account: Option<String>,
    pub account_id: Option<String>,
    pub games: Vec<GogGameSummary>,
}

/// Local game installation metadata parsed from `goggame-*.info`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[allow(dead_code)]
pub struct GogInstalledInfo {
    pub game_id: String,
    pub title: String,
    pub install_path: String,
    pub version: String,
    pub install_size: u64,
    pub executable: Option<String>,
    /// GOG build id (`goggame-<id>.info` / Galaxy registry); empty when unknown.
    #[serde(default)]
    pub build_id: String,
    /// Language code passed to gogdl (`de-DE`); empty for imports and legacy records.
    #[serde(default)]
    pub language: String,
}

/// Latest public build of a GOG product (content-system release feed).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogBuildInfo {
    pub build_id: String,
    #[serde(default)]
    pub version_name: String,
    #[serde(default)]
    pub date_published: String,
    /// Content-system metadata URL for this build.
    #[serde(default)]
    pub link: String,
}

/// Download and installed size of one GOG product build, summed from its
/// depots for one language.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogInstallSize {
    pub download_bytes: u64,
    pub disk_bytes: u64,
    /// Language codes the build ships, `en-US` first. Empty when the feed has none.
    #[serde(default)]
    pub languages: Vec<String>,
}

/// One add-on of a GOG product, with ownership and build size.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogDlcInfo {
    pub game_id: String,
    pub title: String,
    /// Present in the signed-in account's owned product list.
    pub owned: bool,
    /// The add-on has its own downloadable build.
    pub installable: bool,
    pub download_bytes: u64,
    pub disk_bytes: u64,
}

/// Update state for one installed GOG game (installed build vs. latest build).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GogUpdateInfo {
    pub game_id: String,
    pub installed_build_id: String,
    pub latest_build_id: String,
    pub latest_version: String,
    #[serde(default)]
    pub date_published: String,
}

/// Detailed metadata fetched on-demand for the game detail hub.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct GogGameDetails {
    pub game_id: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub developer: Option<String>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub hero_url: Option<String>,
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default)]
    pub screenshots: Vec<String>,
    #[serde(default)]
    pub requirements: Option<crate::legendary::models::GameRequirementsResponse>,
}
