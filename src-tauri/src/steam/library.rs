//! Installed-game list from `appmanifest_*.acf` and `libraryfolders.vdf`.
//!
//! Owns `SteamGame` and which folders count as libraries. Download progress
//! on a manifest is only trusted while Steam's update flags say the job is
//! running; a bare `steamapps/downloading/<id>` folder is a leftover, not a
//! download.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::catalog::cached_preload_ids;
use super::runtime::{path_key, steam_client_running};
use super::vdf::{parse_vdf, Vdf};

/// Integer field from an app manifest. Missing or junk reads as zero.
fn acf_u64(state: &Vdf, key: &str) -> u64 {
    state
        .get(key)
        .and_then(Vdf::as_str)
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

/// Every `steamapps` folder: the main install plus the extra library folders.
pub fn library_folders(steam: &Path) -> Vec<PathBuf> {
    let main = steam.join("steamapps");
    let mut folders = vec![main.clone()];
    let mut seen = std::collections::HashSet::from([path_key(&main)]);
    let Ok(text) = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf"))
    else {
        return folders;
    };
    let root = parse_vdf(&text);
    let Some(list) = root.get("libraryfolders") else {
        return folders;
    };
    for (_, entry) in list.entries() {
        let Some(path) = entry.get("path").and_then(Vdf::as_str) else {
            continue;
        };
        let candidate = PathBuf::from(path).join("steamapps");
        // The main install is usually listed again with different casing; only a
        // real, unseen folder joins the list.
        if candidate.is_dir() && seen.insert(path_key(&candidate)) {
            folders.push(candidate);
        }
    }
    folders
}

/// One installed Steam game read from its app manifest.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamGame {
    pub app_id: String,
    pub name: String,
    pub install_dir: String,
    pub size_bytes: u64,
    /// Steam's `StateFlags`; 4 means fully installed.
    pub state_flags: u32,
    /// Library folder that holds the game.
    pub library: String,
    /// True only while the manifest says Steam is actively transferring this
    /// app; a leftover `steamapps/downloading/<id>` folder is not enough.
    pub downloading: bool,
    /// Bytes the client has already pulled (`BytesDownloaded`, or `BytesStaged`
    /// while the disk pass is ahead of the network counter).
    pub bytes_downloaded: u64,
    /// Total bytes this job still reports (`BytesToDownload`). Zero when Steam has not written it.
    pub bytes_to_download: u64,
    /// True when the install is a preload (release build is not out yet).
    /// Steam still sets `UpdateRequired` for those, but there is nothing to download.
    #[serde(default)]
    pub preloaded: bool,
}

/// Parses one `appmanifest_<id>.acf` file.
pub fn parse_app_manifest(text: &str, library: &Path) -> Option<SteamGame> {
    let root = parse_vdf(text);
    let state = root.get("AppState")?;
    let app_id = state.get("appid").and_then(Vdf::as_str)?.to_string();
    if app_id.is_empty() {
        return None;
    }
    let name = state
        .get("name")
        .and_then(Vdf::as_str)
        // An empty name is as unusable as a missing one; the app id is the
        // stable fallback the frontend already treats as a placeholder.
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(&app_id)
        .to_string();
    let install_dir = state
        .get("installdir")
        .and_then(Vdf::as_str)
        .unwrap_or("")
        .to_string();
    let size_bytes = state
        .get("SizeOnDisk")
        .and_then(Vdf::as_str)
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let state_flags = state
        .get("StateFlags")
        .and_then(Vdf::as_str)
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(0);
    let mut bytes_to_download = acf_u64(state, "BytesToDownload");
    let mut bytes_downloaded = acf_u64(state, "BytesDownloaded");
    let bytes_to_stage = acf_u64(state, "BytesToStage");
    let build_id = acf_u64(state, "buildid");
    let target_build_id = acf_u64(state, "TargetBuildID");
    let dl_dir = library.join("downloading").join(&app_id);
    // Only a live `downloading/<id>` folder means Steam is transferring files.
    // If paused (bit 512 = 0x200), it is not actively downloading.
    // Byte counters come from the manifest. Walking the download folder to sum
    // file sizes blocks the UI for the whole transfer (tens of GB, constantly
    // rewritten while the poller is running).
    let bytes_staged = acf_u64(state, "BytesStaged");
    let paused = (state_flags & 512) != 0;
    // UpdateRunning (256) or UpdateStarted (1024): Steam marked the job as the
    // one it is transferring. A queued or canceled job keeps the manifest and
    // the folder but never sets these, so it must not look live.
    let update_active = (state_flags & (256 | 1024)) != 0;
    // Bytes already caught up means Steam parked the job (its "Unscheduled"
    // row at 100%) or a tool such as LuaTools left `downloading/<id>` behind.
    let work_left = bytes_to_download > bytes_downloaded || bytes_to_stage > bytes_staged;
    let downloading = dl_dir.is_dir() && !paused && work_left && update_active;
    // Steam's download row ("Veriler indiriliyor") is BytesDownloaded /
    // BytesToDownload. BytesStaged is the separate disk pass ("Dosyalar
    // güncelleniyor") and is a different total, so it must not replace the
    // download line. Use it only while the network counter is still zero.
    if downloading && bytes_downloaded == 0 && bytes_staged > 0 && bytes_to_stage > 0 {
        bytes_downloaded = bytes_staged;
        bytes_to_download = bytes_to_stage;
    }
    Some(SteamGame {
        app_id,
        name,
        install_dir,
        size_bytes,
        state_flags,
        library: library.to_string_lossy().to_string(),
        downloading,
        bytes_downloaded,
        bytes_to_download,
        // A preload has encrypted depots (buildid > 0) with no public target
        // build yet (TargetBuildID == 0) and keeps UpdateRequired set until release day.
        preloaded: (state_flags & 2) != 0
            && bytes_to_download == 0
            && bytes_to_stage == 0
            && build_id > 0
            && target_build_id == 0,
    })
}

/// One installed app read from its own manifest.
///
/// A hotkey watcher only needs the app that just started, not the whole library:
/// walking every manifest each time a game opens is wasted work.
pub fn installed_game(steam: &Path, app_id: &str) -> Option<SteamGame> {
    if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    for folder in library_folders(steam) {
        let manifest = folder.join(format!("appmanifest_{app_id}.acf"));
        let Ok(text) = std::fs::read_to_string(&manifest) else {
            continue;
        };
        let Some(game) = parse_app_manifest(&text, &folder) else {
            continue;
        };
        if is_steam_library_noise(&game.app_id, &game.name) {
            continue;
        }
        return Some(game);
    }
    None
}

/// Reads every app manifest across all library folders, newest first.
pub fn installed_games(steam: &Path) -> Vec<SteamGame> {
    let mut games: Vec<SteamGame> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let steam_running = steam_client_running(steam);
    let preloads = cached_preload_ids(steam);
    for folder in library_folders(steam) {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !file_name.starts_with("appmanifest_") || !file_name.ends_with(".acf") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            if let Some(mut game) = parse_app_manifest(&text, &folder) {
                if is_steam_library_noise(&game.app_id, &game.name) {
                    continue;
                }
                if !steam_running {
                    game.downloading = false;
                }
                if !game.preloaded {
                    if let Ok(id) = game.app_id.parse::<u32>() {
                        if preloads.contains(&id) {
                            game.preloaded = true;
                        }
                    }
                }
                // A game left behind in an old library folder must not appear twice.
                if seen.insert(game.app_id.clone()) {
                    games.push(game);
                }
            }
        }
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/// Tools and SDKs Steam installs next to games (not playable titles).
pub(super) fn is_steam_library_noise(app_id: &str, name: &str) -> bool {
    if app_id == "228980" {
        return true;
    }
    let n = name.to_ascii_lowercase();
    n.contains("steamworks common redistributables")
        || n.contains("steamworks redistributable")
        || n.starts_with("steam linux runtime")
        || n.starts_with("proton ")
        || n == "proton experimental"
        || n.contains("steamworks sdk")
        || n == "source sdk"
        || n.starts_with("source sdk ")
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::path::Path;

    use super::super::vdf::parse_vdf;

    const APP_MANIFEST: &str = r#"
    "AppState"
    {
    	"appid"		"620"
    	"Universe"		"1"
    	"name"		"Portal 2"
    	"installdir"		"Portal 2"
    	"SizeOnDisk"		"12345678901"
    	"StateFlags"		"4"
    }
    "#;

    const APP_MANIFEST_DOWNLOADING: &str = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"installdir"		"Counter-Strike Global Offensive"
    	"SizeOnDisk"		"100"
    	"StateFlags"		"1026"
    	"BytesToDownload"		"4000"
    	"BytesDownloaded"		"1000"
    }
    "#;

    #[test]
    fn app_manifest_reads_game_fields() {
        let game =
            parse_app_manifest(APP_MANIFEST, Path::new(r"D:\SteamLibrary\steamapps")).expect("game");
        assert_eq!(game.app_id, "620");
        assert_eq!(game.name, "Portal 2");
        assert_eq!(game.install_dir, "Portal 2");
        assert_eq!(game.size_bytes, 12_345_678_901);
        assert_eq!(game.state_flags, 4);
        assert_eq!(game.bytes_downloaded, 0);
        assert_eq!(game.bytes_to_download, 0);
        assert!(game.library.ends_with("steamapps"));
        assert!(!game.preloaded);
    }
    #[test]
    fn empty_manifest_name_falls_back_to_the_app_id() {
        let manifest = r#"
    "AppState"
    {
    	"appid"		"620"
    	"name"		""
    	"installdir"		"Portal 2"
    	"StateFlags"		"4"
    }
    "#;
        let game =
            parse_app_manifest(manifest, Path::new(r"D:\SteamLibrary\steamapps")).expect("game");
        assert_eq!(game.name, "620");
    }

    #[test]
    fn preload_manifest_is_not_an_update() {
        let preload = r#"
    "AppState"
    {
    	"appid"		"3962600"
    	"name"		"AION 2"
    	"installdir"		"AION2"
    	"StateFlags"		"6"
    	"buildid"		"17000001"
    	"TargetBuildID"		"0"
    	"BytesToDownload"		"0"
    	"BytesToStage"		"0"
    }
    "#;
        let game = parse_app_manifest(preload, Path::new("x")).expect("game");
        assert!(game.preloaded);
        assert_eq!(game.state_flags, 6);
    }
    #[test]
    fn real_update_with_a_newer_build_is_not_a_preload() {
        let update = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"6"
    	"buildid"		"100"
    	"TargetBuildID"		"200"
    	"BytesToDownload"		"0"
    	"BytesToStage"		"0"
    }
    "#;
        let game = parse_app_manifest(update, Path::new("x")).expect("game");
        assert!(!game.preloaded);
    }
    #[test]
    fn queued_bytes_keep_an_update_even_without_a_target_build() {
        let update = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"6"
    	"buildid"		"100"
    	"TargetBuildID"		"0"
    	"BytesToDownload"		"4096"
    }
    "#;
        let game = parse_app_manifest(update, Path::new("x")).expect("game");
        assert!(!game.preloaded);
    }
    #[test]
    fn broken_or_empty_documents_never_panic() {
        assert!(parse_app_manifest("", Path::new("x")).is_none());
        assert!(parse_app_manifest("\"AppState\" { \"name\"", Path::new("x")).is_none());
        assert_eq!(parse_vdf("not vdf at all").entries().len(), 0);
        assert_eq!(
            parse_app_manifest(APP_MANIFEST, Path::new("x"))
                .unwrap()
                .app_id,
            "620"
        );
    }
    #[test]
    fn app_manifest_reads_download_bytes_without_treating_them_as_live() {
        let game = parse_app_manifest(APP_MANIFEST_DOWNLOADING, Path::new("x")).expect("game");
        assert_eq!(game.app_id, "730");
        assert_eq!(game.bytes_downloaded, 1000);
        assert_eq!(game.bytes_to_download, 4000);
        assert_eq!(game.state_flags, 1026);
        assert!(!game.downloading);
    }
    #[test]
    fn downloading_folder_marks_a_live_download() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let game = parse_app_manifest(APP_MANIFEST_DOWNLOADING, &tmp).expect("game");
        assert!(game.downloading);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn a_queued_or_canceled_install_is_not_a_live_download() {
        let tmp =
            std::env::temp_dir().join(format!("efxlve-steam-dl-queued-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        // A canceled/unstarted first install keeps the bytes and the folder,
        // but Steam clears the running bits.
        let queued = r#"
    "AppState"
    {
        "appid"             "730"
        "name"              "Counter-Strike 2"
        "StateFlags"        "2"
        "BytesToDownload"   "4000"
        "BytesDownloaded"   "1000"
    }
    "#;
        let game = parse_app_manifest(queued, &tmp).expect("game");
        assert!(!game.downloading);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn a_download_folder_without_a_manifest_is_not_a_game() {
        let tmp =
            std::env::temp_dir().join(format!("efxlve-steam-dl-ghost-{}", std::process::id()));
        std::fs::create_dir_all(tmp.join("steamapps").join("downloading").join("632470"))
            .expect("temp downloading dir");
        // No app manifest names this app, so there are no byte counters and no
        // title to show; the folder alone is a leftover, not a download.
        assert!(installed_games(&tmp).is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn paused_download_is_not_marked_downloading() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-paused-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let paused_vdf = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1538"
    	"BytesToDownload"		"4000"
    	"BytesDownloaded"		"1000"
    }
    "#;
        let game = parse_app_manifest(paused_vdf, &tmp).expect("game");
        assert!(!game.downloading);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn staging_bytes_used_when_download_bytes_zero() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-staging-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let staging_vdf = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1026"
    	"BytesToDownload"		"0"
    	"BytesDownloaded"		"0"
    	"BytesToStage"		"8000"
    	"BytesStaged"		"4000"
    }
    "#;
        let game = parse_app_manifest(staging_vdf, &tmp).expect("game");
        assert!(game.downloading);
        assert_eq!(game.bytes_to_download, 8000);
        assert_eq!(game.bytes_downloaded, 4000);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn staged_bytes_show_progress_while_the_download_counter_is_still_zero() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-stageonly-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        // Fully installed build that is patching. Steam has already named the
        // download size, but BytesDownloaded is still 0 while bytes are staged.
        let staging_vdf = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1030"
    	"BytesToDownload"		"761417584"
    	"BytesDownloaded"		"0"
    	"BytesToStage"		"2231094511"
    	"BytesStaged"		"580000000"
    }
    "#;
        let game = parse_app_manifest(staging_vdf, &tmp).expect("game");
        assert!(game.downloading);
        assert_eq!(game.bytes_downloaded, 580_000_000);
        assert_eq!(game.bytes_to_download, 2_231_094_511);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn the_download_row_stays_on_the_network_counter_while_staging_runs() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-both-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        // Steam's "Veriler indiriliyor" line is 200289152/761417584.
        // BytesStaged is the other bar and must not replace it.
        let both = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1030"
    	"BytesToDownload"		"761417584"
    	"BytesDownloaded"		"200289152"
    	"BytesToStage"		"2231094511"
    	"BytesStaged"		"886817329"
    }
    "#;
        let game = parse_app_manifest(both, &tmp).expect("game");
        assert!(game.downloading);
        assert_eq!(game.bytes_downloaded, 200_289_152);
        assert_eq!(game.bytes_to_download, 761_417_584);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn a_download_with_no_staged_bytes_uses_the_network_counter() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-net-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let net = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1026"
    	"BytesToDownload"		"4000"
    	"BytesDownloaded"		"1000"
    	"BytesToStage"		"0"
    	"BytesStaged"		"0"
    }
    "#;
        let game = parse_app_manifest(net, &tmp).expect("game");
        assert!(game.downloading);
        assert_eq!(game.bytes_downloaded, 1000);
        assert_eq!(game.bytes_to_download, 4000);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn finished_bytes_are_not_a_live_download() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-done-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let done = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"1026"
    	"BytesToDownload"		"4000"
    	"BytesDownloaded"		"4000"
    }
    "#;
        let game = parse_app_manifest(done, &tmp).expect("game");
        assert!(!game.downloading);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn installed_game_with_a_leftover_download_folder_is_not_downloading() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-dl-left-{}", std::process::id()));
        let dl = tmp.join("downloading").join("730");
        std::fs::create_dir_all(&dl).expect("temp downloading dir");
        let installed = r#"
    "AppState"
    {
    	"appid"		"730"
    	"name"		"Counter-Strike 2"
    	"StateFlags"		"4"
    	"BytesToDownload"		"9000"
    	"BytesDownloaded"		"1000"
    }
    "#;
        let game = parse_app_manifest(installed, &tmp).expect("game");
        assert!(!game.downloading);
        let _ = std::fs::remove_dir_all(&tmp);
    }
    #[test]
    fn steamworks_redistributables_are_not_games() {
        assert!(is_steam_library_noise("228980", "Anything"));
        assert!(is_steam_library_noise(
            "1",
            "Steamworks Common Redistributables"
        ));
        assert!(is_steam_library_noise("0", "Proton 9.0"));
        assert!(!is_steam_library_noise("730", "Counter-Strike 2"));
        assert!(!is_steam_library_noise(
            "2322010",
            "Grand Theft Auto V Enhanced"
        ));
    }

    #[test]
    fn one_installed_app_is_read_by_its_own_manifest() {
        let tmp = std::env::temp_dir().join(format!("efxlve-steam-app-{}", std::process::id()));
        let steamapps = tmp.join("steamapps");
        std::fs::create_dir_all(&steamapps).expect("temp steamapps dir");
        std::fs::write(steamapps.join("appmanifest_620.acf"), APP_MANIFEST).expect("manifest");

        let game = installed_game(&tmp, "620").expect("installed app");
        assert_eq!(game.name, "Portal 2");
        assert_eq!(game.library, steamapps.to_string_lossy());
        assert!(installed_game(&tmp, "999").is_none());
        // Only digits may become a manifest file name.
        assert!(installed_game(&tmp, "../620").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
