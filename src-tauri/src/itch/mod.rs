//! itch.io integration backed by itch's official butler daemon.
//!
//! butler is downloaded on demand into `<app_data>/bin/butler`, then started
//! as `butler daemon --json --transport stdio`. The daemon owns the login
//! (in `butler.db`), the owned-game cache and the install ("cave") records.
//! This module maps its JSON-RPC surface onto the launcher's store model.

pub mod accounts;
pub mod binary;
pub mod daemon;
pub mod library;
pub mod transfers;

use tauri::{AppHandle, State};

use daemon::ItchState;

/// Default base folder for itch.io installs: `<home>\Games\itch.io`.
#[tauri::command]
pub fn itch_default_install_dir() -> String {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    home.join("Games")
        .join("itch.io")
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
pub fn itch_get_install_dir(app: AppHandle) -> Option<String> {
    crate::load_settings(&app).itch_install_dir
}

#[tauri::command]
pub fn itch_set_install_dir(app: AppHandle, dir: String) {
    let mut settings = crate::load_settings(&app);
    settings.itch_install_dir = Some(dir).filter(|value| !value.trim().is_empty());
    crate::save_settings(&app, &settings);
}

/// Cached connection state. Deliberately does not start butlerd or download
/// butler, so a launcher start with no itch.io account costs nothing.
#[tauri::command]
pub fn itch_status(app: AppHandle) -> accounts::ItchStatus {
    accounts::status(&app)
}

#[tauri::command]
pub async fn itch_login_api_key(
    app: AppHandle,
    state: State<'_, ItchState>,
    api_key: String,
) -> Result<accounts::ItchUser, String> {
    accounts::login_with_api_key(&app, &state, api_key).await
}

#[tauri::command]
pub async fn itch_logout(
    app: AppHandle,
    state: State<'_, ItchState>,
) -> Result<(), String> {
    accounts::logout(&app, &state).await
}

#[tauri::command]
pub async fn itch_switch_account(
    app: AppHandle,
    state: State<'_, ItchState>,
    profile_id: i64,
) -> Result<(), String> {
    accounts::switch_account(&app, &state, profile_id).await
}

#[tauri::command]
pub async fn itch_remove_account(
    app: AppHandle,
    state: State<'_, ItchState>,
    profile_id: i64,
) -> Result<(), String> {
    accounts::remove_account(&app, &state, profile_id).await
}

/// `sync: false` returns the last cache immediately. `sync: true` asks itch.io
/// for the owned keys and the installed caves first.
#[tauri::command]
pub async fn itch_library(
    app: AppHandle,
    state: State<'_, ItchState>,
    sync: bool,
) -> Result<Vec<library::ItchGame>, String> {
    if !sync {
        return Ok(library::games(&app));
    }
    let client = state.client(&app).await?;
    let profile_id = accounts::ensure_profile(&app, &client).await?;
    library::sync(&app, &client, profile_id).await
}

#[tauri::command]
pub fn itch_cached_library(app: AppHandle) -> Vec<library::ItchGame> {
    library::games(&app)
}

#[tauri::command]
pub fn itch_butler_version(app: AppHandle) -> Option<String> {
    binary::installed_version(&app)
}

#[tauri::command]
pub async fn itch_install(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
    platform: Option<String>,
    path: Option<String>,
) -> Result<String, String> {
    transfers::install(app, state, game_id, platform, path).await
}

#[tauri::command]
pub async fn itch_update(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    transfers::update(app, state, game_id).await
}

#[tauri::command]
pub async fn itch_repair(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    transfers::repair(app, state, game_id).await
}

#[tauri::command]
pub async fn itch_uninstall(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
    delete_files: Option<bool>,
) -> Result<(), String> {
    transfers::uninstall(app, state, game_id, delete_files.unwrap_or(true)).await
}

#[tauri::command]
pub async fn itch_cancel(
    app: AppHandle,
    state: State<'_, ItchState>,
) -> Result<(), String> {
    transfers::cancel(app, state).await
}

#[tauri::command]
pub async fn itch_import_scan(
    app: AppHandle,
    state: State<'_, ItchState>,
    path: String,
) -> Result<usize, String> {
    transfers::import_scan(app, state, path).await
}

#[tauri::command]
pub async fn itch_check_updates(
    app: AppHandle,
    state: State<'_, ItchState>,
) -> Result<Vec<i64>, String> {
    transfers::check_updates(app, state).await
}

#[tauri::command]
pub async fn itch_launch(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    transfers::launch(app, state, game_id).await
}

#[tauri::command]
pub async fn itch_stop(
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    transfers::stop(state, game_id).await
}
