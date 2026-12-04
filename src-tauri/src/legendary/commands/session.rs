//! Epic setup, library listing, and account session commands.

use super::prelude::*;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupStatus {
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub needs_download: bool,
}

#[tauri::command]
pub async fn epic_setup_status(app: AppHandle) -> Result<SetupStatus, String> {
    let timer = crate::perf::Timer::start("rust:epic_setup_status");
    let path = paths::resolve_binary(&app).ok();
    let mut version = None;
    if let Some(ref p) = path {
        // Cached: `legendary -V` boots a Python runtime (1.6 s measured) and its
        // answer only changes when the binary is replaced.
        version = downloader::binary_version_cached(p).await.ok();
    }
    let needs_download = version.is_none();
    timer.done(&app);
    Ok(SetupStatus {
        binary_path: path.map(|p| p.to_string_lossy().to_string()),
        version,
        needs_download,
    })
}

#[tauri::command]
pub async fn epic_ensure_binary(app: AppHandle) -> Result<String, String> {
    downloader::ensure_binary(&app)
        .await
        .map(|p| p.to_string_lossy().to_string())
        .map_err(|e| fail(&app, e))
}

#[tauri::command]
pub async fn epic_list_games(app: AppHandle) -> Result<Vec<LegendaryGame>, String> {
    let bin = resolve_or_err(&app)?;
    let config_dir = config_dir_for(&bin).await;
    let mut games: Vec<LegendaryGame> =
        match run_with_recovery(&app, &bin, &config_dir, &["list", "-T", "--json"]).await {
            Ok(games) => games,
            Err(with_third_party) => {
                // `-T` walks the raw library endpoint as well; a 401 there
                // (expired session, a page the account cannot read) must not
                // lose the owned library. Retry the plain list before failing.
                match run_with_recovery(&app, &bin, &config_dir, &["list", "--json"]).await {
                    Ok(games) => games,
                    Err(_) => return Err(with_third_party),
                }
            }
        };
    for g in &mut games {
        slim_game(g);
    }
    // Refresh the consolidated snapshot so the next cold start is instant.
    if !games.is_empty() {
        let config = skip::default_config_dir();
        cache::write_library_snapshot(&config, &games);
        crate::legendary::accounts::archive_active_sidecars(&config);
    }
    Ok(games)
}

#[tauri::command]
pub fn epic_list_skipped(app: AppHandle) -> Vec<String> {
    skip::load_skipped(&app)
        .into_iter()
        .map(|s| s.app_name)
        .collect()
}

/// Instant library from the disk cache (no network, no subprocess).
/// The UI shows this first; the `epic_list_games` sync runs in the background.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedLibrary {
    pub account: Option<String>,
    pub account_id: Option<String>,
    pub games: Vec<LegendaryGame>,
    pub installed: Vec<InstalledGame>,
    pub skipped: Vec<String>,
    pub collections: Vec<crate::legendary::collections::GameCollection>,
}

#[tauri::command]
pub async fn epic_cached_library(app: AppHandle) -> CachedLibrary {
    // Reads and parses ~900 metadata files: run on a blocking thread so the
    // main thread / UI never stalls on a slow HDD.
    let timer = crate::perf::Timer::start("rust:epic_cached_library");
    let app_for_timer = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let config = skip::default_config_dir();
        let t_snapshot = std::time::Instant::now();
        let (account, account_id) = match cache::read_user(&config) {
            Some((name, id)) => (Some(name), id),
            None => (None, None),
        };
        // Prefer the consolidated snapshot (1 file) over parsing ~900 files.
        let games = match cache::read_library_snapshot(&config) {
            Some(g) => g,
            None => {
                let g = cache::read_cached_games(&config);
                cache::write_library_snapshot(&config, &g);
                g
            }
        };
        let snapshot_ms = t_snapshot.elapsed().as_millis();
        // The snapshot above already holds every catalog entry, so third-party
        // detection does not re-read 820 metadata files (measured 3.0 s before).
        let t_installed = std::time::Instant::now();
        let installed = cache::read_installed_with_catalog(&config, Some(&games), Some(&app));
        let installed_ms = t_installed.elapsed().as_millis();
        let t_rest = std::time::Instant::now();
        let skipped: Vec<String> = skip::load_skipped(&app)
            .into_iter()
            .map(|s| s.app_name)
            .collect();
        let collections = crate::legendary::collections::read_collections().unwrap_or_default();
        let rest_ms = t_rest.elapsed().as_millis();
        // Split marks: they say which half of the boot read to attack next.
        crate::perf::write_line(&app, &format!("{snapshot_ms:>6} ms  rust:epic_cached_library/snapshot"));
        crate::perf::write_line(&app, &format!("{installed_ms:>6} ms  rust:epic_cached_library/installed"));
        crate::perf::write_line(&app, &format!("{rest_ms:>6} ms  rust:epic_cached_library/rest"));
        CachedLibrary {
            account,
            account_id,
            games,
            installed,
            skipped,
            collections,
        }
    })
    .await
    .unwrap_or_else(|err| {
        // A panicking scan must not hand the UI an empty library without a trace.
        eprintln!("[library] cached library scan failed: {err}");
        CachedLibrary::default()
    });
    timer.done(&app_for_timer);
    result
}

#[tauri::command]
pub async fn epic_list_installed(_app: AppHandle) -> Result<Vec<InstalledGame>, String> {
    let config = skip::default_config_dir();
    Ok(cache::read_installed(&config))
}

/// Accepts a raw code or a JSON body containing `authorizationCode`,
/// exactly as legendary does.
fn extract_auth_code(input: &str) -> Result<String, LegendaryError> {
    use LegendaryError;
    let t = input.trim();
    if t.is_empty() {
        return Err(LegendaryError::ParseError("@t:auth.codeEmpty".into()));
    }
    if t.starts_with('{') {
        let v: serde_json::Value =
            serde_json::from_str(t).map_err(|e| LegendaryError::ParseError(e.to_string()))?;
        return v
            .get("authorizationCode")
            .and_then(|c| c.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| LegendaryError::ParseError("@t:auth.noAuthCode".into()));
    }
    Ok(t.trim_matches('"').trim().to_string())
}

/// Opens the in-app Epic sign-in window.
#[tauri::command]
pub async fn epic_login_open(app: AppHandle) -> Result<(), String> {
    crate::legendary::web_login::open_login(app).await
}

#[tauri::command]
pub async fn epic_login_with_code(app: AppHandle, code: String) -> Result<String, String> {
    let bin = resolve_or_err(&app)?;
    let code = extract_auth_code(&code).map_err(|e| fail(&app, e))?;
    let config_dir = skip::default_config_dir();
    let previous = park_active_session(&config_dir);
    // -y first: an existing session would otherwise wait for a yes/no that never arrives.
    if let Err(e) = client::run_unit(&bin, &["-y", "auth", "--code", &code]).await {
        restore_previous_session(&config_dir, previous.as_deref());
        return Err(fail(&app, e));
    }
    let st: LegendaryStatus = match client::run_json(&bin, &["status", "--offline", "--json"]).await {
        Ok(st) => st,
        Err(e) => {
            restore_previous_session(&config_dir, previous.as_deref());
            return Err(fail(&app, e));
        }
    };
    crate::legendary::accounts::discard_shared_session_cache(&config_dir);
    crate::legendary::accounts::ensure_current_account_saved(&config_dir);
    // The achievement unlock lists belong to the account, not the launcher.
    super::achievements::clear_achievement_caches(&app);
    Ok(st.account)
}

#[tauri::command]
pub async fn epic_import_egl(app: AppHandle) -> Result<String, String> {
    let bin = resolve_or_err(&app)?;
    // Ensure EGL Saved\Config\Windows path exists for Legendary CLI on Windows.
    // Modern Epic Games Launcher often places GameUserSettings.ini in WindowsEditor instead of Windows,
    // which causes legendary to fail with "ValueError('EGS AppData path does not exist')".
    // We bridge this automatically so import works smoothly.
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let base = std::path::Path::new(&local_appdata)
                .join("EpicGamesLauncher")
                .join("Saved")
                .join("Config");
            let win_path = base.join("Windows");
            let win_editor_path = base.join("WindowsEditor");
            if win_editor_path.exists() {
                let src_ini = win_editor_path.join("GameUserSettings.ini");
                if src_ini.exists() {
                    let _ = std::fs::create_dir_all(&win_path);
                    let dst_ini = win_path.join("GameUserSettings.ini");
                    let _ = std::fs::copy(&src_ini, &dst_ini);
                }
            }
        }
    }
    let config_dir = skip::default_config_dir();
    // A failed import must not leave the user signed out.
    let previous = park_active_session(&config_dir);
    if let Err(e) = client::run_unit(&bin, &["-y", "auth", "--import"]).await {
        restore_previous_session(&config_dir, previous.as_deref());
        return Err(fail(&app, e));
    }
    let st: LegendaryStatus = client::run_json(&bin, &["status", "--offline", "--json"])
        .await
        .map_err(|e| fail(&app, e))?;
    crate::legendary::accounts::discard_shared_session_cache(&config_dir);
    crate::legendary::accounts::ensure_current_account_saved(&config_dir);
    // The import can land on a different account; its unlocks are not ours.
    super::achievements::clear_achievement_caches(&app);
    Ok(st.account)
}

/// Archives the open session and takes it out of `user.json`. legendary's
/// `auth` keeps a still-valid session and silently ignores the new code, so
/// adding a second account would otherwise sign the old one back in.
/// Returns the parked account id for `restore_previous_session`.
fn park_active_session(config_dir: &std::path::Path) -> Option<String> {
    crate::legendary::accounts::ensure_current_account_saved(config_dir);
    let previous = crate::legendary::accounts::read_active_user(config_dir).map(|(id, _)| id);
    if previous.is_some() {
        let _ = std::fs::remove_file(config_dir.join("user.json"));
    }
    previous
}

/// Puts the archived session back when a failed sign-in or EGL import left no
/// active `user.json`. The account itself was archived before auth started.
fn restore_previous_session(config_dir: &std::path::Path, account_id: Option<&str>) {
    let Some(id) = account_id else {
        return;
    };
    if config_dir.join("user.json").is_file() {
        return;
    }
    let _ = crate::legendary::accounts::switch_account(config_dir, id);
}

#[cfg(test)]
mod tests {
    use super::{park_active_session, restore_previous_session};

    #[test]
    fn adding_an_account_parks_the_open_session() {
        let dir = std::env::temp_dir().join(format!("efxlve-park-session-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let user = r#"{"account_id":"4cff91c2292944e9a8548f46a1c95ef0","displayName":"Efe"}"#;
        std::fs::write(dir.join("user.json"), user).unwrap();

        let parked = park_active_session(&dir);
        assert_eq!(parked.as_deref(), Some("4cff91c2292944e9a8548f46a1c95ef0"));
        // legendary must see no session, or it keeps the old one.
        assert!(!dir.join("user.json").exists());
        assert!(dir.join("accounts/4cff91c2292944e9a8548f46a1c95ef0/user.json").is_file());

        restore_previous_session(&dir, parked.as_deref());
        assert!(crate::legendary::accounts::read_active_user(&dir).is_some());
        // Nothing open: nothing to park.
        std::fs::remove_file(dir.join("user.json")).unwrap();
        assert!(park_active_session(&dir).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_import_restores_the_archived_session() {
        let dir = std::env::temp_dir().join(format!("efxlve-import-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // An open session that is also archived, as the import flow leaves it.
        let user = r#"{"account_id":"4cff91c2292944e9a8548f46a1c95ef0","displayName":"Efe"}"#;
        std::fs::write(dir.join("user.json"), user).unwrap();
        crate::legendary::accounts::ensure_current_account_saved(&dir);
        std::fs::remove_file(dir.join("user.json")).unwrap();
        assert!(crate::legendary::accounts::read_active_user(&dir).is_none());

        restore_previous_session(&dir, Some("4cff91c2292944e9a8548f46a1c95ef0"));
        let back = crate::legendary::accounts::read_active_user(&dir);
        assert_eq!(
            back.as_ref().map(|(id, _)| id.as_str()),
            Some("4cff91c2292944e9a8548f46a1c95ef0")
        );

        // No remembered id, or a session already in place: both are no-ops.
        restore_previous_session(&dir, None);
        restore_previous_session(&dir, Some("4cff91c2292944e9a8548f46a1c95ef0"));
        assert!(crate::legendary::accounts::read_active_user(&dir).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[tauri::command]
pub async fn epic_logout(app: AppHandle) -> Result<String, String> {
    let bin = resolve_or_err(&app)?;
    client::run_unit(&bin, &["-y", "auth", "--delete"])
        .await
        .map_err(|e| fail(&app, e))?;
    // Signed out, the unlock cache and any 401 stubs are no longer anyone's.
    skip::remove_stub_metadata(&skip::default_config_dir());
    super::achievements::clear_achievement_caches(&app);
    Ok("@t:auth.loggedOut".into())
}

#[tauri::command]
pub fn epic_get_saved_accounts(
    _app: AppHandle,
) -> Result<Vec<crate::legendary::accounts::SavedAccount>, String> {
    let config_dir = skip::default_config_dir();
    Ok(crate::legendary::accounts::list_saved_accounts(&config_dir))
}

#[tauri::command]
pub async fn epic_switch_account(
    app: AppHandle,
    account_id: String,
) -> Result<crate::legendary::accounts::SavedAccount, String> {
    let config_dir = skip::default_config_dir();
    let acc = crate::legendary::accounts::switch_account(&config_dir, &account_id)?;
    // The previous account's unlocks must not follow the restored session, even
    // when that session turns out to be dead below.
    super::achievements::clear_achievement_caches(&app);
    // A restored session can already be dead: Epic rejects the token refresh when
    // the stored token predates its DPoP requirement, and legendary then drops
    // user.json. Report that instead of letting the account silently disconnect.
    if let Ok(bin) = resolve_or_err(&app) {
        if client::run_json::<LegendaryStatus>(&bin, &["status", "--json"])
            .await
            .is_err()
        {
            eprintln!("[switch-account] stored session for {account_id} can no longer refresh");
            return Err("@t:accounts.sessionExpired".into());
        }
    }
    Ok(acc)
}

#[tauri::command]
pub fn epic_remove_saved_account(_app: AppHandle, account_id: String) -> Result<(), String> {
    let config_dir = skip::default_config_dir();
    crate::legendary::accounts::remove_saved_account(&config_dir, &account_id)
}

#[tauri::command]
pub fn epic_get_settings(app: AppHandle) -> crate::EpicSettings {
    load_settings(&app)
}

/// Stores the legendary.exe the user picked, or clears it (`None` = automatic).
///
/// The file has to answer `-V` before it is stored: `epic_setup_status` treats
/// any existing path as a binary, so a wrong pick would otherwise leave the user
/// on the setup screen with a file the launcher cannot run.
#[tauri::command]
pub async fn epic_set_legendary_path(
    app: AppHandle,
    path: Option<String>,
) -> Result<Option<String>, String> {
    let chosen = path.and_then(|value| {
        let trimmed = value.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    });
    if let Some(ref chosen) = chosen {
        let bin = std::path::PathBuf::from(chosen);
        if !bin.is_file() {
            return Err("@t:dl.legendaryPathMissing".into());
        }
        downloader::binary_version(&bin)
            .await
            .map_err(|_| "@t:dl.legendaryPathInvalid".to_string())?;
    }
    let mut settings = load_settings(&app);
    settings.legendary_path = chosen.clone();
    save_settings(&app, &settings);
    Ok(chosen)
}
