//! Steam direct downloads, updates, verification and uninstall.
//!
//! Experimental while the Steam protocol path matures. An untouched setting is
//! on when Steam is installed and the shared Accounts session is signed in;
//! an explicit toggle in Settings always wins. The Steam client stays the
//! launcher for DRM, overlay, achievements and cloud saves; this module owns
//! the file lifecycle and writes a standard appmanifest ACF so the client
//! recognizes the install. Direct mutations require the Steam client to be
//! closed and fall back to the existing `steam://` hand-off when the setting
//! is off.

mod auth;
mod content;
mod library;
mod manage;
mod move_game;
mod plan;
mod transfer;
mod verify;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;

use super::runtime::{steam_client_running, steam_install_path};

#[allow(unused_imports)]
pub use auth::*;
pub use library::SteamDirectLibrary;
pub use move_game::SteamDirectMove;
#[allow(unused_imports)]
pub use plan::{SteamDirectPlan, SteamDirectPlanDepot, SteamDirectSharedDepot};
pub use transfer::SteamDirectUpdate;
pub use verify::SteamDirectVerifyReport;

pub(crate) use library::data_dir;

/// Errors from steamroom carry raw text after the key separator; the UI turns
/// that into a readable line with `localizeMessage`.
pub(crate) fn steam_error<E: std::fmt::Display>(error: E) -> String {
    format!("@t:steamDirect.failed\u{1f}{error}")
}

/// Both ring and aws-lc-rs are compiled into this binary by other crates, so
/// rustls cannot pick a process default on its own. Steamroom documents that
/// the selected feature installs one before a connection; install the ring
/// provider (already used by the launcher) once before any Steam TLS client.
pub(crate) fn ensure_crypto_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Per-app progress tick, mirroring the Ubisoft/EA progress shapes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectProgress {
    pub app_id: String,
    pub name: String,
    /// `downloading` | `finalizing` | `repair`
    pub phase: String,
    pub done_bytes: u64,
    pub total_bytes: u64,
    pub bytes_per_sec: u64,
    pub files_done: u64,
    pub total_files: u64,
    pub file: String,
}

pub(crate) fn emit_progress(
    app: Option<&AppHandle>,
    app_id: &str,
    name: &str,
    phase: &str,
    done_bytes: u64,
    total_bytes: u64,
    bytes_per_sec: u64,
    files_done: u64,
    total_files: u64,
    file: &str,
) {
    use tauri::Emitter;
    let Some(app) = app else {
        return;
    };
    let _ = app.emit(
        "steam-direct-progress",
        SteamDirectProgress {
            app_id: app_id.to_string(),
            name: name.to_string(),
            phase: phase.to_string(),
            done_bytes,
            total_bytes,
            bytes_per_sec,
            files_done,
            total_files,
            file: file.to_string(),
        },
    );
}

/// Cancellation for one running direct job. `DepotJob::download` is dropped by
/// the `select!`, and completed files stay on disk for the next resume.
#[derive(Default)]
pub(crate) struct CancelToken {
    flag: AtomicBool,
    notify: tokio::sync::Notify,
}

impl CancelToken {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        // A download has one waiter per in-flight chunk fetch; all of them
        // must wake, not just the first.
        self.notify.notify_waiters();
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }

    pub(crate) async fn wait(&self) {
        // Register before checking the flag so a cancel between the check and
        // the await cannot be lost.
        let notified = self.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

static JOBS: OnceLock<Mutex<HashMap<u32, Arc<CancelToken>>>> = OnceLock::new();
static LAST_ERROR: Mutex<String> = Mutex::new(String::new());
/// Serializes the short CM sessions used by plan/update-check/verify. Two
/// simultaneous client logons for the same account can close each other, so
/// read-only commands must not overlap either.
static READ_CM_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Serializes `libraryfolders.vdf` read-modify-write updates.
static LIBRARY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// The detached manifest probe for the newest plan request. A newer plan, an
/// update check or a mutation cancels it so the read lock is released at once.
static PLAN_PROBE: Mutex<Option<Arc<CancelToken>>> = Mutex::new(None);
static PLAN_EPOCH: AtomicU64 = AtomicU64::new(0);
/// The detached manifest probe compares the new and installed manifests (two
/// CDN fetches per changed depot) on a possibly slow connection; a short limit
/// left update dialogs showing the full depot size instead of the delta.
const PLAN_PROBE_TIMEOUT: Duration = Duration::from_secs(30);

fn cancel_plan_probe() {
    if let Ok(mut slot) = PLAN_PROBE.lock() {
        if let Some(token) = slot.take() {
            token.cancel();
        }
    }
}

fn jobs() -> &'static Mutex<HashMap<u32, Arc<CancelToken>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// True while a direct install, update or repair is active, read by the close
/// guard in `main.rs`.
pub(crate) fn is_downloading() -> bool {
    jobs().lock().map(|map| !map.is_empty()).unwrap_or(false)
}

/// Re-exported through `steam` for the window close guard.
pub fn direct_downloading() -> bool {
    is_downloading()
}

struct ActiveJobGuard {
    app_id: u32,
}

impl Drop for ActiveJobGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = jobs().lock() {
            map.remove(&self.app_id);
        }
    }
}

fn register_job(app_id: u32) -> Result<(ActiveJobGuard, Arc<CancelToken>), String> {
    let cancel = Arc::new(CancelToken::new());
    let mut map = jobs()
        .lock()
        .map_err(|_| "@t:steamDirect.failed\u{1f}job lock".to_string())?;
    // One CM job at a time: a second logon for the same account can close the
    // first session, which would interrupt its manifest fetches.
    if !map.is_empty() {
        return Err("@t:steamDirect.busy".to_string());
    }
    map.insert(app_id, cancel.clone());
    drop(map);
    // A detached plan probe holds the shared CM read lock; let it go so the
    // job can open its own session on the same account without waiting.
    cancel_plan_probe();
    Ok((ActiveJobGuard { app_id }, cancel))
}

/// Read-only commands that open a CM connection must not run beside an active
/// transfer: a second logon can close the transfer's session. Cached/offline
/// work remains available where it does not need a client.
fn ensure_idle() -> Result<(), String> {
    if is_downloading() {
        Err("@t:steamDirect.busy".to_string())
    } else {
        Ok(())
    }
}

pub(crate) fn cancel_all_jobs() {
    if let Ok(map) = jobs().lock() {
        for cancel in map.values() {
            cancel.cancel();
        }
    }
}

fn job_running(app_id: u32) -> bool {
    jobs()
        .lock()
        .map(|map| map.contains_key(&app_id))
        .unwrap_or(false)
}

fn set_last_error(error: &str) {
    if let Ok(mut slot) = LAST_ERROR.lock() {
        *slot = error.to_string();
    }
}

fn clear_last_error() {
    if let Ok(mut slot) = LAST_ERROR.lock() {
        slot.clear();
    }
}

fn last_error() -> String {
    LAST_ERROR
        .lock()
        .map(|slot| slot.clone())
        .unwrap_or_default()
}

/// Effective direct-download switch. An explicit user choice wins; an untouched
/// setting (`None`) follows readiness: Windows, a Steam install and a signed-in
/// Accounts session that carries a SteamClient token.
fn effective_enabled(
    setting: Option<bool>,
    supported: bool,
    installed: bool,
    signed_in: bool,
) -> bool {
    supported && setting.unwrap_or(installed && signed_in)
}

fn enabled(app: &AppHandle) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let setting = crate::load_settings(app).steam_direct_enabled;
    if let Some(value) = setting {
        return value;
    }
    super::runtime::steam_install_path().is_some() && auth::auth_status(app).state == "signed_in"
}

fn require_supported() -> Result<(), String> {
    if cfg!(windows) {
        Ok(())
    } else {
        Err("@t:steamDirect.windowsOnly".to_string())
    }
}

fn require_enabled(app: &AppHandle) -> Result<(), String> {
    require_supported()?;
    if enabled(app) {
        Ok(())
    } else {
        Err("@t:steamDirect.disabled".to_string())
    }
}

/// Runs the blocking Steam install/process probe off the async runtime worker.
async fn ensure_closed_blocking() -> Result<std::path::PathBuf, String> {
    tokio::task::spawn_blocking(transfer::ensure_closed)
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?
}

/// Guards commands that need a connected account token with CM audience.
fn require_signed_in(app: &AppHandle) -> Result<(), String> {
    let status = auth::auth_status(app);
    if status.state == "signed_in" {
        Ok(())
    } else if status.state == "reauth" {
        Err("@t:steamDirect.reauthNotice".to_string())
    } else {
        Err("@t:steam.err.notSignedIn".to_string())
    }
}

fn valid_app_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 10 && value.chars().all(|c| c.is_ascii_digit())
}

fn parse_app_id(value: &str) -> Result<u32, String> {
    if !valid_app_id(value) {
        return Err("@t:steamDirect.badAppId".to_string());
    }
    value
        .parse::<u32>()
        .map_err(|_| "@t:steamDirect.badAppId".to_string())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamDirectStatus {
    pub enabled: bool,
    pub installed: bool,
    pub client_running: bool,
    pub auth: SteamDirectAuthStatus,
    pub active: Vec<String>,
    pub last_error: String,
}

#[tauri::command]
pub async fn steam_direct_status(app: AppHandle) -> SteamDirectStatus {
    let last_error_now = last_error();
    let app_for_task = app.clone();
    match tokio::task::spawn_blocking(move || {
        let steam = steam_install_path();
        let installed = steam.is_some();
        let client_running = steam.as_deref().map(steam_client_running).unwrap_or(false);
        let auth = auth::auth_status(&app_for_task);
        let enabled_now = effective_enabled(
            crate::load_settings(&app_for_task).steam_direct_enabled,
            cfg!(windows),
            installed,
            auth.state == "signed_in",
        );
        let active = jobs()
            .lock()
            .map(|map| {
                let mut ids: Vec<String> = map.keys().map(|id| id.to_string()).collect();
                ids.sort();
                ids
            })
            .unwrap_or_default();
        SteamDirectStatus {
            enabled: enabled_now,
            installed,
            client_running,
            auth,
            active,
            last_error: last_error_now,
        }
    })
    .await
    {
        Ok(status) => status,
        Err(_) => SteamDirectStatus {
            enabled: effective_enabled(
                crate::load_settings(&app).steam_direct_enabled,
                cfg!(windows),
                steam_install_path().is_some(),
                false,
            ),
            installed: false,
            client_running: false,
            auth: SteamDirectAuthStatus {
                state: "idle".into(),
                account_name: String::new(),
                steam_id: String::new(),
            },
            active: Vec::new(),
            last_error: String::new(),
        },
    }
}

#[tauri::command]
pub fn steam_direct_set_enabled(app: AppHandle, enabled: bool) {
    let enabled = enabled && cfg!(windows);
    let mut settings = crate::load_settings(&app);
    settings.steam_direct_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
    if !enabled {
        clear_last_error();
        cancel_all_jobs();
    }
}

#[tauri::command]
pub async fn steam_direct_libraries() -> Result<Vec<SteamDirectLibrary>, String> {
    require_supported()?;
    let steam = tokio::task::spawn_blocking(|| steam_install_path())
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?
        .ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    tokio::task::spawn_blocking(move || library::list_libraries(&steam))
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))
}

/// Adds a folder to Steam's library list (Steam must be closed). Returns the
/// refreshed list of registered libraries.
#[tauri::command]
pub async fn steam_direct_register_library(
    app: AppHandle,
    path: String,
) -> Result<Vec<SteamDirectLibrary>, String> {
    require_enabled(&app)?;
    let _library = LIBRARY_LOCK.lock().await;
    ensure_idle()?;
    let steam = ensure_closed_blocking().await?;
    let steam_for_task = steam.clone();
    let path_for_task = path.clone();
    tokio::task::spawn_blocking(move || library::register_library(&steam_for_task, &path_for_task))
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))??;
    tokio::task::spawn_blocking(move || library::list_libraries(&steam))
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))
}

/// Moves one installed app to another registered Steam library.
#[tauri::command]
pub async fn steam_direct_move(
    app: AppHandle,
    app_id: String,
    destination: String,
) -> Result<SteamDirectMove, String> {
    require_enabled(&app)?;
    let id = parse_app_id(&app_id)?;
    if job_running(id) {
        return Err("@t:dl.alreadyQueued".to_string());
    }
    let _library = LIBRARY_LOCK.lock().await;
    let (guard, cancel) = register_job(id)?;
    let app_id_owned = app_id.clone();
    let app_for_task = app.clone();
    let cancel_for_task = cancel.clone();
    let result = tokio::task::spawn_blocking(move || {
        move_game::move_game(
            Some(&app_for_task),
            &app_id_owned,
            &destination,
            Some(&cancel_for_task),
        )
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?;
    drop(guard);
    match &result {
        Ok(_) => clear_last_error(),
        Err(error) => set_last_error(error),
    }
    result
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanWarningsEvent {
    app_id: String,
    warnings: Vec<String>,
    /// Delta download estimate for an installed update, when the probe could
    /// compare every selected depot with its ACF manifest.
    #[serde(skip_serializing_if = "Option::is_none")]
    download_bytes: Option<u64>,
}

#[tauri::command]
pub async fn steam_direct_plan(
    app: AppHandle,
    app_id: String,
    library_path: Option<String>,
    language: Option<String>,
) -> Result<SteamDirectPlan, String> {
    // A new plan supersedes any detached manifest probe from an earlier one.
    let plan_epoch = PLAN_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
    cancel_plan_probe();
    require_enabled(&app)?;
    ensure_idle()?;
    let _read = READ_CM_LOCK.lock().await;
    ensure_idle()?;
    let id = parse_app_id(&app_id)?;
    let steam = tokio::task::spawn_blocking(steam_install_path)
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?
        .ok_or_else(|| "@t:steam.notInstalled".to_string())?;
    let client = auth::connect(&app).await.map_err(|error| {
        set_last_error(&error);
        error
    })?;
    let (plan, existing, _, _) = transfer::plan_for(
        &client,
        &steam,
        id,
        library_path.as_deref(),
        language.as_deref(),
    )
    .await
    .map_err(|error| {
        set_last_error(&error);
        error
    })?;
    // Manifest lookups only feed the install-script warning. Run them off the
    // dialog's critical path on the same CM session, keeping the read lock so
    // no second logon closes it; a newer plan or a job preempts the probe.
    let probe_cancel = Arc::new(CancelToken::new());
    if let Ok(mut slot) = PLAN_PROBE.lock() {
        *slot = Some(probe_cancel.clone());
    }
    let inspected_plan = plan.clone();
    let app_for_task = app.clone();
    let app_id_for_task = app_id.clone();
    let client_for_task = client;
    let existing_for_task = existing;
    let steam_for_task = steam;
    let read_guard = _read;
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        let mut inspected = inspected_plan;
        let known_warnings = inspected.warnings.clone();
        let (finished, download_bytes) =
            if PLAN_EPOCH.load(Ordering::SeqCst) == plan_epoch && !is_downloading() {
                tokio::select! {
                    bytes = transfer::inspect_plan_content(
                        &client_for_task,
                        &steam_for_task,
                        existing_for_task.as_ref(),
                        &mut inspected,
                    ) => (PLAN_EPOCH.load(Ordering::SeqCst) == plan_epoch, bytes),
                    _ = probe_cancel.wait() => (false, None),
                    _ = tokio::time::sleep(PLAN_PROBE_TIMEOUT) => (false, None),
                }
            } else {
                (false, None)
            };
        if let Ok(mut slot) = PLAN_PROBE.lock() {
            if slot
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &probe_cancel))
            {
                *slot = None;
            }
        }
        drop(read_guard);
        if !finished {
            return;
        }
        let added: Vec<String> = inspected
            .warnings
            .into_iter()
            .filter(|warning| !known_warnings.contains(warning))
            .collect();
        if added.is_empty() && download_bytes.is_none() {
            return;
        }
        let _ = app_for_task.emit(
            "steam-direct-plan-warnings",
            PlanWarningsEvent {
                app_id: app_id_for_task,
                warnings: added,
                download_bytes,
            },
        );
    });
    Ok(plan)
}

#[tauri::command]
pub async fn steam_direct_check_update(
    app: AppHandle,
    app_id: String,
) -> Result<SteamDirectUpdate, String> {
    require_enabled(&app)?;
    ensure_idle()?;
    PLAN_EPOCH.fetch_add(1, Ordering::SeqCst);
    cancel_plan_probe();
    let _read = READ_CM_LOCK.lock().await;
    ensure_idle()?;
    parse_app_id(&app_id)?;
    let app_id_for_lookup = app_id.clone();
    let (steam, acf) = tokio::task::spawn_blocking(move || -> Result<_, String> {
        let steam = steam_install_path().ok_or_else(|| "@t:steam.notInstalled".to_string())?;
        let acf = library::find_installed(&steam, &app_id_for_lookup)
            .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
        Ok((steam, acf))
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))??;
    let client = auth::connect(&app).await?;
    transfer::check_update_with(&client, &steam, &acf).await
}

#[tauri::command]
pub async fn steam_direct_check_updates(app: AppHandle) -> Result<Vec<SteamDirectUpdate>, String> {
    if !enabled(&app) {
        return Ok(Vec::new());
    }
    require_supported()?;
    let (steam, records) = tokio::task::spawn_blocking(|| -> Result<_, String> {
        let steam = steam_install_path().ok_or_else(|| "@t:steam.notInstalled".to_string())?;
        let records = library::load_records();
        Ok((steam, records))
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))??;
    if records.is_empty() {
        return Ok(Vec::new());
    }
    ensure_idle()?;
    PLAN_EPOCH.fetch_add(1, Ordering::SeqCst);
    cancel_plan_probe();
    let _read = READ_CM_LOCK.lock().await;
    ensure_idle()?;
    let client = auth::connect(&app).await?;
    let mut updates = Vec::new();
    for record in records {
        if job_running(record.app_id.parse::<u32>().unwrap_or(0)) {
            continue;
        }
        let steam_for_lookup = steam.clone();
        let record_id = record.app_id.clone();
        let acf = tokio::task::spawn_blocking(move || {
            library::find_installed(&steam_for_lookup, &record_id)
        })
        .await
        .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?;
        let Some(acf) = acf else {
            continue;
        };
        if let Ok(update) = transfer::check_update_with(&client, &steam, &acf).await {
            if update.update_available {
                updates.push(update);
            }
        }
    }
    Ok(updates)
}

#[tauri::command]
pub async fn steam_direct_install(
    app: AppHandle,
    app_id: String,
    library_path: Option<String>,
    language: Option<String>,
) -> Result<(), String> {
    require_enabled(&app)?;
    let id = parse_app_id(&app_id)?;
    ensure_closed_blocking().await?;
    require_signed_in(&app)?;
    let (guard, cancel) = register_job(id)?;
    clear_last_error();
    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        let result = {
            let _library = LIBRARY_LOCK.lock().await;
            let _guard = guard;
            transfer::install_app(Some(&app_for_task), id, library_path, language, cancel).await
        };
        match result {
            Ok(summary) => {
                clear_last_error();
                let _ = app_for_task.emit("steam-direct-done", summary);
            }
            Err(error) => {
                let cancelled = error == "@t:dl.cancelled";
                if !cancelled {
                    set_last_error(&error);
                }
                let _ = app_for_task.emit(
                    "steam-direct-failed",
                    serde_json::json!({ "appId": id.to_string(), "error": error }),
                );
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn steam_direct_cancel(app_id: String) {
    let Ok(id) = app_id.parse::<u32>() else {
        return;
    };
    if let Ok(map) = jobs().lock() {
        if let Some(cancel) = map.get(&id) {
            cancel.cancel();
        }
    }
}

#[tauri::command]
pub async fn steam_direct_verify(
    app: AppHandle,
    app_id: String,
    repair: Option<bool>,
) -> Result<SteamDirectVerifyReport, String> {
    require_enabled(&app)?;
    let id = parse_app_id(&app_id)?;
    let repair = repair.unwrap_or(false);
    if repair {
        ensure_closed_blocking().await?;
        require_signed_in(&app)?;
    }
    ensure_idle()?;
    let (guard, cancel) = register_job(id)?;
    let result = verify::verify_app(Some(&app), id, repair, Some(cancel)).await;
    drop(guard);
    match &result {
        Ok(_) => clear_last_error(),
        Err(error) => set_last_error(error),
    }
    result
}

#[tauri::command]
pub async fn steam_direct_uninstall(
    app: AppHandle,
    app_id: String,
    delete_files: Option<bool>,
) -> Result<(), String> {
    require_enabled(&app)?;
    let id = parse_app_id(&app_id)?;
    if job_running(id) {
        return Err("@t:dl.alreadyQueued".to_string());
    }
    let _library = LIBRARY_LOCK.lock().await;
    let (guard, cancel) = register_job(id)?;
    let delete_files = delete_files.unwrap_or(true);
    let id_text = app_id.clone();
    let cancel_for_task = cancel.clone();
    let result = tokio::task::spawn_blocking(move || {
        manage::uninstall_with_cancel(&id_text, delete_files, Some(&cancel_for_task))
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?;
    drop(guard);
    match &result {
        Ok(()) => clear_last_error(),
        Err(error) => set_last_error(error),
    }
    result
}

/// Removes staging data for a cancelled or discarded paused install. For an
/// installed app only `.DepotDownloader` is removed; a fresh partial install
/// without an ACF is removed only when its folder is safe and not shared.
#[tauri::command]
pub async fn steam_direct_cleanup_partial(
    app: AppHandle,
    app_id: String,
    library_path: Option<String>,
    install_dir: Option<String>,
) -> Result<(), String> {
    require_enabled(&app)?;
    let id = parse_app_id(&app_id)?;
    let _library = LIBRARY_LOCK.lock().await;
    ensure_idle()?;
    let id_text = id.to_string();
    tokio::task::spawn_blocking(move || {
        manage::cleanup_partial(&id_text, library_path.as_deref(), install_dir.as_deref())
    })
    .await
    .map_err(|error| format!("@t:steamDirect.failed\u{1f}{error}"))?
}

/// Test-only serialization for tests that touch env overrides.
#[cfg(test)]
pub(crate) fn test_lock() -> &'static Mutex<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    &LOCK
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_ids_reject_paths_and_letters() {
        assert!(valid_app_id("480"));
        assert!(!valid_app_id(""));
        assert!(!valid_app_id("../480"));
        assert!(!valid_app_id("480a"));
        assert!(parse_app_id("480").is_ok());
    }

    #[test]
    fn untouched_setting_follows_account_readiness_and_explicit_choice_wins() {
        // Untouched: on only on a supported platform with Steam installed and a
        // signed-in account.
        assert!(effective_enabled(None, true, true, true));
        assert!(!effective_enabled(None, true, true, false));
        assert!(!effective_enabled(None, true, false, true));
        assert!(!effective_enabled(None, false, true, true));
        // Explicit off stays off even when everything is ready.
        assert!(!effective_enabled(Some(false), true, true, true));
        // Explicit on is kept even before readiness (matches the stored toggle).
        assert!(effective_enabled(Some(true), true, false, false));
        assert!(!effective_enabled(Some(true), false, true, true));
    }

    #[test]
    fn cancel_token_wakes_a_waiter() {
        let cancel = Arc::new(CancelToken::new());
        assert!(!cancel.is_cancelled());
        cancel.cancel();
        assert!(cancel.is_cancelled());
    }

    #[tokio::test]
    async fn cancel_token_wakes_every_chunk_waiter() {
        let cancel = Arc::new(CancelToken::new());
        let barrier = Arc::new(tokio::sync::Barrier::new(9));
        let mut waiters = Vec::new();
        for _ in 0..8 {
            let cancel = cancel.clone();
            let barrier = barrier.clone();
            waiters.push(tokio::spawn(async move {
                barrier.wait().await;
                cancel.wait().await;
            }));
        }
        barrier.wait().await;
        tokio::task::yield_now().await;
        cancel.cancel();
        for waiter in waiters {
            tokio::time::timeout(std::time::Duration::from_millis(500), waiter)
                .await
                .expect("waiter woken after cancel")
                .unwrap();
        }
    }

    #[test]
    fn a_running_job_blocks_second_work() {
        let (guard, cancel) = register_job(480).unwrap();
        assert!(ensure_idle().is_err());
        assert!(matches!(
            register_job(481),
            Err(message) if message == "@t:steamDirect.busy"
        ));
        cancel.cancel();
        drop(guard);
        assert!(ensure_idle().is_ok());
    }

    /// Live Spacewar (480/481) smoke test. Run with Steam closed:
    /// `cargo test --manifest-path src-tauri/Cargo.toml live_spacewar_install -- --ignored --nocapture --test-threads=1`
    #[tokio::test]
    #[ignore = "live Steam CDN + local Steam library (Spacewar 480); Steam must be closed"]
    async fn live_spacewar_install() {
        let steam = transfer::ensure_closed().expect("close the Steam client first");
        let data = std::env::temp_dir().join("efxlve-steam-direct-live-data");
        let _ = std::fs::remove_dir_all(&data);
        std::env::set_var("EFXLVE_STEAM_DIRECT_DATA_DIR", &data);
        if library::find_installed(&steam, "480").is_some() {
            manage::uninstall("480", true).expect("clean previous Spacewar test install");
        }
        let client = auth::connect_any(None).await.expect("local Steam token");
        let (plan, _, root, game_dir) =
            transfer::plan_for(&client, &steam, 480, None, Some("english"))
                .await
                .expect("plan Spacewar");
        assert_eq!(plan.name, "Spacewar");
        assert!(plan.depots.iter().any(|depot| depot.depot_id == "481"));
        assert_eq!(plan.build_id, "3538192");
        assert!(root.join("steamapps").is_dir());
        assert!(!game_dir.exists());
        println!("plan: {:?}", plan);

        let summary = transfer::install_app(
            None,
            480,
            None,
            Some("english".into()),
            Arc::new(CancelToken::new()),
        )
        .await
        .expect("install Spacewar from CDN");
        assert_eq!(summary.mode, "install");
        assert!(game_dir.join("SteamworksExample.exe").is_file());
        assert!(!game_dir.join(".DepotDownloader").exists());
        let acf = library::find_installed(&steam, "480").expect("Spacewar ACF");
        assert_eq!(acf.build_id, "3538192");
        assert_eq!(
            acf.depots
                .iter()
                .find(|depot| depot.depot_id == "481")
                .map(|depot| depot.manifest_id.as_str()),
            Some("3183503801510301321")
        );
        println!("installed ACF: {}", acf.path.display());

        let report = verify::verify_app(None, 480, false, None)
            .await
            .expect("clean verify");
        assert_eq!(report.missing, 0);
        assert_eq!(report.corrupt, 0);
        assert!(report.checked >= 7);
        println!("verify clean: {:?}", report);

        let client = auth::connect_any(None)
            .await
            .expect("client for update check");
        let update = transfer::check_update_with(&client, &steam, &acf)
            .await
            .expect("update check");
        assert!(!update.update_available);
        assert_eq!(update.latest_build_id, "3538192");

        // Corrupt one file and let repair fetch only the bad content.
        std::fs::write(game_dir.join("DejaVuSans.txt"), b"corrupted by live test").unwrap();
        let broken = verify::verify_app(None, 480, false, None)
            .await
            .expect("verify corrupt");
        assert_eq!(broken.corrupt, 1);
        let repaired = verify::verify_app(None, 480, true, Some(Arc::new(CancelToken::new())))
            .await
            .expect("repair corrupt file");
        assert_eq!(repaired.repaired, 1);
        assert!(!game_dir.join(".DepotDownloader").exists());
        let clean = verify::verify_app(None, 480, false, None)
            .await
            .expect("verify after repair");
        assert_eq!(clean.corrupt, 0);
        assert_eq!(clean.missing, 0);
        println!("repair clean: {:?}", clean);

        // Resuming a paused job re-runs install_app over the existing tree;
        // verified files stay and only the damaged one is rewritten.
        std::fs::write(game_dir.join("DejaVuSans.txt"), b"partial resume").unwrap();
        let resumed = transfer::install_app(
            None,
            480,
            None,
            Some("english".into()),
            Arc::new(CancelToken::new()),
        )
        .await
        .expect("resume install over existing files");
        assert_eq!(resumed.mode, "repair");
        assert!(!game_dir.join(".DepotDownloader").exists());
        let after_resume = verify::verify_app(None, 480, false, None)
            .await
            .expect("verify after resume");
        assert_eq!(after_resume.corrupt, 0);
        assert_eq!(after_resume.missing, 0);
        println!("resume clean: {:?}", after_resume);
    }

    /// Removes the Spacewar test install; run after checking Steam recognizes it.
    #[tokio::test]
    #[ignore = "live Steam library cleanup for Spacewar 480; Steam must be closed"]
    async fn live_spacewar_uninstall() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let steam = transfer::ensure_closed().expect("close the Steam client first");
        let data = std::env::temp_dir().join("efxlve-steam-direct-live-data");
        std::env::set_var("EFXLVE_STEAM_DIRECT_DATA_DIR", &data);
        let Some(acf) = library::find_installed(&steam, "480") else {
            println!("no Spacewar install to remove");
            return;
        };
        let game_dir = acf.game_dir().expect("spacewar game dir");
        assert!(game_dir.ends_with("Spacewar"));
        manage::uninstall("480", true).expect("uninstall Spacewar");
        let _ = std::fs::remove_file(
            steam
                .join("steamapps")
                .join("appmanifest_480.acf.efxlve-backup"),
        );
        assert!(library::find_installed(&steam, "480").is_none());
        assert!(!game_dir.exists());
        assert!(library::find_record("480").is_none());
    }

    /// Starts a SteamClient QR challenge without approving it; proves the QR
    /// endpoint and SVG renderer work with the launcher's crypto provider.
    #[tokio::test]
    #[ignore = "live Steam QR challenge; no phone approval needed"]
    async fn live_qr_challenge_begins() {
        ensure_crypto_provider();
        let flow = steamroom_client::login::LoginBuilder::new()
            .device_name("efxlve-launcher")
            .with_qr()
            .begin()
            .await
            .expect("QR challenge");
        assert!(!flow.challenge_url().is_empty());
        assert!(flow.challenge_url().starts_with("https://"));
        assert!(crate::steam_auth::qr_svg(flow.challenge_url()).is_ok());
        println!("qr challenge: {}", flow.challenge_url());
    }

    /// Plan warnings from PICS and decoded manifests for Spacewar.
    #[tokio::test]
    #[ignore = "live Steam PICS + manifest (Spacewar 480)"]
    async fn live_spacewar_plan_warnings() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _steam = transfer::ensure_closed().expect("close the Steam client first");
        let data = std::env::temp_dir().join("efxlve-steam-direct-plan-data");
        let _ = std::fs::remove_dir_all(&data);
        std::env::set_var("EFXLVE_STEAM_DIRECT_DATA_DIR", &data);
        let client = auth::connect_any(None).await.expect("local Steam token");
        let (mut plan, _, _, _) = transfer::plan_for(&client, &_steam, 480, None, Some("english"))
            .await
            .expect("plan Spacewar");
        let _ = transfer::inspect_plan_content(&client, &_steam, None, &mut plan).await;
        println!("warnings: {:?}", plan.warnings);
        assert!(plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnDlc"));
        assert!(plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnSharedDepots"));
        assert!(plan
            .warnings
            .iter()
            .any(|warning| warning == "@t:steamDirect.warnInstallScript"));
        let _ = std::fs::remove_dir_all(&data);
    }

    /// A pre-cancelled job performs no disk writes.
    #[tokio::test]
    #[ignore = "live Steam network; does not write with a cancelled token"]
    async fn live_spacewar_pre_cancelled() {
        let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let steam = transfer::ensure_closed().expect("close the Steam client first");
        let cancel = Arc::new(CancelToken::new());
        cancel.cancel();
        if library::find_installed(&steam, "480").is_none() {
            let result =
                transfer::install_app(None, 480, None, Some("english".into()), cancel).await;
            assert_eq!(result.unwrap_err(), "@t:dl.cancelled");
            assert!(library::find_installed(&steam, "480").is_none());
        }
    }
}
