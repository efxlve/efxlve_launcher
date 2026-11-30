//! Per-game settings, cloud sync, desktop shortcuts, DLC, and install options.

use super::prelude::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLocalSettings {
    pub app_name: String,
    pub title: String,
    pub launch_parameters: String,
    pub auto_update: bool,
    pub high_priority: bool,
    pub cloud_saves_enabled: bool,
    pub last_cloud_sync: Option<String>,
    pub install_size: u64,
    pub install_path: String,
    pub version: String,
    /// Optional wrapper command passed to `legendary launch --wrapper`.
    #[serde(default)]
    pub wrapper: String,
    /// Extra environment variables exported to the game process.
    #[serde(default)]
    pub env_vars: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub save_path: Option<String>,
    #[serde(default)]
    pub custom_save_path: Option<String>,
    #[serde(default)]
    pub detected_save_path: Option<String>,
    /// Local/cloud backups to keep for this game; 0 falls back to the shared
    /// Cloud setting.
    #[serde(default)]
    pub backup_retention: u32,
    /// Keeps the automatic exit backup, the daily run and the bulk button away
    /// from this game; manual backups still work.
    #[serde(default)]
    pub backup_excluded: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameCustomConfig {
    pub auto_update: Option<bool>,
    pub high_priority: Option<bool>,
    pub cloud_saves_enabled: Option<bool>,
    pub last_cloud_sync: Option<String>,
    pub wrapper: Option<String>,
    pub env_vars: Option<std::collections::HashMap<String, String>>,
    pub custom_save_path: Option<String>,
    /// Extra launch arguments, for stores whose launch command takes them
    /// (Epic keeps its own copy in installed.json).
    #[serde(default)]
    pub launch_parameters: Option<String>,
    #[serde(default)]
    pub backup_retention: Option<u32>,
    #[serde(default)]
    pub backup_excluded: Option<bool>,
}

pub fn load_all_game_custom_configs() -> std::collections::HashMap<String, GameCustomConfig> {
    let config = skip::default_config_dir();
    let p = config.join("efxlve_game_settings.json");
    if let Ok(text) = std::fs::read_to_string(&p) {
        serde_json::from_str(&text).unwrap_or_default()
    } else {
        std::collections::HashMap::new()
    }
}

fn save_all_game_custom_configs(map: &std::collections::HashMap<String, GameCustomConfig>) {
    let config = skip::default_config_dir();
    let p = config.join("efxlve_game_settings.json");
    if let Ok(json) = serde_json::to_string_pretty(map) {
        let _ = std::fs::write(p, json);
    }
}

pub fn update_game_last_cloud_sync(app_name: &str, timestamp: &str) {
    let mut map = load_all_game_custom_configs();
    let mut entry = map.remove(app_name).unwrap_or_default();
    entry.last_cloud_sync = Some(timestamp.to_string());
    map.insert(app_name.to_string(), entry);
    save_all_game_custom_configs(&map);
}

#[tauri::command]
pub fn epic_get_game_settings(app_name: String) -> Result<GameLocalSettings, String> {
    let config = skip::default_config_dir();
    let installed_file = config.join("installed.json");

    // Fast path: direct read of installed.json (instant, 0ms)
    let mut entry: Option<InstalledGame> = None;
    if let Ok(text) = std::fs::read_to_string(&installed_file) {
        if let Ok(map) =
            serde_json::from_str::<std::collections::HashMap<String, InstalledGame>>(&text)
        {
            entry = map.get(&app_name).cloned();
        }
    }

    if entry.is_none() {
        for egl in cache::read_egl_installed_games() {
            if egl.app_name == app_name {
                entry = Some(InstalledGame {
                    app_name: egl.app_name,
                    title: egl.title,
                    version: egl.version,
                    install_path: egl.install_path,
                    install_size: egl.install_size,
                    executable: egl.executable,
                    can_run_offline: true,
                    egl_guid: String::new(),
                    launch_parameters: String::new(),
                    manifest_path: String::new(),
                    needs_verification: false,
                    platform: "Windows".to_string(),
                    prereq_info: None,
                    uninstaller: None,
                    requires_ot: false,
                    save_path: None,
                    is_preloaded: false,
                    is_dlc: false,
                    base_urls: vec![],
                    install_tags: vec![],
                });
                break;
            }
        }
    }

    let cfgs = load_all_game_custom_configs();
    let cfg = cfgs.get(&app_name);

    Ok(GameLocalSettings {
        app_name: app_name.clone(),
        title: entry
            .as_ref()
            .map(|e| e.title.clone())
            .unwrap_or_else(|| app_name.clone()),
        launch_parameters: entry
            .as_ref()
            .map(|e| e.launch_parameters.trim().to_string())
            .filter(|value| !value.is_empty())
            // Non-Epic stores keep their arguments only in the settings file;
            // `installed.json` has no row for them.
            .or_else(|| {
                cfg.and_then(|c| c.launch_parameters.clone())
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            })
            .unwrap_or_default(),
        auto_update: cfg.and_then(|c| c.auto_update).unwrap_or(true),
        high_priority: cfg.and_then(|c| c.high_priority).unwrap_or(false),
        cloud_saves_enabled: cfg.and_then(|c| c.cloud_saves_enabled).unwrap_or(true),
        last_cloud_sync: cfg.and_then(|c| c.last_cloud_sync.clone()),
        install_size: entry.as_ref().map(|e| e.install_size).unwrap_or(0),
        install_path: entry
            .as_ref()
            .map(|e| e.install_path.clone())
            .unwrap_or_default(),
        version: entry
            .as_ref()
            .map(|e| e.version.clone())
            .unwrap_or_default(),
        wrapper: cfg.and_then(|c| c.wrapper.clone()).unwrap_or_default(),
        env_vars: cfg.and_then(|c| c.env_vars.clone()).unwrap_or_default(),
        save_path: entry.as_ref().and_then(|e| e.save_path.clone()),
        custom_save_path: cfg.and_then(|c| c.custom_save_path.clone()),
        detected_save_path: {
            let title = entry.as_ref().map(|e| e.title.as_str());
            let ip = entry.as_ref().map(|e| e.install_path.as_str());
            crate::legendary::backup::detect_save_path(&app_name, title, ip)
        },
        backup_retention: cfg.and_then(|c| c.backup_retention).unwrap_or(0),
        backup_excluded: cfg.and_then(|c| c.backup_excluded).unwrap_or(false),
    })
}

#[tauri::command]
pub fn epic_save_game_settings(settings: GameLocalSettings) -> Result<(), String> {
    let config = skip::default_config_dir();
    let installed_file = config.join("installed.json");

    // 1. Update launch_parameters in installed.json. A running transfer keeps
    // its own map in memory; the custom config below still records the setting.
    if !crate::legendary::transfers::transfer_active() {
        let stamp = cache::installed_stamp(&config);
        if let Ok(text) = std::fs::read_to_string(&installed_file) {
            if let Ok(mut map) =
                serde_json::from_str::<std::collections::HashMap<String, InstalledGame>>(&text)
            {
                if let Some(entry) = map.get_mut(&settings.app_name) {
                    entry.launch_parameters = settings.launch_parameters.trim().to_string();
                    cache::write_installed_map_if_unchanged(&config, stamp, &map);
                }
            }
        }
    }

    // 2. Update the settings in efxlve_game_settings.json
    let mut cfgs = load_all_game_custom_configs();
    cfgs.insert(
        settings.app_name,
        GameCustomConfig {
            auto_update: Some(settings.auto_update),
            high_priority: Some(settings.high_priority),
            cloud_saves_enabled: Some(settings.cloud_saves_enabled),
            last_cloud_sync: settings.last_cloud_sync,
            wrapper: Some(settings.wrapper.trim().to_string()),
            env_vars: Some(settings.env_vars),
            custom_save_path: settings.custom_save_path,
            launch_parameters: Some(settings.launch_parameters.trim().to_string()),
            backup_retention: Some(settings.backup_retention),
            backup_excluded: Some(settings.backup_excluded),
        },
    );
    save_all_game_custom_configs(&cfgs);
    Ok(())
}

/// Sets or clears the custom save directory for a specific game.
#[tauri::command]
pub fn epic_set_custom_save_path(
    app_name: String,
    save_path: Option<String>,
) -> Result<(), String> {
    let mut cfgs = load_all_game_custom_configs();
    let entry = cfgs.entry(app_name).or_default();
    entry.custom_save_path = save_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    save_all_game_custom_configs(&cfgs);
    Ok(())
}

/// Game keys the automatic and bulk save backups skip.
#[tauri::command]
pub fn epic_backup_excluded() -> Vec<String> {
    load_all_game_custom_configs()
        .into_iter()
        .filter(|(_, cfg)| cfg.backup_excluded.unwrap_or(false))
        .map(|(key, _)| key)
        .collect()
}

/// Game keys whose per-game "Automatic Updates" switch is off. The scheduled
/// pass reads this once instead of asking the settings command per game.
#[tauri::command]
pub fn epic_auto_update_disabled() -> Vec<String> {
    load_all_game_custom_configs()
        .into_iter()
        .filter(|(_, cfg)| cfg.auto_update == Some(false))
        .map(|(key, _)| key)
        .collect()
}

/// Progress pushed to the UI while a cloud sync runs.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudSyncProgress {
    app_name: String,
    phase: &'static str,
    uploaded: u32,
    total: u32,
}

/// Tracks packing and transfer counts from Legendary's log lines.
#[derive(Default)]
struct SyncScan {
    packed: u32,
    uploaded: u32,
    total: u32,
    phase: &'static str,
}

impl SyncScan {
    /// Consumes one log line and returns a progress payload when it changed.
    fn consume(&mut self, line: &str, app_name: &str) -> Option<CloudSyncProgress> {
        if line.contains("Packing savegame") {
            self.phase = "packing";
        } else if line.contains("Chunk #") && line.contains(" created") {
            self.packed += 1;
            self.phase = "packing";
        } else if line.contains("Starting upload") {
            // The packer writes the chunks first and the manifest last.
            self.total = self.packed + 1;
            self.uploaded = 0;
            self.phase = "uploading";
        } else if line.contains("Uploading \"") {
            self.uploaded += 1;
            self.phase = "uploading";
        } else if line.contains("Downloading chunk") {
            self.uploaded += 1;
            self.phase = "downloading";
        } else if line.contains("Finished uploading") {
            self.uploaded = self.total.max(self.uploaded);
            self.phase = "done";
        } else {
            return None;
        }
        Some(CloudSyncProgress {
            app_name: app_name.to_string(),
            phase: self.phase,
            uploaded: self.uploaded,
            total: self.total,
        })
    }
}

/// Reads one pipe line by line; with `parse` it turns Legendary's log into
/// progress events while the text is kept for error reporting.
async fn read_sync_stream<R>(reader: R, app: &AppHandle, app_name: &str, parse: bool) -> String
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::io::{AsyncBufReadExt, BufReader};
    let mut lines = BufReader::new(reader).lines();
    let mut text = String::new();
    let mut scan = SyncScan::default();
    while let Ok(Some(line)) = lines.next_line().await {
        text.push_str(&line);
        text.push('\n');
        if parse {
            if let Some(progress) = scan.consume(&line, app_name) {
                let _ = app.emit("cloud-sync-progress", progress);
            }
        }
    }
    text
}

/// Runs `legendary sync-saves` for one app: streams progress events and returns
/// whether the run really synced plus the combined output for error reporting.
///
/// Long uploads over DPI/VPN links reset mid-transfer and Legendary has no
/// retry of its own; the cloud only commits when every file arrives, so a
/// bounded retry is safe and usually enough.
pub async fn run_cloud_sync(
    bin: &Path,
    app: &AppHandle,
    app_name: &str,
    save_path: Option<&str>,
) -> Result<(bool, String), String> {
    const ATTEMPTS: u32 = 3;
    let mut result = (false, String::new());
    for attempt in 1..=ATTEMPTS {
        result = run_cloud_sync_once(bin, app, app_name, save_path).await?;
        if result.0 || attempt == ATTEMPTS {
            break;
        }
        // A missing save path is a setup problem and non-network errors would
        // just fail again; only transient failures are worth another run.
        if sync_skipped(&result.1) || transient_reason(&result.1).is_none() {
            break;
        }
        // Reset the bar for the fresh attempt.
        let _ = app.emit(
            "cloud-sync-progress",
            CloudSyncProgress {
                app_name: app_name.to_string(),
                phase: "packing",
                uploaded: 0,
                total: 0,
            },
        );
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
    Ok(result)
}

/// One `sync-saves` run: spawns Legendary, streams its log into progress
/// events and returns whether it completed plus the output text.
async fn run_cloud_sync_once(
    bin: &Path,
    app: &AppHandle,
    app_name: &str,
    save_path: Option<&str>,
) -> Result<(bool, String), String> {
    let mut cmd = tokio::process::Command::new(bin);
    // --debug makes Legendary log one line per transferred file; the upload stage
    // is otherwise silent and no progress could be shown.
    cmd.args(["--debug", "-y", "sync-saves", app_name]);
    // Without a save path Legendary skips the title when -y is set, exits 0 and
    // nothing reaches the cloud; the Manage panel knows the folder, so hand it over.
    if let Some(path) = save_path {
        cmd.args(["--save-path", path]);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (out_text, err_text) = tokio::join!(
        async {
            match stdout {
                Some(stream) => read_sync_stream(stream, app, app_name, false).await,
                None => String::new(),
            }
        },
        async {
            match stderr {
                Some(stream) => read_sync_stream(stream, app, app_name, true).await,
                None => String::new(),
            }
        },
    );
    let status = child.wait().await.map_err(|e| e.to_string())?;
    let combined = format!("{out_text}\n{err_text}");
    Ok((status.success() && !sync_skipped(&combined), combined))
}

#[tauri::command]
pub async fn epic_sync_saves(app: AppHandle, app_name: String) -> Result<String, String> {
    let bin = resolve_or_err(&app)?;
    let save_path = resolve_save_path(&app_name);
    let (synced, combined) =
        run_cloud_sync(&bin, &app, &app_name, save_path.as_deref()).await?;

    if synced {
        // Unix milliseconds: the UI formats it for the active locale.
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis().to_string())
            .unwrap_or_default();
        update_game_last_cloud_sync(&app_name, &now);

        Ok("@t:manage.cloudSyncedOk".to_string())
    } else if sync_skipped(&combined) {
        Err("@t:manage.syncNoSavePath".to_string())
    } else {
        Err(crate::legendary::transfers::short_error(&combined))
    }
}

/// Desktop `.lnk` name. Must match what `epic_create_desktop_shortcut` writes.
pub(crate) fn desktop_shortcut_file_name(title: &str) -> String {
    let clean = title.replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], " ");
    format!("{}.lnk", clean.trim())
}

/// One entry from Legendary's installed.json.
fn installed_entry(app_name: &str) -> Option<InstalledGame> {
    let config = skip::default_config_dir();
    let text = std::fs::read_to_string(config.join("installed.json")).ok()?;
    let map =
        serde_json::from_str::<std::collections::HashMap<String, InstalledGame>>(&text).ok()?;
    map.get(app_name).cloned()
}

fn installed_title(app_name: &str) -> Option<String> {
    if let Some(entry) = installed_entry(app_name) {
        if !entry.title.trim().is_empty() {
            return Some(entry.title);
        }
    }
    let config = skip::default_config_dir();
    cache::read_installed(&config)
        .into_iter()
        .find(|g| g.app_name == app_name)
        .map(|g| g.title)
        .filter(|t| !t.trim().is_empty())
}

/// Save folder handed to `legendary sync-saves`. Legendary skips a title when
/// it has no save path configured and `-y` is set, so without one the sync
/// silently does nothing. Order: app override, Legendary's own path, detection.
pub fn resolve_save_path(app_name: &str) -> Option<String> {
    let cfgs = load_all_game_custom_configs();
    if let Some(path) = cfgs.get(app_name).and_then(|c| c.custom_save_path.as_deref()) {
        let path = path.trim();
        if !path.is_empty() {
            return Some(path.to_string());
        }
    }
    let entry = installed_entry(app_name);
    if let Some(path) = entry.as_ref().and_then(|e| e.save_path.as_deref()) {
        let path = path.trim();
        if !path.is_empty() && std::path::Path::new(path).is_dir() {
            return Some(path.to_string());
        }
    }
    let title = entry.as_ref().map(|e| e.title.as_str());
    let install_path = entry.as_ref().map(|e| e.install_path.as_str());
    crate::legendary::backup::detect_save_path(app_name, title, install_path)
}

/// True when Legendary exited without syncing because the title was skipped.
pub fn sync_skipped(output: &str) -> bool {
    output.contains("has not been set") || output.contains("skipping due to --yes")
}

/// Removes the desktop shortcut this launcher created. Missing files are ignored.
pub async fn remove_desktop_shortcut(app_name: &str) {
    #[cfg(windows)]
    {
        let Some(title) = installed_title(app_name) else {
            return;
        };
        let file_name = desktop_shortcut_file_name(&title).replace('\'', "''");
        if file_name == ".lnk" {
            return;
        }
        let ps = format!(
            "$d = [Environment]::GetFolderPath('Desktop'); $lnk = Join-Path $d '{file_name}'; if (Test-Path -LiteralPath $lnk) {{ Remove-Item -LiteralPath $lnk -Force }}"
        );
        let _ = tokio::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(0x08000000)
            .output()
            .await;
    }
}

#[tauri::command]
pub async fn epic_create_desktop_shortcut(
    _app: AppHandle,
    app_name: String,
) -> Result<String, String> {
    let config = skip::default_config_dir();
    let installed_file = config.join("installed.json");

    let mut entry: Option<InstalledGame> = None;
    if let Ok(text) = std::fs::read_to_string(&installed_file) {
        if let Ok(map) =
            serde_json::from_str::<std::collections::HashMap<String, InstalledGame>>(&text)
        {
            entry = map.get(&app_name).cloned();
        }
    }

    if entry.is_none() {
        let installed = cache::read_installed(&config);
        entry = installed.into_iter().find(|g| g.app_name == app_name);
    }

    let entry = entry.ok_or_else(|| "@t:manage.notInstalled".to_string())?;

    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let target_exe = if !entry.executable.is_empty() {
            std::path::Path::new(&entry.install_path).join(&entry.executable)
        } else {
            let mut found = None;
            if let Ok(entries) = std::fs::read_dir(&entry.install_path) {
                for e in entries.flatten() {
                    let p = e.path();
                    if p.extension().and_then(|x| x.to_str()) == Some("exe") {
                        found = Some(p);
                        break;
                    }
                }
            }
            found.unwrap_or_else(|| std::path::PathBuf::from(&entry.install_path))
        };

        let title_clean = desktop_shortcut_file_name(&entry.title).replace('\'', "''");
        // The shortcut must go through the launcher: `legendary launch` sets up the
        // arguments and environment Epic titles need. Pointing the shortcut at the
        // game exe directly made games start and close immediately.
        let launcher_exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let launcher_dir = launcher_exe
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_default();
        let ps = format!(
            "$ws = New-Object -ComObject WScript.Shell; $d = [Environment]::GetFolderPath('Desktop'); $lnk = Join-Path $d '{title_clean}'; $s = $ws.CreateShortcut($lnk); $s.TargetPath = '{}'; $s.Arguments = '--launch \"{}\"'; $s.WorkingDirectory = '{}'; $s.IconLocation = '{},0'; $s.Save()",
            launcher_exe.to_string_lossy().replace('\'', "''"),
            app_name.replace('\'', "''"),
            launcher_dir.to_string_lossy().replace('\'', "''"),
            target_exe.to_string_lossy().replace('\'', "''")
        );

        let output = tokio::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .await
            .map_err(|e| e.to_string())?;

        if output.status.success() {
            Ok(format!("@t:manage.shortcutCreated\u{1f}{}", entry.title))
        } else {
            let err = String::from_utf8_lossy(&output.stderr);
            Err(format!("@t:manage.shortcutCreateFailed\u{1f}{}", err))
        }
    }
    #[cfg(not(windows))]
    {
        Err("@t:manage.shortcutWindowsOnly".to_string())
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDlcItem {
    pub app_id: String,
    pub title: String,
    pub installed: bool,
    pub size: u64,
    pub image: Option<String>,
    #[serde(default = "default_true")]
    pub downloadable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDlcResponse {
    pub app_name: String,
    pub game_title: String,
    pub dlcs: Vec<GameDlcItem>,
}

#[tauri::command]
pub async fn epic_get_game_dlcs(app_name: String) -> Result<GameDlcResponse, String> {
    let config = skip::default_config_dir();
    let meta_path = config.join("metadata").join(format!("{app_name}.json"));
    if !meta_path.is_file() {
        return Ok(GameDlcResponse {
            app_name: app_name.clone(),
            game_title: app_name,
            dlcs: Vec::new(),
        });
    }

    let meta_raw = std::fs::read_to_string(&meta_path).map_err(|e| e.to_string())?;
    let val: serde_json::Value = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;

    let game_title = val
        .get("app_title")
        .and_then(|v| v.as_str())
        .or_else(|| val.pointer("/metadata/title").and_then(|v| v.as_str()))
        .unwrap_or(&app_name)
        .to_string();

    let main_catalog_id = val
        .pointer("/metadata/id")
        .and_then(|v| v.as_str())
        .or_else(|| val.get("id").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();

    // 1. Read installed.json
    let installed_path = config.join("installed.json");
    let installed_map: serde_json::Value = if installed_path.is_file() {
        std::fs::read_to_string(&installed_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    } else {
        serde_json::Value::Null
    };

    // 2. Read EGL manifests
    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct EglItemCheck {
        app_name: Option<String>,
        display_name: Option<String>,
        main_game_app_name: Option<String>,
        install_size: Option<u64>,
    }
    let mut egl_items: Vec<EglItemCheck> = Vec::new();
    let egl_manifests_dir = cache::egl_manifests_dir();
    if egl_manifests_dir.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&egl_manifests_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|x| x.to_str()) == Some("item") {
                    if let Ok(content) = std::fs::read_to_string(&p) {
                        if let Ok(item) = serde_json::from_str::<EglItemCheck>(&content) {
                            egl_items.push(item);
                        }
                    }
                }
            }
        }
    }

    // 3. Read entitlements.json (licenses the user bought/owns)
    let entitlements_path = config.join("entitlements.json");
    let mut owned_catalog_item_ids = std::collections::HashSet::new();
    let mut owned_entitlement_names = std::collections::HashSet::new();

    if entitlements_path.is_file() {
        if let Ok(ent_str) = std::fs::read_to_string(&entitlements_path) {
            if let Ok(ent_arr) = serde_json::from_str::<Vec<serde_json::Value>>(&ent_str) {
                for e in ent_arr {
                    let status = e.get("status").and_then(|v| v.as_str()).unwrap_or("ACTIVE");
                    if status == "ACTIVE" || status.is_empty() {
                        if let Some(id) = e.get("catalogItemId").and_then(|v| v.as_str()) {
                            if !id.trim().is_empty() {
                                owned_catalog_item_ids.insert(id.trim().to_string());
                            }
                        }
                        if let Some(id) = e.get("entitlementName").and_then(|v| v.as_str()) {
                            if !id.trim().is_empty() {
                                owned_entitlement_names.insert(id.trim().to_string());
                            }
                        }
                        if let Some(id) = e.get("id").and_then(|v| v.as_str()) {
                            if !id.trim().is_empty() {
                                owned_catalog_item_ids.insert(id.trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    // 4. Read assets.json (downloadable packages and CDN assets)
    let assets_path = config.join("assets.json");
    let mut asset_app_names = std::collections::HashSet::new();
    let mut asset_catalog_item_ids = std::collections::HashSet::new();
    let mut asset_ids = std::collections::HashSet::new();

    if assets_path.is_file() {
        if let Ok(assets_str) = std::fs::read_to_string(&assets_path) {
            if let Ok(assets_map) = serde_json::from_str::<
                std::collections::HashMap<String, Vec<serde_json::Value>>,
            >(&assets_str)
            {
                for (_plat, list) in assets_map {
                    for a in list {
                        if let Some(app) = a.get("app_name").and_then(|v| v.as_str()) {
                            if !app.trim().is_empty() {
                                asset_app_names.insert(app.trim().to_string());
                            }
                        }
                        if let Some(cat) = a.get("catalog_item_id").and_then(|v| v.as_str()) {
                            if !cat.trim().is_empty() {
                                asset_catalog_item_ids.insert(cat.trim().to_string());
                            }
                        }
                        if let Some(aid) = a.get("asset_id").and_then(|v| v.as_str()) {
                            if !aid.trim().is_empty() {
                                asset_ids.insert(aid.trim().to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    let has_ownership_records = !owned_catalog_item_ids.is_empty() || !asset_app_names.is_empty();

    let mut dlcs = Vec::new();
    let mut seen_keys = std::collections::HashSet::new();

    if let Some(items) = val
        .pointer("/metadata/dlcItemList")
        .and_then(|v| v.as_array())
    {
        for item in items {
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if title.is_empty() {
                continue;
            }
            let title_lower = title.to_lowercase();
            // Skip internal test / placeholder audience entries (except meaningful package names)
            if (title_lower.ends_with("audience") || title_lower.starts_with("audience "))
                && !title_lower.contains("chapter")
                && !title_lower.contains("pack")
            {
                continue;
            }

            let item_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
            let ent_name = item
                .get("entitlementName")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let rel_app_id = item
                .pointer("/releaseInfo/0/appId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();

            // Ana oyunun kendisi DLC olarak listelenmemeli
            if (!main_catalog_id.is_empty()
                && (item_id == main_catalog_id || ent_name == main_catalog_id))
                || (!rel_app_id.is_empty() && rel_app_id == app_name)
            {
                continue;
            }

            let app_id = if !rel_app_id.is_empty() {
                rel_app_id
            } else if !item_id.is_empty() {
                item_id
            } else {
                ent_name
            };

            if app_id.is_empty() {
                continue;
            }

            // Prevent duplicate entries
            let dedup_key = format!("{}:{}", title.to_lowercase(), app_id.to_lowercase());
            if !seen_keys.insert(dedup_key) {
                continue;
            }

            // Kurulu olma durumu
            let is_in_legendary = installed_map.get(app_id).is_some()
                || (!item_id.is_empty() && installed_map.get(item_id).is_some());
            let matching_egl = egl_items.iter().find(|e| {
                e.app_name.as_deref() == Some(app_id)
                    || (!item_id.is_empty() && e.app_name.as_deref() == Some(item_id))
                    || (e.main_game_app_name.as_deref() == Some(&app_name)
                        && e.display_name.as_deref() == Some(title))
            });
            let is_installed = is_in_legendary || matching_egl.is_some();

            // Ownership check: ONLY what the user owns!
            let is_entitled = (!item_id.is_empty()
                && (owned_catalog_item_ids.contains(item_id)
                    || owned_entitlement_names.contains(item_id)))
                || (!ent_name.is_empty()
                    && (owned_catalog_item_ids.contains(ent_name)
                        || owned_entitlement_names.contains(ent_name)))
                || (!rel_app_id.is_empty()
                    && (owned_catalog_item_ids.contains(rel_app_id)
                        || owned_entitlement_names.contains(rel_app_id)));

            let is_asset = (!rel_app_id.is_empty()
                && (asset_app_names.contains(rel_app_id) || asset_ids.contains(rel_app_id)))
                || (!item_id.is_empty() && asset_catalog_item_ids.contains(item_id));

            let has_manifest = config
                .join("metadata")
                .join(format!("{app_id}.json"))
                .is_file();

            let is_owned = if has_ownership_records {
                is_entitled || is_asset || is_installed
            } else {
                is_installed || has_manifest
            };

            if !is_owned {
                continue;
            }

            // Downloadable state: can the Legendary CLI download this package independently?
            // Those with an entry in the assets list, a manifest on disk or already installed are downloadable;
            // account-bound in-game packs (e.g. DBD chapters) are shown as "Active on account".
            let is_downloadable = is_asset || has_manifest || is_installed;

            // Boyut hesaplama
            let mut size = matching_egl.and_then(|e| e.install_size).unwrap_or(0);
            if size == 0 {
                if let Some(g) = installed_map.get(app_id) {
                    size = g.get("install_size").and_then(|v| v.as_u64()).unwrap_or(0);
                }
            }
            if size == 0 {
                let dlc_meta_path = config.join("metadata").join(format!("{app_id}.json"));
                if dlc_meta_path.is_file() {
                    if let Ok(d_str) = std::fs::read_to_string(&dlc_meta_path) {
                        if let Ok(d_val) = serde_json::from_str::<serde_json::Value>(&d_str) {
                            if let Some(arr) = d_val
                                .pointer("/manifest/tag_disk_size")
                                .and_then(|v| v.as_array())
                            {
                                for t in arr {
                                    size += t.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                                }
                            }
                        }
                    }
                }
            }

            // Cover image
            let mut image = None;
            if let Some(imgs) = item.get("keyImages").and_then(|v| v.as_array()) {
                for preferred in &[
                    "DieselGameBox",
                    "OfferImageWide",
                    "DieselGameBoxTall",
                    "Thumbnail",
                ] {
                    if let Some(img) = imgs
                        .iter()
                        .find(|i| i.get("type").and_then(|t| t.as_str()) == Some(*preferred))
                    {
                        image = img
                            .get("url")
                            .and_then(|u| u.as_str())
                            .map(|s| s.to_string());
                        if image.is_some() {
                            break;
                        }
                    }
                }
                if image.is_none() {
                    image = imgs
                        .first()
                        .and_then(|i| i.get("url"))
                        .and_then(|u| u.as_str())
                        .map(|s| s.to_string());
                }
            }

            dlcs.push(GameDlcItem {
                app_id: app_id.to_string(),
                title: title.to_string(),
                installed: is_installed,
                size,
                image,
                downloadable: is_downloadable,
            });
        }
    }

    // Also add DLCs that are not in dlcItemList but installed via EGL or manually
    for e in &egl_items {
        if e.main_game_app_name.as_deref() == Some(&app_name) {
            let e_app = e.app_name.as_deref().unwrap_or("");
            let e_title = e.display_name.as_deref().unwrap_or(e_app);
            if !e_app.is_empty() && !e_title.is_empty() {
                let dedup_key = format!("{}:{}", e_title.to_lowercase(), e_app.to_lowercase());
                if seen_keys.insert(dedup_key) {
                    dlcs.push(GameDlcItem {
                        app_id: e_app.to_string(),
                        title: e_title.to_string(),
                        installed: true,
                        size: e.install_size.unwrap_or(0),
                        image: None,
                        downloadable: true,
                    });
                }
            }
        }
    }

    Ok(GameDlcResponse {
        app_name,
        game_title,
        dlcs,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOptionTag {
    pub tag: String,
    pub label: String,
    pub size: u64,
    pub download_size: u64,
    pub category: String,
    /// Selected when the install options open (a group Epic marks as default).
    #[serde(default)]
    pub default_selected: bool,
    /// This row is part of the installed copy. The manage dialog keeps it
    /// checked and adds new rows on top instead of reinstalling the base.
    #[serde(default)]
    pub installed: bool,
    /// Raw manifest tags behind this row. Empty for the legacy one-tag rows.
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInstallOptions {
    pub app_name: String,
    pub title: String,
    pub base_size: u64,
    pub base_download_size: u64,
    pub tags: Vec<InstallOptionTag>,
    pub dlcs: Vec<GameDlcItem>,
    pub has_options: bool,
    /// Raw tags of the installed copy. The manage dialog unions these with the
    /// user's new selection so adding a pack never drops an installed one.
    /// Groups whose files are missing are left out, so a stale tag cannot make
    /// an update download an optional pack the player never selected.
    #[serde(default)]
    pub installed_tags: Vec<String>,
    /// At least one file of the required set is missing or the wrong size.
    #[serde(default)]
    pub needs_repair: bool,
}

fn json_u64(v: &serde_json::Value) -> u64 {
    v.as_u64()
        .or_else(|| v.as_i64().and_then(|n| u64::try_from(n).ok()))
        .or_else(|| v.as_f64().map(|n| n as u64))
        .unwrap_or(0)
}

/// The manifest behind an `info --json` reply. Legendary writes `null` when
/// its cached manifest is missing, which is not a usable manifest.
fn manifest_of(info: &serde_json::Value) -> Option<&serde_json::Value> {
    info.get("manifest").filter(|value| !value.is_null())
}

/// Base install/download bytes plus optional tag rows.
///
/// Legendary puts the real totals on `disk_size` / `download_size`. The tag
/// arrays stay empty when the game has no optional packs, so reading only
/// those arrays reports zero.
fn sizes_from_manifest(manifest: &serde_json::Value) -> (u64, u64, Vec<InstallOptionTag>) {
    let disk_total = manifest.get("disk_size").map(json_u64).unwrap_or(0);
    let download_total = manifest.get("download_size").map(json_u64).unwrap_or(0);
    let disk_tags = manifest.get("tag_disk_size").and_then(|v| v.as_array());
    let dl_tags = manifest.get("tag_download_size").and_then(|v| v.as_array());

    let mut base_size = 0u64;
    let mut base_download_size = 0u64;
    let mut tags = Vec::new();

    if let Some(d_tags) = disk_tags {
        for item in d_tags {
            let tag_name = item.get("tag").and_then(|v| v.as_str()).unwrap_or("");
            let size = item.get("size").map(json_u64).unwrap_or(0);
            let dl_size = dl_tags
                .and_then(|arr| {
                    arr.iter()
                        .find(|x| x.get("tag").and_then(|t| t.as_str()) == Some(tag_name))
                })
                .and_then(|x| x.get("size"))
                .map(json_u64)
                .unwrap_or(size);

            if tag_name.is_empty() {
                base_size = size;
                base_download_size = dl_size;
            } else if size > 0 || dl_size > 0 {
                let (label, category) = map_tag_label(tag_name);
                tags.push(InstallOptionTag {
                    tag: tag_name.to_string(),
                    label: label.to_string(),
                    size,
                    download_size: dl_size,
                    category: category.to_string(),
                    default_selected: false,
                    installed: false,
                    tags: Vec::new(),
                });
            }
        }
    }

    if base_size == 0 {
        base_size = disk_total;
    }
    if base_download_size == 0 {
        base_download_size = if download_total > 0 {
            download_total
        } else {
            base_size
        };
    }
    (base_size, base_download_size, tags)
}

fn map_tag_label(tag: &str) -> (&'static str, &'static str) {
    match tag {
        "voice_de_de" => ("Deutsch", "languages"),
        "voice_fr_fr" => ("français", "languages"),
        "voice_es_es" => ("español (España)", "languages"),
        "voice_es_mx" => ("español (Latinoamérica)", "languages"),
        "voice_it_it" => ("italiano", "languages"),
        "voice_ja_jp" => ("日本語", "languages"),
        "voice_ko_kr" => ("한국어", "languages"),
        "voice_pl_pl" => ("polski", "languages"),
        "voice_pt_br" => ("português (Brasil)", "languages"),
        "voice_ru_ru" => ("русский", "languages"),
        "voice_zh_cn" => ("简体中文", "languages"),
        "voice_zh_tw" => ("繁體中文", "languages"),
        "voice_en_us" => ("English (US)", "languages"),
        "hires_textures" | "hi_res_textures" => ("@t:dlc.catHires", "extras"),
        "bonus_content" => ("@t:dlc.catBonus", "extras"),
        _ => {
            if tag.starts_with("voice_") || tag.contains("lang") {
                ("@t:dlc.catExtraLanguage", "languages")
            } else {
                ("@t:dlc.catExtraPack", "extras")
            }
        }
    }
}

/// Disk and download bytes of one manifest tag row.
fn tag_totals(manifest: &serde_json::Value, tag: &str) -> (u64, u64) {
    let find = |key: &str| {
        manifest
            .get(key)
            .and_then(|value| value.as_array())
            .and_then(|rows| {
                rows.iter()
                    .find(|row| row.get("tag").and_then(|value| value.as_str()) == Some(tag))
            })
            .and_then(|row| row.get("size"))
            .map(json_u64)
            .unwrap_or(0)
    };
    (find("tag_disk_size"), find("tag_download_size"))
}

/// Sums the rows for a group. A file can carry several tags, so the real total
/// is a little lower than this estimate; under-reporting is the worse mistake.
fn sum_tag_totals(manifest: &serde_json::Value, tags: &[&str]) -> (u64, u64) {
    let mut seen = std::collections::HashSet::new();
    let mut totals = (0u64, 0u64);
    for tag in tags {
        if !seen.insert(*tag) {
            continue;
        }
        let (disk, download) = tag_totals(manifest, tag);
        totals.0 += disk;
        totals.1 += download;
    }
    totals
}

fn is_language_group(key: &str, name: &str) -> bool {
    let key = key.to_ascii_lowercase();
    key.starts_with("lang")
        || (key.len() == 2 && key.chars().all(|c| c.is_ascii_alphabetic()))
        || name.to_ascii_lowercase().contains("language")
}

/// Turns legendary's SDL map into one base size and one row per optional
/// group. Fortnite's internal chunk names (`FortniteBROnDemand`, `GFP_*`) are
/// not user choices; its only optional group is "Epic Quality Assets".
fn sdl_options(
    manifest: &serde_json::Value,
    groups: &serde_json::Value,
) -> (u64, u64, Vec<InstallOptionTag>) {
    let mut base_tags = vec![""];
    base_tags.extend(crate::legendary::sdl::group_tags(groups, "__required"));
    let (base_size, base_download_size) = sum_tag_totals(manifest, &base_tags);

    let mut rows = Vec::new();
    if let Some(groups_map) = groups.as_object() {
        for key in groups_map.keys() {
            if key == "__required" {
                continue;
            }
            let tags = crate::legendary::sdl::group_tags(groups, key);
            if tags.is_empty() {
                continue;
            }
            let (size, download_size) = sum_tag_totals(manifest, &tags);
            if size == 0 && download_size == 0 {
                continue;
            }
            let name = crate::legendary::sdl::group_name(groups, key);
            let category = groups
                .get(key)
                .and_then(|group| group.get("category"))
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    if is_language_group(key, &name) {
                        "languages".to_string()
                    } else {
                        "extras".to_string()
                    }
                });
            let default_selected = groups
                .get(key)
                .and_then(|group| group.get("default"))
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            rows.push(InstallOptionTag {
                tag: key.clone(),
                label: name.clone(),
                size,
                download_size,
                category,
                default_selected,
                installed: false,
                tags: tags.into_iter().map(str::to_string).collect(),
            });
        }
    }
    (base_size, base_download_size, rows)
}

/// One row from `legendary list-files --json`. Only the fields needed to prove
/// that a pack is on disk are read.
#[derive(Debug, serde::Deserialize)]
struct ListedFile {
    filename: String,
    #[serde(default)]
    install_tags: Vec<String>,
    #[serde(default)]
    file_size: u64,
}

/// What the manifest and the disk say about an installed copy.
#[derive(Debug, Default)]
pub(crate) struct InstalledPackState {
    /// Installed tags with the tags of missing optional groups filtered out.
    pub tags: Vec<String>,
    /// SDL group key -> every file carrying one of its tags is on disk.
    pub groups: std::collections::HashMap<String, bool>,
    /// Every file of the required plus untagged set is on disk.
    pub base_complete: bool,
    /// The manifest file list was read. False means the tag-only fallback ran,
    /// so `tags` and `base_complete` must not be trusted as disk evidence.
    pub checked: bool,
}

/// A manifest file exists at the recorded size.
fn manifest_file_ok(root: &Path, file: &ListedFile) -> bool {
    std::fs::metadata(root.join(&file.filename))
        .map(|meta| meta.is_file() && meta.len() == file.file_size)
        .unwrap_or(false)
}

/// Every manifest file that belongs to `tags` is present. Untagged files belong
/// only to the required set; an optional group must match at least one file, or
/// a tag with no rows would look installed.
fn group_files_present(
    files: &[ListedFile],
    present: &std::collections::HashSet<&str>,
    tags: &[&str],
    untagged: bool,
) -> bool {
    let wanted: std::collections::HashSet<&str> =
        tags.iter().copied().filter(|tag| !tag.is_empty()).collect();
    if wanted.is_empty() && !untagged {
        return false;
    }
    let mut matched = false;
    for file in files {
        let belongs = if file.install_tags.is_empty() {
            untagged
        } else {
            file.install_tags
                .iter()
                .any(|tag| wanted.contains(tag.as_str()))
        };
        if !belongs {
            continue;
        }
        matched = true;
        if !present.contains(file.filename.as_str()) {
            return false;
        }
    }
    matched
}

/// Tag-only fallback when the manifest file list cannot be read: a group is
/// installed only when every one of its raw tags is on record.
fn tag_only_group_states(
    installed: &[String],
    groups: &serde_json::Value,
) -> std::collections::HashMap<String, bool> {
    let set: std::collections::HashSet<&str> =
        installed.iter().map(String::as_str).collect();
    let mut out = std::collections::HashMap::new();
    if let Some(map) = groups.as_object() {
        for key in map.keys() {
            if key == "__required" {
                continue;
            }
            let tags = crate::legendary::sdl::group_tags(groups, key);
            if tags.is_empty() {
                continue;
            }
            out.insert(
                key.clone(),
                tags.iter().all(|tag| set.contains(tag)),
            );
        }
    }
    out
}

/// Drops the raw tags of groups that are not fully on disk. Required tags are
/// always kept: they are what a repair has to fetch.
fn tags_after_group_check(
    installed: &[String],
    groups: &serde_json::Value,
    group_states: &std::collections::HashMap<String, bool>,
) -> Vec<String> {
    let required: std::collections::HashSet<&str> =
        crate::legendary::sdl::group_tags(groups, "__required")
            .into_iter()
            .collect();
    let mut drop_tags = std::collections::HashSet::new();
    for (key, installed_ok) in group_states {
        if *installed_ok {
            continue;
        }
        for tag in crate::legendary::sdl::group_tags(groups, key) {
            if !required.contains(tag) {
                drop_tags.insert(tag.to_string());
            }
        }
    }
    installed
        .iter()
        .filter(|tag| !drop_tags.contains(tag.as_str()))
        .cloned()
        .collect()
}

/// The cached manifest for this exact build. Passing it to `list-files`
/// skips the API manifest lookup, which is the difference between a two-second
/// check and a twenty-second one.
fn local_manifest_path(config: &Path, installed: &InstalledGame) -> Option<PathBuf> {
    if !installed.manifest_path.trim().is_empty() {
        let path = PathBuf::from(installed.manifest_path.trim());
        if path.is_file() {
            return Some(path);
        }
    }
    let platform = installed.platform.trim();
    let version = installed.version.trim();
    if platform.is_empty() || version.is_empty() {
        return None;
    }
    let path = config
        .join("manifests")
        .join(format!("{}_{}_{}.manifest", installed.app_name, platform, version));
    path.is_file().then_some(path)
}

/// Cross-checks the installed tags against the manifest file list. This is the
/// difference between "legendary saved this tag once" and "the pack is actually
/// on disk": a tag survives an interrupted download and otherwise makes an
/// update fetch a pack the player never got.
pub(crate) async fn installed_pack_state(
    bin: &Path,
    config: &Path,
    app_name: &str,
    groups: &serde_json::Value,
    installed: &InstalledGame,
) -> InstalledPackState {
    let mut state = InstalledPackState {
        tags: installed.install_tags.clone(),
        ..Default::default()
    };
    let root = Path::new(installed.install_path.trim());
    if !root.is_dir() || installed.install_tags.is_empty() {
        return state;
    }
    let Some(manifest) = local_manifest_path(config, installed) else {
        state.groups = tag_only_group_states(&installed.install_tags, groups);
        return state;
    };
    let Some(manifest) = manifest.to_str() else {
        state.groups = tag_only_group_states(&installed.install_tags, groups);
        return state;
    };
    let args = vec!["list-files", app_name, "--json", "--manifest", manifest];
    let Ok(files) = client::run_json::<Vec<ListedFile>>(bin, &args).await else {
        state.groups = tag_only_group_states(&installed.install_tags, groups);
        return state;
    };
    let present: std::collections::HashSet<&str> = files
        .iter()
        .filter(|file| manifest_file_ok(root, file))
        .map(|file| file.filename.as_str())
        .collect();

    let mut required = crate::legendary::sdl::group_tags(groups, "__required");
    required.push("");
    state.base_complete = group_files_present(&files, &present, &required, true);

    if let Some(map) = groups.as_object() {
        for key in map.keys() {
            if key == "__required" {
                continue;
            }
            let tags = crate::legendary::sdl::group_tags(groups, key);
            if tags.is_empty() {
                continue;
            }
            let ok = group_files_present(&files, &present, &tags, false);
            state.groups.insert(key.clone(), ok);
        }
    }
    state.tags = tags_after_group_check(&installed.install_tags, groups, &state.groups);
    state.checked = true;
    state
}

/// Installed tags for update and repair paths. `None` means the tag set could
/// not be checked (no SDL groups, or the manifest list failed); callers then
/// keep legendary's raw record.
pub(crate) async fn filter_installed_tags(bin: &Path, app_name: &str) -> Option<Vec<String>> {
    let config = skip::default_config_dir();
    let installed = cache::read_installed(&config)
        .into_iter()
        .find(|game| game.app_name == app_name)?;
    if installed.install_tags.is_empty() {
        return None;
    }
    let groups = crate::legendary::sdl::cached_groups(&config, app_name)?;
    let state = installed_pack_state(bin, &config, app_name, &groups, &installed).await;
    if state.checked && !state.tags.is_empty() {
        Some(state.tags)
    } else {
        None
    }
}

#[tauri::command]
pub async fn epic_get_install_options(
    app: AppHandle,
    app_name: String,
) -> Result<GameInstallOptions, String> {
    let dlc_res = epic_get_game_dlcs(app_name.clone()).await?;
    let bin = resolve_or_err(&app)?;

    let mut base_size = 0u64;
    let mut base_download_size = 0u64;
    let mut tags = Vec::new();

    // Offline first. Another store or a newer build can leave legendary's
    // cached manifest behind the current version, and `info --offline` then
    // answers with `manifest: null`. Keep whichever manifest actually has
    // sizes: the SDL step below must read the online one, not the null reply.
    let mut manifest = client::run_json::<serde_json::Value>(
        &bin,
        &["info", &app_name, "--offline", "--json"],
    )
    .await
    .ok()
    .and_then(|val| manifest_of(&val).cloned());
    if manifest.is_none() {
        manifest =
            client::run_json::<serde_json::Value>(&bin, &["info", &app_name, "--json"])
                .await
                .ok()
                .and_then(|val| manifest_of(&val).cloned());
    }
    if let Some(manifest) = manifest.as_ref() {
        let parsed = sizes_from_manifest(manifest);
        base_size = parsed.0;
        base_download_size = parsed.1;
        tags = parsed.2;
    }

    // SDL groups turn the manifest's internal chunk names into user choices
    // and, more importantly, define the real base (required) size. Only games
    // whose manifest carries tags can have groups, so a game without tags
    // never pays for the extra request.
    let mut sdl_groups: Option<serde_json::Value> = None;
    if !tags.is_empty() {
        if let Some(manifest) = manifest.as_ref() {
            let config = skip::default_config_dir();
            match crate::legendary::sdl::load_groups(&config, &app_name).await {
                Some(groups) => {
                    let (sdl_base, sdl_download, sdl_tags) = sdl_options(manifest, &groups);
                    if sdl_base > 0 || sdl_download > 0 {
                        base_size = sdl_base;
                        base_download_size = sdl_download;
                    }
                    // Only the base exists; raw manifest tags are internal
                    // names, not selectable packs.
                    tags = sdl_tags;
                    sdl_groups = Some(groups);
                }
                None => {
                    // No SDL groups for this title: the manifest tag names are
                    // internal chunk ids, so they must not become checkboxes.
                    tags.clear();
                }
            }
        }
    }

    let dlcs: Vec<GameDlcItem> = dlc_res
        .dlcs
        .into_iter()
        .filter(|d| d.downloadable)
        .collect();
    // A saved tag is not proof that its files are on disk: an interrupted
    // download leaves the tag behind. The manage dialog and the update/repair
    // paths therefore read the manifest file list and keep only the groups
    // whose files are actually present.
    let config = skip::default_config_dir();
    let installed = cache::read_installed(&config)
        .into_iter()
        .find(|game| game.app_name == app_name);
    let mut installed_tags = installed
        .as_ref()
        .map(|entry| entry.install_tags.clone())
        .unwrap_or_default();
    let mut needs_repair = false;
    if let (Some(entry), Some(groups)) = (installed.as_ref(), sdl_groups.as_ref()) {
        let state = installed_pack_state(&bin, &config, &app_name, groups, entry).await;
        for row in &mut tags {
            row.installed = if row.tags.is_empty() {
                installed_tags.iter().any(|tag| tag == &row.tag)
            } else {
                state.groups.get(&row.tag).copied().unwrap_or(false)
            };
        }
        if state.checked {
            installed_tags = state.tags;
            needs_repair = !state.base_complete;
        }
    } else {
        let installed_set: std::collections::HashSet<&str> =
            installed_tags.iter().map(String::as_str).collect();
        for row in &mut tags {
            row.installed = if row.tags.is_empty() {
                installed_set.contains(row.tag.as_str())
            } else {
                row.tags
                    .iter()
                    .all(|raw| installed_set.contains(raw.as_str()))
            };
        }
    }
    let has_options = !tags.is_empty() || !dlcs.is_empty();

    Ok(GameInstallOptions {
        app_name,
        title: dlc_res.game_title,
        base_size,
        base_download_size,
        tags,
        dlcs,
        has_options,
        installed_tags,
        needs_repair,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_desktop_shortcut_file_name_matches_create_and_remove() {
        assert_eq!(
            desktop_shortcut_file_name("Cyberpunk 2077"),
            "Cyberpunk 2077.lnk"
        );
        assert_eq!(desktop_shortcut_file_name("A:B/C"), "A B C.lnk");
        assert_eq!(
            desktop_shortcut_file_name("  Alan Wake 2  "),
            "Alan Wake 2.lnk"
        );
    }

    #[test]
    fn test_sync_scan_tracks_upload_progress() {
        let mut scan = SyncScan::default();
        assert!(scan
            .consume("[SGH] INFO: Chunk #1 \"ChunksV4/aa/x.chunk\" created", "Ginger")
            .is_some());
        assert!(scan
            .consume("[SGH] INFO: Chunk #2 \"ChunksV4/bb/y.chunk\" created", "Ginger")
            .is_some());
        let start = scan
            .consume("[Core] INFO: Starting upload...", "Ginger")
            .expect("upload start must report progress");
        assert_eq!(start.phase, "uploading");
        assert_eq!(start.total, 3, "two chunks plus the manifest");
        let first = scan
            .consume("[Core] DEBUG: Uploading \"ChunksV4/aa/x.chunk\"", "Ginger")
            .expect("per-file uploads must report progress");
        assert_eq!(first.uploaded, 1);
        assert!(scan.consume("[cli] DEBUG: unrelated line", "Ginger").is_none());
    }

    #[test]
    fn test_sync_skipped_detects_legendary_skip_notice() {
        // -y makes Legendary skip a title with no save path; exit code stays 0.
        assert!(sync_skipped(
            "[cli] INFO: Save path for this title has not been set, skipping due to --yes"
        ));
        assert!(!sync_skipped("[cli] INFO: Uploading local savegame..."));
    }

    #[test]
    fn a_null_manifest_is_not_used_for_sizes() {
        assert!(manifest_of(&serde_json::json!({"manifest": null})).is_none());
        let info = serde_json::json!({"manifest": {"disk_size": 1u64}});
        assert_eq!(manifest_of(&info).unwrap()["disk_size"], 1);
    }

    #[test]
    fn a_group_needs_every_manifest_file_on_disk() {
        let dir = std::env::temp_dir().join(format!(
            "efxlve-pack-state-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.pak"), b"abc").unwrap();
        std::fs::write(dir.join("b.ucas"), b"12345").unwrap();
        let files = vec![
            ListedFile {
                filename: "a.pak".into(),
                install_tags: vec!["Mode".into()],
                file_size: 3,
            },
            ListedFile {
                filename: "b.ucas".into(),
                install_tags: vec!["Mode".into()],
                file_size: 5,
            },
        ];
        let present: std::collections::HashSet<&str> = files
            .iter()
            .filter(|file| manifest_file_ok(&dir, file))
            .map(|file| file.filename.as_str())
            .collect();
        assert!(group_files_present(&files, &present, &["Mode"], false));

        // A split chunk with the wrong length is a partial download, not an
        // installed pack.
        std::fs::write(dir.join("b.ucas"), b"1234").unwrap();
        let present: std::collections::HashSet<&str> = files
            .iter()
            .filter(|file| manifest_file_ok(&dir, file))
            .map(|file| file.filename.as_str())
            .collect();
        assert!(!group_files_present(&files, &present, &["Mode"], false));
        // A tag that matches no manifest row cannot look installed.
        assert!(!group_files_present(&files, &present, &["Missing"], false));

        // Untagged files are part of the required set, not of an optional group.
        let base = vec![ListedFile {
            filename: "a.pak".into(),
            install_tags: Vec::new(),
            file_size: 3,
        }];
        let present: std::collections::HashSet<&str> = base
            .iter()
            .filter(|file| manifest_file_ok(&dir, file))
            .map(|file| file.filename.as_str())
            .collect();
        assert!(group_files_present(&base, &present, &[], true));
        assert!(!group_files_present(&base, &present, &[], false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_group_drops_its_tags_but_keeps_required_ones() {
        let groups = serde_json::json!({
            "__required": { "tags": ["Base", "Mode", ""] },
            "quality": { "tags": ["Quality"] },
            "owned": { "tags": ["Owned"] }
        });
        let installed = vec![
            "Base".to_string(),
            "Mode".to_string(),
            "Quality".to_string(),
            "Owned".to_string(),
        ];
        let mut states = std::collections::HashMap::new();
        states.insert("quality".to_string(), false);
        states.insert("owned".to_string(), true);
        let out = tags_after_group_check(&installed, &groups, &states);
        assert!(out.contains(&"Base".to_string()));
        assert!(out.contains(&"Mode".to_string()));
        assert!(!out.contains(&"Quality".to_string()));
        assert!(out.contains(&"Owned".to_string()));
    }

    #[test]
    fn the_tag_fallback_requires_every_group_tag() {
        let groups = serde_json::json!({
            "__required": { "tags": ["Base"] },
            "assets": { "tags": ["A", "B"] }
        });
        let partial = vec!["Base".to_string(), "A".to_string()];
        let states = tag_only_group_states(&partial, &groups);
        assert_eq!(states.get("assets"), Some(&false));
        let complete = vec!["Base".to_string(), "A".to_string(), "B".to_string()];
        let states = tag_only_group_states(&complete, &groups);
        assert_eq!(states.get("assets"), Some(&true));
    }

    #[test]
    fn test_sizes_from_manifest_uses_totals_when_tags_are_empty() {
        let manifest = serde_json::json!({
            "disk_size": 4_000_000_000u64,
            "download_size": 2_500_000_000u64,
            "tag_disk_size": [],
            "tag_download_size": []
        });
        let (disk, download, tags) = sizes_from_manifest(&manifest);
        assert_eq!(disk, 4_000_000_000);
        assert_eq!(download, 2_500_000_000);
        assert!(tags.is_empty());
    }

    #[test]
    fn test_sizes_from_manifest_keeps_base_tag_separate_from_optional() {
        let manifest = serde_json::json!({
            "disk_size": 5_000u64,
            "download_size": 4_000u64,
            "tag_disk_size": [
                {"tag": "", "size": 3_000u64},
                {"tag": "voice_de_de", "size": 2_000u64}
            ],
            "tag_download_size": [
                {"tag": "", "size": 2_200u64},
                {"tag": "voice_de_de", "size": 1_800u64}
            ]
        });
        let (disk, download, tags) = sizes_from_manifest(&manifest);
        assert_eq!(disk, 3_000);
        assert_eq!(download, 2_200);
        assert_eq!(tags.len(), 1);
        assert_eq!(tags[0].tag, "voice_de_de");
        assert_eq!(tags[0].size, 2_000);
    }

    #[test]
    fn test_epic_get_game_settings() {
        let res = epic_get_game_settings("19927295d6e3467887d4e830d8c85963".to_string());
        assert!(res.is_ok());
        let st = res.unwrap();
        assert_eq!(st.app_name, "19927295d6e3467887d4e830d8c85963");
        assert!(st.auto_update);
    }

    #[test]
    fn test_map_tag_label() {
        let (label_de, cat_de) = map_tag_label("voice_de_de");
        assert_eq!(label_de, "Deutsch");
        assert_eq!(cat_de, "languages");

        let (label_fr, cat_fr) = map_tag_label("voice_fr_fr");
        assert_eq!(label_fr, "français");
        assert_eq!(cat_fr, "languages");

        let (label_tex, cat_tex) = map_tag_label("hires_textures");
        assert_eq!(label_tex, "@t:dlc.catHires");
        assert_eq!(cat_tex, "extras");
    }

    #[test]
    fn sdl_groups_give_the_base_required_size_and_one_optional_row() {
        let manifest = serde_json::json!({
            "tag_disk_size": [
                {"tag": "", "size": 100u64},
                {"tag": "CoreChunk", "size": 900u64},
                {"tag": "AssetsChunk", "size": 400u64}
            ],
            "tag_download_size": [
                {"tag": "", "size": 50u64},
                {"tag": "CoreChunk", "size": 800u64},
                {"tag": "AssetsChunk", "size": 300u64}
            ]
        });
        let groups = serde_json::json!({
            "__required": {"name": "Core", "tags": ["CoreChunk", ""]},
            "assets": {"name": "Epic Quality Assets", "tags": ["AssetsChunk"]}
        });
        let (base, base_download, rows) = sdl_options(&manifest, &groups);
        assert_eq!(base, 1_000, "the empty tag is deduplicated");
        assert_eq!(base_download, 850);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].tag, "assets");
        assert_eq!(rows[0].label, "Epic Quality Assets");
        assert_eq!(rows[0].size, 400);
        assert_eq!(rows[0].download_size, 300);
        assert_eq!(rows[0].tags, vec!["AssetsChunk".to_string()]);
        assert_eq!(rows[0].category, "extras");
    }

    #[test]
    fn fortnite_modes_are_in_the_required_base() {
        let manifest = serde_json::json!({
            "tag_disk_size": [
                {"tag": "", "size": 100u64},
                {"tag": "FortniteBR", "size": 900u64},
                {"tag": "GFP_JunoRoot", "size": 400u64},
                {"tag": "GFP_SaveTheWorldRoot", "size": 300u64}
            ],
            "tag_download_size": [
                {"tag": "", "size": 80u64},
                {"tag": "FortniteBR", "size": 800u64},
                {"tag": "GFP_JunoRoot", "size": 350u64},
                {"tag": "GFP_SaveTheWorldRoot", "size": 250u64}
            ]
        });
        let groups = crate::legendary::sdl::with_launcher_groups(
            "Fortnite",
            &crate::legendary::sdl::fallback_groups("Fortnite").expect("Fortnite groups"),
        );
        let (base, base_download, rows) = sdl_options(&manifest, &groups);
        // The mode roots are part of Epic's required set, so the base carries
        // their bytes and they are not optional rows.
        assert_eq!(base, 1_700);
        assert_eq!(base_download, 1_480);
        assert!(rows.iter().all(|row| row.category != "modes"));
    }

    #[test]
    fn sdl_language_groups_land_in_the_language_section() {
        let groups = serde_json::json!({
            "__required": {"tags": [""]},
            "de": {"name": "Deutsch", "tags": ["voice_de_de"]}
        });
        let manifest = serde_json::json!({
            "tag_disk_size": [{"tag": "voice_de_de", "size": 10u64}],
            "tag_download_size": [{"tag": "voice_de_de", "size": 9u64}]
        });
        let (_, _, rows) = sdl_options(&manifest, &groups);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].category, "languages");
    }

    /// Live check: reads the signed-in account's catalog metadata from disk.
    /// Run: `cargo test test_epic_get_game_dlcs -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn test_epic_get_game_dlcs_ginger() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let res = epic_get_game_dlcs("Ginger".to_string()).await.unwrap();
            assert_eq!(res.game_title, "Cyberpunk 2077");
            let phantom = res
                .dlcs
                .iter()
                .find(|d| d.title.contains("Phantom Liberty"))
                .expect("Phantom Liberty DLC must be found");
            // The flags of one DLC describe this machine and this account —
            // installed, downloadable, size — and turn red when the game is
            // uninstalled or another account is signed in. They are printed for
            // the reader; what is asserted is the parser's own work.
            println!(
                "Phantom Liberty: installed={} downloadable={} size={}",
                phantom.installed, phantom.downloadable, phantom.size
            );
            assert!(
                res.dlcs
                    .iter()
                    .all(|d| !d.title.is_empty() && !d.app_id.is_empty()),
                "every DLC the account owns must come back with a title and an id"
            );
        });
    }

    /// Live check: DLC ownership is account specific, so this only runs on demand
    /// against whatever account is signed in on this machine.
    /// Run: `cargo test test_epic_get_game_dlcs -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn test_epic_get_game_dlcs_brill_only_owned() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let res = epic_get_game_dlcs("Brill".to_string()).await.unwrap();
            assert_eq!(res.game_title, "Dead by Daylight");
            // Only the 4 DLCs the user owns must be returned (not the 74 catalog DLCs!)
            assert!(
                res.dlcs.len() <= 6,
                "Only owned DLCs must be returned, found: {}",
                res.dlcs.len()
            );
            // Unowned DLCs (e.g. Castlevania or Doomed Course or unreleased) must NEVER be returned!
            let unowned = res.dlcs.iter().find(|d| {
                d.title.contains("Castlevania")
                    || d.title.contains("Doomed Course")
                    || d.app_id == "a2a562015e724c0ea4ba052c62c9cdee"
            });
            assert!(
                unowned.is_none(),
                "Unowned store DLCs must absolutely be filtered out!"
            );
            // One of the owned DLCs (e.g. Halloween Chapter or Silent Hill) must be found
            let halloween = res
                .dlcs
                .iter()
                .find(|d| d.title.contains("Halloween") || d.title.contains("Silent Hill"));
            assert!(
                halloween.is_some(),
                "A DLC owned by the user must be listed"
            );
            // Dead by Daylight DLCs are account licenses, so downloadable must be false
            if let Some(h) = halloween {
                assert!(
                    !h.downloadable,
                    "DBD account-license DLCs must have downloadable: false"
                );
            }
        });
    }
}
