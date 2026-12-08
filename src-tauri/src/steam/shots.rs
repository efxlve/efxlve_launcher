//! Screenshots the Steam client already saved for one app, plus the captures
//! the launcher hotkey wrote for the same title.
//!
//! Read-only for the client's own files. Files stay where Steam wrote them;
//! this module only lists them and opens the originals.

use std::collections::HashSet;
use std::path::PathBuf;

use super::achievements::steam_account_id;
use super::runtime::steam_install_path;

use crate::legendary::screenshots::{
    capture_item, clean_folder_name, file_to_data_url, file_to_preview_data_url, format_bytes,
    game_screenshots_dir, get_file_local_datetime_str, get_user_pictures_dir, GameScreenshotItem,
};

/// Title from the app manifest, so launcher captures land under the same
/// per-game folder the gallery reads.
fn steam_game_title(app_id: &str) -> Option<String> {
    let steam = steam_install_path()?;
    super::installed_game(&steam, app_id).map(|game| game.name)
}

/// The title a launcher capture is filed under: the manifest name, or the same
/// fallback the list uses once the game is no longer installed. Without the
/// fallback a removed game could list its captures but never open one.
fn launcher_title(app_id: &str) -> String {
    steam_game_title(app_id).unwrap_or_else(|| format!("Steam {app_id}"))
}

/// Folders the launcher hotkey writes for this game.
///
/// `game_screenshots_dir` is today's root; the two Pictures paths are older
/// defaults a capture can still live in after the folder changes.
fn launcher_capture_roots(title: &str, app_name: &str) -> Vec<PathBuf> {
    let pictures = get_user_pictures_dir();
    let mut roots: Vec<PathBuf> = Vec::new();
    for clean in [clean_folder_name(title), clean_folder_name(app_name)] {
        if clean.is_empty() {
            continue;
        }
        roots.push(game_screenshots_dir(&clean));
        roots.push(pictures.join("Efxlve Screenshots").join(&clean));
        roots.push(pictures.join(&clean));
    }
    roots
}

/// Screenshots taken by the Steam client for one app
/// (`userdata/<account>/760/remote/<app>/screenshots`).
///
/// Read-only: the files belong to the Steam client, so the gallery shows its
/// thumbnails and opens the originals, but never edits or deletes them.
#[tauri::command]
pub async fn steam_get_game_screenshots(app_id: String) -> Vec<GameScreenshotItem> {
    // Disk reads and thumbnail generation stay off the main thread: a sync
    // command runs on it and a gallery of large PNGs would freeze the window.
    tokio::task::spawn_blocking(move || steam_shots_for(&app_id))
        .await
        .unwrap_or_default()
}

fn steam_shots_for(app_id: &str) -> Vec<GameScreenshotItem> {
    let title = launcher_title(app_id);
    let mut items = steam_client_shots(app_id, &title);
    items.extend(launcher_shots(app_id, &title));
    newest_unique(items, 300)
}

/// One row per path, newest first, capped.
///
/// The client's own files are collected first, so a launcher root pointed at
/// Steam's folder keeps the read-only client row instead of a duplicate.
fn newest_unique(mut items: Vec<GameScreenshotItem>, cap: usize) -> Vec<GameScreenshotItem> {
    let mut seen = HashSet::new();
    items.retain(|item| seen.insert(item.file_path.clone()));
    items.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    items.truncate(cap);
    items
}

/// The client's own captures for this app.
fn steam_client_shots(app_id: &str, game_title: &str) -> Vec<GameScreenshotItem> {
    let Some(root) = steam_screenshots_root(app_id) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };

    let mut items = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        let lower = file_name.to_lowercase();
        if !(lower.ends_with(".jpg") || lower.ends_with(".jpeg") || lower.ends_with(".png")) {
            continue;
        }
        let Ok(metadata) = std::fs::metadata(&path) else {
            continue;
        };
        let timestamp = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let date_str = get_file_local_datetime_str(&path, &metadata, timestamp);
        // The gallery stays light with the client's thumbnail; without one the
        // file gets a generated preview, never a full-size data URL. The
        // original is loaded only when the lightbox, share sheet or clipboard
        // asks for it.
        let thumb = root.join("thumbnails").join(&file_name);
        let data_url = if thumb.is_file() {
            file_to_data_url(&thumb)
        } else {
            file_to_preview_data_url(&path)
        };
        let Some(data_url) = data_url else {
            continue;
        };
        let size_bytes = metadata.len();
        items.push(GameScreenshotItem {
            id: format!("{file_name}_{timestamp}"),
            file_path: path.to_string_lossy().to_string(),
            file_name,
            date_str,
            timestamp,
            size_bytes,
            size_str: format_bytes(size_bytes),
            data_url,
            full_data_url: String::new(),
            game_title: game_title.to_string(),
            read_only: true,
        });
    }
    items
}

/// Captures the launcher hotkey wrote for this title.
fn launcher_shots(app_id: &str, title: &str) -> Vec<GameScreenshotItem> {
    let app_name = format!("steam::{app_id}");
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    for root in launcher_capture_roots(title, &app_name) {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || !seen.insert(path.clone()) {
                continue;
            }
            if let Some(item) = capture_item(&path) {
                items.push(item);
            }
        }
    }
    items
}

/// Full-resolution data URL for one Steam or launcher capture, on demand.
#[tauri::command]
pub async fn steam_get_screenshot_full_data(
    app_id: String,
    file_path: String,
) -> Result<String, String> {
    // Reading and encoding one original is megabytes of work: keep it off the
    // main thread.
    tokio::task::spawn_blocking(move || steam_full_data_for(&app_id, &file_path))
        .await
        .map_err(|e| e.to_string())?
}

fn steam_full_data_for(app_id: &str, file_path: &str) -> Result<String, String> {
    let path = PathBuf::from(file_path);
    let app_name = format!("steam::{app_id}");
    // Only the client's own folder or the launcher's per-game captures may be
    // read here. A removed game has no manifest, so the same fallback title the
    // list used decides which launcher folder belongs to it.
    let steam_root_allowed =
        steam_screenshots_root(app_id).is_some_and(|root| is_inside_root(&path, &root));
    let launcher_allowed = launcher_capture_roots(&launcher_title(app_id), &app_name)
        .iter()
        .any(|root| is_inside_root(&path, root));
    if !steam_root_allowed && !launcher_allowed {
        return Err("@t:ss.fileNotFound".to_string());
    }
    let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err("@t:ss.fileNotFound".to_string());
    }
    file_to_data_url(&path).ok_or_else(|| "@t:ss.fileNotFound".to_string())
}

/// True when `path` really lives under `root`.
///
/// Both sides are resolved first: a `..` step or a link pointing elsewhere would
/// pass a plain `starts_with` on the lexical path and hand the gallery a file
/// from another folder.
fn is_inside_root(path: &std::path::Path, root: &std::path::Path) -> bool {
    let (Ok(path), Ok(root)) = (std::fs::canonicalize(path), std::fs::canonicalize(root)) else {
        return false;
    };
    path.starts_with(root)
}

/// `userdata/<account>/760/remote/<app>/screenshots` for a numeric app id.
fn steam_screenshots_root(app_id: &str) -> Option<std::path::PathBuf> {
    if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let steam = steam_install_path()?;
    let account = steam_account_id(&steam)?;
    Some(
        steam
            .join("userdata")
            .join(account.to_string())
            .join("760")
            .join("remote")
            .join(app_id)
            .join("screenshots"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(path: &str, timestamp: u64, read_only: bool) -> GameScreenshotItem {
        GameScreenshotItem {
            id: format!("{path}_{timestamp}"),
            file_path: path.to_string(),
            file_name: path.to_string(),
            date_str: String::new(),
            timestamp,
            size_bytes: 1,
            size_str: "1 B".to_string(),
            data_url: String::new(),
            full_data_url: String::new(),
            game_title: "Portal 2".to_string(),
            read_only,
        }
    }

    #[test]
    fn the_merge_keeps_one_row_per_path_and_sorts_newest_first() {
        let items = vec![
            shot("steam.png", 10, true),
            shot("launcher.png", 30, false),
            // Same path again: the first (client) row wins.
            shot("steam.png", 10, false),
            shot("older.png", 20, false),
        ];
        let merged = newest_unique(items, 3);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].file_path, "launcher.png");
        assert_eq!(merged[1].file_path, "older.png");
        assert_eq!(merged[2].file_path, "steam.png");
        assert!(merged.iter().find(|item| item.file_path == "steam.png").unwrap().read_only);
        // The cap drops the oldest rows, never the newest.
        assert!(!newest_unique(vec![shot("a.png", 1, false), shot("b.png", 2, false)], 1)
            .iter()
            .any(|item| item.timestamp == 1));
    }

    #[test]
    fn a_path_outside_the_capture_root_is_refused() {
        let base = std::env::temp_dir().join(format!("efxlve-shots-{}", std::process::id()));
        let root = base.join("root");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&root).unwrap();
        let inside = root.join("shot.png");
        std::fs::write(&inside, b"x").unwrap();
        let outside = base.join("outside.png");
        std::fs::write(&outside, b"x").unwrap();

        assert!(is_inside_root(&inside, &root));
        // A `..` step is resolved before the check; the lexical path starts with
        // the root and used to pass.
        let escape = root.join("..").join("outside.png");
        assert!(!is_inside_root(&escape, &root));
        // A file that does not exist can never be proven to be inside.
        assert!(!is_inside_root(&root.join("missing.png"), &root));

        let _ = std::fs::remove_dir_all(&base);
    }

    /// Live check for the client's own screenshots.
    /// Run: `cargo test live_steam_screenshots -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_steam_screenshots() {
        for app in ["730", "359550", "381210"] {
            let items = steam_shots_for(app);
            println!("{app}: {} screenshots", items.len());
            for item in items.iter().take(3) {
                println!(
                    "  {} | {} | {} | thumb {} | full {}",
                    item.file_name,
                    item.date_str,
                    item.size_str,
                    item.data_url.len(),
                    item.full_data_url.len()
                );
            }
        }
    }
}
