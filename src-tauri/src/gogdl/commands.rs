//! Tauri IPC commands for GOG.COM integration.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{command, AppHandle, Manager};

use super::api_client::{
    enrich_with_gamesdb, exchange_auth_code, fetch_game_details, fetch_gog_achievements,
    fetch_gog_dlcs, fetch_install_size, fetch_user_library, get_user_profile, refresh_tokens,
};
use super::cache::{
    clear_auth_tokens, load_achievements_cache, load_auth_tokens, load_cached_library,
    load_installed_games, save_achievements_cache, save_auth_tokens, save_cached_library,
};
use super::models::{
    GogAuthStatus, GogCachedLibrary, GogDlcInfo, GogGameDetails, GogGameSummary, GogInstallSize,
};
use super::{cmd_error, GogError};
use crate::legendary::models::{
    GameAchievementSummary, GameAchievementsResponse, GameRequirementsResponse,
};

/// Checks whether the user is currently authenticated with GOG.COM.
#[command]
pub async fn gog_auth_status(app: AppHandle) -> Result<GogAuthStatus, String> {
    let tokens = match load_auth_tokens(&app) {
        Some(t) => t,
        None => {
            return Ok(GogAuthStatus {
                logged_in: false,
                user_id: None,
                username: None,
            });
        }
    };

    // Fast check: if we have tokens on disk, return logged in
    let cached = load_cached_library(&app);
    let mut username = cached.account.clone();
    if username.as_deref() == Some("GOG User") || username.is_none() {
        if let Ok(profile) = get_user_profile(&tokens.access_token).await {
            if !profile.username.is_empty() && profile.username != "GOG User" {
                username = Some(profile.username.clone());
                let _ = save_cached_library(
                    &app,
                    Some(&profile.username),
                    Some(&tokens.user_id),
                    &cached.games,
                );
                let gog_dir = super::paths::gog_config_dir(&app);
                super::accounts::ensure_current_gog_account_saved(
                    &gog_dir,
                    Some(&profile.username),
                );
                super::accounts::set_saved_account_avatar(
                    &gog_dir,
                    &tokens.user_id,
                    profile.avatar_url.as_deref(),
                );
            }
        }
    }

    Ok(GogAuthStatus {
        logged_in: true,
        user_id: Some(tokens.user_id),
        username,
    })
}

/// Exchanges an authorization code obtained from the GOG OAuth2 login page.
#[command]
pub async fn gog_auth_code(app: AppHandle, code: String) -> Result<GogAuthStatus, String> {
    if super::transfers::transfer_active() {
        return Err("@t:gog.accountBusy".to_string());
    }
    let code = code.trim();
    if code.is_empty() {
        return Err("Authorization code cannot be empty".to_string());
    }

    let tokens = exchange_auth_code(code).await.map_err(cmd_error)?;

    // Fetch user profile to verify and retrieve display name
    let profile =
        get_user_profile(&tokens.access_token)
            .await
            .unwrap_or(super::models::GogUserProfile {
                user_id: tokens.user_id.clone(),
                username: "GOG User".to_string(),
                avatar_url: None,
            });

    let gog_dir = super::paths::gog_config_dir(&app);
    // Archive the outgoing account before the token vault is replaced; otherwise the
    // new account would inherit its library and achievement snapshots.
    super::accounts::ensure_current_gog_account_saved(&gog_dir, None);

    save_auth_tokens(&app, &tokens).map_err(cmd_error)?;
    super::accounts::adopt_logged_in_account(&gog_dir, &tokens.user_id, &profile.username);
    super::accounts::set_saved_account_avatar(
        &gog_dir,
        &tokens.user_id,
        profile.avatar_url.as_deref(),
    );

    Ok(GogAuthStatus {
        logged_in: true,
        user_id: Some(profile.user_id),
        username: Some(profile.username),
    })
}

/// Logs out the user from GOG and clears stored credentials.
#[command]
pub async fn gog_logout(app: AppHandle) -> Result<(), String> {
    if super::transfers::transfer_active() {
        return Err("@t:gog.accountBusy".to_string());
    }
    let gog_dir = super::paths::gog_config_dir(&app);
    // Keep the signed-out account's snapshots in its own folder; the shared
    // copies must not reach the next account that signs in.
    super::accounts::ensure_current_gog_account_saved(&gog_dir, None);
    // Clear the friend-list status while the old tokens still exist.
    super::presence::go_offline(&app).await;
    clear_auth_tokens(&app);
    super::accounts::clear_global_sidecars(&gog_dir);
    clear_achievements_memory();
    let _ = save_cached_library(&app, None, None, &[]);
    Ok(())
}

/// Reads the cached GOG library snapshot for instantaneous local hydration on startup.
#[command]
pub async fn gog_cached_library(app: AppHandle) -> Result<GogCachedLibrary, String> {
    let mut cached = load_cached_library(&app);
    let installed_map = load_installed_games(&app);
    for g in &mut cached.games {
        if let Some(inst) = installed_map.get(&g.game_id) {
            g.is_installed = true;
            g.install_path = Some(inst.install_path.clone());
            if !inst.version.is_empty() {
                g.version = Some(inst.version.clone());
            }
            if inst.install_size > 0 {
                g.install_size = inst.install_size;
            }
        }
    }
    Ok(cached)
}

/// Queries the remote GOG Galaxy API for the user's owned games and caches the result.
#[command]
pub async fn gog_list_games(app: AppHandle) -> Result<Vec<GogGameSummary>, String> {
    let mut tokens = load_auth_tokens(&app).ok_or_else(|| cmd_error(GogError::NotAuthenticated))?;

    // Attempt library fetch. If unauthorized, attempt token refresh and retry once.
    let games_res = fetch_user_library(&tokens.access_token).await;

    let games = match games_res {
        Ok(g) => g,
        Err(GogError::NotAuthenticated) => {
            // Refresh token
            let refreshed = refresh_tokens(&tokens.refresh_token)
                .await
                .map_err(cmd_error)?;
            tokens = refreshed;
            let _ = save_auth_tokens(&app, &tokens);
            fetch_user_library(&tokens.access_token)
                .await
                .map_err(cmd_error)?
        }
        Err(e) => return Err(cmd_error(e)),
    };

    let installed_map = load_installed_games(&app);
    let mut enriched = games;
    for g in &mut enriched {
        if let Some(inst) = installed_map.get(&g.game_id) {
            g.is_installed = true;
            g.install_path = Some(inst.install_path.clone());
        }
    }

    let cached = load_cached_library(&app);
    // GamesDB names and art rarely change. Carry the previous answer into the
    // new snapshot so a daily library refresh does not repeat one request per
    // game; a row that never got a studio is retried below.
    let known: HashMap<
        String,
        (
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
            Option<String>,
        ),
    > = cached
        .games
        .iter()
        .map(|game| {
            (
                game.game_id.clone(),
                (
                    game.developer.clone(),
                    game.publisher.clone(),
                    game.description.clone(),
                    game.cover_url.clone(),
                    game.hero_url.clone(),
                ),
            )
        })
        .collect();
    for g in &mut enriched {
        if let Some((developer, publisher, description, cover, hero)) = known.get(&g.game_id) {
            // A studio means GamesDB already answered for this row; keep its
            // uncropped art along with the names.
            let enriched_before = developer.is_some();
            if g.developer.is_none() {
                g.developer = developer.clone();
            }
            if g.publisher.is_none() {
                g.publisher = publisher.clone();
            }
            if g.description.is_none() {
                g.description = description.clone();
            }
            if enriched_before {
                if cover.is_some() {
                    g.cover_url = cover.clone();
                }
                if hero.is_some() {
                    g.hero_url = hero.clone();
                }
            }
        }
    }
    enrich_with_gamesdb(&mut enriched).await;
    let mut username = cached.account;
    if username.as_deref() == Some("GOG User") || username.is_none() {
        if let Ok(profile) = get_user_profile(&tokens.access_token).await {
            if !profile.username.is_empty() && profile.username != "GOG User" {
                username = Some(profile.username);
            }
        }
    }

    // Cache to disk
    let _ = save_cached_library(&app, username.as_deref(), Some(&tokens.user_id), &enriched);
    super::accounts::set_saved_account_game_count(
        &super::paths::gog_config_dir(&app),
        &tokens.user_id,
        enriched.len(),
    );

    Ok(enriched)
}

/// Bump when `GogGameDetails` gains a field.
const DETAILS_SCHEMA: u32 = 2;
/// Store text changes rarely; an answer older than a week is refreshed behind
/// the page instead of being waited for.
const DETAILS_TTL_SECS: u64 = 7 * 24 * 3600;

fn details_cache_path(app: &AppHandle, game_id: &str) -> std::path::PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("gog")
        .join("details")
        .join(format!("{}.json", crate::lookup_cache::file_key(game_id)))
}

/// The store answer needs some content before it is worth keeping: a failed
/// gog.com visit still builds an empty struct, and storing that would pin "no
/// description" on the page for a week.
fn details_have_content(details: &GogGameDetails) -> bool {
    !details.title.trim().is_empty()
        || details.description.is_some()
        || details.developer.is_some()
        || details.publisher.is_some()
        || details.cover_url.is_some()
        || details.hero_url.is_some()
        || !details.screenshots.is_empty()
        || details.requirements.is_some()
}

/// GOG details, disk first.
///
/// Every open of a GOG page used to hit `api.gog.com` and `gamesdb.gog.com`
/// again, and the requirements call made it a second time. The stored answer is
/// returned at once; an aged one is fetched again behind the page.
async fn game_details(app: &AppHandle, game_id: &str) -> Result<GogGameDetails, String> {
    let cache = details_cache_path(app, game_id);
    if let Some((cached, fetched_at)) =
        crate::lookup_cache::read::<GogGameDetails>(&cache, DETAILS_SCHEMA)
    {
        if !crate::lookup_cache::fresh(fetched_at, DETAILS_TTL_SECS) {
            let refresh = app.clone();
            let refresh_id = game_id.to_string();
            tauri::async_runtime::spawn(async move {
                if let Ok(details) = fetch_game_details(&refresh_id).await {
                    if details_have_content(&details) {
                        let path = details_cache_path(&refresh, &refresh_id);
                        crate::lookup_cache::write(&path, DETAILS_SCHEMA, &details);
                    }
                }
            });
        }
        return Ok(cached);
    }
    let details = fetch_game_details(game_id).await.map_err(cmd_error)?;
    if details_have_content(&details) {
        crate::lookup_cache::write(&cache, DETAILS_SCHEMA, &details);
    }
    Ok(details)
}

/// Retrieves detailed game metadata (official description, 2560px background, developers, and screenshots) on demand.
#[command]
pub async fn gog_get_game_details(
    app: AppHandle,
    game_id: String,
) -> Result<GogGameDetails, String> {
    game_details(&app, game_id.trim_start_matches("gog::")).await
}

/// Save folder a GOG title writes to, resolved from the cached catalog title
/// and install path. Backups otherwise have no title for the detector and fail
/// with "no save folder" even though the game has one.
pub fn save_path_for_game(app: &AppHandle, app_name: &str) -> Option<String> {
    // Every other store resolves its own installed title; only a GOG row has
    // no Legendary record to read a title and install path from.
    if !app_name.starts_with("gog::") {
        return None;
    }
    // A path the player chose in Manage always wins over detection.
    if let Some(custom) = crate::legendary::commands::load_all_game_custom_configs()
        .get(app_name)
        .and_then(|config| config.custom_save_path.as_deref())
        .map(str::trim)
        .filter(|path| !path.is_empty())
    {
        return Some(custom.to_string());
    }
    let clean = app_name.strip_prefix("gog::").unwrap_or(app_name);
    let library = load_cached_library(app);
    let (title, install_path) = match library.games.iter().find(|g| g.game_id == clean) {
        Some(game) => (game.title.clone(), game.install_path.clone()),
        None => {
            let installed = load_installed_games(app);
            let info = installed.get(clean)?;
            (info.title.clone(), Some(info.install_path.clone()))
        }
    };
    crate::legendary::backup::detect_save_path(
        app_name,
        Some(&title),
        install_path.as_deref(),
    )
}

/// Save folder detected for one GOG title, for the Manage save-path row.
#[command]
pub fn gog_save_path(app: AppHandle, game_id: String) -> Option<String> {
    save_path_for_game(&app, &game_id)
}

/// Download and installed size of one GOG title, from the public build feed.
/// The install dialog paints it before the folder choice; a title without a
/// public Windows build answers `null` and the dialog keeps its dashes.
#[command]
pub async fn gog_install_size(
    game_id: String,
    language: Option<String>,
) -> Result<Option<GogInstallSize>, String> {
    let clean_id = game_id.trim_start_matches("gog::");
    fetch_install_size(clean_id, language.as_deref())
        .await
        .map_err(cmd_error)
}

/// Add-ons of one GOG game, with ownership, titles and build sizes.
#[command]
pub async fn gog_get_game_dlcs(
    app: AppHandle,
    game_id: String,
) -> Result<Vec<GogDlcInfo>, String> {
    let clean_id = game_id.trim_start_matches("gog::");
    let tokens = load_auth_tokens(&app);
    let language = load_installed_games(&app)
        .get(clean_id)
        .map(|info| info.language.clone())
        .filter(|value| !value.is_empty());
    fetch_gog_dlcs(
        tokens.as_ref().map(|t| t.access_token.as_str()),
        clean_id,
        language.as_deref(),
    )
    .await
    .map_err(cmd_error)
}

/// Read-only GOG cloud save summary for one game.
#[command]
pub async fn gog_cloud_saves(
    app: AppHandle,
    game_id: String,
) -> Result<super::cloud::GogCloudSaves, String> {
    let clean_id = game_id.trim_start_matches("gog::");
    let tokens = load_auth_tokens(&app).ok_or_else(|| cmd_error(GogError::NotAuthenticated))?;
    let install_path = load_installed_games(&app)
        .get(clean_id)
        .map(|info| info.install_path.clone());
    let Some(session) =
        super::cloud::open_session(&tokens.refresh_token, clean_id, install_path.as_deref())
            .await
            .map_err(cmd_error)?
    else {
        return Ok(super::cloud::GogCloudSaves::default());
    };
    Ok(session.summary())
}

/// Uploads one local save folder to GOG's cloud through gogdl's save-sync.
/// Galaxy owns the cloud copy; this is an explicit, confirmed write.
#[command]
pub async fn gog_cloud_upload(
    app: AppHandle,
    game_id: String,
    location: String,
) -> Result<(), String> {
    use std::process::Stdio;

    let clean_id = game_id.trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let tokens = load_auth_tokens(&app).ok_or_else(|| cmd_error(GogError::NotAuthenticated))?;
    let install_path = load_installed_games(&app)
        .get(&clean_id)
        .map(|info| info.install_path.clone());
    let Some(session) =
        super::cloud::open_session(&tokens.refresh_token, &clean_id, install_path.as_deref())
            .await
            .map_err(cmd_error)?
    else {
        return Err("@t:gog.cloudUnavailable".to_string());
    };
    let Some(target) = session.restore_target(&location) else {
        return Err("@t:backup.noSaveDir".to_string());
    };
    if !target.is_dir() || !crate::legendary::backup::tree_has_save_files(&target) {
        return Err("@t:backup.noSaveDir".to_string());
    }

    // Keep a local copy before replacing the cloud version.
    let backup_name = composite_id.clone();
    let target_text = target.to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        crate::legendary::backup::create_backup(&backup_name, Some(&target_text))
    })
    .await
    .map_err(|e| e.to_string())??;

    let bin = super::paths::ensure_binary(&app)
        .await
        .map_err(cmd_error)?;
    let runtime_auth = super::paths::runtime_auth_file(&app)?;
    let gogdl_config = super::paths::gogdl_config_root(&app);
    let mut cmd = tokio::process::Command::new(bin);
    cmd.arg("--auth-config-path")
        .arg(runtime_auth.path())
        .arg("save-sync")
        .arg(&target)
        .arg(&clean_id)
        .arg("--ts")
        .arg("0")
        .arg("--name")
        .arg(&location)
        .arg("--skip-download")
        .arg("--force-upload")
        .arg("--os")
        .arg("windows")
        .env("GOGDL_CONFIG_PATH", &gogdl_config)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.as_std_mut().process_group(0);
    }

    let output = tokio::time::timeout(Duration::from_secs(10 * 60), cmd.output())
        .await
        .map_err(|_| cmd_error(GogError::Timeout))?
        .map_err(|e| cmd_error(GogError::Io(e.to_string())))?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let tail: Vec<&str> = stderr.lines().rev().take(8).collect();
    let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
    Err(cmd_error(GogError::CommandFailed {
        exit: output.status.code().unwrap_or(-1),
        stderr_tail: tail,
    }))
}

/// Restores one GOG cloud save location, after snapshotting the local folder.
#[command]
pub async fn gog_cloud_restore(
    app: AppHandle,
    game_id: String,
    location: String,
) -> Result<super::cloud::GogCloudRestoreResult, String> {
    let clean_id = game_id.trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let tokens = load_auth_tokens(&app).ok_or_else(|| cmd_error(GogError::NotAuthenticated))?;
    let install_path = load_installed_games(&app)
        .get(&clean_id)
        .map(|info| info.install_path.clone());
    let Some(session) =
        super::cloud::open_session(&tokens.refresh_token, &clean_id, install_path.as_deref())
            .await
            .map_err(cmd_error)?
    else {
        return Err("@t:gog.cloudUnavailable".to_string());
    };
    let Some(target) = session.restore_target(&location) else {
        return Err("@t:backup.noSaveDir".to_string());
    };
    // A restore overwrites files, so keep the current saves as a local backup.
    if target.is_dir() && crate::legendary::backup::tree_has_save_files(&target) {
        let name = composite_id.clone();
        let target_text = target.to_string_lossy().to_string();
        tauri::async_runtime::spawn_blocking(move || {
            crate::legendary::backup::create_backup(&name, Some(&target_text))
        })
        .await
        .map_err(|e| e.to_string())??;
    }
    session
        .restore_location(&location, &target)
        .await
        .map_err(cmd_error)
}

/// Short-lived answer cache. The drawer and the running-session poll both ask
/// for the same game; without this, every open became a Gameplay API request.
static ACHIEVEMENTS_CACHE: Mutex<Option<HashMap<String, (Instant, GameAchievementsResponse)>>> =
    Mutex::new(None);
const ACHIEVEMENTS_TTL: Duration = Duration::from_secs(60);

fn clear_achievements_memory() {
    if let Ok(mut cache) = ACHIEVEMENTS_CACHE.lock() {
        *cache = None;
    }
}

fn cached_achievements(key: &str) -> Option<GameAchievementsResponse> {
    let cache = ACHIEVEMENTS_CACHE.lock().ok()?;
    let (at, data) = cache.as_ref()?.get(key)?;
    (at.elapsed() < ACHIEVEMENTS_TTL).then(|| data.clone())
}

fn store_cached_achievements(key: String, data: GameAchievementsResponse) {
    if let Ok(mut cache) = ACHIEVEMENTS_CACHE.lock() {
        let map = cache.get_or_insert_with(HashMap::new);
        map.retain(|_, (at, _)| at.elapsed() < ACHIEVEMENTS_TTL);
        map.insert(key, (Instant::now(), data));
    }
}

/// Retrieves user achievements for a GOG game from the official Gameplay API.
#[command]
pub async fn gog_get_achievements(
    app: AppHandle,
    game_id: String,
    force_refresh: Option<bool>,
) -> Result<GameAchievementsResponse, String> {
    let mut tokens = load_auth_tokens(&app).ok_or_else(|| cmd_error(GogError::NotAuthenticated))?;
    let clean_id = game_id.trim_start_matches("gog::");
    let cache_key = format!("{}:{clean_id}", tokens.user_id);

    if !force_refresh.unwrap_or(false) {
        if let Some(cached) = cached_achievements(&cache_key) {
            return Ok(cached);
        }
    }

    let res = fetch_gog_achievements(&tokens.access_token, &tokens.user_id, clean_id).await;
    let data = match res {
        Ok(ach) => ach,
        Err(GogError::NotAuthenticated) => {
            let refreshed = refresh_tokens(&tokens.refresh_token)
                .await
                .map_err(cmd_error)?;
            tokens = refreshed;
            let _ = save_auth_tokens(&app, &tokens);
            fetch_gog_achievements(&tokens.access_token, &tokens.user_id, clean_id)
                .await
                .map_err(cmd_error)?
        }
        Err(e) => return Err(cmd_error(e)),
    };
    store_cached_achievements(cache_key, data.clone());

    let summary = GameAchievementSummary {
        app_name: format!("gog::{clean_id}"),
        total_achievements: data.total_achievements,
        user_unlocked: data.user_unlocked,
        user_xp: data.user_xp,
        total_xp: data.total_xp,
        is_platinum: data.is_platinum,
        is_mythic: false,
        supported: data.supported.unwrap_or(data.total_achievements > 0),
        base_achievements: data.base_achievements,
        base_unlocked: data.base_unlocked,
        progress_known: true,
    };
    let mut cache = load_achievements_cache(&app);
    cache.insert(format!("gog::{clean_id}"), summary.clone());
    cache.insert(clean_id.to_string(), summary);
    let _ = save_achievements_cache(&app, &cache);

    Ok(data)
}

/// Returns all cached GOG achievement summaries from disk.
#[command]
pub async fn gog_get_achievements_summary(
    app: AppHandle,
) -> Result<std::collections::HashMap<String, GameAchievementSummary>, String> {
    Ok(load_achievements_cache(&app))
}

/// Background synchronization of GOG achievement summaries for user's owned games.
#[command]
pub async fn gog_sync_achievements(
    app: AppHandle,
) -> Result<std::collections::HashMap<String, GameAchievementSummary>, String> {
    let tokens = match load_auth_tokens(&app) {
        Some(t) => t,
        None => return Ok(std::collections::HashMap::new()),
    };
    let cached_lib = load_cached_library(&app);
    if cached_lib.games.is_empty() {
        return Ok(load_achievements_cache(&app));
    }

    let mut cache = load_achievements_cache(&app);
    // Refresh every cached row once a day: progress made in Galaxy or the
    // official client never reached an already-cached game otherwise. The same
    // pass retries rows an older build cached as "no achievements" after a
    // transient HTTP failure.
    let refresh_stale = std::fs::metadata(super::paths::achievements_cache_path(&app))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|age| age >= Duration::from_secs(24 * 60 * 60))
        .unwrap_or(true);
    let uncached: Vec<String> = cached_lib
        .games
        .iter()
        .map(|g| g.game_id.clone())
        .filter(|id| {
            let key = format!("gog::{id}");
            match cache.get(&key).or_else(|| cache.get(id.as_str())) {
                None => true,
                Some(_) => refresh_stale,
            }
        })
        .collect();

    if uncached.is_empty() {
        return Ok(cache);
    }

    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(4));
    let mut handles = Vec::new();

    for id in uncached {
        let sem = sem.clone();
        let access_token = tokens.access_token.clone();
        let user_id = tokens.user_id.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await;
            let res = fetch_gog_achievements(&access_token, &user_id, &id).await;
            (id, res)
        }));
    }

    let mut updated = false;
    for handle in handles {
        if let Ok((id, Ok(resp))) = handle.await {
            let summary = GameAchievementSummary {
                app_name: format!("gog::{id}"),
                total_achievements: resp.total_achievements,
                user_unlocked: resp.user_unlocked,
                user_xp: resp.user_xp,
                total_xp: resp.total_xp,
                is_platinum: resp.is_platinum,
                is_mythic: false,
                supported: resp.supported.unwrap_or(resp.total_achievements > 0),
                base_achievements: resp.base_achievements,
                base_unlocked: resp.base_unlocked,
                progress_known: true,
            };
            cache.insert(format!("gog::{id}"), summary.clone());
            cache.insert(id, summary);
            updated = true;
        }
    }

    if updated {
        let _ = save_achievements_cache(&app, &cache);
    }

    Ok(cache)
}

/// Retrieves hardware requirements for a GOG game.
#[command]
pub async fn gog_get_system_requirements(
    app: AppHandle,
    game_id: String,
) -> Result<GameRequirementsResponse, String> {
    let clean_id = game_id.trim_start_matches("gog::");
    let details = game_details(&app, clean_id).await?;
    details
        .requirements
        .ok_or_else(|| "No requirements defined for this game".to_string())
}

/// Returns all saved GOG accounts.
#[command]
pub async fn gog_get_saved_accounts(
    app: AppHandle,
) -> Result<Vec<super::accounts::SavedGogAccount>, String> {
    let gog_dir = super::paths::gog_config_dir(&app);
    let cached = load_cached_library(&app);
    let mut username = cached.account;
    if username.as_deref() == Some("GOG User") || username.is_none() {
        if let Some(tokens) = load_auth_tokens(&app) {
            if let Ok(profile) = get_user_profile(&tokens.access_token).await {
                if !profile.username.is_empty() && profile.username != "GOG User" {
                    username = Some(profile.username.clone());
                    let _ = save_cached_library(
                        &app,
                        Some(&profile.username),
                        Some(&tokens.user_id),
                        &cached.games,
                    );
                    super::accounts::set_saved_account_avatar(
                        &gog_dir,
                        &tokens.user_id,
                        profile.avatar_url.as_deref(),
                    );
                }
            }
        }
    }
    if !cached.games.is_empty() {
        if let Some(tokens) = load_auth_tokens(&app) {
            super::accounts::set_saved_account_game_count(
                &gog_dir,
                &tokens.user_id,
                cached.games.len(),
            );
        }
    }
    Ok(super::accounts::list_saved_gog_accounts(
        &gog_dir,
        username.as_deref(),
    ))
}

/// Switches the active GOG account.
#[command]
pub async fn gog_switch_account(
    app: AppHandle,
    user_id: String,
) -> Result<super::accounts::SavedGogAccount, String> {
    if super::transfers::transfer_active() {
        return Err("@t:gog.accountBusy".to_string());
    }
    let gog_dir = super::paths::gog_config_dir(&app);
    let cached = load_cached_library(&app);
    let username = cached.account.as_deref();
    // The old account must not stay online after its tokens are replaced.
    super::presence::go_offline(&app).await;
    let switched = super::accounts::switch_gog_account(&gog_dir, &user_id, username)?;
    clear_achievements_memory();
    let _ = super::presence::go_online(&app).await;
    Ok(switched)
}

/// Removes a saved GOG account.
#[command]
pub async fn gog_remove_saved_account(app: AppHandle, user_id: String) -> Result<(), String> {
    if super::transfers::transfer_active() {
        return Err("@t:gog.accountBusy".to_string());
    }
    let gog_dir = super::paths::gog_config_dir(&app);
    if load_auth_tokens(&app).is_some_and(|tokens| tokens.user_id == user_id) {
        super::presence::go_offline(&app).await;
    }
    let removed = super::accounts::remove_saved_gog_account(&gog_dir, &user_id);
    clear_achievements_memory();
    removed
}

/// Lists games installed by the official GOG Galaxy client (registry scan).
#[command]
pub async fn gog_detect_galaxy_games() -> Result<Vec<super::galaxy::GalaxyDetectedGame>, String> {
    tauri::async_runtime::spawn_blocking(super::galaxy::detect_galaxy_games)
        .await
        .map_err(|e| e.to_string())
}

/// Registers detected Galaxy installs in this launcher's GOG installed map.
/// Returns how many games were added.
#[command]
pub async fn gog_sync_galaxy_installed(app: AppHandle) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || super::galaxy::sync_galaxy_installed(&app))
        .await
        .map_err(|e| e.to_string())?
}

/// Compares installed GOG build ids with the newest public builds.
/// Returns one entry per game that has an update; results are disk-cached.
#[command]
pub async fn gog_check_updates(
    app: AppHandle,
    force: Option<bool>,
) -> Result<Vec<super::models::GogUpdateInfo>, String> {
    super::updates::check_updates(&app, force.unwrap_or(false)).await
}

/// Reads hours played in the official GOG Galaxy client (local database,
/// read-only). `user_id` is the signed-in GOG user id.
#[command]
pub async fn gog_sync_playtime(
    user_id: Option<String>,
) -> Result<Vec<super::galaxy_playtime::GalaxyPlaytimeEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        super::galaxy_playtime::read_galaxy_playtime(user_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())
}

/// Default GOG install folder from Settings → Downloads (empty = default).
#[command]
pub fn gog_get_install_dir(app: AppHandle) -> Option<String> {
    crate::load_settings(&app).gog_install_dir
}

#[command]
pub fn gog_set_install_dir(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let mut s = crate::load_settings(&app);
    s.gog_install_dir = path.and_then(|p| {
        let trimmed = p.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    crate::save_settings(&app, &s);
    Ok(())
}

/// Fallback GOG install folder: `<home>/Games/GOG`.
#[command]
pub fn gog_default_install_dir() -> String {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    home.join("Games")
        .join("GOG")
        .to_string_lossy()
        .to_string()
}

/// Imports the user's GOG Galaxy tags as collections (read-only) and returns
/// the merged collection list plus the games Galaxy had hidden.
#[command]
pub async fn gog_import_galaxy_tags() -> Result<crate::legendary::collections::CollectionImport, String> {
    tauri::async_runtime::spawn_blocking(super::galaxy_tags::import_galaxy_tags)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::{cached_achievements, store_cached_achievements};
    use crate::legendary::models::GameAchievementsResponse;

    #[test]
    fn a_cached_answer_is_served_to_the_next_open() {
        let key = format!("gog-cache-test-{}", std::process::id());
        let data = GameAchievementsResponse {
            total_achievements: 7,
            user_unlocked: 3,
            ..Default::default()
        };
        store_cached_achievements(key.clone(), data);
        let cached = cached_achievements(&key).expect("cached answer");
        assert_eq!(cached.total_achievements, 7);
        assert_eq!(cached.user_unlocked, 3);
    }
}
