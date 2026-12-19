//! GOG game download, update, and transfer management via `gogdl` CLI.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{command, AppHandle, Emitter};
use tokio::io::{AsyncRead, AsyncReadExt};

use super::cache::{
    load_installed_games, locate_game_folder, save_installed_games, scan_gog_info,
};
use super::cmd_error;
use super::models::GogInstalledInfo;
use super::paths::{
    ensure_binary, gogdl_config_root, gogdl_manifest_path, legacy_gogdl_manifest_path,
    migrate_legacy_manifest,
};

/// gogdl's progress thread keeps printing the same counters when its workers
/// wedge, so a repeated line is not movement. Same window as the other stores.
const STALL_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// Before the progress bar starts gogdl only fetches build data. Complete
/// silence for this long is a dead request, not a slow disk.
const STARTUP_STALL: Duration = Duration::from_secs(10 * 60);
/// At the very end gogdl applies patches and removes old files.
const FINALIZE_STALL: Duration = Duration::from_secs(15 * 60);
/// How often the reader checks the activity clock while no line arrives.
const STALL_POLL: Duration = Duration::from_secs(15);

#[derive(Default)]
pub struct GogDlState {
    pub active_game_id: Option<String>,
    pub child_pid: Option<u32>,
    pub paused: bool,
    /// Set by the cancel command so the monitor does not also report the
    /// process exit as a failure.
    pub cancelled: bool,
    /// A verify, import, move or uninstall owns the slot without being a
    /// resumable download; pause/cancel must not target it.
    pub maintenance: bool,
}

pub static GOG_DL_STATE: Mutex<Option<GogDlState>> = Mutex::new(None);

/// One transfer the launcher can offer again after a restart. gogdl resumes
/// from the files already on disk, so the record only needs the arguments.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GogResumableTransfer {
    pub game_id: String,
    pub install_path: String,
    pub language: Option<String>,
    pub with_dlcs: bool,
    pub dlc_ids: Vec<String>,
    pub started_at: u64,
}

fn resumable_path(app: &AppHandle) -> PathBuf {
    super::paths::gog_config_dir(app).join("active_transfer.json")
}

fn save_resumable(app: &AppHandle, transfer: &GogResumableTransfer) {
    let Ok(json) = serde_json::to_string_pretty(transfer) else {
        return;
    };
    let _ = std::fs::write(resumable_path(app), json);
}

fn clear_resumable(app: &AppHandle) {
    let _ = std::fs::remove_file(resumable_path(app));
}

fn load_resumable(app: &AppHandle) -> Option<GogResumableTransfer> {
    let text = std::fs::read_to_string(resumable_path(app)).ok()?;
    serde_json::from_str(&text).ok()
}

/// Releases a maintenance slot when its operation returns or its task ends.
#[derive(Debug)]
struct GogMaintenance {
    id: String,
}

impl Drop for GogMaintenance {
    fn drop(&mut self) {
        let mut guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if guard
            .as_ref()
            .is_some_and(|st| st.maintenance && st.active_game_id.as_deref() == Some(self.id.as_str()))
        {
            *guard = None;
        }
    }
}

/// Releases a claimed download slot if the command fails before the monitor
/// task takes ownership of it.
struct GogInstallClaim {
    id: String,
    armed: bool,
}

impl Drop for GogInstallClaim {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if guard
            .as_ref()
            .is_some_and(|st| !st.maintenance && st.active_game_id.as_deref() == Some(self.id.as_str()))
        {
            *guard = None;
        }
    }
}

/// Claims the single GOG slot for a non-download operation so a verify, move,
/// import or uninstall cannot race a download or another maintenance job.
fn claim_gog_maintenance(composite_id: &str, busy_error: &str) -> Result<GogMaintenance, String> {
    let mut guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
    if guard
        .as_ref()
        .is_some_and(|st| st.active_game_id.is_some())
    {
        return Err(busy_error.to_string());
    }
    *guard = Some(GogDlState {
        active_game_id: Some(composite_id.to_string()),
        child_pid: None,
        paused: false,
        cancelled: false,
        maintenance: true,
    });
    Ok(GogMaintenance {
        id: composite_id.to_string(),
    })
}

/// True while the user has this transfer paused; a suspended process emits no
/// progress and must not be mistaken for a stalled one.
fn download_paused(composite_id: &str) -> bool {
    GOG_DL_STATE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|state| {
            state.active_game_id.as_deref() == Some(composite_id) && state.paused
        })
}

/// True once the cancel command marked this transfer stopped; buffered stderr
/// lines must not emit progress after the cancelled event.
fn download_cancelled(composite_id: &str) -> bool {
    GOG_DL_STATE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .is_some_and(|state| {
            state.active_game_id.as_deref() == Some(composite_id) && state.cancelled
        })
}

/// Ends a gogdl process; the tree flag matters if it ever starts a helper.
async fn kill_gogdl(pid: u32) {
    #[cfg(windows)]
    {
        let mut kill_cmd = tokio::process::Command::new("taskkill");
        kill_cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        kill_cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = kill_cmd.output().await;
    }
    #[cfg(unix)]
    {
        // gogdl runs in its own process group, so this reaches its workers.
        // It also owns a 1 GiB shared-memory segment; its SIGTERM handler
        // unlinks it, while SIGKILL leaves it in /dev/shm. A stopped (paused)
        // process needs SIGCONT before it can run that handler.
        let group = format!("-{pid}");
        let _ = tokio::process::Command::new("kill")
            .args(["-CONT", &group])
            .output()
            .await;
        let _ = tokio::process::Command::new("kill")
            .args(["-TERM", &group])
            .output()
            .await;
        tokio::time::sleep(Duration::from_millis(2000)).await;
        let _ = tokio::process::Command::new("kill")
            .args(["-KILL", &group])
            .output()
            .await;
    }
}

#[derive(serde::Serialize, Clone)]
struct DlProgressPayload {
    id: String,
    progress: i32,
    done: bool,
    speed: String,
    #[serde(rename = "speedBytes")]
    speed_bytes: u64,
    #[serde(rename = "diskSpeed")]
    disk_speed: String,
    #[serde(rename = "diskBytes")]
    disk_bytes: u64,
    eta: String,
    #[serde(rename = "downloadedBytes")]
    downloaded_bytes: Option<u64>,
    #[serde(rename = "totalBytes")]
    total_bytes: Option<u64>,
}

#[derive(serde::Serialize, Clone)]
struct DlCancelledPayload {
    id: String,
}

#[derive(serde::Serialize, Clone)]
struct DlFailedPayload {
    id: String,
    message: String,
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct VerifyProgressPayload {
    id: String,
    current: u64,
    total: u64,
    percent: f64,
    speed: String,
    detail: String,
}

#[derive(serde::Serialize, Clone)]
struct VerifyCompletePayload {
    id: String,
    success: bool,
    message: String,
}

/// Helper for reading CRLF and CR-terminated lines from child stderr streams.
struct CrlfLines<R> {
    reader: R,
    buf: Vec<u8>,
    pending: Vec<u8>,
}

impl<R: AsyncRead + Unpin> CrlfLines<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            buf: vec![0u8; 4096],
            pending: Vec::new(),
        }
    }

    async fn next_line(&mut self) -> Option<String> {
        loop {
            if let Some(pos) = self.pending.iter().position(|&b| b == b'\n' || b == b'\r') {
                let line_bytes: Vec<u8> = self.pending.drain(..pos).collect();
                if !self.pending.is_empty() {
                    let next = self.pending[0];
                    if next == b'\n' || next == b'\r' {
                        self.pending.remove(0);
                    }
                }
                let s = String::from_utf8_lossy(&line_bytes).trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
                continue;
            }

            match self.reader.read(&mut self.buf).await {
                Ok(0) => {
                    if !self.pending.is_empty() {
                        let s = String::from_utf8_lossy(&self.pending).trim().to_string();
                        self.pending.clear();
                        if !s.is_empty() {
                            return Some(s);
                        }
                    }
                    return None;
                }
                Ok(n) => {
                    self.pending.extend_from_slice(&self.buf[..n]);
                }
                Err(_) => return None,
            }
        }
    }
}

/// Raw percentage from a `= Progress: 45.20` line. The watchdog needs the
/// fraction; the UI rounds it.
fn parse_progress_value(line: &str) -> Option<f64> {
    let idx = line.find("Progress:")? + "Progress:".len();
    let rest = line[idx..].trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '.'))?;
    if end == 0 {
        return None;
    }
    rest[..end].parse().ok()
}

/// Parses progress percentage from `= Progress: 45.20%` lines.
fn parse_progress(line: &str) -> Option<i32> {
    Some((parse_progress_value(line)?.round() as i32).clamp(0, 100))
}

/// Written and total bytes from the `written/total` pair after the percentage.
fn parse_progress_sizes(line: &str) -> Option<(u64, u64)> {
    let idx = line.find("Progress:")? + "Progress:".len();
    let sizes = line[idx..].split_whitespace().nth(1)?;
    let (done, total) = sizes.split_once('/')?;
    Some((
        done.trim().trim_end_matches(',').parse().ok()?,
        total.trim().trim_end_matches(',').parse().ok()?,
    ))
}

/// Bytes already written, used to tell movement from a repeated progress line.
fn parse_written_bytes(line: &str) -> Option<u64> {
    parse_progress_sizes(line).map(|(done, _)| done)
}

/// Parses ETA string from `ETA: 00:02:30` lines.
fn parse_eta(line: &str) -> Option<String> {
    let idx = line.find("ETA:")? + "ETA:".len();
    let rest = line[idx..].trim();
    let end = rest
        .find(|c: char| c == ' ' || c == ',' || c == '\t')
        .unwrap_or(rest.len());
    let eta = rest[..end].trim();
    if !eta.is_empty() {
        Some(eta.to_string())
    } else {
        None
    }
}

/// Turns the last informative gogdl lines into a message the user can act on.
/// "exited with code 1" alone says nothing about a full disk or a dead session.
fn failure_text(tail: &VecDeque<String>, code: Option<i32>) -> String {
    let joined = tail
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join("\n")
        .to_lowercase();
    if joined.contains("no space left")
        || joined.contains("disk full")
        || joined.contains("notenoughspace")
        || (joined.contains("not enough") && joined.contains("space"))
    {
        return "@t:dl.diskFull".to_string();
    }
    if joined.contains("permission denied")
        || joined.contains("permissionerror")
        || joined.contains("access is denied")
        || joined.contains("read-only file system")
    {
        return "@t:dl.permissionDenied".to_string();
    }
    if let Some(line) = tail.iter().rev().find_map(|line| {
        let low = line.to_lowercase();
        let cause = low.contains("error") || low.contains("failed") || low.contains("exception");
        (cause && !line.trim().is_empty()).then(|| line.trim().to_string())
    }) {
        return line;
    }
    match code {
        Some(code) => format!("gogdl exited with code {code}"),
        None => "gogdl stopped".to_string(),
    }
}

/// Parses speed value from `+ Download - 25.40 MiB/s` or `+ Disk - 15.20 MiB/s` lines.
fn parse_speed(line: &str, keyword: &str) -> Option<(String, u64)> {
    let idx = line.find(keyword)? + keyword.len();
    let rest = line[idx..].trim_start();
    let clean = rest.trim_start_matches('-').trim_start();
    // The slash belongs to the unit (`MiB/s`); only a parenthesis or comma
    // starts the next field.
    let end = clean
        .find(|c: char| c == '(' || c == ',')
        .unwrap_or(clean.len());
    let part = clean[..end].trim();
    if part.is_empty() {
        return None;
    }

    let tokens: Vec<&str> = part.split_whitespace().collect();
    if tokens.len() < 2 {
        return None;
    }
    let num = tokens[0].parse::<f64>().ok()?;
    let unit = tokens[1].to_lowercase();
    // gogdl may log cumulative sizes (`Downloaded: 1.2 GiB`); only a rate is
    // a speed, otherwise the card would show that size as the live rate.
    if !unit.contains("/s") {
        return None;
    }
    let bytes = if unit.starts_with("gib") || unit.starts_with("gb") {
        (num * 1024.0 * 1024.0 * 1024.0) as u64
    } else if unit.starts_with("mib") || unit.starts_with("mb") {
        (num * 1024.0 * 1024.0) as u64
    } else if unit.starts_with("kib") || unit.starts_with("kb") {
        (num * 1024.0) as u64
    } else {
        num as u64
    };

    Some((part.to_string(), bytes))
}

/// The base folder for GOG games: Settings first, then `<home>/Games/GOG`.
fn default_install_base(app: &AppHandle) -> PathBuf {
    crate::load_settings(app)
        .gog_install_dir
        .filter(|path| !path.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("."))
                .join("Games")
                .join("GOG")
        })
}

/// Initiates downloading and installing a GOG game.
#[command]
pub async fn gog_install_game(
    app: AppHandle,
    game_id: String,
    install_path: Option<String>,
    language: Option<String>,
    with_dlcs: Option<bool>,
    dlc_ids: Option<Vec<String>>,
) -> Result<(), String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");

    // One gogdl at a time. A second start would replace the state, and the
    // first monitor would then drop its completion without recording the
    // install, so the next launch would download the same game again. Claim
    // the slot in the same lock so two callers cannot both pass the check.
    {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if state_guard
            .as_ref()
            .is_some_and(|st| st.active_game_id.is_some())
        {
            return Err("@t:dl.anotherActive".into());
        }
        *state_guard = Some(GogDlState {
            active_game_id: Some(composite_id.clone()),
            child_pid: None,
            paused: false,
            cancelled: false,
            maintenance: false,
        });
    }
    let mut claim = GogInstallClaim {
        id: composite_id.clone(),
        armed: true,
    };
    let bin_path = match ensure_binary(&app).await {
        Ok(path) => path,
        Err(e) => {
            let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
            if state_guard
                .as_ref()
                .is_some_and(|st| st.active_game_id.as_deref() == Some(composite_id.as_str()))
            {
                *state_guard = None;
            }
            return Err(cmd_error(e));
        }
    };
    // gogdl needs a plaintext auth file; the vault stays sealed and this
    // private temporary copy is removed when the monitor task ends.
    let runtime_auth = super::paths::runtime_auth_file(&app)?;
    let auth_path = runtime_auth.path().to_path_buf();

    // gogdl's `download` appends the game's own install folder to `--path`;
    // `update` takes the game folder as-is. A fresh install therefore passes
    // the base, while an update uses the recorded folder.
    let installed = load_installed_games(&app);
    // The picker wins; an update without one keeps the language the game was
    // installed with. No stored language means gogdl's own default.
    let language = language
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            installed
                .get(&clean_id)
                .map(|info| info.language.trim().to_string())
                .filter(|value| !value.is_empty())
        });
    let picked = install_path
        .filter(|path| !path.trim().is_empty())
        .map(PathBuf::from);
    // A caller that already points at the game folder (a stale record or an
    // older dialog) must not get another folder appended.
    let picked_is_game = picked
        .as_ref()
        .is_some_and(|path| path.join(format!("goggame-{clean_id}.info")).is_file());
    let is_update = installed.contains_key(&clean_id) || picked_is_game;
    // Add-on ids are product ids; anything else never reaches the CLI.
    let dlc_ids: Vec<String> = dlc_ids
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty() && id.chars().all(|c| c.is_ascii_digit()))
        .collect();
    if !dlc_ids.is_empty() && !is_update {
        return Err("@t:dl.notInstalled".to_string());
    }
    let install_base = default_install_base(&app);
    let target_dir = if let Some(existing) = installed.get(&clean_id) {
        let candidate = picked
            .clone()
            .unwrap_or_else(|| PathBuf::from(existing.install_path.trim()));
        // A record written before gogdl's append was understood points one
        // level above the game folder; heal it here too.
        locate_game_folder(&candidate, &clean_id).unwrap_or(candidate)
    } else if let Some(picked) = picked {
        picked
    } else {
        install_base.clone()
    };
    // A fresh `download` takes the base folder and creates the game's own
    // folder inside it, so the base itself is a valid target. An update writes
    // the game folder directly, which must not be the install root. Both must
    // stay clear of system roots and user folders.
    let safe_target = if is_update {
        crate::legendary::transfers::is_safe_game_dir(&target_dir, &install_base)
    } else {
        crate::legendary::transfers::is_safe_install_base(&target_dir)
    };
    if !safe_target {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if state_guard
            .as_ref()
            .is_some_and(|state| state.active_game_id.as_deref() == Some(composite_id.as_str()))
        {
            *state_guard = None;
        }
        return Err(format!(
            "@t:move.unsafeTarget\u{1f}{}",
            target_dir.display()
        ));
    }
    // gogdl keeps one manifest per game for update diffs. A fresh install
    // starts without one: a stale manifest would make gogdl report "Nothing
    // to do" for files the user already deleted. An update keeps it, copying
    // the pre-launcher manifest on the first run after this change.
    if is_update {
        migrate_legacy_manifest(&app, &clean_id);
    } else {
        let _ = std::fs::remove_file(gogdl_manifest_path(&app, &clean_id));
        if let Some(legacy) = legacy_gogdl_manifest_path(&clean_id) {
            let _ = std::fs::remove_file(legacy);
        }
    }
    let gogdl_config = gogdl_config_root(&app);
    let _ = tokio::fs::create_dir_all(&target_dir).await;
    // Keep the arguments on disk until the transfer either lands or is
    // cancelled; a restart then offers it again and gogdl resumes the files.
    save_resumable(
        &app,
        &GogResumableTransfer {
            game_id: composite_id.clone(),
            install_path: target_dir.to_string_lossy().to_string(),
            language: language.clone(),
            with_dlcs: with_dlcs.unwrap_or(false),
            dlc_ids: dlc_ids.clone(),
            started_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_secs())
                .unwrap_or(0),
        },
    );

    let _ = app.emit(
        "download-progress",
        DlProgressPayload {
            id: composite_id.clone(),
            progress: 0,
            done: false,
            speed: "0 B/s".to_string(),
            speed_bytes: 0,
            disk_speed: "0 B/s".to_string(),
            disk_bytes: 0,
            eta: "--".to_string(),
            downloaded_bytes: Some(0),
            total_bytes: None,
        },
    );

    let app_clone = app.clone();
    let comp_id_clone = composite_id.clone();
    let clean_id_clone = clean_id.clone();
    let target_dir_clone = target_dir.clone();
    let language_clone = language.clone();
    let dlc_ids_clone = dlc_ids.clone();
    let with_dlcs = with_dlcs.unwrap_or(false);
    // Same network profile as Epic: gogdl takes the worker count directly.
    let workers = crate::profile_workers(crate::load_settings(&app).network_profile.as_deref());

    tokio::spawn(async move {
        // Keep the plaintext token file alive until gogdl exits.
        let _keep_auth = runtime_auth;
        // A paused transfer releases the sleep request until it resumes.
        let mut awake = Some(crate::keep_awake::keep_awake());
        let mut cmd = tokio::process::Command::new(&bin_path);
        cmd.arg("--auth-config-path")
            .arg(&auth_path)
            .arg(if is_update { "update" } else { "download" })
            .arg(&clean_id_clone)
            .arg("--path")
            .arg(&target_dir_clone)
            .arg("--platform")
            .arg("windows");
        if let Some(lang) = &language_clone {
            cmd.arg("--lang").arg(lang);
        }
        if !dlc_ids_clone.is_empty() {
            cmd.arg("--dlc-only")
                .arg("--dlcs")
                .arg(dlc_ids_clone.join(","));
        } else if with_dlcs {
            cmd.arg("--with-dlcs");
        }
        cmd.env("GOGDL_CONFIG_PATH", &gogdl_config)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // gogdl uses requests, so the shared cap proxy covers its downloads.
        crate::download_limit::configure_child(&mut cmd);
        if let Some(workers) = workers {
            cmd.arg("--max-workers").arg(workers);
        }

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

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                // A stale active_game_id would make every later gogdl action
                // report "another download is running".
                let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
                if state_guard
                    .as_ref()
                    .is_some_and(|st| st.active_game_id.as_deref() == Some(&comp_id_clone))
                {
                    *state_guard = None;
                }
                drop(state_guard);
                // Nothing was written, so do not offer a stale resume row.
                clear_resumable(&app_clone);
                let _ = app_clone.emit(
                    "download-failed",
                    DlFailedPayload {
                        id: comp_id_clone,
                        message: e.to_string(),
                    },
                );
                return;
            }
        };

        if let Some(pid) = child.id() {
            // The user can cancel between the state claim and this spawn; the
            // pid has to be seen by that cancel, or the process keeps writing.
            let cancelled_before_pid = {
                let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
                match state_guard.as_mut() {
                    Some(st) if st.active_game_id.as_deref() == Some(&composite_id) => {
                        if st.cancelled {
                            true
                        } else {
                            st.child_pid = Some(pid);
                            false
                        }
                    }
                    _ => false,
                }
            };
            if cancelled_before_pid {
                kill_gogdl(pid).await;
                let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
                if state_guard.as_ref().is_some_and(|st| {
                    st.active_game_id.as_deref() == Some(comp_id_clone.as_str()) && st.cancelled
                }) {
                    *state_guard = None;
                }
                drop(state_guard);
                clear_resumable(&app_clone);
                return;
            }
        }

        let stderr = child.stderr.take();
        // Drain stdout too: gogdl prints the disk-space refusal there, and an
        // unread pipe can block the child once its buffer fills.
        let mut stdout_pipe = child.stdout.take();
        let stdout_task = tokio::spawn(async move {
            let mut text = String::new();
            if let Some(stdout) = stdout_pipe.as_mut() {
                let mut lines = CrlfLines::new(stdout);
                while let Some(line) = lines.next_line().await {
                    if text.len() < 8192 {
                        text.push_str(&line);
                        text.push('\n');
                    }
                }
            }
            text
        });
        let mut last_emit = Instant::now();
        let mut last_progress = 0i32;
        let mut current_speed = "0 B/s".to_string();
        let mut current_speed_bytes = 0u64;
        let mut current_disk_speed = "0 B/s".to_string();
        let mut current_disk_bytes = 0u64;
        let mut current_eta = "--".to_string();
        let mut current_downloaded: Option<u64> = None;
        let mut current_total: Option<u64> = None;
        // Progress lines churn once a second; keep the last few informative
        // lines so a failure can name its cause instead of an exit code.
        let mut tail: VecDeque<String> = VecDeque::with_capacity(40);
        let mut stalled = false;

        if let Some(err_stream) = stderr {
            let mut lines = CrlfLines::new(err_stream);
            let mut last_line = Instant::now();
            let mut last_moved = Instant::now();
            let mut last_pct: Option<f64> = None;
            let mut last_bytes: Option<u64> = None;
            loop {
                if download_cancelled(&comp_id_clone) {
                    break;
                }
                let line = match tokio::time::timeout(STALL_POLL, lines.next_line()).await {
                    Ok(Some(line)) => line,
                    Ok(None) => break,
                    Err(_) => {
                        let now = Instant::now();
                        if download_cancelled(&comp_id_clone) {
                            break;
                        }
                        // A paused transfer is not stalled; restart both
                        // clocks so resuming gets a fresh window, and let the
                        // machine sleep while nothing is moving.
                        if download_paused(&comp_id_clone) {
                            awake = None;
                            last_line = now;
                            last_moved = now;
                            continue;
                        }
                        if awake.is_none() {
                            awake = Some(crate::keep_awake::keep_awake());
                        }
                        let (since, limit) = if last_pct.is_none() {
                            (now.saturating_duration_since(last_line), STARTUP_STALL)
                        } else if last_pct.is_some_and(|pct| pct >= 99.0) {
                            (now.saturating_duration_since(last_moved), FINALIZE_STALL)
                        } else {
                            (now.saturating_duration_since(last_moved), STALL_TIMEOUT)
                        };
                        if since >= limit {
                            if let Some(pid) = child.id() {
                                kill_gogdl(pid).await;
                            }
                            stalled = true;
                            break;
                        }
                        continue;
                    }
                };
                if download_cancelled(&comp_id_clone) {
                    break;
                }
                // Lines buffered before the suspend must not unfreeze the
                // paused numbers or restart the speed after the pause event.
                if download_paused(&comp_id_clone) {
                    continue;
                }
                last_line = Instant::now();
                // The progress thread repeats the same counters while workers
                // are stuck, so movement means either the fraction or the
                // written byte count changed.
                if let Some(pct) = parse_progress_value(&line) {
                    let sizes = parse_progress_sizes(&line);
                    let bytes = sizes.map(|(done, _)| done);
                    current_downloaded = sizes.map(|(done, _)| done);
                    current_total = sizes.map(|(_, total)| total);
                    let moved = last_pct.is_none()
                        || last_pct != Some(pct)
                        || last_bytes.is_some_and(|prev| bytes.is_some_and(|b| b != prev));
                    if moved {
                        last_moved = Instant::now();
                    }
                    last_pct = Some(pct);
                    if let Some(b) = bytes {
                        last_bytes = Some(b);
                    }
                }
                let mut dirty = false;
                let mut informative = true;

                if let Some(p) = parse_progress(&line) {
                    informative = false;
                    if p != last_progress {
                        last_progress = p;
                        dirty = true;
                    }
                }
                if let Some(eta) = parse_eta(&line) {
                    informative = false;
                    current_eta = eta;
                    dirty = true;
                }
                if let Some((sp_str, bytes)) = parse_speed(&line, "Download") {
                    informative = false;
                    current_speed = sp_str;
                    current_speed_bytes = bytes;
                    dirty = true;
                }
                if let Some((disk_str, bytes)) = parse_speed(&line, "Disk") {
                    informative = false;
                    current_disk_speed = disk_str;
                    current_disk_bytes = bytes;
                    dirty = true;
                }
                // The second counter line repeats every second with the first.
                if line.trim_start().starts_with("= Downloaded:") {
                    informative = false;
                }
                if informative && !line.trim().is_empty() {
                    if tail.len() >= 40 {
                        tail.pop_front();
                    }
                    tail.push_back(line.clone());
                }

                // Throttle UI emits to 250ms to prevent DOM thrashing
                if dirty && last_emit.elapsed().as_millis() >= 250 {
                    last_emit = Instant::now();
                    let _ = app_clone.emit(
                        "download-progress",
                        DlProgressPayload {
                            id: comp_id_clone.clone(),
                            progress: last_progress,
                            done: false,
                            speed: current_speed.clone(),
                            speed_bytes: current_speed_bytes,
                            disk_speed: current_disk_speed.clone(),
                            disk_bytes: current_disk_bytes,
                            eta: current_eta.clone(),
                            downloaded_bytes: current_downloaded,
                            total_bytes: current_total,
                        },
                    );
                }
            }
        }

        // The stderr pipe closes before the process exits; a killed transfer
        // must not leave the monitor waiting on a process that ignored the
        // first kill.
        let status: Result<std::process::ExitStatus, String> =
            match tokio::time::timeout(Duration::from_secs(30), child.wait()).await {
                Ok(Ok(status)) => Ok(status),
                Ok(Err(error)) => Err(error.to_string()),
                Err(_) => Err("gogdl did not exit".to_string()),
            };
        let (owns_state, was_cancelled) = {
            let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
            let owns = state_guard
                .as_ref()
                .is_some_and(|st| st.active_game_id.as_deref() == Some(comp_id_clone.as_str()));
            let cancelled = owns && state_guard.as_ref().is_some_and(|st| st.cancelled);
            if owns {
                *state_guard = None;
            }
            (owns, cancelled)
        };
        // A newer attempt may already own the state; an old monitor must not
        // clear it or report a stale failure over the new row.
        if !owns_state {
            return;
        }
        let stdout_text = tokio::time::timeout(Duration::from_secs(5), stdout_task)
            .await
            .ok()
            .and_then(|task| task.ok())
            .unwrap_or_default();
        for line in stdout_text.lines() {
            if tail.len() >= 40 {
                tail.pop_front();
            }
            tail.push_back(line.trim().to_string());
        }

        match status {
            Ok(s) if s.success() => {
                // gogdl put the files in `<target>/<install folder>` for a
                // fresh download and directly in `<target>` for an update.
                let actual_dir = locate_game_folder(&target_dir_clone, &clean_id_clone)
                    .unwrap_or_else(|| target_dir_clone.clone());
                let mut installed_map = load_installed_games(&app_clone);
                let mut info =
                    scan_gog_info(&actual_dir, &clean_id_clone).unwrap_or(GogInstalledInfo {
                        game_id: clean_id_clone.clone(),
                        title: clean_id_clone.clone(),
                        install_path: actual_dir.to_string_lossy().to_string(),
                        version: "1.0.0".to_string(),
                        install_size: 0,
                        executable: None,
                        build_id: String::new(),
                        language: String::new(),
                    });
                if let Some(lang) = &language_clone {
                    info.language = lang.clone();
                }
                // Keep GOG Galaxy's registry entry in step so the official client
                // does not offer the update we just installed. Best effort.
                super::galaxy::sync_galaxy_version(&clean_id_clone, &info.version, &info.build_id);
                // Freshly installed build is up to date: refresh the update cache.
                super::updates::store_installed_build(
                    &app_clone,
                    &clean_id_clone,
                    &info.build_id,
                    &info.version,
                );
                installed_map.insert(clean_id_clone.clone(), info);
                let _ = save_installed_games(&app_clone, &installed_map);
                clear_resumable(&app_clone);
                // A cancel already removed the row and told the user it stopped;
                // a late completion must not resurrect it.
                if was_cancelled {
                    return;
                }
                let lines: Vec<String> = tail.iter().cloned().collect();
                crate::download_log::append(&app_clone, &comp_id_clone, &Ok(()), &lines);

                let _ = app_clone.emit(
                    "download-progress",
                    DlProgressPayload {
                        id: comp_id_clone,
                        progress: 100,
                        done: true,
                        speed: "0 B/s".to_string(),
                        speed_bytes: 0,
                        disk_speed: "0 B/s".to_string(),
                        disk_bytes: 0,
                        eta: "0s".to_string(),
                        downloaded_bytes: None,
                        total_bytes: None,
                    },
                );
            }
            Ok(s) => {
                if was_cancelled {
                    return;
                }
                let message = if stalled {
                    "@t:dl.stalled".to_string()
                } else {
                    failure_text(&tail, s.code())
                };
                let lines: Vec<String> = tail.iter().cloned().collect();
                crate::download_log::append(
                    &app_clone,
                    &comp_id_clone,
                    &Err(message.clone()),
                    &lines,
                );
                let _ = app_clone.emit(
                    "download-failed",
                    DlFailedPayload {
                        id: comp_id_clone,
                        message,
                    },
                );
            }
            Err(e) => {
                if was_cancelled {
                    return;
                }
                let message = if stalled {
                    "@t:dl.stalled".to_string()
                } else if tail.is_empty() {
                    e
                } else {
                    failure_text(&tail, None)
                };
                let lines: Vec<String> = tail.iter().cloned().collect();
                crate::download_log::append(
                    &app_clone,
                    &comp_id_clone,
                    &Err(message.clone()),
                    &lines,
                );
                let _ = app_clone.emit(
                    "download-failed",
                    DlFailedPayload {
                        id: comp_id_clone,
                        message,
                    },
                );
            }
        }
    });

    // The monitor task now owns the slot until the transfer stops.
    claim.armed = false;
    Ok(())
}

/// Cancels an in-progress GOG download.
#[command]
pub async fn gog_cancel_download(app: AppHandle, game_id: String) -> Result<(), String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");

    // Set the flag before the kill: the monitor can see the process exit the
    // moment taskkill lands, and it must already know this was a cancel.
    // The state stays until the monitor reaps the exit.
    // Claim the slot in the same lock so a maintenance job cannot slip in
    // between this check and the kill.
    let pid_to_kill = {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(st) = state_guard.as_mut() else {
            return Err("@t:dl.noActive".to_string());
        };
        if st.active_game_id.as_deref() != Some(composite_id.as_str()) || st.maintenance {
            return Err("@t:dl.noActive".to_string());
        }
        st.cancelled = true;
        st.child_pid.take()
    };

    if let Some(pid) = pid_to_kill {
        kill_gogdl(pid).await;
    }
    // Release the single slot now: the monitor may never run again after the
    // kill, and a queued game must be allowed to start.
    {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if state_guard
            .as_ref()
            .is_some_and(|state| state.active_game_id.as_deref() == Some(composite_id.as_str()))
        {
            *state_guard = None;
        }
    }

    clear_resumable(&app);
    let _ = app.emit(
        "download-cancelled",
        DlCancelledPayload { id: composite_id },
    );

    Ok(())
}

fn gog_pid_for(composite_id: &str) -> Option<(u32, bool)> {
    let state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let st = state_guard.as_ref()?;
    if st.active_game_id.as_deref() != Some(composite_id) || st.maintenance {
        return None;
    }
    Some((st.child_pid?, st.paused))
}

/// Pauses an in-progress GOG download by suspending the gogdl process tree.
#[command]
pub async fn gog_pause_download(app: AppHandle, game_id: String) -> Result<String, String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let (pid, already) =
        gog_pid_for(&composite_id).ok_or_else(|| "@t:gog.notDownloading".to_string())?;
    if already {
        return Ok("@t:dl.paused".to_string());
    }
    #[cfg(windows)]
    super::win_job::suspend_tree(pid)?;
    #[cfg(unix)]
    {
        let status = tokio::process::Command::new("kill")
            .args(["-STOP", &format!("-{pid}")])
            .status()
            .await
            .map_err(|e| format!("@t:err.io\u{1f}{e}"))?;
        if !status.success() {
            return Err(format!(
                "@t:err.commandFailed\u{1f}{}\u{1f}kill -STOP",
                status.code().unwrap_or(-1)
            ));
        }
    }
    {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut st) = *state_guard {
            if st.active_game_id.as_deref() == Some(composite_id.as_str()) {
                st.paused = true;
            }
        }
    }
    let _ = app.emit("download-paused", DlCancelledPayload { id: composite_id });
    Ok("@t:dl.paused".to_string())
}

/// Resumes a paused GOG download.
#[command]
pub async fn gog_resume_download(app: AppHandle, game_id: String) -> Result<String, String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let (pid, paused) =
        gog_pid_for(&composite_id).ok_or_else(|| "@t:gog.notDownloading".to_string())?;
    if !paused {
        return Ok("@t:dl.resumed".to_string());
    }
    #[cfg(windows)]
    super::win_job::resume_tree(pid)?;
    #[cfg(unix)]
    {
        let status = tokio::process::Command::new("kill")
            .args(["-CONT", &format!("-{pid}")])
            .status()
            .await
            .map_err(|e| format!("@t:err.io\u{1f}{e}"))?;
        if !status.success() {
            return Err(format!(
                "@t:err.commandFailed\u{1f}{}\u{1f}kill -CONT",
                status.code().unwrap_or(-1)
            ));
        }
    }
    {
        let mut state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut st) = *state_guard {
            if st.active_game_id.as_deref() == Some(composite_id.as_str()) {
                st.paused = false;
            }
        }
    }
    let _ = app.emit("download-resumed", DlCancelledPayload { id: composite_id });
    Ok("@t:dl.resumed".to_string())
}

/// Helper to calculate directory size iteratively.
pub fn calculate_dir_size(root: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        total = total.saturating_add(meta.len());
                    } else if meta.is_dir() {
                        stack.push(entry.path());
                    }
                }
            }
        }
    }
    total
}

/// True while a GOG transfer owns the single download slot.
pub fn transfer_active() -> bool {
    let guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
    guard
        .as_ref()
        .is_some_and(|state| state.active_game_id.is_some())
}

/// True when the folder carries a GOG marker for a different product. Such a
/// folder is a wrong pick, not an install of the requested id.
fn folder_has_foreign_gog_marker(target: &Path, game_id: &str) -> bool {
    let requested = format!("goggame-{game_id}.info");
    let Ok(entries) = std::fs::read_dir(target) else {
        return false;
    };
    entries.flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().to_string();
        name.starts_with("goggame-") && name.ends_with(".info") && name != requested
    })
}

/// Helper to scan for the best main executable in a game directory if not in goggame-*.info.
pub fn find_fallback_exe(dir: &Path) -> Option<String> {
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut candidates: Vec<String> = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                if let Some(ext) = p.extension() {
                    if ext.eq_ignore_ascii_case("exe") {
                        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                            let lower = name.to_ascii_lowercase();
                            if !lower.starts_with("unins")
                                && !lower.starts_with("crash")
                                && !lower.starts_with("unitycrash")
                                && !lower.contains("redist")
                            {
                                candidates.push(name.to_string());
                            }
                        }
                    }
                }
            }
        }
        if let Some(first) = candidates.into_iter().next() {
            return Some(first);
        }
    }
    None
}

/// An unfinished GOG transfer to offer after a launcher restart.
#[command]
pub fn gog_resumable_download(app: AppHandle) -> Option<GogResumableTransfer> {
    let transfer = load_resumable(&app)?;
    let clean = transfer
        .game_id
        .strip_prefix("gog::")
        .unwrap_or(&transfer.game_id);
    if load_installed_games(&app).contains_key(clean) {
        // A completion that raced the app exit left the record behind.
        clear_resumable(&app);
        return None;
    }
    Some(transfer)
}

/// Forgets an interrupted transfer without touching the files on disk.
#[command]
pub fn gog_clear_resumable(app: AppHandle) {
    clear_resumable(&app);
}

/// Restarts the saved transfer; gogdl verifies and continues existing files.
#[command]
pub async fn gog_resume_install(app: AppHandle) -> Result<(), String> {
    let Some(transfer) = gog_resumable_download(app.clone()) else {
        return Err("@t:gog.notDownloading".to_string());
    };
    gog_install_game(
        app,
        transfer.game_id,
        Some(transfer.install_path),
        transfer.language,
        Some(transfer.with_dlcs),
        Some(transfer.dlc_ids),
    )
    .await
}

/// Uninstalls an installed GOG game. Stops any running instance, removes the
/// folder, and removes the game entry from `installed.json`.
///
/// A folder that survives the delete keeps its record: the game stays visible
/// and the next attempt can retry, instead of leaving orphaned files no store
/// lists any more.
#[command]
pub async fn gog_uninstall_game(app: AppHandle, game_id: String) -> Result<String, String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let _slot = claim_gog_maintenance(&composite_id, "@t:dl.anotherActive")?;

    // Terminate running instance if any
    let _ = super::launcher::gog_stop_game(app.clone(), composite_id).await;

    let mut installed_map = load_installed_games(&app);
    let info = installed_map
        .remove(&clean_id)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;

    let recorded = PathBuf::from(info.install_path.trim());
    let target = locate_game_folder(&recorded, &clean_id).unwrap_or_else(|| recorded.clone());
    let leftover = || format!("@t:dl.uninstallLeftFiles\u{1f}{}", target.display());
    if target.is_dir() {
        // The game's own marker proves the folder belongs to this id. Deleting
        // one without it could remove a shared base directory; leave the
        // record alone so the player is told where the files are.
        let owns_info = target.join(format!("goggame-{clean_id}.info")).is_file();
        if !owns_info
            || !crate::legendary::transfers::is_safe_game_dir(&target, &default_install_base(&app))
        {
            return Err(leftover());
        }
        let target_clone = target.clone();
        let removed = tokio::task::spawn_blocking(move || {
            crate::legendary::transfers::force_remove_dir_all(&target_clone).is_ok()
        })
        .await
        .unwrap_or(false);
        if !removed || target.exists() {
            return Err(leftover());
        }
        if target != recorded {
            // A legacy record pointed at the parent; drop it when empty.
            let _ = std::fs::remove_dir(&recorded);
        }
    }

    // Without the manifest a reinstall downloads every file; with it gogdl
    // says "Nothing to do" for the folder this uninstall just removed.
    let _ = std::fs::remove_file(gogdl_manifest_path(&app, &clean_id));
    if let Some(legacy) = legacy_gogdl_manifest_path(&clean_id) {
        let _ = std::fs::remove_file(legacy);
    }

    // Drop GOG Galaxy's registry entry as well, otherwise the official client
    // keeps showing a broken install (same reason we delete Epic `.item`s).
    super::galaxy::remove_galaxy_registry(&clean_id);

    save_installed_games(&app, &installed_map).map_err(|e| format!("@t:err.io\u{1f}{e}"))?;

    Ok(format!("@t:dl.uninstalled\u{1f}{}", info.title))
}

/// Imports an existing local GOG game installation into `installed.json`.
#[command]
pub async fn gog_import_game(
    app: AppHandle,
    game_id: String,
    install_path: String,
) -> Result<GogInstalledInfo, String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let _slot = claim_gog_maintenance(&composite_id, "@t:dl.anotherActive")?;
    let picked = PathBuf::from(install_path.trim());
    if !picked.is_dir() {
        return Err("@t:settings.importInstalledMissing".to_string());
    }
    // A parent that contains the game's folder is a common picker mistake.
    let target = locate_game_folder(&picked, &clean_id).unwrap_or(picked);

    // A marker from another product means the wrong folder was picked; do not
    // register it under the requested id.
    if folder_has_foreign_gog_marker(&target, &clean_id) {
        return Err("@t:dl.notInstalled".to_string());
    }
    let marker = target.join(format!("goggame-{clean_id}.info"));
    let mut info = if marker.is_file() {
        scan_gog_info(&target, &clean_id).ok_or_else(|| "@t:dl.notInstalled".to_string())?
    } else {
        GogInstalledInfo {
            game_id: clean_id.clone(),
            title: clean_id.clone(),
            install_path: target.to_string_lossy().to_string(),
            version: "1.0.0".to_string(),
            install_size: 0,
            executable: None,
            build_id: String::new(),
            language: String::new(),
        }
    };

    if info.executable.is_none() {
        info.executable = find_fallback_exe(&target);
    }
    info.install_size = calculate_dir_size(&target);

    let mut installed_map = load_installed_games(&app);
    installed_map.insert(clean_id, info.clone());
    save_installed_games(&app, &installed_map).map_err(|e| format!("@t:err.io\u{1f}{e}"))?;

    Ok(info)
}

/// Moves an installed GOG game folder and updates the GOG install record. The
/// move engine owns the copy, journal and safe-path checks; GOG only differs in
/// where its record lives and that it has no external CLI to update.
#[command]
pub async fn gog_move_game(
    app: AppHandle,
    app_name: String,
    target_base_path: String,
) -> Result<crate::legendary::move_game::MoveGameResult, String> {
    let clean_id = app_name.trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");
    let _slot = claim_gog_maintenance(&composite_id, "@t:move.gameDownloading")?;
    if !load_installed_games(&app).contains_key(&clean_id) {
        return Err(format!("@t:move.noInstallRecord\u{1f}{app_name}"));
    }
    let config = super::paths::gog_config_dir(&app);
    let registry_id = clean_id.clone();
    let handle = app.clone();
    let result = crate::legendary::move_game::move_game_folder_record(
        app,
        &config,
        app_name,
        target_base_path,
        crate::legendary::move_game::MoveRecord::Gog,
    )
    .await?;
    if result.success {
        if let Some(info) = load_installed_games(&handle).get(&registry_id) {
            super::galaxy::sync_galaxy_install(info);
        }
    }
    Ok(result)
}

/// Verifies and repairs an installed GOG game through `gogdl repair`.
#[command]
pub async fn gog_verify_game(app: AppHandle, game_id: String) -> Result<(), String> {
    let clean_id = game_id.trim().trim_start_matches("gog::").to_string();
    let composite_id = format!("gog::{clean_id}");

    {
        let state_guard = GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner());
        if state_guard
            .as_ref()
            .and_then(|s| s.active_game_id.as_deref())
            .is_some()
        {
            return Err("@t:gog.verifyBusy".to_string());
        }
    }

    let installed_map = load_installed_games(&app);
    let info = installed_map
        .get(&clean_id)
        .ok_or_else(|| "@t:dl.notInstalled".to_string())?;
    let target_dir = PathBuf::from(info.install_path.trim());
    if !target_dir.is_dir() {
        return Err("@t:settings.importInstalledMissing".to_string());
    }
    // Repair the depots of the language the game was installed with.
    let language = info.language.trim().to_string();

    let bin_path = ensure_binary(&app).await.map_err(cmd_error)?;
    let runtime_auth = super::paths::runtime_auth_file(&app)?;
    let auth_path = runtime_auth.path().to_path_buf();
    // Verify reads the stored manifest; copy a pre-launcher one on first use.
    migrate_legacy_manifest(&app, &clean_id);
    let gogdl_config = gogdl_config_root(&app);
    // A repair may download missing files through the same worker pool.
    let workers = crate::profile_workers(crate::load_settings(&app).network_profile.as_deref());
    // Claim the slot for the whole task: another download or maintenance job
    // must not rewrite files or installed.json while verify repairs them.
    let slot = claim_gog_maintenance(&composite_id, "@t:gog.verifyBusy")?;
    let app_clone = app.clone();
    let id_clone = composite_id.clone();
    let clean_clone = clean_id.clone();
    let target_clone = target_dir.clone();

    tokio::spawn(async move {
        let _slot = slot;
        // Keep the plaintext token file alive until gogdl exits.
        let _keep_auth = runtime_auth;
        // A repair that downloads missing files is still a transfer.
        let _awake = crate::keep_awake::keep_awake();
        let mut cmd = tokio::process::Command::new(&bin_path);
        cmd.arg("--auth-config-path")
            .arg(&auth_path)
            .arg("repair")
            .arg(&clean_clone)
            .arg("--path")
            .arg(&target_clone)
            .arg("--platform")
            .arg("windows");
        if !language.is_empty() {
            cmd.arg("--lang").arg(&language);
        }
        if let Some(workers) = workers {
            cmd.arg("--max-workers").arg(workers);
        }
        cmd.env("GOGDL_CONFIG_PATH", &gogdl_config)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        // A repair can download missing files, so it shares the same cap.
        crate::download_limit::configure_child(&mut cmd);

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

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                let _ = app_clone.emit(
                    "verify-complete",
                    VerifyCompletePayload {
                        id: id_clone,
                        success: false,
                        message: e.to_string(),
                    },
                );
                return;
            }
        };

        let stderr = child.stderr.take();
        // gogdl prints a disk-space refusal on stdout; drain the pipe so it
        // cannot block and so the failure can name the cause.
        let mut stdout_pipe = child.stdout.take();
        let stdout_task = tokio::spawn(async move {
            let mut text = String::new();
            if let Some(stdout) = stdout_pipe.as_mut() {
                let mut lines = CrlfLines::new(stdout);
                while let Some(line) = lines.next_line().await {
                    if text.len() < 8192 {
                        text.push_str(&line);
                        text.push('\n');
                    }
                }
            }
            text
        });
        let mut last_progress = 0i32;
        let mut last_moved = Instant::now();
        let mut last_pct: Option<f64> = None;
        let mut last_bytes: Option<u64> = None;
        let mut tail: VecDeque<String> = VecDeque::with_capacity(40);
        let mut stalled = false;
        if let Some(err_stream) = stderr {
            let mut lines = CrlfLines::new(err_stream);
            loop {
                let line = match tokio::time::timeout(STALL_POLL, lines.next_line()).await {
                    Ok(Some(line)) => line,
                    Ok(None) => break,
                    Err(_) => {
                        // Hashing before the progress bar starts is silent on
                        // purpose; only a repair that showed progress can stall.
                        if let Some(pct) = last_pct {
                            let limit = if pct >= 99.0 {
                                FINALIZE_STALL
                            } else {
                                STALL_TIMEOUT
                            };
                            if last_moved.elapsed() >= limit {
                                if let Some(pid) = child.id() {
                                    kill_gogdl(pid).await;
                                }
                                stalled = true;
                                break;
                            }
                        }
                        continue;
                    }
                };
                let mut informative = true;
                if let Some(pct) = parse_progress_value(&line) {
                    informative = false;
                    let bytes = parse_written_bytes(&line);
                    let moved = last_pct.is_none()
                        || last_pct != Some(pct)
                        || last_bytes.is_some_and(|prev| bytes.is_some_and(|b| b != prev));
                    if moved {
                        last_moved = Instant::now();
                    }
                    last_pct = Some(pct);
                    if let Some(b) = bytes {
                        last_bytes = Some(b);
                    }
                }
                if let Some(p) = parse_progress(&line) {
                    if p != last_progress {
                        last_progress = p;
                        let _ = app_clone.emit(
                            "verify-progress",
                            VerifyProgressPayload {
                                id: id_clone.clone(),
                                current: p as u64,
                                total: 100,
                                percent: p as f64,
                                speed: String::new(),
                                detail: format!("{p}%"),
                            },
                        );
                    }
                }
                if parse_eta(&line).is_some()
                    || parse_speed(&line, "Download").is_some()
                    || parse_speed(&line, "Disk").is_some()
                    || line.trim_start().starts_with("= Downloaded:")
                {
                    informative = false;
                }
                if informative && !line.trim().is_empty() {
                    if tail.len() >= 40 {
                        tail.pop_front();
                    }
                    tail.push_back(line.clone());
                }
            }
        }
        let stdout_text = tokio::time::timeout(Duration::from_secs(5), stdout_task)
            .await
            .ok()
            .and_then(|task| task.ok())
            .unwrap_or_default();
        for line in stdout_text.lines() {
            if tail.len() >= 40 {
                tail.pop_front();
            }
            tail.push_back(line.trim().to_string());
        }

        let status: Result<std::process::ExitStatus, String> =
            match tokio::time::timeout(Duration::from_secs(30), child.wait()).await {
                Ok(Ok(status)) => Ok(status),
                Ok(Err(error)) => Err(error.to_string()),
                Err(_) => Err("gogdl did not exit".to_string()),
            };
        // A kill can race a completion that already wrote its result.
        let succeeded = matches!(&status, Ok(status) if status.success());
        if stalled && !succeeded {
            let _ = app_clone.emit(
                "verify-complete",
                VerifyCompletePayload {
                    id: id_clone,
                    success: false,
                    message: "@t:dl.stalled".to_string(),
                },
            );
            return;
        }
        match status {
            Ok(status) if status.success() => {
                let _ = app_clone.emit(
                    "verify-complete",
                    VerifyCompletePayload {
                        id: id_clone,
                        success: true,
                        message: "@t:verify.success".to_string(),
                    },
                );
            }
            Ok(status) => {
                let _ = app_clone.emit(
                    "verify-complete",
                    VerifyCompletePayload {
                        id: id_clone,
                        success: false,
                        message: failure_text(&tail, status.code()),
                    },
                );
            }
            Err(error) => {
                let message = if tail.is_empty() {
                    error
                } else {
                    failure_text(&tail, None)
                };
                let _ = app_clone.emit(
                    "verify-complete",
                    VerifyCompletePayload {
                        id: id_clone,
                        success: false,
                        message,
                    },
                );
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};

    #[test]
    fn a_folder_with_another_gog_marker_is_rejected() {
        let dir = std::env::temp_dir().join(format!("efxlve_gog_marker_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("goggame-111.info"), "{}").unwrap();
        assert!(folder_has_foreign_gog_marker(&dir, "222"));
        assert!(!folder_has_foreign_gog_marker(&dir, "111"));
        fs::write(dir.join("goggame-222.info"), "{}").unwrap();
        // A shared base with two products is not a single game folder.
        assert!(folder_has_foreign_gog_marker(&dir, "222"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn speed_parser_ignores_cumulative_sizes() {
        assert_eq!(
            parse_speed("+ Download\t- 12.50 MiB/s", "Download"),
            Some(("12.50 MiB/s".to_string(), 13_107_200))
        );
        // A size, not a rate: the card must not show "1.20 GiB" as the speed.
        assert_eq!(parse_speed("Downloaded: 1.20 GiB", "Download"), None);
        assert_eq!(parse_speed("= Progress: 10.00%", "Download"), None);
    }

    #[test]
    fn progress_and_eta_lines_parse() {
        assert_eq!(
            parse_progress("[Progress] = Progress: 42.13% (123/456)"),
            Some(42)
        );
        assert_eq!(parse_eta("ETA: 00:01:22, speed 4 MiB/s"), Some("00:01:22".into()));

        // The watchdog compares the unrounded fraction and the byte counter.
        let line = "INFO [PROGRESS]:\t = Progress: 42.13 123456/456789, Running for: 00:01:23";
        assert_eq!(parse_progress_value(line), Some(42.13));
        assert_eq!(parse_progress_sizes(line), Some((123_456, 456_789)));
        assert_eq!(parse_written_bytes(line), Some(123_456));
        assert_eq!(
            parse_written_bytes("[Progress] = Progress: 42.13% (123/456)"),
            None
        );
    }

    #[test]
    fn slot_claims_exclude_other_jobs_and_releases_on_drop() {
        let slot = claim_gog_maintenance("gog::111", "busy").expect("first claim");
        assert_eq!(
            claim_gog_maintenance("gog::222", "busy").unwrap_err(),
            "busy"
        );
        assert!(transfer_active());
        drop(slot);
        assert!(!transfer_active());
        let next = claim_gog_maintenance("gog::222", "busy").expect("reclaimed");
        assert_eq!(next.id, "gog::222");
        drop(next);
        assert!(GOG_DL_STATE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_none());

        // A download claim released before the monitor starts frees the slot.
        *GOG_DL_STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(GogDlState {
            active_game_id: Some("gog::111".into()),
            maintenance: false,
            ..Default::default()
        });
        let claim = GogInstallClaim {
            id: "gog::111".into(),
            armed: true,
        };
        drop(claim);
        assert!(!transfer_active());
    }

    #[test]
    fn a_failed_transfer_names_its_cause() {
        let mut full = VecDeque::new();
        full.push_back("Starting download".to_string());
        full.push_back("ERROR: Not enough space available".to_string());
        assert_eq!(failure_text(&full, Some(1)), "@t:dl.diskFull");
        let mut full_error = VecDeque::new();
        full_error.push_back("NotEnoughSpaceError: 4 GiB needed".to_string());
        assert_eq!(failure_text(&full_error, Some(1)), "@t:dl.diskFull");

        let mut denied = VecDeque::new();
        denied.push_back("Permission denied while writing chunk".to_string());
        assert_eq!(failure_text(&denied, Some(1)), "@t:dl.permissionDenied");

        let mut auth = VecDeque::new();
        auth.push_back("ERROR: Not logged in".to_string());
        assert_eq!(failure_text(&auth, Some(1)), "ERROR: Not logged in");

        assert_eq!(
            failure_text(&VecDeque::new(), Some(2)),
            "gogdl exited with code 2"
        );
        assert_eq!(failure_text(&VecDeque::new(), None), "gogdl stopped");
    }

    #[test]
    fn test_calculate_dir_size() {
        let temp = std::env::temp_dir().join("efxlve_test_dir_size");
        let _ = fs::remove_dir_all(&temp);
        fs::create_dir_all(&temp).unwrap();
        let sub = temp.join("sub");
        fs::create_dir_all(&sub).unwrap();

        fs::write(temp.join("file1.bin"), b"12345").unwrap(); // 5 bytes
        fs::write(sub.join("file2.bin"), b"1234567").unwrap(); // 7 bytes

        let total = calculate_dir_size(&temp);
        assert_eq!(total, 12);

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_find_fallback_exe() {
        let temp = std::env::temp_dir().join("efxlve_test_fallback_exe");
        let _ = fs::remove_dir_all(&temp);
        fs::create_dir_all(&temp).unwrap();

        // Create unins000.exe and Game.exe
        File::create(temp.join("unins000.exe")).unwrap();
        File::create(temp.join("Game.exe")).unwrap();

        let found = find_fallback_exe(&temp);
        assert_eq!(found.as_deref(), Some("Game.exe"));

        let _ = fs::remove_dir_all(&temp);
    }

}
