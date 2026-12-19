//! One Epic download at a time: queue, spawn, and the stderr monitor.
//!
//! Shared state is locked only across short sections. The child process
//! belongs to the monitor task. Line parsing lives in `parse.rs`.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};

use super::guard::{is_safe_game_dir, plain_folder_name};
use super::parse::*;
use super::paths::{resolve_base, resolve_bin};
use crate::{load_settings, AppState};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Legendary prints a progress line at least once a second while it transfers.
/// After this much silence the pipe alone can no longer tell whether the
/// process is alive.
const STDERR_POLL: std::time::Duration = std::time::Duration::from_millis(500);

/// `Finished installation process` is written after installed.json and the EGL
/// manifest are in place, so only interpreter shutdown remains. A process that
/// lingers past this grace is reaped instead of leaving the row at 100%.
const COMPLETION_GRACE: std::time::Duration = std::time::Duration::from_secs(20);

/// How often the resume record is refreshed while bytes move. The Downloads
/// page reads it after a restart to show how far the partial install got.
const RESUME_PROGRESS_INTERVAL: std::time::Duration = std::time::Duration::from_secs(15);

/// Legendary's download manager logs once a second even while the disk is the
/// bottleneck. Five minutes of complete silence after progress started means
/// the worker queue deadlocked (upstream legendary issue #574), not a slow disk.
const STALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Finalization can be legitimately quiet while files are deleted or the EGL
/// manifest is written, so it gets a much longer window before the same check.
const FINALIZE_STALL: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// True while this process owns an Epic transfer. `installed.json` must not be
/// rewritten then: legendary keeps its own map in memory and writes it at the
/// end, so a library refresh or a settings save could lose the new record.
static TRANSFER_ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn transfer_active() -> bool {
    TRANSFER_ACTIVE.load(Ordering::Relaxed)
}

fn set_transfer_active(active: bool) {
    TRANSFER_ACTIVE.store(active, Ordering::Relaxed);
}

/// True while an exclusive Epic job (verify/repair/uninstall) owns the store
/// slot. Such jobs rewrite installed.json or delete files, so installs, moves
/// and other maintenance must wait instead of racing them.
static EXCLUSIVE_ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn exclusive_active() -> bool {
    EXCLUSIVE_ACTIVE.load(Ordering::Relaxed)
}

/// Keeps the exclusive slot claimed for the command's lifetime; dropping it
/// releases the slot and starts whatever was queued behind the job.
pub(crate) struct ExclusiveGuard {
    app: AppHandle,
}

impl Drop for ExclusiveGuard {
    fn drop(&mut self) {
        EXCLUSIVE_ACTIVE.store(false, Ordering::Relaxed);
        pump_queue(&self.app);
    }
}

pub(crate) fn begin_exclusive(app: &AppHandle) -> Result<ExclusiveGuard, String> {
    if EXCLUSIVE_ACTIVE.swap(true, Ordering::Relaxed) {
        return Err("@t:dl.anotherActive".to_string());
    }
    let busy = {
        let state = app.state::<AppState>();
        let result = match state.epic_dl.lock() {
            Ok(s) => s.active.is_some() || !s.queue.is_empty(),
            Err(_) => true,
        };
        result
    };
    if busy {
        EXCLUSIVE_ACTIVE.store(false, Ordering::Relaxed);
        return Err("@t:dl.anotherActive".to_string());
    }
    Ok(ExclusiveGuard { app: app.clone() })
}

/// The same tree kill for a sync caller (the start path cannot await).
pub(super) fn kill_download_tree_blocking(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .output();
    }
}

/// Ends a legendary process together with its multiprocessing children.
/// `kill_on_drop` only signals the direct child; the download workers are
/// grandchildren and would otherwise keep writing into the game folder.
pub(super) async fn kill_download_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = tokio::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output().await;
    }
    #[cfg(not(windows))]
    {
        // The child is spawned as its own process-group leader, so the
        // negative pid also reaches the multiprocessing download workers.
        let _ = tokio::process::Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .output()
            .await;
    }
}

/// Ends a running transfer as the launcher exits. The window close and the
/// tray quit keep the process alive while a download is active, so this only
/// runs for a real quit, the updater's restart or a forced exit.
pub(crate) fn stop_transfer_on_exit(app: &AppHandle) {
    let pid = app
        .state::<AppState>()
        .epic_dl
        .lock()
        .ok()
        .and_then(|slot| slot.pid);
    if let Some(pid) = pid {
        kill_download_tree_blocking(pid);
    }
    super::tree::terminate();
}

pub struct EpicDlState {
    pub active: Option<String>,
    pub pid: Option<u32>,
    pub cancelled: bool,
    pub paused: bool,
    queue: VecDeque<PendingDownload>,
    active_generation: Option<u64>,
    next_generation: u64,
    /// Base path and tags for the process that currently owns `active`.
    active_meta: Option<PendingDownload>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub(super) struct PendingDownload {
    app_name: String,
    install_tags: Vec<String>,
    install_dir: Option<String>,
    /// Run `legendary install --repair` instead of a normal install/update.
    #[serde(default)]
    repair: bool,
}

pub(super) fn pending_download_path() -> PathBuf {
    crate::legendary::skip::default_config_dir().join("efxlve-pending-download.json")
}

pub(super) fn queued_downloads_path() -> PathBuf {
    crate::legendary::skip::default_config_dir().join("efxlve-download-queue.json")
}

pub(super) fn write_queue_snapshot(queue: &VecDeque<PendingDownload>) {
    let path = queued_downloads_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(queue) {
        let _ = std::fs::write(path, text);
    }
}

pub(super) fn read_queue_snapshot() -> VecDeque<PendingDownload> {
    std::fs::read_to_string(queued_downloads_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub(super) fn write_pending_download(
    app_name: &str,
    install_tags: &[String],
    install_dir: Option<&str>,
    repair: bool,
) {
    let path = pending_download_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let pending = PendingDownload {
        app_name: app_name.to_string(),
        install_tags: install_tags.to_vec(),
        install_dir: install_dir.map(str::to_string),
        repair,
    };
    if let Ok(text) = serde_json::to_string_pretty(&pending) {
        let _ = std::fs::write(path, text);
    }
}

pub(super) fn clear_pending_download() {
    let _ = std::fs::remove_file(pending_download_path());
}

pub(super) fn read_pending_download() -> Option<PendingDownload> {
    std::fs::read_to_string(pending_download_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
}

pub(super) fn clear_pending_if_app(app_name: &str) {
    if read_pending_download().is_some_and(|pending| pending.app_name == app_name) {
        clear_pending_download();
    }
}

pub(super) fn game_was_installed(app_name: &str) -> bool {
    let config = crate::legendary::skip::default_config_dir();
    crate::legendary::cache::read_installed(&config)
        .iter()
        .any(|game| game.app_name == app_name)
}

pub(super) fn record_from_pending_with_progress(
    pending: &PendingDownload,
    progress: u8,
    downloaded_bytes: u64,
    total_bytes: u64,
) -> crate::legendary::download_resume::ResumeRecord {
    crate::legendary::download_resume::ResumeRecord {
        app_name: pending.app_name.clone(),
        install_tags: pending.install_tags.clone(),
        install_dir: pending.install_dir.clone(),
        repair: pending.repair,
        progress: progress.min(100),
        downloaded_bytes,
        total_bytes,
    }
}

pub(super) fn record_from_pending(
    pending: &PendingDownload,
) -> crate::legendary::download_resume::ResumeRecord {
    record_from_pending_with_progress(pending, 0, 0, 0)
}

pub(super) fn pending_from_record(
    record: crate::legendary::download_resume::ResumeRecord,
) -> PendingDownload {
    PendingDownload {
        app_name: record.app_name,
        install_tags: record.install_tags,
        install_dir: record.install_dir,
        repair: record.repair,
    }
}

/// Base path and tags from memory, then the active pending file, then the per-app record.
pub(super) fn remembered_request(
    app_name: &str,
    meta: Option<&PendingDownload>,
) -> PendingDownload {
    if let Some(meta) = meta.filter(|item| item.app_name == app_name) {
        return meta.clone();
    }
    if let Some(pending) = read_pending_download().filter(|pending| pending.app_name == app_name) {
        return pending;
    }
    if let Some(saved) = crate::legendary::download_resume::load_one(
        &crate::legendary::download_resume::resumes_path(),
        app_name,
    ) {
        return pending_from_record(saved);
    }
    PendingDownload {
        app_name: app_name.to_string(),
        install_tags: Vec::new(),
        install_dir: None,
        repair: false,
    }
}

pub(super) fn has_resume_record(app_name: &str) -> bool {
    read_pending_download().is_some_and(|pending| pending.app_name == app_name)
        || crate::legendary::download_resume::load_one(
            &crate::legendary::download_resume::resumes_path(),
            app_name,
        )
        .is_some()
}

pub(super) fn saved_install_dir(app_name: &str) -> Option<String> {
    remembered_request(app_name, None).install_dir
}

pub(super) fn persist_resume(
    pending: &PendingDownload,
    progress: u8,
    downloaded_bytes: u64,
    total_bytes: u64,
) {
    write_pending_download(
        &pending.app_name,
        &pending.install_tags,
        pending.install_dir.as_deref(),
        pending.repair,
    );
    // Keep the saved percentage while the resumed child prepares its manifest;
    // writing zeros here made a pause or crash before the first progress line
    // lose the partial install's last known position.
    crate::legendary::download_resume::save_one(
        &crate::legendary::download_resume::resumes_path(),
        &record_from_pending_with_progress(
            pending,
            progress,
            downloaded_bytes,
            total_bytes,
        ),
    );
}

/// Cleanup and resume-record updates for a finished attempt.
/// Partial folders are removed only when the plan says so (user cancel of a
/// game that was never installed). Failure and pause leave the partial folder
/// and the resume record in place.
///
/// The pending marker is the crash-only restart path: it survives only a stop
/// this process never saw. Every stop classified here clears it, so a later
/// boot does not silently restart a download the user already watched fail or
/// pause. The per-app resume record still lets a manual retry continue.
pub(super) fn finish_stop(
    app: &AppHandle,
    app_name: &str,
    stop: crate::legendary::download_resume::DownloadStop,
) {
    let plan = crate::legendary::download_resume::plan_stop(stop);
    if plan.cleanup_partial {
        cleanup_partial_install(app, app_name);
    }
    crate::legendary::download_resume::commit_stop(
        &crate::legendary::download_resume::resumes_path(),
        app_name,
        stop,
    );
    clear_pending_if_app(app_name);
}

pub(super) fn user_halted(app: &AppHandle) -> bool {
    app.state::<AppState>()
        .epic_dl
        .lock()
        .map(|slot| slot.cancelled || slot.paused)
        .unwrap_or(false)
}

pub(super) fn release_owned_slot(app: &AppHandle, app_name: &str, generation: u64) {
    if let Ok(mut slot) = app.state::<AppState>().epic_dl.lock() {
        if slot.active.as_deref() == Some(app_name) && slot.active_generation == Some(generation) {
            slot.active = None;
            slot.active_generation = None;
            slot.pid = None;
            slot.active_meta = None;
            set_transfer_active(false);
        }
    }
}

/// True when a folder looks like this transfer's own partial install: legendary
/// creates `.egstore` as soon as it starts writing, and an attempt cancelled
/// during analysis leaves an empty folder. A populated folder without `.egstore`
/// belongs to the player (a manual copy, or another launcher's install).
pub(super) fn looks_like_partial_install(dir: &std::path::Path) -> bool {
    if dir.join(".egstore").is_dir() {
        return true;
    }
    std::fs::read_dir(dir)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false)
}

pub(super) fn cleanup_partial_install(app: &AppHandle, app_name: &str) {
    if game_was_installed(app_name) {
        // Do not delete game directories for games that were already installed (e.g. game updates).
        return;
    }

    let pending_install_dir = saved_install_dir(app_name);
    let config = crate::legendary::skip::default_config_dir();
    let base = resolve_base(app, pending_install_dir);

    // Identify candidate folder names created by Legendary:
    // 1. From metadata: customAttributes.FolderName.value
    // 2. From metadata: title (with path-invalid characters stripped)
    // 3. app_name itself
    let mut candidate_names: Vec<String> = Vec::new();

    let meta_file = config.join("metadata").join(format!("{}.json", app_name));
    if meta_file.is_file() {
        if let Ok(content) = std::fs::read_to_string(&meta_file) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) {
                let meta = v.get("metadata").unwrap_or(&v);
                if let Some(cattr) = meta.get("customAttributes") {
                    if let Some(fn_val) = cattr
                        .get("FolderName")
                        .and_then(|x| x.get("value"))
                        .and_then(|x| x.as_str())
                    {
                        let trimmed = fn_val.trim();
                        if !trimmed.is_empty() {
                            candidate_names.push(trimmed.to_string());
                        }
                    }
                }
                if let Some(title) = meta.get("title").and_then(|x| x.as_str()) {
                    let cleaned: String = title
                        .chars()
                        .filter(|c| {
                            !matches!(*c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                        })
                        .collect();
                    let trimmed = cleaned.trim();
                    if !trimmed.is_empty() && !candidate_names.contains(&trimmed.to_string()) {
                        candidate_names.push(trimmed.to_string());
                    }
                }
            }
        }
    }
    if !candidate_names.contains(&app_name.to_string()) {
        candidate_names.push(app_name.to_string());
    }

    for name in candidate_names {
        // Metadata and the app id become a child of the install root. An
        // absolute name or `..` would make `join` leave that root.
        if !plain_folder_name(&name) {
            continue;
        }
        let partial_dir = base.join(&name);
        if !partial_dir.is_dir() || !is_safe_game_dir(&partial_dir, &base) {
            continue;
        }
        // A cancel before the first byte must not delete a folder the player
        // made under the install root just because it carries the game's title.
        if !looks_like_partial_install(&partial_dir) {
            continue;
        }
        let (Ok(child), Ok(root)) = (partial_dir.canonicalize(), base.canonicalize()) else {
            continue;
        };
        if child == root || !child.starts_with(&root) {
            continue;
        }
        // Retry removal up to 5 times in case Windows process termination file locks take a brief moment to release
        for _ in 0..5 {
            if std::fs::remove_dir_all(&partial_dir).is_ok() || !partial_dir.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    }

    clear_app_temp_files(&config, app_name);
}

/// Legendary keeps one resume/repair marker per app in `tmp`. Removing the
/// whole folder would also destroy another paused or failed game's resume
/// point, so only this app's markers go.
pub(super) fn clear_app_temp_files(config: &std::path::Path, app_name: &str) {
    let tmp_dir = config.join("tmp");
    for suffix in [".resume", ".repair"] {
        let _ = std::fs::remove_file(tmp_dir.join(format!("{app_name}{suffix}")));
    }
}

/// True when a selective install asks for a different pack set than the one on
/// record. legendary's resume list belongs to the old set; continuing from it
/// after a pack change can skip the newly selected files.
pub(super) fn install_tags_changed(installed: &[String], requested: &[String]) -> bool {
    if installed.is_empty() {
        return false;
    }
    fn normalized(tags: &[String]) -> Vec<&str> {
        let mut tags: Vec<&str> = tags
            .iter()
            .map(|tag| tag.trim())
            .filter(|tag| !tag.is_empty())
            .collect();
        tags.sort_unstable();
        tags.dedup();
        tags
    }
    normalized(installed) != normalized(requested)
}

impl Default for EpicDlState {
    fn default() -> Self {
        Self {
            active: None,
            pid: None,
            cancelled: false,
            paused: false,
            queue: VecDeque::new(),
            active_generation: None,
            next_generation: 0,
            active_meta: None,
        }
    }
}

pub(super) fn queue_names(queue: &VecDeque<PendingDownload>) -> Vec<String> {
    queue.iter().map(|item| item.app_name.clone()).collect()
}

/// Drops the snapshot and remembered request for a game that no longer
/// exists; the next start must not queue it again.
pub(super) fn forget_pending(app_name: &str) {
    let pending_path = pending_download_path();
    if let Ok(text) = std::fs::read_to_string(&pending_path) {
        if let Ok(pending) = serde_json::from_str::<PendingDownload>(&text) {
            if pending.app_name == app_name {
                let _ = std::fs::remove_file(&pending_path);
            }
        }
    }
    let queue_path = queued_downloads_path();
    if let Ok(text) = std::fs::read_to_string(&queue_path) {
        if let Ok(mut queue) = serde_json::from_str::<VecDeque<PendingDownload>>(&text) {
            let before = queue.len();
            queue.retain(|item| item.app_name != app_name);
            if queue.len() != before {
                write_queue_snapshot(&queue);
            }
        }
    }
}

/// True while any Epic transfer is running or queued.
pub(crate) fn any_download_in_flight(app: &AppHandle) -> bool {
    if exclusive_active() {
        return true;
    }
    let state = app.state::<AppState>();
    let Ok(s) = state.epic_dl.lock() else {
        return false;
    };
    s.active.is_some() || !s.queue.is_empty()
}

pub(super) fn start_download_request(
    app: &AppHandle,
    request: PendingDownload,
) -> Result<String, String> {
    let bin = resolve_bin(app)?;
    let saved = crate::legendary::download_resume::load_one(
        &crate::legendary::download_resume::resumes_path(),
        &request.app_name,
    );
    let merged_record = crate::legendary::download_resume::merge_resume(
        saved.as_ref(),
        record_from_pending(&request),
    );
    // Captured before the pending request drops the display-only fields.
    let start_progress = merged_record.progress;
    let start_downloaded = merged_record.downloaded_bytes;
    let start_total = merged_record.total_bytes;
    let mut merged = pending_from_record(merged_record);
    // An installed copy keeps the selection it was installed with. A bare
    // update carries no tags, and expanding that as a fresh install would
    // re-add every default pack the user left out. The command handlers that
    // can await the manifest check pre-filter this tag set; a queue entry
    // carries the filtered tags it was created with.
    if merged.install_tags.is_empty() {
        merged.install_tags = crate::legendary::cache::installed_install_tags(
            &crate::legendary::skip::default_config_dir(),
            &merged.app_name,
        );
    }
    // Persist the resolved folder, not a later settings default. A retry that
    // omits the path would otherwise install into an empty directory.
    let base = resolve_base(app, merged.install_dir.clone());
    // A selective install must always carry the untagged and required tags;
    // otherwise legendary installs only the optional packs. This also repairs
    // a resume record saved by an older release with a raw tag set.
    let install_tags =
        crate::legendary::sdl::expand_selected(&merged.app_name, merged.install_tags);
    let config = crate::legendary::skip::default_config_dir();
    let installed_tags = crate::legendary::cache::installed_install_tags(&config, &merged.app_name);
    // legendary keeps one resume list per app, written for the pack set that
    // was selected when the download stopped. Replaying it after the player
    // changes the packs, or after asking for a repair, can log "0 files
    // remaining" and save the new tags without fetching the files they name.
    if merged.repair || install_tags_changed(&installed_tags, &install_tags) {
        clear_app_temp_files(&config, &merged.app_name);
    }
    let request = PendingDownload {
        app_name: merged.app_name,
        install_tags,
        install_dir: Some(base.to_string_lossy().to_string()),
        repair: merged.repair,
    };

    // EGL may have updated this game since the library last read its manifests.
    // Record that version before legendary picks the diff base.
    crate::legendary::cache::refresh_installed_from_egl(&config, &request.app_name);

    // Claim the slot before spawn so a second caller cannot start another
    // legendary install against the same .egstore.
    let generation = {
        let state = app.state::<AppState>();
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if exclusive_active() {
            return Err("@t:dl.anotherActive".into());
        }
        if s.active.is_some() {
            return Err("@t:dl.anotherStarted".into());
        }
        s.next_generation = s.next_generation.wrapping_add(1);
        let generation = s.next_generation;
        s.active = Some(request.app_name.clone());
        s.active_generation = Some(generation);
        s.active_meta = Some(request.clone());
        s.pid = None;
        s.cancelled = false;
        s.paused = false;
        generation
    };
    set_transfer_active(true);

    let mut child = match spawn_install_with_tags(
        app,
        &bin,
        &request.app_name,
        &base,
        false,
        &request.install_tags,
        request.repair,
    ) {
        Ok(child) => child,
        Err(e) => {
            release_owned_slot(app, &request.app_name, generation);
            return Err(format!("@t:dl.startFailed\u{1f}{e}"));
        }
    };

    #[derive(Clone, Copy)]
    enum StartHalt {
        Cancelled,
        Paused,
    }
    let halted = {
        let state = app.state::<AppState>();
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        let owns = s.active.as_deref() == Some(request.app_name.as_str())
            && s.active_generation == Some(generation);
        if !owns {
            // A newer attempt owns the slot. Do not touch its resume record.
            drop(child);
            return Err("@t:dl.anotherStarted".into());
        }
        if s.cancelled || s.paused {
            let halt = if s.cancelled {
                s.cancelled = false;
                StartHalt::Cancelled
            } else {
                StartHalt::Paused
            };
            s.active = None;
            s.active_generation = None;
            s.pid = None;
            s.active_meta = None;
            Some(halt)
        } else {
            s.pid = child.id();
            s.active_meta = Some(request.clone());
            None
        }
    };
    if let Some(halt) = halted {
        // The user cancelled or paused while the process was starting. Kill the
        // whole tree rather than leaving a download running behind a paused UI.
        if let Some(pid) = child.id() {
            kill_download_tree_blocking(pid);
        }
        drop(child);
        match halt {
            StartHalt::Cancelled => {
                finish_stop(
                    app,
                    &request.app_name,
                    crate::legendary::download_resume::DownloadStop::UserCancel {
                        was_installed: game_was_installed(&request.app_name),
                    },
                );
                emit_cancelled(app, &request.app_name);
                return Ok("@t:dl.cancelled".into());
            }
            StartHalt::Paused => {
                finish_stop(
                    app,
                    &request.app_name,
                    crate::legendary::download_resume::DownloadStop::Pause,
                );
                emit_paused(app, &request.app_name);
                return Ok("@t:dl.paused".into());
            }
        }
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    persist_resume(&request, start_progress, start_downloaded, start_total);
    // Publish the row before legendary reaches its first progress line: the
    // analysis phase can stay silent for minutes on a large install, and the UI
    // must not drop the game while it waits. A resume keeps its last percentage.
    emit_progress_full(
        app,
        &request.app_name,
        start_progress,
        false,
        None,
        None,
        None,
        None,
        None,
        None,
        (start_downloaded > 0).then_some(start_downloaded),
        (start_total > 0).then_some(start_total),
    );
    emit_phase(app, &request.app_name, "starting");
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        // A queued transfer keeps the machine awake from spawn to exit.
        let _awake = crate::keep_awake::keep_awake();
        monitor_download(
            app2,
            bin,
            request.app_name,
            base,
            request.install_tags,
            request.repair,
            generation,
            child,
            stdout,
            stderr,
        )
        .await;
    });
    Ok("@t:dl.started".into())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlProgress {
    pub id: String,
    pub progress: u8,
    pub done: bool,
    pub speed: Option<String>,
    pub speed_bytes: Option<u64>,
    pub disk_speed: Option<String>,
    pub disk_bytes: Option<u64>,
    pub eta: Option<String>,
    pub eta_seconds: Option<u64>,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlPaused {
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlQueueStatus {
    pub active: Option<String>,
    pub is_paused: bool,
    pub queue: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DlFailed {
    id: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DlCancelled {
    id: String,
}

#[derive(Debug, Clone, Serialize)]
struct DlPhase {
    id: String,
    phase: String,
}

#[allow(clippy::too_many_arguments)]
pub fn emit_progress_full(
    app: &AppHandle,
    id: &str,
    progress: u8,
    done: bool,
    speed: Option<String>,
    speed_bytes: Option<u64>,
    disk_speed: Option<String>,
    disk_bytes: Option<u64>,
    eta: Option<String>,
    eta_seconds: Option<u64>,
    downloaded_bytes: Option<u64>,
    total_bytes: Option<u64>,
) {
    let _ = app.emit(
        "download-progress",
        DlProgress {
            id: id.to_string(),
            progress,
            done,
            speed,
            speed_bytes,
            disk_speed,
            disk_bytes,
            eta,
            eta_seconds,
            downloaded_bytes,
            total_bytes,
        },
    );
}

pub(super) fn emit_paused(app: &AppHandle, id: &str) {
    let _ = app.emit("download-paused", DlPaused { id: id.to_string() });
}

pub(super) fn emit_failed(app: &AppHandle, id: &str, message: String) {
    let _ = app.emit(
        "download-failed",
        DlFailed {
            id: id.to_string(),
            message,
        },
    );
}

pub(super) fn emit_cancelled(app: &AppHandle, id: &str) {
    let _ = app.emit("download-cancelled", DlCancelled { id: id.to_string() });
}

pub(super) fn emit_phase(app: &AppHandle, id: &str, phase: &str) {
    let _ = app.emit(
        "download-phase",
        DlPhase {
            id: id.to_string(),
            phase: phase.to_string(),
        },
    );
}

/// Concurrent chunk download workers per network profile. Higher worker counts
/// saturate fast connections better (Epic's own launcher uses ChunkDownloads=32).
/// The mapping is shared with the GOG downloader.
pub(super) fn get_worker_count_arg(app: &AppHandle) -> Option<&'static str> {
    let s = load_settings(app);
    crate::profile_workers(s.network_profile.as_deref())
}

/// Shared chunk-buffer memory (MiB) per network profile. Kept modest so low-RAM
/// machines (8 GB baseline) are never starved.
pub(super) fn get_max_memory_arg(app: &AppHandle) -> Option<&'static str> {
    let s = load_settings(app);
    match s.network_profile.as_deref() {
        Some("max") => Some("2048"),
        Some("low") => Some("512"),
        Some("balanced") => Some("1024"),
        _ => None,
    }
}

pub(super) fn spawn_install_with_tags(
    app: &AppHandle,
    bin: &PathBuf,
    app_name: &str,
    base: &PathBuf,
    high_mem: bool,
    install_tags: &[String],
    repair: bool,
) -> std::io::Result<tokio::process::Child> {
    let mut cmd = tokio::process::Command::new(bin);
    // Note: global flags (-y) come BEFORE the subcommand.
    cmd.arg("-y")
        .arg("install")
        .arg(app_name)
        .arg("--base-path")
        .arg(base)
        .arg("--skip-dlcs");
    if repair {
        cmd.arg("--repair");
    }

    if let Some(w) = get_worker_count_arg(app) {
        cmd.arg("--max-workers").arg(w);
    }

    // Preferred CDN (from the auto speed test) can noticeably improve throughput.
    if let Some(cdn) = load_settings(app)
        .preferred_cdn
        .filter(|c| !c.trim().is_empty())
    {
        cmd.arg("--preferred-cdn").arg(cdn);
    }

    // A configured cap is enforced by the loopback proxy in `download_limit`;
    // legendary's requests workers honour these variables.
    crate::download_limit::configure_child(&mut cmd);

    if install_tags.is_empty() {
        cmd.arg("--skip-sdl");
    } else {
        for tag in install_tags {
            cmd.arg("--install-tag").arg(tag);
        }
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if high_mem {
        cmd.arg("--max-shared-memory").arg("5000");
    } else if let Some(m) = get_max_memory_arg(app) {
        cmd.arg("--max-shared-memory").arg(m);
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    // A dedicated group lets cancel and pause kill the multiprocessing
    // children too; `kill -9 <pid>` alone leaves them writing.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.as_std_mut().process_group(0);
    }
    let child = cmd.spawn()?;
    // legendary's manager and download workers are grandchildren. The job
    // keeps them inside the launcher's lifetime; `kill_on_drop` would only
    // signal this one process.
    #[cfg(windows)]
    if let Some(pid) = child.id() {
        super::tree::contain(pid);
    }
    Ok(child)
}

/// Drains the stdout pipe in the background (a full pipe would deadlock the process!).
/// Note: progress is on STDERR, not STDOUT; this only prevents a stall.
pub(super) fn spawn_drain(
    stdout: Option<tokio::process::ChildStdout>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        if let Some(o) = stdout {
            let mut r = BufReader::new(o).lines();
            while let Ok(Some(_)) = r.next_line().await {}
        }
    })
}

/// A repair may have been paused before the manifest check existed. Drop the
/// optional tags whose files are not on disk before it resumes.
async fn filter_repair_request(app: &AppHandle, request: &mut PendingDownload) {
    if !request.repair || request.install_tags.is_empty() {
        return;
    }
    let Ok(bin) = resolve_bin(app) else {
        return;
    };
    if let Some(tags) =
        crate::legendary::commands::filter_installed_tags(&bin, &request.app_name).await
    {
        request.install_tags = crate::legendary::sdl::expand_selected(&request.app_name, tags);
    }
}

/// Starts the download (must NOT be called while holding a lock!). Sets up the monitor task on success.
pub(super) fn start_download_with_tags(
    app: &AppHandle,
    app_name: String,
    install_tags: Vec<String>,
    override_dir: Option<String>,
) -> Result<String, String> {
    start_download_request(
        app,
        PendingDownload {
            app_name,
            install_tags,
            install_dir: override_dir,
            repair: false,
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn monitor_download(
    app: AppHandle,
    bin: PathBuf,
    app_name: String,
    base: PathBuf,
    install_tags: Vec<String>,
    repair: bool,
    generation: u64,
    mut child: tokio::process::Child,
    mut stdout: Option<tokio::process::ChildStdout>,
    mut stderr: Option<tokio::process::ChildStderr>,
) {
    let mut total_mib = 0.0f64;
    let mut downloaded_mib = 0.0f64;
    let mut written_mib = 0.0f64;
    let mut current_speed: Option<String> = None;
    let mut current_speed_bytes: Option<u64> = None;
    let mut current_disk_speed: Option<String> = None;
    let mut current_disk_bytes: Option<u64> = None;
    let mut current_eta: Option<String> = None;
    let mut current_eta_seconds: Option<u64> = None;
    let mut last_pct: i32 = -1;
    let mut last_emit = std::time::Instant::now();
    let mut last_resume_save = std::time::Instant::now();
    let mut net_rate: Option<(f64, std::time::Instant)> = None;
    let mut disk_rate: Option<(f64, std::time::Instant)> = None;
    let mut explicit_net = false;
    let mut explicit_disk = false;
    let mut high_mem = false;
    let mut rate_limit_retried = false;
    let mut timeout_retried = false;
    let mut stall_retried = false;
    let mut tail: VecDeque<String> = VecDeque::with_capacity(60);
    // A wider window than the error heuristic: the feedback report attaches it,
    // and the preparation phase usually explains a failed update.
    let mut log_lines: VecDeque<String> = VecDeque::with_capacity(400);
    // Per attempt: the install record is only trusted when legendary logged the
    // commit line or the no-op line. A zero exit alone is not proof.
    let mut install_committed: bool;
    let mut install_noop: bool;

    let result: Result<(), String> = loop {
        install_committed = false;
        install_noop = false;
        // stdout carries no progress but is drained so the pipe does not fill.
        let out_task = spawn_drain(stdout.take());
        let mut stopped_after_completion = false;
        let mut stall_restart = false;
        let mut stall_error: Option<String> = None;
        let status = if let Some(e) = stderr.take() {
            let mut r = CrlfLines::new(e);
            let mut completion_at: Option<std::time::Instant> = None;
            let mut finishing_sent = false;
            let mut downloading_sent = false;
            let mut exited: Option<std::process::ExitStatus> = None;
            let mut last_line_at = std::time::Instant::now();
            let mut last_progress_at = std::time::Instant::now();
            loop {
                match tokio::time::timeout(STDERR_POLL, r.next_line()).await {
                    Ok(Some(line)) => {
                        last_line_at = std::time::Instant::now();
                        let previous_pct = last_pct;
                        let before_downloaded = downloaded_mib;
                        let before_written = written_mib;
                        if !finishing_sent && is_install_finishing(&line) {
                            finishing_sent = true;
                            emit_phase(&app, &app_name, "finishing");
                            emit_progress_full(
                                &app,
                                &app_name,
                                100,
                                false,
                                None,
                                None,
                                None,
                                None,
                                Some("@t:dl.finishing".into()),
                                None,
                                None,
                                None,
                            );
                        }
                        if is_install_finished(&line) {
                            completion_at = Some(std::time::Instant::now());
                            install_committed = true;
                        }
                        if is_install_noop(&line) {
                            install_noop = true;
                        }

                        if tail.len() >= 60 {
                            tail.pop_front();
                        }

                        if let Some((eta_s, secs)) = parse_eta(&line) {
                            current_eta = Some(eta_s);
                            current_eta_seconds = Some(secs);
                        }
                        if let Some((spd_s, bytes_sec)) = parse_speed(
                            &line,
                            &[
                                "Download speed:",
                                "Download Speed:",
                                "Download:",
                                "Download",
                                "Speed:",
                                "Net:",
                            ],
                        ) {
                            if bytes_sec > 0 {
                                explicit_net = true;
                                current_speed = Some(spd_s);
                                current_speed_bytes = Some(bytes_sec);
                            }
                        }
                        if let Some((d_spd_s, d_bytes_sec)) = parse_speed(
                            &line,
                            &[
                                "Disk speed:",
                                "Disk Speed:",
                                "Written speed:",
                                "Disk write:",
                                "Disk:",
                                "Write:",
                                "Disk",
                                "Write",
                            ],
                        ) {
                            if d_bytes_sec > 0 {
                                explicit_disk = true;
                                current_disk_speed = Some(d_spd_s);
                                current_disk_bytes = Some(d_bytes_sec);
                            }
                        }
                        if total_mib <= 0.0 {
                            if let Some(v) = parse_mib_after(&line, "Download size:") {
                                total_mib = v;
                            }
                        }
                        if let Some(d) = parse_mib_after(&line, "Downloaded:") {
                            downloaded_mib = d;
                            // Some legendary builds print only the byte counters, not a MiB/s line.
                            if !explicit_net {
                                if let Some(bps) = bytes_per_sec_from_mib(&mut net_rate, d) {
                                    current_speed_bytes = Some(bps);
                                    current_speed = Some(format_rate(bps));
                                }
                            }
                        }
                        if let Some(w) = parse_mib_after(&line, "Written:") {
                            written_mib = w;
                            if !explicit_disk {
                                if let Some(bps) = bytes_per_sec_from_mib(&mut disk_rate, w) {
                                    current_disk_bytes = Some(bps);
                                    current_disk_speed = Some(format_rate(bps));
                                }
                            }
                        }

                        let mut new_pct: Option<i32> = None;
                        if let Some(pct) = parse_progress_percent(&line) {
                            new_pct = Some(pct);
                        } else if total_mib > 0.0 && downloaded_mib > 0.0 {
                            let pct =
                                ((downloaded_mib / total_mib * 100.0).round() as i32).clamp(0, 100);
                            new_pct = Some(pct);
                        }

                        let pct_changed = new_pct.is_some() && new_pct != Some(last_pct);
                        let time_elapsed = last_emit.elapsed().as_millis() >= 250;
                        // Speed lines arrive before the first `Progress:` line. Publishing 0
                        // here resets a resumed download in the UI.
                        if (pct_changed || time_elapsed) && (new_pct.is_some() || last_pct >= 0) {
                            if !downloading_sent {
                                downloading_sent = true;
                                emit_phase(&app, &app_name, "downloading");
                            }
                            last_emit = std::time::Instant::now();
                            if let Some(p) = new_pct {
                                last_pct = p;
                            }
                            let p = last_pct as u8;
                            let dl_bytes = if downloaded_mib > 0.0 {
                                Some((downloaded_mib * 1024.0 * 1024.0) as u64)
                            } else {
                                None
                            };
                            let tot_bytes = if total_mib > 0.0 {
                                Some((total_mib * 1024.0 * 1024.0) as u64)
                            } else {
                                None
                            };
                            emit_progress_full(
                                &app,
                                &app_name,
                                p,
                                false,
                                current_speed.clone(),
                                current_speed_bytes,
                                current_disk_speed.clone(),
                                current_disk_bytes,
                                current_eta.clone(),
                                current_eta_seconds,
                                dl_bytes,
                                tot_bytes,
                            );
                            // Keep the on-disk resume record close to the live
                            // percentage with a slow, bounded write rate.
                            if last_pct >= 0
                                && last_resume_save.elapsed() >= RESUME_PROGRESS_INTERVAL
                            {
                                last_resume_save = std::time::Instant::now();
                                crate::legendary::download_resume::save_progress(
                                    &crate::legendary::download_resume::resumes_path(),
                                    &app_name,
                                    last_pct as u8,
                                    dl_bytes.unwrap_or(0),
                                    tot_bytes.unwrap_or(0),
                                );
                            }
                        }
                        // The download manager can keep logging the same
                        // percentage and counters forever when its worker queue
                        // deadlocks (upstream #574). Silence alone would miss
                        // that, so require the counters to move as well.
                        let pct_advanced = new_pct.is_some_and(|p| p != previous_pct);
                        let bytes_advanced = downloaded_mib > before_downloaded + 0.001
                            || written_mib > before_written + 0.001;
                        if pct_advanced || bytes_advanced {
                            last_progress_at = std::time::Instant::now();
                        }
                        let stall_limit = if finishing_sent || last_pct >= 100 {
                            FINALIZE_STALL
                        } else {
                            STALL_TIMEOUT
                        };
                        if last_pct >= 0 && last_progress_at.elapsed() >= stall_limit {
                            if let Some(pid) = child.id() {
                                kill_download_tree(pid).await;
                            }
                            if user_halted(&app) {
                                stall_error = Some("@t:dl.cancelled".into());
                            } else if stall_retried {
                                stall_error = Some("@t:dl.stalled".into());
                            } else {
                                stall_retried = true;
                                stall_restart = true;
                            }
                            break;
                        }
                        if log_lines.len() >= 400 {
                            log_lines.pop_front();
                        }
                        log_lines.push_back(line.clone());
                        tail.push_back(line);
                    }
                    Ok(None) => {
                        // EOF: take the exit status now when the process is
                        // already gone, instead of discarding the wait below.
                        if let Ok(Some(exit)) = child.try_wait() {
                            exited = Some(exit);
                        }
                        break;
                    }
                    Err(_) => {
                        // The main process can exit while a multiprocessing child
                        // still holds the inherited stderr pipe open. The pipe
                        // would then never reach EOF, so ask the process itself.
                        if let Ok(Some(exit)) = child.try_wait() {
                            exited = Some(exit);
                            break;
                        }
                        // Past the final log line only interpreter shutdown is
                        // left. Reap a process that never gets there; the install
                        // record and the game files are already written.
                        if completion_at
                            .is_some_and(|started| started.elapsed() >= COMPLETION_GRACE)
                        {
                            stopped_after_completion = true;
                            if let Some(pid) = child.id() {
                                kill_download_tree(pid).await;
                            }
                            break;
                        }
                        // Progress lines arrive every second while the
                        // download manager is alive. A long silence after real
                        // progress means its worker queue is deadlocked; a
                        // restart resumes from legendary's own resume file.
                        let silent_for = last_line_at.elapsed();
                        let limit = if finishing_sent || last_pct >= 100 {
                            FINALIZE_STALL
                        } else {
                            STALL_TIMEOUT
                        };
                        if last_pct >= 0 && silent_for >= limit {
                            if let Some(pid) = child.id() {
                                kill_download_tree(pid).await;
                            }
                            if user_halted(&app) {
                                stall_error = Some("@t:dl.cancelled".into());
                                break;
                            }
                            if stall_retried {
                                stall_error = Some("@t:dl.stalled".into());
                                break;
                            }
                            stall_retried = true;
                            stall_restart = true;
                            break;
                        }
                    }
                }
            }
            match exited {
                Some(exit) => Some(exit),
                None => {
                    if stall_restart {
                        None
                    } else {
                        // stderr can close before the interpreter finishes.
                        // Capture the status but never wait forever for it.
                        match tokio::time::timeout(COMPLETION_GRACE, child.wait()).await {
                            Ok(Ok(status)) => Some(status),
                            Ok(Err(_)) => None,
                            Err(_) => {
                                if let Some(pid) = child.id() {
                                    kill_download_tree(pid).await;
                                }
                                if completion_at.is_some() {
                                    stopped_after_completion = true;
                                } else {
                                    stall_error = Some("@t:dl.stalled".into());
                                }
                                None
                            }
                        }
                    }
                }
            }
        } else {
            child.wait().await.ok()
        };
        if let Some(error) = stall_error {
            out_task.abort();
            let _ = out_task.await;
            break Err(error);
        }
        if stall_restart {
            // Reap the killed attempt, then start a fresh one. legendary's
            // resume file skips the files that were already written.
            let _ = child.wait().await;
            out_task.abort();
            let _ = out_task.await;
            // Error heuristics belong to one attempt; a line from the killed
            // attempt must not fail the retry that succeeds.
            tail.clear();
            net_rate = None;
            disk_rate = None;
            explicit_net = false;
            explicit_disk = false;
            match spawn_install_with_tags(
                &app,
                &bin,
                &app_name,
                &base,
                high_mem,
                &install_tags,
                repair,
            ) {
                Ok(c) => {
                    child = c;
                    stdout = child.stdout.take();
                    stderr = child.stderr.take();
                    if let Ok(mut s) = app.state::<AppState>().epic_dl.lock() {
                        let still_ours =
                            s.active_generation == Some(generation) && !s.cancelled && !s.paused;
                        if !still_ours {
                            drop(s);
                            drop(child);
                            break Err("@t:dl.cancelled".into());
                        }
                        s.pid = child.id();
                    }
                    continue;
                }
                Err(e) => break Err(format!("@t:dl.restartFailed\u{1f}{e}")),
            }
        }
        // A read on stdout can outlive the process for the same inherited-pipe
        // reason as stderr; do not let it hold the monitor open.
        out_task.abort();
        let _ = out_task.await;
        let err_text: String = tail.iter().cloned().collect::<Vec<_>>().join("\n");
        if stopped_after_completion {
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            // legendary already wrote installed.json and the EGL manifest before
            // logging its final line; a hung interpreter shutdown must not turn
            // that into an endless "downloading" row.
            if has_hard_error_with(&err_text, repair) {
                break Err(short_error_for(&err_text, repair));
            }
            break Ok(());
        }
        if status.is_some_and(|s| s.success()) {
            // A zero exit alone is not success: legendary can log a hard error
            // (locked game files, permission denied) and still exit 0, which
            // would record an unapplied update as completed.
            if has_hard_error_with(&err_text, repair) {
                break Err(short_error_for(&err_text, repair));
            }
            // The write phase runs inside `dlm.join()`; its failure is logged at
            // INFO/WARNING level and the CLI still exits 0. Without the commit
            // line (or the no-op line for an already-complete install) the game
            // record was never written, so reporting "done" would leave the
            // library saying "Install" right after a 100% download.
            if !install_committed && !install_noop {
                break Err(short_error_for(&err_text, repair));
            }
            break Ok(());
        }
        // Heroic pattern: on a memory error, raise the limit and retry once.
        if !high_mem && err_text.contains("MemoryError") {
            // Do not restart if it was cancelled.
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            high_mem = true;
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            tail.clear();
            match spawn_install_with_tags(&app, &bin, &app_name, &base, true, &install_tags, repair)
            {
                Ok(c) => {
                    child = c;
                    stdout = child.stdout.take();
                    stderr = child.stderr.take();
                    // Update the pid (so the cancel command finds the current process)
                    if let Ok(mut s) = app.state::<AppState>().epic_dl.lock() {
                        let still_ours =
                            s.active_generation == Some(generation) && !s.cancelled && !s.paused;
                        if !still_ours {
                            drop(s);
                            drop(child);
                            break Err("@t:dl.cancelled".into());
                        }
                        s.pid = child.id();
                    }
                    continue;
                }
                Err(e) => {
                    break Err(format!("@t:dl.restartFailed\u{1f}{e}"));
                }
            }
        }
        // If Epic rate-limited with HTTP 429, wait 8 seconds for the rate-limit window to clear and retry once.
        if !rate_limit_retried
            && (err_text.contains("429") || err_text.contains("Too Many Requests"))
        {
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            rate_limit_retried = true;
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            tail.clear();
            match spawn_install_with_tags(
                &app,
                &bin,
                &app_name,
                &base,
                high_mem,
                &install_tags,
                repair,
            ) {
                Ok(c) => {
                    child = c;
                    stdout = child.stdout.take();
                    stderr = child.stderr.take();
                    if let Ok(mut s) = app.state::<AppState>().epic_dl.lock() {
                        let still_ours =
                            s.active_generation == Some(generation) && !s.cancelled && !s.paused;
                        if !still_ours {
                            drop(s);
                            drop(child);
                            break Err("@t:dl.cancelled".into());
                        }
                        s.pid = child.id();
                    }
                    continue;
                }
                Err(e) => {
                    break Err(format!("@t:dl.restartFailed\u{1f}{e}"));
                }
            }
        }
        // If Epic service timed out (TimeoutError / ReadTimeoutError), wait 3 seconds and retry once.
        if !timeout_retried
            && (err_text.contains("timed out")
                || err_text.contains("Timeout")
                || err_text.contains("ReadTimeoutError"))
        {
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            timeout_retried = true;
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            if user_halted(&app) {
                break Err("@t:dl.cancelled".into());
            }
            tail.clear();
            match spawn_install_with_tags(
                &app,
                &bin,
                &app_name,
                &base,
                high_mem,
                &install_tags,
                repair,
            ) {
                Ok(c) => {
                    child = c;
                    stdout = child.stdout.take();
                    stderr = child.stderr.take();
                    if let Ok(mut s) = app.state::<AppState>().epic_dl.lock() {
                        let still_ours =
                            s.active_generation == Some(generation) && !s.cancelled && !s.paused;
                        if !still_ours {
                            drop(s);
                            drop(child);
                            break Err("@t:dl.cancelled".into());
                        }
                        s.pid = child.id();
                    }
                    continue;
                }
                Err(e) => {
                    break Err(format!("@t:dl.restartFailed\u{1f}{e}"));
                }
            }
        }
        break Err(short_error_for(&err_text, repair));
    };
    let log_lines: Vec<String> = log_lines.into_iter().collect();
    crate::download_log::append(&app, &app_name, &result, &log_lines);
    // The workers are separate processes. A failed attempt must not keep
    // writing into the game folder or hold installed.json.lock against the
    // next start, so end the whole tree before releasing the slot. The pid is
    // read from the slot because the restart paths replace the child; it is
    // only killed while this generation still owns the slot.
    if result.is_err() {
        let pid = app.state::<AppState>().epic_dl.lock().ok().and_then(|slot| {
            if slot.active_generation == Some(generation) {
                slot.pid
            } else {
                None
            }
        });
        if let Some(pid) = pid {
            kill_download_tree(pid).await;
        }
    }
    // The job is shared, so only its current owner may empty it. A newer
    // generation taking over mid-monitor keeps its own tree.
    let owns_slot = app
        .state::<AppState>()
        .epic_dl
        .lock()
        .map(|slot| slot.active_generation == Some(generation))
        .unwrap_or(false);
    if owns_slot {
        super::tree::terminate();
    }

    // Release the slot only after this monitor has seen the child exit.
    // An older monitor must not delete a newer transfer's files or resume record.
    let (was_cancelled, was_paused, next) = {
        let state = app.state::<AppState>();
        let mut s = match state.epic_dl.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        let owns_active = s.active.as_deref() == Some(app_name.as_str())
            && s.active_generation == Some(generation);
        if !owns_active {
            return;
        }
        let was_cancelled = s.cancelled;
        let was_paused = s.paused;
        let next = if was_cancelled || !was_paused {
            s.cancelled = false;
            let next = s.queue.pop_front();
            write_queue_snapshot(&s.queue);
            next
        } else {
            None
        };
        s.active = None;
        s.active_generation = None;
        s.pid = None;
        s.active_meta = None;
        (was_cancelled, was_paused, next)
    };
    set_transfer_active(false);

    let stop = if was_cancelled {
        crate::legendary::download_resume::DownloadStop::UserCancel {
            was_installed: game_was_installed(&app_name),
        }
    } else if was_paused {
        crate::legendary::download_resume::DownloadStop::Pause
    } else if result.is_ok() {
        crate::legendary::download_resume::DownloadStop::Success
    } else {
        crate::legendary::download_resume::DownloadStop::Failure
    };
    // The final percentage is the one the Downloads page shows after a restart.
    if last_pct >= 0 {
        crate::legendary::download_resume::save_progress(
            &crate::legendary::download_resume::resumes_path(),
            &app_name,
            last_pct as u8,
            (downloaded_mib * 1024.0 * 1024.0) as u64,
            (total_mib * 1024.0 * 1024.0) as u64,
        );
    }
    // Failure and pause keep the partial folder and the resume record.
    // Only a user cancel of a never-installed game removes them.
    finish_stop(&app, &app_name, stop);

    match stop {
        crate::legendary::download_resume::DownloadStop::Pause => {
            emit_paused(&app, &app_name);
            return;
        }
        crate::legendary::download_resume::DownloadStop::UserCancel { .. } => {
            emit_cancelled(&app, &app_name);
        }
        crate::legendary::download_resume::DownloadStop::Success => {
            let tot_bytes = if total_mib > 0.0 {
                Some((total_mib * 1024.0 * 1024.0) as u64)
            } else {
                None
            };
            // legendary records the bytes this transfer fetched, so a resumed
            // or delta install reports only that part as the installed size.
            // Measure the folder first: the EGL manifest below copies the value.
            let config = crate::legendary::skip::default_config_dir();
            let sized_app = app_name.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                crate::legendary::cache::refresh_installed_size(&config, &sized_app);
            })
            .await;
            // Keep the Epic Games Launcher's own `.item` version in step with the
            // files legendary just wrote; otherwise EGL re-offers the update.
            crate::legendary::cache::sync_egl_manifest_version(
                &crate::legendary::skip::default_config_dir(),
                &app_name,
            );
            emit_progress_full(
                &app, &app_name, 100, true, None, None, None, None, None, None, tot_bytes,
                tot_bytes,
            );
            let settings = crate::load_settings(&app);
            // A desktop shortcut is a Windows shell file (`.lnk`); the Unix
            // builds skip the step instead of logging a failure per install.
            if cfg!(windows) && settings.auto_desktop_shortcut {
                let app_clone = app.clone();
                let app_name_clone = app_name.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                    let _ = crate::legendary::commands::epic_create_desktop_shortcut(
                        app_clone,
                        app_name_clone,
                    )
                    .await;
                });
            }
        }
        crate::legendary::download_resume::DownloadStop::Failure => {
            if let Err(msg) = &result {
                emit_failed(&app, &app_name, msg.clone());
            }
        }
    }
    if let Some(n) = next {
        let next_id = n.app_name.clone();
        if let Err(msg) = start_download_request(&app, n) {
            emit_failed(&app, &next_id, msg);
            pump_queue(&app);
        }
    }
}

/// Starts the next download in the queue (when idle).
pub(super) fn pump_queue(app: &AppHandle) {
    let next = {
        let state = app.state::<AppState>();
        let mut s = match state.epic_dl.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if s.active.is_some() || exclusive_active() {
            return;
        }
        let next = s.queue.pop_front();
        write_queue_snapshot(&s.queue);
        next
    };
    if let Some(q) = next {
        let q_id = q.app_name.clone();
        if let Err(msg) = start_download_request(app, q) {
            emit_failed(app, &q_id, msg);
            pump_queue(app);
        }
    }
}

#[tauri::command]
pub async fn epic_install_game(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    app_name: String,
    install_dir: Option<String>,
) -> Result<String, String> {
    let app_name = app_name.trim().to_string();
    if app_name.is_empty() {
        return Err("@t:dl.nameEmpty".into());
    }
    // A saved tag is not proof that its files are on disk. Filter the inherited
    // set before it becomes a queue entry, so an interrupted optional download
    // cannot make this update fetch it again.
    let bin = resolve_bin(&app)?;
    let config = crate::legendary::skip::default_config_dir();
    let install_tags = match crate::legendary::commands::filter_installed_tags(&bin, &app_name).await
    {
        Some(tags) => tags,
        None => crate::legendary::cache::installed_install_tags(&config, &app_name),
    };
    {
        let s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if s.active.as_ref().is_some_and(|a| a == &app_name)
            || s.queue.iter().any(|q| q.app_name == app_name)
        {
            return Err("@t:dl.alreadyQueued".into());
        }
        if s.active.is_some() || exclusive_active() {
            drop(s);
            let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
            s.queue.push_back(PendingDownload {
                app_name: app_name.clone(),
                install_tags: install_tags.clone(),
                install_dir: install_dir.clone(),
                repair: false,
            });
            write_queue_snapshot(&s.queue);
            drop(s);
            // The queue row is rendered from the queue snapshot. A 0% progress
            // event here would replace the active card with a game that has
            // not started yet.
            return Ok("@t:dl.queuedActive".into());
        }
    }
    start_download_with_tags(&app, app_name, install_tags, install_dir)
}

#[tauri::command]
pub async fn epic_repair_game(app: AppHandle, app_name: String) -> Result<String, String> {
    let app_name = app_name.trim().to_string();
    if app_name.is_empty() {
        return Err("@t:dl.nameEmpty".into());
    }
    if any_download_in_flight(&app) {
        return Err("@t:dl.anotherActive".into());
    }
    let config = crate::legendary::skip::default_config_dir();
    let Some(installed) = crate::legendary::cache::read_installed(&config)
        .into_iter()
        .find(|game| game.app_name == app_name)
    else {
        return Err("@t:dl.notInstalled".into());
    };
    // Repair the tags this install actually has, plus the required set: a
    // broken selective install then gains its missing core files instead of
    // repairing only the optional packs. Tags whose group is not on disk are
    // dropped, so a stale optional pack is not downloaded again by a repair.
    let bin = resolve_bin(&app)?;
    let selected = crate::legendary::commands::filter_installed_tags(&bin, &app_name)
        .await
        .unwrap_or_else(|| installed.install_tags.clone());
    let install_tags = crate::legendary::sdl::expand_selected(&app_name, selected);
    let base = std::path::Path::new(installed.install_path.trim())
        .parent()
        .map(|path| path.to_string_lossy().to_string());
    start_download_request(
        &app,
        PendingDownload {
            app_name,
            install_tags,
            install_dir: base,
            repair: true,
        },
    )
}

#[tauri::command]
pub async fn epic_install_with_options(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    app_name: String,
    install_tags: Vec<String>,
    dlc_app_ids: Vec<String>,
    install_dir: Option<String>,
) -> Result<String, String> {
    let app_name = app_name.trim().to_string();
    if app_name.is_empty() {
        return Err("@t:dl.nameEmpty".into());
    }

    // An active transfer gets the base first: legendary refuses a DLC whose
    // base game has no record yet ("Base game ... is not installed").
    {
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if s.active.as_ref().is_some_and(|a| a == &app_name)
            || s.queue.iter().any(|q| q.app_name == app_name)
        {
            return Err("@t:dl.alreadyQueued".into());
        }
        if s.active.is_some() || exclusive_active() {
            s.queue.push_back(PendingDownload {
                app_name: app_name.clone(),
                install_tags,
                install_dir: install_dir.clone(),
                repair: false,
            });
            for dlc_id in dlc_app_ids {
                let dlc_trimmed = dlc_id.trim().to_string();
                if !dlc_trimmed.is_empty()
                    && dlc_trimmed != app_name
                    && !s.queue.iter().any(|q| q.app_name == dlc_trimmed)
                    && s.active.as_deref() != Some(&dlc_trimmed)
                {
                    s.queue.push_back(PendingDownload {
                        app_name: dlc_trimmed,
                        install_tags: Vec::new(),
                        install_dir: install_dir.clone(),
                        repair: false,
                    });
                }
            }
            write_queue_snapshot(&s.queue);
            return Ok("@t:dl.queuedWithDlc".into());
        }
    }

    // No active transfer: start the base first. Queueing its DLCs before the
    // start left them behind with no base record when the spawn failed, and
    // legendary then refused every one of them.
    let started =
        start_download_with_tags(&app, app_name.clone(), install_tags, install_dir.clone())?;
    if started != "@t:dl.started" {
        return Ok(started);
    }
    // The base owns the slot now, so its DLCs wait behind it. A lock failure
    // here must not report the started base as failed: the player can queue the
    // DLCs from the same dialog again.
    if let Ok(mut s) = state.epic_dl.lock() {
        for dlc_id in dlc_app_ids {
            let dlc_trimmed = dlc_id.trim().to_string();
            if !dlc_trimmed.is_empty()
                && dlc_trimmed != app_name
                && !s.queue.iter().any(|q| q.app_name == dlc_trimmed)
                && s.active.as_deref() != Some(&dlc_trimmed)
            {
                s.queue.push_back(PendingDownload {
                    app_name: dlc_trimmed,
                    install_tags: Vec::new(),
                    install_dir: install_dir.clone(),
                    repair: false,
                });
            }
        }
        write_queue_snapshot(&s.queue);
    }
    Ok(started)
}

/// An unfinished install that still has files on disk.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumableDownload {
    pub app_name: String,
    pub install_dir: String,
    pub install_tags: Vec<String>,
    pub repair: bool,
    /// Last percentage legendary reported before the transfer stopped.
    pub progress: u8,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}

/// Unfinished installs to show after a launcher restart, when the in-memory
/// queue is gone. An installed game is never listed, even if an old record
/// survived a crash between the commit line and the final cleanup.
#[tauri::command]
pub fn epic_resumable_downloads() -> Vec<ResumableDownload> {
    let config = crate::legendary::skip::default_config_dir();
    let installed: std::collections::HashSet<String> =
        crate::legendary::cache::read_installed(&config)
            .into_iter()
            .map(|game| game.app_name)
            .collect();
    crate::legendary::download_resume::load_all(
        &crate::legendary::download_resume::resumes_path(),
    )
    .into_values()
    .filter(|record| !installed.contains(&record.app_name))
    .filter_map(|record| {
        let install_dir = record.install_dir?;
        if install_dir.trim().is_empty() {
            return None;
        }
        Some(ResumableDownload {
            app_name: record.app_name,
            install_dir,
            install_tags: record.install_tags,
            repair: record.repair,
            progress: record.progress,
            downloaded_bytes: record.downloaded_bytes,
            total_bytes: record.total_bytes,
        })
    })
    .collect()
}

/// The folder a paused/crashed transfer already writes to. The install dialog
/// uses it as the default so an explicit confirm cannot move a partial install
/// to another drive.
#[tauri::command]
pub fn epic_pending_install_dir(app_name: String) -> Option<String> {
    crate::legendary::download_resume::load_one(
        &crate::legendary::download_resume::resumes_path(),
        &app_name,
    )
    .and_then(|record| record.install_dir)
}

/// Restores the last active download after the launcher process was restarted.
#[tauri::command]
pub async fn epic_resume_pending_download(app: AppHandle) -> Result<String, String> {
    let path = pending_download_path();
    let pending = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<PendingDownload>(&text).ok());
    let next = {
        let state = app.state::<AppState>();
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if s.queue.is_empty() {
            s.queue = read_queue_snapshot();
        }
        if s.active.is_some() || exclusive_active() {
            return Ok("@t:dl.alreadyQueued".into());
        }
        if pending.is_none() {
            let next = s.queue.pop_front();
            write_queue_snapshot(&s.queue);
            next
        } else {
            None
        }
    };
    if pending.is_none() {
        return match next {
            Some(mut request) => {
                filter_repair_request(&app, &mut request).await;
                start_download_request(&app, request)
            }
            None => Ok("@t:dl.noPending".into()),
        };
    }
    let mut request = pending.unwrap();
    filter_repair_request(&app, &mut request).await;
    start_download_request(&app, request)
}

#[tauri::command]
pub async fn epic_cancel_download(app: AppHandle, app_name: String) -> Result<String, String> {
    let pid = {
        let state = app.state::<AppState>();
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if s.active.as_ref().is_some_and(|a| a == &app_name) {
            s.cancelled = true;
            s.paused = false;
            s.pid.take()
        } else if s.queue.iter().any(|q| q.app_name == app_name) {
            s.queue.retain(|q| q.app_name != app_name);
            write_queue_snapshot(&s.queue);
            drop(s);
            // Cancelling a queued partial install is a real cancel, not just a
            // queue removal: drop its resume record and never-installed files.
            finish_stop(
                &app,
                &app_name,
                crate::legendary::download_resume::DownloadStop::UserCancel {
                    was_installed: game_was_installed(&app_name),
                },
            );
            emit_cancelled(&app, &app_name);
            // With no active transfer the next waiting game can start now.
            pump_queue(&app);
            return Ok("@t:dl.removedFromQueue".into());
        } else if has_resume_record(&app_name) {
            // Real user cancel before the in-memory id was rebound (launcher
            // restart). A crash never reaches this command, so the resume record
            // and partial files stay until the user actually cancels.
            drop(s);
            finish_stop(
                &app,
                &app_name,
                crate::legendary::download_resume::DownloadStop::UserCancel {
                    was_installed: game_was_installed(&app_name),
                },
            );
            emit_cancelled(&app, &app_name);
            // A paused transfer releases its slot when cancelled, so a game
            // queued behind it must not stay parked.
            pump_queue(&app);
            return Ok("@t:dl.cancelled".into());
        } else {
            return Err("@t:dl.noActive".into());
        }
    };
    // The monitor applies the cancel plan after the child exits. Cleaning up
    // here would delete `.egstore` before that exit is classified, and a
    // mismatched id would wipe a different game's resume record.
    if let Some(pid) = pid {
        kill_download_tree(pid).await;
    }
    Ok("@t:dl.cancelled".into())
}

#[tauri::command]
pub async fn epic_pause_download(
    state: tauri::State<'_, AppState>,
    app_name: String,
) -> Result<String, String> {
    let pid = {
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if s.active.as_ref().is_some_and(|a| a == &app_name) {
            s.paused = true;
            s.pid.take()
        } else {
            return Err("@t:dl.notActive".into());
        }
    };
    if let Some(p) = pid {
        kill_download_tree(p).await;
    }
    Ok("@t:dl.paused".into())
}

#[tauri::command]
pub async fn epic_resume_download(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    app_name: String,
) -> Result<String, String> {
    let mut request = remembered_request(&app_name, None);
    filter_repair_request(&app, &mut request).await;
    // Pause terminates the child asynchronously. Wait for its monitor to
    // release the active slot before starting the replacement process.
    for _ in 0..40 {
        let waiting = {
            let s = state.epic_dl.lock().map_err(|e| e.to_string())?;
            s.active.as_deref() == Some(app_name.as_str()) && s.paused
        };
        if !waiting {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    {
        let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
        if let Some(active) = s.active.as_deref() {
            // The same game is already starting or running: the click is a
            // duplicate from a row that has not heard the first progress event
            // yet, not a reason to refuse.
            if active == app_name.as_str() {
                return Ok("@t:dl.alreadyQueued".into());
            }
            return Err("@t:dl.anotherActive".into());
        }
        if exclusive_active() {
            return Err("@t:dl.anotherActive".into());
        }
        s.paused = false;
    }
    start_download_request(&app, request)
}

#[tauri::command]
pub async fn epic_reorder_queue(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    app_name: String,
    action: String,
) -> Result<DlQueueStatus, String> {
    if action == "now" {
        if exclusive_active() {
            return Err("@t:dl.anotherActive".into());
        }
        let (item, prev_pid) = {
            let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
            let idx_opt = s.queue.iter().position(|q| q.app_name == app_name);
            if let Some(idx) = idx_opt {
                let item = s.queue.remove(idx).unwrap();
                let prev_pid = if let Some(curr_active) = s.active.clone() {
                    let pid = s.pid.take();
                    s.paused = true;
                    let active_request = remembered_request(&curr_active, s.active_meta.as_ref());
                    s.queue.push_front(active_request);
                    write_queue_snapshot(&s.queue);
                    pid
                } else {
                    None
                };
                (Some(item), prev_pid)
            } else {
                (None, None)
            }
        };
        if let Some(p) = prev_pid {
            kill_download_tree(p).await;
        }
        write_queue_snapshot(&state.epic_dl.lock().map_err(|e| e.to_string())?.queue);
        if let Some(item) = item {
            for _ in 0..40 {
                let waiting = state
                    .epic_dl
                    .lock()
                    .map(|s| s.active.is_some())
                    .unwrap_or(false);
                if !waiting {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            if let Err(error) = start_download_request(&app, item.clone()) {
                let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
                s.queue.push_front(item);
                // The replaced transfer was paused only for this handoff. Leaving
                // the flag set parked both games when the old process needed more
                // than the two-second wait, so release it and let the queue run.
                s.paused = false;
                write_queue_snapshot(&s.queue);
                drop(s);
                pump_queue(&app);
                return Err(error);
            }
        }
        let s2 = state.epic_dl.lock().map_err(|e| e.to_string())?;
        return Ok(DlQueueStatus {
            active: s2.active.clone(),
            is_paused: s2.paused,
            queue: queue_names(&s2.queue),
        });
    }

    let mut s = state.epic_dl.lock().map_err(|e| e.to_string())?;
    let idx_opt = s.queue.iter().position(|q| q.app_name == app_name);
    let mut removed = false;

    match action.as_str() {
        "up" => {
            if let Some(idx) = idx_opt {
                if idx > 0 {
                    s.queue.swap(idx, idx - 1);
                }
            }
        }
        "down" => {
            if let Some(idx) = idx_opt {
                if idx + 1 < s.queue.len() {
                    s.queue.swap(idx, idx + 1);
                }
            }
        }
        "top" => {
            if let Some(idx) = idx_opt {
                let item = s.queue.remove(idx).unwrap();
                s.queue.push_front(item);
            }
        }
        "remove" => {
            if let Some(idx) = idx_opt {
                s.queue.remove(idx);
                removed = true;
            }
        }
        _ => return Err("@t:dl.invalidAction".into()),
    }

    write_queue_snapshot(&s.queue);
    let status = DlQueueStatus {
        active: s.active.clone(),
        is_paused: s.paused,
        queue: queue_names(&s.queue),
    };
    let idle = s.active.is_none();
    drop(s);
    if removed && idle {
        // Removing the only waiting row while a paused transfer owns no slot
        // leaves the queue free to start its next game.
        pump_queue(&app);
        let s2 = state.epic_dl.lock().map_err(|e| e.to_string())?;
        return Ok(DlQueueStatus {
            active: s2.active.clone(),
            is_paused: s2.paused,
            queue: queue_names(&s2.queue),
        });
    }
    Ok(status)
}

#[tauri::command]
pub fn epic_get_queue(state: tauri::State<'_, AppState>) -> Result<DlQueueStatus, String> {
    let s = state.epic_dl.lock().map_err(|e| e.to_string())?;
    Ok(DlQueueStatus {
        active: s.active.clone(),
        is_paused: s.paused,
        queue: queue_names(&s.queue),
    })
}
