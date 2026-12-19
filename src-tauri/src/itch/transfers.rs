//! itch.io installs, updates, uninstalls and launches.
//!
//! Downloads are driven by butlerd (`Install.Queue` + `Install.Perform`), so
//! the launcher never re-implements wharf patching or installer extraction.
//! The frontend gets percentage/speed/ETA through `itch-progress` events.
//!
//! Launching is intentionally direct: `Launch.GetTargets` resolves the real
//! executable in the cave, then the launcher starts it as a child so its
//! existing process overlay and playtime plumbing work. The `Launch` RPC (with
//! prerequisites and manifest actions) can be added later for titles that need
//! it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::task::JoinHandle;

use super::accounts;
use super::daemon::{Butlerd, ItchState};
use super::library;

#[derive(Debug, Clone)]
struct UploadChoice {
    value: Value,
    size: i64,
    platform: String,
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Bool(value) => *value,
        Value::String(value) => !value.is_empty(),
        Value::Number(number) => number.as_i64().map(|n| n != 0).unwrap_or(true),
        Value::Null => false,
        _ => true,
    }
}

fn host_platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "osx"
    } else {
        "linux"
    }
}

fn platform_key(requested: Option<&str>) -> &'static str {
    match requested {
        Some("windows") | Some("Windows") => "windows",
        Some("linux") | Some("Linux") => "linux",
        Some("osx") | Some("macos") | Some("macOS") => "osx",
        _ => host_platform(),
    }
}

fn channel_platform(upload: &Value) -> Option<&'static str> {
    let platforms = upload.get("platforms")?.as_object()?;
    ["windows", "linux", "osx"]
        .into_iter()
        .find(|key| platforms.get(*key).map(truthy).unwrap_or(false))
}

fn pick_upload(uploads: &[Value], platform: &str) -> Result<UploadChoice, String> {
    let mut candidates: Vec<UploadChoice> = uploads
        .iter()
        .filter_map(|upload| {
            let platforms = upload.get("platforms")?;
            let matches = platforms
                .get(platform)
                .map(truthy)
                .unwrap_or(false);
            if !matches {
                return None;
            }
            Some(UploadChoice {
                value: upload.clone(),
                size: upload.get("size").and_then(Value::as_i64).unwrap_or(0),
                platform: platform.to_string(),
            })
        })
        .collect();
    candidates.sort_by(|a, b| b.size.cmp(&a.size));
    candidates.into_iter().next().ok_or_else(|| {
        format!("this itch.io game has no {platform} build")
    })
}

async fn upload_choice(
    client: &Butlerd,
    game_id: i64,
    platform: &str,
) -> Result<(Value, UploadChoice), String> {
    let result = client
        .call_timeout(
            "Fetch.GameUploads",
            json!({ "gameId": game_id, "fresh": true }),
            Duration::from_secs(60),
        )
        .await?;
    let uploads = result
        .get("uploads")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let choice = pick_upload(&uploads, platform)?;
    Ok((result, choice))
}

async fn fetch_game(client: &Butlerd, game_id: i64) -> Result<Value, String> {
    let result = client
        .call_timeout(
            "Fetch.Game",
            json!({ "gameId": game_id, "fresh": true }),
            Duration::from_secs(30),
        )
        .await?;
    result
        .get("game")
        .cloned()
        .ok_or_else(|| "itch.io did not return the game".to_string())
}

fn install_root(app: &AppHandle, override_path: Option<String>) -> PathBuf {
    let chosen = override_path
        .filter(|path| !path.trim().is_empty())
        .or_else(|| crate::load_settings(app).itch_install_dir)
        .unwrap_or_else(|| super::itch_default_install_dir());
    PathBuf::from(chosen)
}

pub(crate) async fn ensure_location(client: &Butlerd, root: &PathBuf) -> Result<String, String> {
    if let Err(error) = std::fs::create_dir_all(root) {
        return Err(format!("could not create {}: {error}", root.display()));
    }
    let root_text = root.to_string_lossy().to_string();
    let list = client
        .call_timeout("Install.Locations.List", json!({}), Duration::from_secs(30))
        .await?;
    if let Some(location) = list
        .get("installLocations")
        .and_then(Value::as_array)
        .and_then(|items| {
            items.iter().find(|item| {
                item.get("path")
                    .and_then(Value::as_str)
                    .map(|path| path.eq_ignore_ascii_case(&root_text))
                    .unwrap_or(false)
            })
        })
    {
        if let Some(id) = location.get("id").and_then(Value::as_str) {
            return Ok(id.to_string());
        }
    }
    let added = client
        .call_timeout(
            "Install.Locations.Add",
            json!({ "path": root_text }),
            Duration::from_secs(30),
        )
        .await?;
    added
        .get("installLocation")
        .and_then(|location| location.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "butlerd could not register the install location".to_string())
}

fn progress_task(app: AppHandle, client: &Butlerd, id: String) -> JoinHandle<()> {
    let mut events = client.subscribe();
    tokio::spawn(async move {
        let mut total = 0_i64;
        while let Ok((method, params)) = events.recv().await {
            match method.as_str() {
                "TaskStarted" => {
                    total = params
                        .get("totalSize")
                        .and_then(Value::as_i64)
                        .unwrap_or(total);
                    let _ = app.emit(
                        "itch-progress",
                        json!({
                            "id": id,
                            "percent": 0.0,
                            "downloaded": 0,
                            "total": total,
                            "speed": 0,
                            "eta": null,
                            "done": false
                        }),
                    );
                }
                "Progress" => {
                    let fraction = params
                        .get("progress")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                        .clamp(0.0, 1.0);
                    let speed = params
                        .get("bps")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                        .max(0.0) as i64;
                    let eta = params.get("eta").and_then(Value::as_f64).map(|e| e as i64);
                    let percent = fraction * 100.0;
                    let downloaded = ((total as f64) * fraction) as i64;
                    let _ = app.emit(
                        "itch-progress",
                        json!({
                            "id": id,
                            "percent": percent,
                            "downloaded": downloaded,
                            "total": total,
                            "speed": speed,
                            "eta": eta,
                            "done": false
                        }),
                    );
                }
                _ => {}
            }
        }
    })
}

fn emit_done(app: &AppHandle, id: &str) {
    let _ = app.emit(
        "itch-progress",
        json!({
            "id": id,
            "percent": 100.0,
            "downloaded": 0,
            "total": 0,
            "speed": 0,
            "eta": null,
            "done": true
        }),
    );
}

async fn cave_facts(
    client: &Butlerd,
    cave_id: &str,
) -> Result<(String, i64, Option<String>, Option<String>), String> {
    let result = client
        .call_timeout(
            "Fetch.Cave",
            json!({ "caveId": cave_id }),
            Duration::from_secs(30),
        )
        .await?;
    let cave = result
        .get("cave")
        .ok_or_else(|| "butlerd could not read the installed cave".to_string())?;
    let install = cave.get("installInfo").cloned().unwrap_or(Value::Null);
    let folder = install
        .get("installFolder")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let size = install
        .get("installedSize")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let upload = cave.get("upload").cloned().unwrap_or(Value::Null);
    let version = upload
        .get("channelName")
        .and_then(Value::as_str)
        .or_else(|| upload.get("displayName").and_then(Value::as_str))
        .map(str::to_string);
    let platform = channel_platform(&upload).map(str::to_string);
    Ok((folder, size, version, platform))
}

pub async fn install(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
    platform: Option<String>,
    path: Option<String>,
) -> Result<String, String> {
    let _slot = state.install.lock().await;
    let client = state.client(&app).await?;
    // Restores the saved profile before any profile-scoped call.
    let _profile_id = accounts::ensure_profile(&app, &client).await?;
    let platform = platform_key(platform.as_deref());
    let game = fetch_game(&client, game_id).await?;
    let (_, upload) = upload_choice(&client, game_id, platform).await?;
    let root = install_root(&app, path);
    let location_id = ensure_location(&client, &root).await?;
    let id = format!("itch::{game_id}");
    let progress = progress_task(app.clone(), &client, id.clone());

    let queued = client
        .call_timeout(
            "Install.Queue",
            json!({
                "game": game,
                "upload": upload.value,
                "installLocationId": location_id,
                "reason": "install"
            }),
            Duration::from_secs(60),
        )
        .await;
    let queued = match queued {
        Ok(value) => value,
        Err(error) => {
            progress.abort();
            return Err(error);
        }
    };
    let Some(task_id) = queued.get("id").and_then(Value::as_str) else {
        progress.abort();
        return Err("butlerd did not queue the install".to_string());
    };
    let task_id = task_id.to_string();
    let staging = queued
        .get("stagingFolder")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    *state.current_task.lock().await = Some(task_id.clone());

    let performed = client
        .call(
            "Install.Perform",
            json!({ "id": task_id, "stagingFolder": staging }),
        )
        .await;
    *state.current_task.lock().await = None;
    progress.abort();
    performed?;

    let cave_id = queued
        .get("caveId")
        .and_then(Value::as_str)
        .or_else(|| queued.get("cave_id").and_then(Value::as_str))
        .ok_or_else(|| "butlerd did not return a cave id".to_string())?
        .to_string();
    let fallback_folder = queued
        .get("installFolder")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let (folder, size, version, installed_platform) = match cave_facts(&client, &cave_id).await {
        Ok(facts) => facts,
        Err(_) => (fallback_folder, upload.size, None, Some(upload.platform)),
    };
    library::record_install(
        &app,
        game_id,
        &cave_id,
        &folder,
        size,
        version,
        installed_platform,
    );
    emit_done(&app, &id);
    Ok(cave_id)
}

/// Imports games the official itch.io app already installed. The chosen folder
/// is registered as an install location, then butlerd rebuilds the caves from
/// the `.itch/receipt.json.gz` files inside it.
pub async fn import_scan(
    app: AppHandle,
    state: State<'_, ItchState>,
    path: String,
) -> Result<usize, String> {
    let _slot = state
        .install
        .try_lock()
        .map_err(|_| "Wait for the active itch.io download to finish.".to_string())?;
    let chosen = PathBuf::from(path.trim());
    if !chosen.is_dir() {
        return Err("the selected itch.io folder does not exist".to_string());
    }
    // The user may pick the itch app's games root or one game folder. A game
    // folder carries a receipt; its parent is the install location to scan.
    let location = if chosen.join(".itch").join("receipt.json.gz").is_file() {
        chosen.parent().unwrap_or(&chosen).to_path_buf()
    } else {
        chosen
    };
    let client = state.client(&app).await?;
    let profile_id = accounts::ensure_profile(&app, &client).await?;
    ensure_location(&client, &location).await?;
    let scan = client
        .call_timeout(
            "Install.Locations.Scan",
            json!({}),
            Duration::from_secs(300),
        )
        .await?;
    let imported = scan
        .get("numImportedItems")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0) as usize;
    // Refresh the cache even when the scan only re-attached an existing cave.
    let _ = library::sync(&app, &client, profile_id).await?;
    Ok(imported)
}

pub async fn update(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    run_cave_operation(app, state, game_id, "update").await
}

/// Re-runs the installed upload into the existing cave. This is the closest
/// butlerd equivalent of a verify/repair: files that are missing or corrupted
/// are replaced from the build.
pub async fn repair(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    run_cave_operation(app, state, game_id, "reinstall").await
}

async fn run_cave_operation(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
    reason: &str,
) -> Result<(), String> {
    let _slot = state.install.lock().await;
    let cave_id = library::cave_id(&app, game_id)
        .ok_or_else(|| "this itch.io game is not installed".to_string())?;
    let client = state.client(&app).await?;
    accounts::ensure_profile(&app, &client).await?;
    let id = format!("itch::{game_id}");
    let progress = progress_task(app.clone(), &client, id.clone());

    let queued = client
        .call_timeout(
            "Install.Queue",
            json!({ "caveId": cave_id, "reason": reason }),
            Duration::from_secs(60),
        )
        .await;
    let queued = match queued {
        Ok(value) => value,
        Err(error) => {
            progress.abort();
            return Err(error);
        }
    };
    let Some(task_id) = queued.get("id").and_then(Value::as_str) else {
        progress.abort();
        return Err("butlerd did not queue the operation".to_string());
    };
    let task_id = task_id.to_string();
    let staging = queued
        .get("stagingFolder")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    *state.current_task.lock().await = Some(task_id.clone());

    let performed = client
        .call(
            "Install.Perform",
            json!({ "id": task_id, "stagingFolder": staging }),
        )
        .await;
    *state.current_task.lock().await = None;
    progress.abort();
    performed?;

    // A transient Fetch.Cave failure must not wipe the install path the cache
    // already knows; the next sync refreshes it.
    if let Ok((folder, size, version, platform)) = cave_facts(&client, &cave_id).await {
        library::record_install(
            &app,
            game_id,
            &cave_id,
            &folder,
            size,
            version,
            platform,
        );
    }
    emit_done(&app, &id);
    Ok(())
}

pub async fn uninstall(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
    delete_files: bool,
) -> Result<(), String> {
    let _slot = state
        .install
        .try_lock()
        .map_err(|_| "Wait for the active itch.io download to finish.".to_string())?;
    let cave_id = library::cave_id(&app, game_id);
    if let Some(cave_id) = cave_id {
        let client = state.client(&app).await?;
        client
            .call_timeout(
                "Uninstall.Perform",
                json!({ "caveId": cave_id, "hard": delete_files }),
                Duration::from_secs(120),
            )
            .await?;
    }
    library::record_uninstall(&app, game_id);
    Ok(())
}

pub async fn cancel(
    app: AppHandle,
    state: State<'_, ItchState>,
) -> Result<(), String> {
    let task = state.current_task.lock().await.clone();
    let Some(task) = task else {
        return Ok(());
    };
    let client = state.client(&app).await?;
    client
        .call_timeout(
            "Install.Cancel",
            json!({ "id": task }),
            Duration::from_secs(30),
        )
        .await?;
    Ok(())
}

pub async fn check_updates(
    app: AppHandle,
    state: State<'_, ItchState>,
) -> Result<Vec<i64>, String> {
    let games = library::games(&app);
    let mut cave_to_game = HashMap::new();
    let mut cave_ids = Vec::new();
    for game in &games {
        if game.installed {
            if let Some(cave) = &game.cave_id {
                cave_to_game.insert(cave.clone(), game.id);
                cave_ids.push(cave.clone());
            }
        }
    }
    if cave_ids.is_empty() {
        library::set_updates(&app, &[]);
        return Ok(Vec::new());
    }
    let client = state.client(&app).await?;
    accounts::ensure_profile(&app, &client).await?;
    let result = client
        .call_timeout(
            "CheckUpdate",
            json!({ "caveIds": cave_ids, "verbose": false }),
            Duration::from_secs(120),
        )
        .await?;
    let updated: Vec<String> = result
        .get("updates")
        .and_then(Value::as_array)
        .map(|updates| {
            updates
                .iter()
                .filter_map(|update| update.get("caveId").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    library::set_updates(&app, &updated);
    Ok(updated
        .into_iter()
        .filter_map(|cave| cave_to_game.get(&cave).copied())
        .collect())
}

fn pick_target(targets: &[Value]) -> Option<Value> {
    targets
        .iter()
        .find(|target| {
            target
                .get("strategy")
                .and_then(|strategy| strategy.get("strategy"))
                .and_then(Value::as_str)
                == Some("native")
                && target
                    .get("strategy")
                    .and_then(|strategy| strategy.get("fullTargetPath"))
                    .and_then(Value::as_str)
                    .is_some()
        })
        .cloned()
}

/// A macOS build usually points at the `.app` bundle, which cannot be spawned
/// directly; resolve the CFBundleExecutable (or the first file under MacOS).
#[cfg(target_os = "macos")]
fn resolve_macos_bundle(path: &str) -> String {
    let bundle = std::path::Path::new(path);
    if !bundle.is_dir() || bundle.extension().and_then(|ext| ext.to_str()) != Some("app") {
        return path.to_string();
    }
    let contents = bundle.join("Contents");
    let macos = contents.join("MacOS");
    if let Ok(plist) = std::fs::read_to_string(contents.join("Info.plist")) {
        if let Some(name) = plist_executable_name(&plist) {
            let candidate = macos.join(name);
            if candidate.is_file() {
                return candidate.to_string_lossy().to_string();
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(&macos) {
        if let Some(entry) = entries.flatten().find(|entry| entry.path().is_file()) {
            return entry.path().to_string_lossy().to_string();
        }
    }
    path.to_string()
}

/// Reads `CFBundleExecutable` from a text plist; binary plists fall back to the
/// first file in `Contents/MacOS`.
#[cfg(target_os = "macos")]
fn plist_executable_name(plist: &str) -> Option<String> {
    let key = "<key>CFBundleExecutable</key>";
    let rest = &plist[plist.find(key)? + key.len()..];
    let start = rest.find("<string>")? + "<string>".len();
    let end = rest[start..].find("</string>")? + start;
    let name = rest[start..end].trim();
    (!name.is_empty()).then(|| name.to_string())
}

pub async fn launch(
    app: AppHandle,
    state: State<'_, ItchState>,
    game_id: i64,
) -> Result<(), String> {
    if state.running.lock().await.contains_key(&game_id) {
        return Err("this itch.io game is already running".to_string());
    }
    let cave_id = library::cave_id(&app, game_id)
        .ok_or_else(|| "this itch.io game is not installed".to_string())?;
    let client = state.client(&app).await?;
    let result = client
        .call_timeout(
            "Launch.GetTargets",
            json!({ "caveId": cave_id }),
            Duration::from_secs(60),
        )
        .await?;
    let targets = result
        .get("targets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let Some(target) = pick_target(&targets) else {
        // HTML5, shell and URL uploads need the itch.io page or a browser.
        return Err(
            "ITCH_BROWSER_ONLY: this itch.io title has no native executable".to_string(),
        );
    };
    let executable = target
        .get("strategy")
        .and_then(|strategy| strategy.get("fullTargetPath"))
        .and_then(Value::as_str)
        .ok_or_else(|| "the launch target has no path".to_string())?
        .to_string();

    #[cfg(target_os = "macos")]
    let executable = resolve_macos_bundle(&executable);

    let mut command = tokio::process::Command::new(&executable);
    if let Some(parent) = std::path::Path::new(&executable).parent() {
        command.current_dir(parent);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        // `stop` signals the process group (`-pid`), so the game must lead its
        // own group; without this the negative pid matches nothing.
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("could not launch {executable}: {e}"))?;
    if let Some(pid) = child.id() {
        state.running.lock().await.insert(game_id, pid);
    }
    let key = format!("itch::{game_id}");
    // The screenshot hotkey, overlay metrics and close guard follow one slot.
    let game = library::find(&app, game_id);
    let title = game
        .as_ref()
        .map(|game| game.title.clone())
        .unwrap_or_else(|| format!("itch.io #{game_id}"));
    let install_dir = game
        .as_ref()
        .and_then(|game| game.install_folder.clone())
        .map(PathBuf::from)
        .or_else(|| {
            std::path::Path::new(&executable)
                .parent()
                .map(std::path::Path::to_path_buf)
        });
    crate::legendary::screenshots::set_active_running_game(&key, &title, install_dir, Vec::new());
    let _ = app.emit(
        "game-status",
        json!({ "id": key, "running": true, "initial": false }),
    );
    let started = Instant::now();
    let status = child.wait().await;
    state.running.lock().await.remove(&game_id);
    let seconds = started.elapsed().as_secs();
    let record = if seconds >= 5 {
        crate::legendary::playtime::record_session(&key, seconds).ok()
    } else {
        None
    };
    let mut payload = json!({
        "id": key,
        "running": false,
        "sessionSeconds": seconds
    });
    if let Some(record) = record {
        payload["totalSeconds"] = json!(record.total_seconds);
        payload["sessionCount"] = json!(record.session_count);
        payload["lastPlayed"] = json!(record.last_played);
        payload["lastPlayedTimestamp"] = json!(record.last_played_timestamp);
    }
    let _ = app.emit("game-status", payload);
    crate::legendary::screenshots::clear_active_running_game(&key);
    // A non-zero exit code is normal for plenty of games; only a failure to
    // wait (the child handle itself) is worth surfacing.
    let _ = status;
    Ok(())
}

pub async fn stop(state: State<'_, ItchState>, game_id: i64) -> Result<(), String> {
    let pid = state.running.lock().await.get(&game_id).copied();
    let Some(pid) = pid else {
        return Ok(());
    };
    #[cfg(windows)]
    {
        let mut command = tokio::process::Command::new("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]);
        command.creation_flags(0x08000000);
        let _ = command.output().await;
    }
    #[cfg(unix)]
    {
        let _ = tokio::process::Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .output()
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_requested_platform_is_eligible() {
        let uploads = vec![
            json!({ "id": 1, "size": 100, "platforms": { "windows": true } }),
            json!({ "id": 2, "size": 200, "platforms": { "linux": true } }),
        ];
        let picked = pick_upload(&uploads, "linux").expect("linux build");
        assert_eq!(picked.value["id"], 2);
        assert!(pick_upload(&uploads, "osx").is_err());
    }

    #[test]
    fn the_largest_upload_wins_on_a_platform() {
        let uploads = vec![
            json!({ "id": 1, "size": 100, "platforms": { "windows": true } }),
            json!({ "id": 2, "size": 300, "platforms": { "windows": true } }),
        ];
        assert_eq!(pick_upload(&uploads, "windows").unwrap().value["id"], 2);
    }

    #[test]
    fn only_native_targets_are_launchable() {
        let targets = vec![
            json!({ "strategy": { "strategy": "html", "fullTargetPath": "index.html" } }),
            json!({ "strategy": { "strategy": "native", "fullTargetPath": "C:/game/game.exe" } }),
        ];
        let picked = pick_target(&targets).expect("native target");
        assert_eq!(picked["strategy"]["fullTargetPath"], "C:/game/game.exe");
    }
}
