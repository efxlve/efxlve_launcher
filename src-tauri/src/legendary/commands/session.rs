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

/// Opens the in-app Epic sign-in window. `fresh` is the "Add account" path.
#[tauri::command]
pub async fn epic_login_open(app: AppHandle, fresh: bool) -> Result<(), String> {
    crate::legendary::web_login::open_login(app, fresh).await
}

#[tauri::command]
pub async fn epic_login_with_code(app: AppHandle, code: String) -> Result<String, String> {
    let bin = resolve_or_err(&app)?;
    let code = extract_auth_code(&code).map_err(|e| fail(&app, e))?;
    let config_dir = skip::default_config_dir();
    // The account that owns the session before this sign-in. The "Add account"
    // sheet runs in its own jar, so the shared login profile still holds that
    // account's cookies while this new session replaces it.
    let previous = crate::legendary::accounts::read_active_user(&config_dir).map(|(id, _)| id);
    let auth_config = prepare_auth_config(&config_dir)?;
    // -y first: an existing session would otherwise wait for a yes/no that never arrives.
    let auth = client::run_unit_in_config(
        &bin,
        &auth_config,
        &["-y", "auth", "--code", &code],
    )
    .await;
    let account = match auth {
        Ok(()) => crate::legendary::accounts::install_active_user(&config_dir, &auth_config),
        Err(e) => Err(fail(&app, e)),
    };
    cleanup_auth_config(&auth_config);
    let account = account?;
    // A different account replaced the one the shared login profile holds.
    // Keeping those cookies lets Epic re-issue the old account's code on the next
    // sign-in, which silently switches the player back.
    let active = crate::legendary::accounts::read_active_user(&config_dir).map(|(id, _)| id);
    if replaced_account(previous.as_deref(), active.as_deref()) {
        crate::legendary::web_login::forget_saved_login(&app);
    }
    // The achievement unlock lists belong to the account, not the launcher.
    super::achievements::clear_achievement_caches(&app);
    Ok(account)
}

/// True when a sign-in replaced a different account. The first sign-in has no
/// previous account and must keep the profile the sheet just filled.
fn replaced_account(previous: Option<&str>, active: Option<&str>) -> bool {
    matches!((previous, active), (Some(before), Some(now)) if before != now)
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
    let auth_config = prepare_auth_config(&config_dir)?;
    let auth = client::run_unit_in_config(&bin, &auth_config, &["-y", "auth", "--import"]).await;
    let account = match auth {
        Ok(()) => crate::legendary::accounts::install_active_user(&config_dir, &auth_config),
        Err(e) => Err(fail(&app, e)),
    };
    cleanup_auth_config(&auth_config);
    let account = account?;
    // The saved Epic web session may belong to the account that was active
    // before the import; the next sign-in must not silently return to it.
    crate::legendary::web_login::forget_saved_login(&app);
    // The import can land on a different account; its unlocks are not ours.
    super::achievements::clear_achievement_caches(&app);
    Ok(account)
}

/// Throwaway legendary config used only for `auth`.
///
/// legendary's `auth` keeps a still-valid session and silently ignores the new
/// code. Running it against a config with no `user.json` is what forces the
/// exchange, and it means a failed attempt cannot touch the signed-in account.
fn auth_config_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(".efxlve-auth")
}

fn prepare_auth_config(config_dir: &Path) -> Result<PathBuf, String> {
    let temp = auth_config_dir(config_dir);
    let _ = std::fs::remove_dir_all(&temp);
    std::fs::create_dir_all(&temp).map_err(|e| format!("@t:err.io\u{1f}{e}"))?;
    // A stale session left by a crashed attempt would let legendary keep it
    // instead of exchanging the new code.
    let stale = temp.join("user.json");
    if stale.is_file() {
        std::fs::remove_file(&stale).map_err(|e| format!("@t:err.io\u{1f}{e}"))?;
    }
    // Keep the player's legendary settings (update checks, CDN, language).
    let ini = config_dir.join("config.ini");
    if ini.is_file() {
        let _ = std::fs::copy(&ini, temp.join("config.ini"));
    }
    Ok(temp)
}

fn cleanup_auth_config(temp: &Path) {
    let _ = std::fs::remove_dir_all(temp);
}

#[cfg(test)]
mod tests {
    use super::{cleanup_auth_config, prepare_auth_config, replaced_account};

    #[test]
    fn only_a_different_account_drops_the_saved_login() {
        assert!(replaced_account(Some("a"), Some("b")));
        // A re-login of the same account keeps the profile Epic seeded.
        assert!(!replaced_account(Some("a"), Some("a")));
        // The first sign-in has nothing to forget.
        assert!(!replaced_account(None, Some("a")));
        assert!(!replaced_account(Some("a"), None));
    }

    #[test]
    fn auth_runs_in_a_throwaway_config() {
        let dir = std::env::temp_dir().join(format!("efxlve-auth-config-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("config.ini"),
            "[Legendary]\ndisable_update_check = true\n",
        )
        .unwrap();
        // A crashed previous attempt must not leave a session for legendary to
        // find, or `auth` would keep it instead of exchanging the new code.
        std::fs::create_dir_all(dir.join(".efxlve-auth")).unwrap();
        std::fs::write(dir.join(".efxlve-auth/user.json"), "stale").unwrap();

        let temp = prepare_auth_config(&dir).unwrap();
        assert!(temp.is_dir());
        assert!(temp.starts_with(&dir));
        assert!(!temp.join("user.json").exists());
        let ini = std::fs::read_to_string(temp.join("config.ini")).unwrap();
        assert!(ini.contains("disable_update_check"));

        cleanup_auth_config(&temp);
        assert!(!temp.exists());
        // The real config is untouched.
        assert!(dir.join("config.ini").is_file());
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
    // The saved Epic web session belongs to the account that just left; a later
    // sign-in must start from the login page, not silently return to it.
    crate::legendary::web_login::forget_saved_login(&app);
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
    // The saved Epic web session still belongs to the account we just left.
    crate::legendary::web_login::forget_saved_login(&app);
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
pub fn epic_remove_saved_account(app: AppHandle, account_id: String) -> Result<(), String> {
    let config_dir = skip::default_config_dir();
    let was_active = crate::legendary::accounts::read_active_user(&config_dir)
        .map(|(id, _)| id == account_id)
        .unwrap_or(false);
    crate::legendary::accounts::remove_saved_account(&config_dir, &account_id)?;
    // Removing the signed-in account must take the saved Epic login profile with
    // it: those cookies would otherwise restore the account on the next sign-in.
    if was_active {
        crate::legendary::web_login::forget_saved_login(&app);
    }
    Ok(())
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
