//! owned-game library and installed-cave merge.
//!
//! `Fetch.ProfileOwnedKeys` is the player library (purchases, claims, gifts);
//! `Fetch.ProfileGames` is the developer upload list and is deliberately not
//! used. Caves from `Fetch.Caves` are merged in so an installed game keeps its
//! path and size even when it is missing from the owned-key response.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::accounts;
use super::daemon::Butlerd;

/// One itch.io product plus the install facts butlerd knows about it.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItchGame {
    pub id: i64,
    pub title: String,
    pub url: Option<String>,
    pub cover_url: Option<String>,
    pub still_cover_url: Option<String>,
    pub short_text: Option<String>,
    pub classification: Option<String>,
    pub developer: Option<String>,
    pub platforms: Value,
    pub installed: bool,
    pub install_folder: Option<String>,
    pub installed_size: i64,
    pub cave_id: Option<String>,
    pub version: Option<String>,
    pub platform: Option<String>,
    pub seconds_run: i64,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ItchLibraryCache {
    pub profile_id: Option<i64>,
    pub fetched_at: u64,
    pub games: Vec<ItchGame>,
}

fn cache_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("itch")
        .join("library.json")
}

pub fn read_cache(app: &AppHandle) -> ItchLibraryCache {
    std::fs::read_to_string(cache_path(app))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

pub fn write_cache(app: &AppHandle, cache: &ItchLibraryCache) {
    let path = cache_path(app);
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(cache) {
        let _ = std::fs::write(path, text);
    }
}

/// The cache belongs to the active profile. After an account switch the old
/// file is still on disk, so it must not leak into the new account's library.
fn active_cache(app: &AppHandle) -> Option<ItchLibraryCache> {
    let active = accounts::load_account(app).active_profile_id?;
    let cache = read_cache(app);
    (cache.profile_id == Some(active)).then_some(cache)
}

pub fn games(app: &AppHandle) -> Vec<ItchGame> {
    active_cache(app)
        .map(|cache| cache.games)
        .unwrap_or_default()
}

pub fn find(app: &AppHandle, game_id: i64) -> Option<ItchGame> {
    games(app).into_iter().find(|game| game.id == game_id)
}

pub fn cave_id(app: &AppHandle, game_id: i64) -> Option<String> {
    find(app, game_id).and_then(|game| game.cave_id)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Refreshes the owned library and the installed caves in one pass.
pub async fn sync(
    app: &AppHandle,
    client: &Butlerd,
    profile_id: i64,
) -> Result<Vec<ItchGame>, String> {
    let owned = fetch_all(
        client,
        "Fetch.ProfileOwnedKeys",
        json!({ "profileId": profile_id, "limit": 500 }),
        true,
    )
    .await?;
    let caves = fetch_all(
        client,
        "Fetch.Caves",
        json!({ "profileId": profile_id, "limit": 500 }),
        false,
    )
    .await?;

    // `check_updates` writes the pending flags into the cache, but every sync
    // rebuilds the rows; carry the flags over so a manual refresh cannot make
    // an available update badge disappear until the next check.
    let previous: std::collections::HashMap<i64, bool> = active_cache(app)
        .map(|cache| {
            cache
                .games
                .into_iter()
                .map(|game| (game.id, game.update_available))
                .collect()
        })
        .unwrap_or_default();

    let mut by_id: std::collections::BTreeMap<i64, ItchGame> = std::collections::BTreeMap::new();
    for key in &owned {
        let Some(game) = key.get("game") else {
            continue;
        };
        if !is_game(game) {
            continue;
        }
        if let Some(info) = game_to_itch(game) {
            by_id.insert(info.id, info);
        }
    }

    for cave in &caves {
        let Some(game) = cave.get("game") else {
            continue;
        };
        if !is_game(game) {
            continue;
        }
        let Some(mut info) = game_to_itch(game) else {
            continue;
        };
        merge_cave(&mut info, cave);
        // An installed game can be missing from the owned-key response (a
        // revoked key, a delisted page, pagination trouble). Keep it so its
        // files never become invisible. When both rows exist, the cave only
        // contributes install state; the owned row keeps its metadata.
        if let Some(existing) = by_id.get_mut(&info.id) {
            existing.cave_id = info.cave_id;
            existing.installed = info.installed;
            existing.install_folder = info.install_folder;
            existing.installed_size = info.installed_size;
            if info.version.is_some() {
                existing.version = info.version;
            }
            existing.platform = info.platform;
            existing.seconds_run = existing.seconds_run.max(info.seconds_run);
        } else {
            by_id.insert(info.id, info);
        }
    }

    let mut games: Vec<ItchGame> = by_id.into_values().collect();
    for game in &mut games {
        if let Some(update) = previous.get(&game.id) {
            game.update_available = *update;
        }
    }
    let cache = ItchLibraryCache {
        profile_id: Some(profile_id),
        fetched_at: now_secs(),
        games: games.clone(),
    };
    write_cache(app, &cache);
    Ok(games)
}

async fn fetch_all(
    client: &Butlerd,
    method: &str,
    base: Value,
    fresh_first: bool,
) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    let mut cursor: Option<String> = None;
    for page in 0..50 {
        let mut params = base.clone();
        if let Some(object) = params.as_object_mut() {
            object.remove("cursor");
            object.insert("fresh".to_string(), json!(fresh_first && page == 0));
            if let Some(cursor) = &cursor {
                object.insert("cursor".to_string(), json!(cursor));
            }
        }
        let result = client
            .call_timeout(method, params, std::time::Duration::from_secs(90))
            .await?;
        out.extend(
            result
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
        );
        cursor = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .filter(|cursor| !cursor.is_empty())
            .map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    Ok(out)
}

fn is_game(game: &Value) -> bool {
    match game.get("classification").and_then(Value::as_str) {
        None => true,
        Some(classification) => classification.eq_ignore_ascii_case("game"),
    }
}

fn string_at(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

fn game_to_itch(game: &Value) -> Option<ItchGame> {
    let id = game.get("id").and_then(Value::as_i64)?;
    let title = string_at(game, "title")?;
    let developer = game
        .get("user")
        .and_then(|user| {
            string_at(user, "displayName").or_else(|| string_at(user, "username"))
        });
    Some(ItchGame {
        id,
        title,
        url: string_at(game, "url"),
        cover_url: string_at(game, "coverUrl").or_else(|| string_at(game, "cover_url")),
        still_cover_url: string_at(game, "stillCoverUrl")
            .or_else(|| string_at(game, "still_cover_url")),
        short_text: string_at(game, "shortText").or_else(|| string_at(game, "short_text")),
        classification: string_at(game, "classification"),
        developer,
        platforms: game
            .get("platforms")
            .cloned()
            .unwrap_or_else(|| json!({})),
        ..ItchGame::default()
    })
}

fn merge_cave(game: &mut ItchGame, cave: &Value) {
    game.cave_id = string_at(cave, "id");
    let install = cave.get("installInfo").cloned().unwrap_or(Value::Null);
    let folder = string_at(&install, "installFolder")
        .or_else(|| string_at(&install, "install_folder"));
    let installed = folder
        .as_deref()
        .map(|path| std::path::Path::new(path).is_dir())
        .unwrap_or(false);
    game.installed = installed;
    game.install_folder = folder;
    game.installed_size = install
        .get("installedSize")
        .and_then(Value::as_i64)
        .or_else(|| install.get("installed_size").and_then(Value::as_i64))
        .unwrap_or(0);
    game.seconds_run = cave
        .get("stats")
        .and_then(|stats| stats.get("secondsRun"))
        .and_then(Value::as_i64)
        .unwrap_or(0);

    let upload = cave.get("upload").cloned().unwrap_or(Value::Null);
    game.version = string_at(&upload, "channelName")
        .or_else(|| string_at(&upload, "displayName"))
        .or_else(|| string_at(&upload, "filename"));
    game.platform = platform_of(&upload);
}

fn platform_of(upload: &Value) -> Option<String> {
    let platforms = upload.get("platforms")?.as_object()?;
    for key in ["windows", "linux", "osx"] {
        if platforms.get(key).map(|value| value.is_truthy()).unwrap_or(false) {
            return Some(key.to_string());
        }
    }
    None
}

trait Truthy {
    fn is_truthy(&self) -> bool;
}

impl Truthy for Value {
    fn is_truthy(&self) -> bool {
        match self {
            Value::Bool(value) => *value,
            Value::String(value) => !value.is_empty(),
            Value::Number(number) => number.as_i64().map(|n| n != 0).unwrap_or(true),
            Value::Null => false,
            _ => true,
        }
    }
}

/// Records the cave butlerd created or updated.
pub fn record_install(
    app: &AppHandle,
    game_id: i64,
    cave_id: &str,
    install_folder: &str,
    installed_size: i64,
    version: Option<String>,
    platform: Option<String>,
) {
    let Some(mut cache) = active_cache(app) else {
        return;
    };
    for game in &mut cache.games {
        if game.id == game_id {
            game.installed = true;
            game.cave_id = Some(cave_id.to_string());
            // An empty folder or size means the answer was incomplete; keep the
            // value the cache already has instead of overwriting it.
            if !install_folder.trim().is_empty() {
                game.install_folder = Some(install_folder.to_string());
            }
            if installed_size > 0 {
                game.installed_size = installed_size;
            }
            game.version = version.clone();
            game.platform = platform.clone();
            game.update_available = false;
        }
    }
    cache.fetched_at = now_secs();
    write_cache(app, &cache);
}

pub fn record_uninstall(app: &AppHandle, game_id: i64) {
    let Some(mut cache) = active_cache(app) else {
        return;
    };
    for game in &mut cache.games {
        if game.id == game_id {
            game.installed = false;
            game.cave_id = None;
            game.install_folder = None;
            game.installed_size = 0;
            game.update_available = false;
        }
    }
    write_cache(app, &cache);
}

pub fn set_updates(app: &AppHandle, updated_cave_ids: &[String]) {
    let Some(mut cache) = active_cache(app) else {
        return;
    };
    for game in &mut cache.games {
        let is_updated = game
            .cave_id
            .as_deref()
            .map(|cave| updated_cave_ids.iter().any(|id| id == cave))
            .unwrap_or(false);
        game.update_available = is_updated;
    }
    write_cache(app, &cache);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_games_enter_the_player_library() {
        assert!(is_game(&json!({ "id": 1, "title": "A" })));
        assert!(is_game(&json!({ "classification": "game" })));
        assert!(!is_game(&json!({ "classification": "assets" })));
        assert!(!is_game(&json!({ "classification": "soundtrack" })));
    }

    #[test]
    fn cave_facts_merge_into_the_owned_record() {
        let mut game = ItchGame {
            id: 7,
            title: "Overland".to_string(),
            ..ItchGame::default()
        };
        let folder = std::env::temp_dir().to_string_lossy().to_string();
        merge_cave(
            &mut game,
            &json!({
                "id": "cave-1",
                "installInfo": { "installFolder": folder, "installedSize": 42 },
                "stats": { "secondsRun": 120 },
                "upload": { "channelName": "windows", "platforms": { "windows": true } }
            }),
        );
        assert_eq!(game.cave_id.as_deref(), Some("cave-1"));
        assert!(game.installed);
        assert_eq!(game.installed_size, 42);
        assert_eq!(game.version.as_deref(), Some("windows"));
        assert_eq!(game.platform.as_deref(), Some("windows"));
        assert_eq!(game.seconds_run, 120);
    }
}
