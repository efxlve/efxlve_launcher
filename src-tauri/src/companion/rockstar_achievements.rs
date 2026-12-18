//! Rockstar Social Club achievements.
//!
//! `scapi.rockstargames.com/achievements/awardedAchievements` lists every
//! achievement of a title by its Rockstar number, with `achieved` and
//! `dateAchieved`. Names, descriptions and icons come from the public Steam
//! Community achievements page of the same game. Steam orders achievements
//! differently, so the number-to-Steam mapping is built by matching the Steam
//! names against the launcher's own Social Club list in
//! `Documents\Rockstar Games\Social Club\Titles\<title>\metadata.dat`
//! (Rockstar numbers are positions in that list).
//!
//! When the local Social Club metadata does not match the Steam schema the
//! page falls back to honest numbered entries rather than guessing names. A
//! local `rockstar_achievements.json` catalogue (keyed by achievement title id)
//! still acts as an override for titles without a Steam release.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::legendary::models::{AchievementItem, GameAchievementsResponse};
use crate::steam::CommunityAchievement;

use super::rockstar;

const AWARDED_URL: &str = "https://scapi.rockstargames.com/achievements/awardedAchievements";
const STEAM_ACHIEVEMENTS_URL: &str = "https://steamcommunity.com/achievements";
const STEAM_ICON_ROOT: &str = "https://shared.fastly.steamstatic.com/community_assets/images/apps";
const SCHEMA_TTL_SECS: u64 = 7 * 24 * 60 * 60;
const METADATA_MAGIC: [u8; 4] = [0x01, 0x00, 0x02, 0x00];
const METADATA_HEADER_BYTES: usize = 4 + 8 * 4;
const ACHIEVEMENT_TABLE_FLAG: u32 = 1;
const STRINGS_PER_ACHIEVEMENT: usize = 3;
const MAX_METADATA_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
struct Definition {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    hidden: bool,
}

fn catalog_path() -> PathBuf {
    super::accounts::data_dir().join("rockstar_achievements.json")
}

fn load_catalog(achievement_id: &str) -> Vec<Definition> {
    let Ok(text) = std::fs::read_to_string(catalog_path()) else {
        return Vec::new();
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    let Some(rows) = root.get(achievement_id).and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| serde_json::from_value::<Definition>(row.clone()).ok())
        .collect()
}

/// One entry from the SCAPI answer. The API lists the whole set, not only the
/// unlocks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Awarded {
    pub id: String,
    pub achieved: bool,
    pub date: Option<String>,
}

pub(crate) fn parse_awarded(value: &serde_json::Value) -> Vec<Awarded> {
    let Some(map) = value.get("awardedAchievements").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut out: Vec<Awarded> = map
        .iter()
        .filter_map(|(id, entry)| {
            let id = id.trim();
            if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let achieved = entry.get("achieved").and_then(|v| v.as_bool()).unwrap_or(false);
            let raw_date = entry
                .get("dateAchieved")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let date = if achieved && !raw_date.is_empty() {
                // SCAPI timestamps are UTC without a zone suffix; mark them so
                // the frontend does not read them as local time.
                let iso = raw_date.replace(' ', "T");
                let zoned = iso.ends_with('Z')
                    || iso.rfind(['+', '-']).is_some_and(|at| at > 10);
                Some(if zoned { iso } else { format!("{iso}Z") })
            } else {
                None
            };
            Some(Awarded {
                id: id.to_string(),
                achieved,
                date,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.id.parse::<u64>()
            .unwrap_or(u64::MAX)
            .cmp(&b.id.parse::<u64>().unwrap_or(u64::MAX))
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(rockstar::USER_AGENT)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/* ---------- Steam Community definitions ---------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SchemaCache {
    fetched_at: u64,
    lang: String,
    achievements: Vec<CommunityAchievement>,
}

fn steam_language(language: &str) -> String {
    match language.trim().to_ascii_lowercase().as_str() {
        "tr" | "turkish" => "turkish",
        "de" | "german" => "german",
        "fr" | "french" => "french",
        "es" | "spanish" => "spanish",
        "it" | "italian" => "italian",
        "pl" | "polish" => "polish",
        "ru" | "russian" => "russian",
        "pt-br" | "brazilian" => "brazilian",
        "ja" | "japanese" => "japanese",
        "ko" | "korean" => "korean",
        "th" | "thai" => "thai",
        "zh-hans" | "schinese" => "schinese",
        "zh-hant" | "tchinese" => "tchinese",
        "ar" | "arabic" => "arabic",
        _ => "english",
    }
    .to_string()
}

fn schema_cache_path(app_id: u32, lang: &str) -> PathBuf {
    super::accounts::data_dir().join(format!("rockstar-steam-{app_id}-{lang}.json"))
}

fn read_schema_cache(app_id: u32, lang: &str) -> Option<SchemaCache> {
    let text = std::fs::read_to_string(schema_cache_path(app_id, lang)).ok()?;
    let cache: SchemaCache = serde_json::from_str(&text).ok()?;
    let fresh = now_secs().saturating_sub(cache.fetched_at) < SCHEMA_TTL_SECS;
    (cache.lang == lang && fresh).then_some(cache)
}

fn stale_schema_cache(app_id: u32, lang: &str) -> Option<Vec<CommunityAchievement>> {
    let text = std::fs::read_to_string(schema_cache_path(app_id, lang)).ok()?;
    let cache: SchemaCache = serde_json::from_str(&text).ok()?;
    (cache.lang == lang).then_some(cache.achievements)
}

async fn fetch_steam_schema(app_id: u32, language: &str) -> Option<Vec<CommunityAchievement>> {
    let lang = steam_language(language);
    if let Some(cache) = read_schema_cache(app_id, &lang) {
        return Some(cache.achievements);
    }
    let url = format!("{STEAM_ACHIEVEMENTS_URL}/{app_id}?l={lang}");
    let fetched = match client() {
        Ok(client) => match client.get(&url).send().await {
            Ok(response) if response.status().is_success() => response
                .text()
                .await
                .ok()
                .and_then(|html| crate::steam::parse_community_schema(&html)),
            _ => None,
        },
        Err(_) => None,
    };
    match fetched {
        Some(achievements) if !achievements.is_empty() => {
            let cache = SchemaCache {
                fetched_at: now_secs(),
                lang: lang.clone(),
                achievements: achievements.clone(),
            };
            let path = schema_cache_path(app_id, &lang);
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(text) = serde_json::to_string(&cache) {
                let _ = std::fs::write(path, text);
            }
            Some(achievements)
        }
        _ => stale_schema_cache(app_id, &lang),
    }
}

fn steam_icon_url(app_id: u32, raw: &str) -> String {
    let value = raw.trim();
    if value.is_empty() {
        return String::new();
    }
    let absolute = if let Some(rest) = value.strip_prefix("//") {
        format!("https://{rest}")
    } else if value.starts_with("https://") || value.starts_with("http://") {
        value.to_string()
    } else {
        format!("{STEAM_ICON_ROOT}/{app_id}/{}", value.trim_start_matches('/'))
    };
    if absolute.contains("/steamcommunity/public/images/apps/") {
        if let Some(file) = absolute.rsplit('/').next().filter(|file| !file.is_empty()) {
            return format!("{STEAM_ICON_ROOT}/{app_id}/{file}");
        }
    }
    absolute
}

fn icon_pair(app_id: u32, achievement: &CommunityAchievement) -> (String, String) {
    let unlocked = steam_icon_url(app_id, &achievement.icon_achieved);
    let locked_raw = steam_icon_url(app_id, &achievement.icon_unachieved);
    let locked = if locked_raw.is_empty() {
        unlocked.clone()
    } else {
        locked_raw
    };
    let unlocked = if unlocked.is_empty() {
        locked.clone()
    } else {
        unlocked
    };
    (unlocked, locked)
}

/* ---------- Social Club metadata.dat ---------- */

fn read_u32_be(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

fn read_u16_be(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn read_metadata_table(bytes: &[u8], at: usize) -> Option<Vec<String>> {
    if at + METADATA_HEADER_BYTES > bytes.len() {
        return None;
    }
    let value = |index: usize| read_u32_be(bytes, at + 4 + index * 4);
    let flag = value(2)?;
    let count = value(3)? as usize;
    let offset_count = value(4)? as usize;
    let table_bytes = value(6)? as usize;
    let pool_bytes = value(7)? as usize;
    if flag != ACHIEVEMENT_TABLE_FLAG
        || count == 0
        || count % STRINGS_PER_ACHIEVEMENT != 0
        || offset_count != count
        || table_bytes != count * 2
    {
        return None;
    }
    let table_at = at + METADATA_HEADER_BYTES;
    let pool_at = table_at.checked_add(table_bytes)?;
    let end = pool_at.checked_add(pool_bytes)?;
    if end > bytes.len() {
        return None;
    }
    let pool = &bytes[pool_at..end];
    let mut strings = Vec::with_capacity(count);
    let mut start = 0usize;
    for index in 0..count {
        let stop = read_u16_be(bytes, table_at + index * 2)? as usize;
        if stop < start || stop > pool_bytes {
            return None;
        }
        strings.push(String::from_utf8_lossy(&pool[start..stop]).to_string());
        start = stop;
    }
    let mut names = Vec::new();
    for index in (0..count).step_by(STRINGS_PER_ACHIEVEMENT) {
        names.push(strings[index].clone());
    }
    Some(names)
}

/// Every language's achievement names in Rockstar's order, from one
/// `metadata.dat`. The file is a sequence of string tables; only tables with
/// the achievement flag and a length divisible by three are read.
pub(crate) fn parse_metadata(bytes: &[u8]) -> Vec<Vec<String>> {
    let mut tables = Vec::new();
    if bytes.len() < METADATA_MAGIC.len() {
        return tables;
    }
    let mut search = 0usize;
    while search + METADATA_MAGIC.len() <= bytes.len() {
        let Some(rel) = bytes[search..]
            .windows(METADATA_MAGIC.len())
            .position(|window| window == METADATA_MAGIC)
        else {
            break;
        };
        let at = search + rel;
        if let Some(table) = read_metadata_table(bytes, at) {
            tables.push(table);
        }
        search = at + 1;
    }
    tables
}

fn name_key(raw: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for ch in raw.chars() {
        if matches!(ch, '™' | '®' | '©') {
            continue;
        }
        if ch.is_ascii_alphanumeric() {
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            out.push(ch.to_ascii_lowercase());
        } else if ch.is_alphanumeric() {
            // Keep non-ASCII letters (Turkish, CJK, Cyrillic) comparable.
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
        } else {
            pending_space = true;
        }
    }
    out
}

/// Maps Steam API names to Rockstar achievement numbers by matching display
/// names against any language table in the local Social Club metadata. A table
/// only counts when at least 90% of the schema's names match uniquely, matching
/// the conservative rule the community tooling uses.
pub(crate) fn numbers_for_schema(
    tables: &[Vec<String>],
    schema: &[CommunityAchievement],
) -> Option<HashMap<String, u32>> {
    let list: Vec<&CommunityAchievement> = schema
        .iter()
        .filter(|achievement| !achievement.api_name.is_empty() && !achievement.name.is_empty())
        .collect();
    if list.is_empty() {
        return None;
    }
    let mut best: Option<(usize, HashMap<String, u32>)> = None;
    for names in tables {
        let mut seen: HashMap<String, i64> = HashMap::new();
        for (index, name) in names.iter().enumerate() {
            let key = name_key(name);
            if key.is_empty() {
                continue;
            }
            let number = (index + 1) as i64;
            seen.entry(key)
                .and_modify(|value| *value = -1)
                .or_insert(number);
        }
        let mut numbers = HashMap::new();
        let mut matched = 0usize;
        for achievement in &list {
            let key = name_key(&achievement.name);
            if let Some(number) = seen.get(&key).copied().filter(|value| *value > 0) {
                numbers.insert(achievement.api_name.clone(), number as u32);
                matched += 1;
            }
        }
        if best.as_ref().map(|(count, _)| matched > *count).unwrap_or(true) {
            best = Some((matched, numbers));
        }
    }
    let (matched, numbers) = best?;
    (matched * 10 >= list.len() * 9).then_some(numbers)
}

fn metadata_files(documents: &std::path::Path) -> Vec<PathBuf> {
    let titles = documents
        .join("Rockstar Games")
        .join("Social Club")
        .join("Titles");
    let Ok(entries) = std::fs::read_dir(titles) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path().join("metadata.dat");
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if meta.is_file() && meta.len() > 0 && meta.len() <= MAX_METADATA_BYTES {
            out.push(path);
        }
    }
    out
}

fn numbers_from_files(files: &[PathBuf], schema: &[CommunityAchievement]) -> Option<HashMap<String, u32>> {
    let mut merged: Option<HashMap<String, u32>> = None;
    for file in files {
        let Ok(bytes) = std::fs::read(file) else {
            continue;
        };
        let tables = parse_metadata(&bytes);
        let Some(found) = numbers_for_schema(&tables, schema) else {
            continue;
        };
        match merged.as_mut() {
            Some(existing) => {
                for (name, number) in found {
                    existing.entry(name).or_insert(number);
                }
            }
            None => merged = Some(found),
        }
    }
    merged
}

/* ---------- Response assembly ---------- */

fn catalog_response(
    catalog: &[Definition],
    awarded: &[Awarded],
) -> GameAchievementsResponse {
    let awarded_map: HashMap<&str, &Awarded> = awarded
        .iter()
        .map(|entry| (entry.id.as_str(), entry))
        .collect();
    let mut items = Vec::new();
    let mut known = std::collections::HashSet::new();
    for definition in catalog {
        known.insert(definition.id.as_str());
        let earned = awarded_map
            .get(definition.id.as_str())
            .filter(|entry| entry.achieved);
        let icon = definition.icon.clone();
        items.push(AchievementItem {
            name: definition.id.clone(),
            display_name: if definition.name.is_empty() {
                format!("Achievement {}", definition.id)
            } else {
                definition.name.clone()
            },
            description: definition.description.clone(),
            unlocked: earned.is_some(),
            unlock_date: earned.and_then(|entry| entry.date.clone()),
            icon_link: icon.clone(),
            icon_unlocked: icon.clone(),
            icon_locked: icon,
            hidden: definition.hidden,
            is_base: true,
            ..Default::default()
        });
    }
    for entry in awarded {
        if known.contains(entry.id.as_str()) {
            continue;
        }
        items.push(AchievementItem {
            name: entry.id.clone(),
            display_name: format!("Achievement {}", entry.id),
            description: String::new(),
            unlocked: entry.achieved,
            unlock_date: entry.date.clone(),
            is_base: true,
            ..Default::default()
        });
    }
    let mut data = GameAchievementsResponse {
        total_achievements: items.len() as u32,
        achievements: items,
        supported: Some(true),
        progress_known: Some(true),
        ..Default::default()
    };
    data.consolidate();
    data
}

fn numbered_response(awarded: &[Awarded]) -> GameAchievementsResponse {
    let mut items: Vec<AchievementItem> = awarded
        .iter()
        .map(|entry| AchievementItem {
            name: entry.id.clone(),
            display_name: format!("Achievement {}", entry.id),
            description: String::new(),
            unlocked: entry.achieved,
            unlock_date: entry.date.clone(),
            is_base: true,
            ..Default::default()
        })
        .collect();
    if items.is_empty() {
        return GameAchievementsResponse::default();
    }
    let mut data = GameAchievementsResponse {
        total_achievements: items.len() as u32,
        achievements: std::mem::take(&mut items),
        supported: Some(true),
        progress_known: Some(true),
        ..Default::default()
    };
    data.consolidate();
    data
}

fn steam_response(
    app_id: u32,
    schema: &[CommunityAchievement],
    numbers: &HashMap<String, u32>,
    awarded: &[Awarded],
) -> GameAchievementsResponse {
    let by_number: HashMap<u32, &Awarded> = awarded
        .iter()
        .filter_map(|entry| entry.id.parse::<u32>().ok().map(|number| (number, entry)))
        .collect();
    let mut items = Vec::new();
    let mut used_numbers = std::collections::HashSet::new();
    for achievement in schema {
        let Some(number) = numbers.get(&achievement.api_name).copied() else {
            continue;
        };
        used_numbers.insert(number);
        let entry = by_number.get(&number);
        let unlocked = entry.map(|row| row.achieved).unwrap_or(false);
        let unlock_date = if unlocked {
            entry.and_then(|row| row.date.clone())
        } else {
            None
        };
        let (icon_unlocked, icon_locked) = icon_pair(app_id, achievement);
        let icon_link = if unlocked {
            icon_unlocked.clone()
        } else {
            icon_locked.clone()
        };
        items.push(AchievementItem {
            name: achievement.api_name.clone(),
            display_name: achievement.name.clone(),
            description: achievement.description.clone(),
            unlocked,
            unlock_date,
            icon_link,
            icon_unlocked,
            icon_locked,
            hidden: achievement.hidden,
            is_base: true,
            ..Default::default()
        });
    }
    if items.is_empty() {
        return numbered_response(awarded);
    }
    // A partial name match still keeps the mapped rows; surface any remaining
    // awarded entries honestly by number instead of dropping them from the set.
    for entry in awarded {
        let Ok(number) = entry.id.parse::<u32>() else {
            continue;
        };
        if used_numbers.contains(&number) {
            continue;
        }
        items.push(AchievementItem {
            name: entry.id.clone(),
            display_name: format!("Achievement {}", entry.id),
            description: String::new(),
            unlocked: entry.achieved,
            unlock_date: entry.date.clone(),
            is_base: true,
            ..Default::default()
        });
    }
    let mut data = GameAchievementsResponse {
        total_achievements: items.len() as u32,
        achievements: items,
        supported: Some(true),
        progress_known: Some(true),
        ..Default::default()
    };
    data.consolidate();
    data
}

async fn fetch_awarded(app: &tauri::AppHandle, title: &str, id: &str) -> Option<Vec<Awarded>> {
    let Some(achievement_id) = rockstar::achievement_id_for(id, title) else {
        return None;
    };
    let tokens = super::rockstar_login::current_tokens()?;
    if tokens.rockstar_id.trim().is_empty() {
        return None;
    }
    let mut url = url::Url::parse(AWARDED_URL).ok()?;
    url.query_pairs_mut()
        .append_pair("title", achievement_id)
        .append_pair("platform", rockstar::scapi_platform_for(id, title))
        .append_pair("rockstarId", &tokens.rockstar_id);
    let client = client().ok()?;
    for attempt in 0..2 {
        let bearer = super::rockstar_login::ensure_socialclub_bearer(app, attempt > 0).await?;
        let response = client
            .get(url.clone())
            .header("Authorization", format!("Bearer {bearer}"))
            .header("Accept", "application/json")
            .header("X-Requested-With", "XMLHttpRequest")
            .header("Referer", "https://socialclub.rockstargames.com/")
            .send()
            .await
            .ok()?;
        if response.status().is_success() {
            let value = response.json::<serde_json::Value>().await.ok()?;
            return Some(parse_awarded(&value));
        }
        if response.status() != reqwest::StatusCode::UNAUTHORIZED
            && response.status() != reqwest::StatusCode::FORBIDDEN
        {
            return None;
        }
    }
    None
}

pub(crate) async fn achievements_for(
    app: &tauri::AppHandle,
    id: &str,
    title: &str,
    language: &str,
) -> GameAchievementsResponse {
    let Some(achievement_id) = rockstar::achievement_id_for(id, title) else {
        return GameAchievementsResponse::default();
    };
    let Some(awarded) = fetch_awarded(app, title, id).await else {
        return GameAchievementsResponse::default();
    };
    let catalog = load_catalog(achievement_id);
    if !catalog.is_empty() {
        return catalog_response(&catalog, &awarded);
    }
    let Some(def) = rockstar::title_by_id(id).or_else(|| {
        let wanted = rockstar::normalize_name(title);
        rockstar::TITLES
            .iter()
            .find(|entry| rockstar::normalize_name(entry.name) == wanted)
    }) else {
        return numbered_response(&awarded);
    };
    if def.steam_app_id == 0 {
        return numbered_response(&awarded);
    }
    let Some(schema) = fetch_steam_schema(def.steam_app_id, language).await else {
        return numbered_response(&awarded);
    };
    let documents = crate::legendary::screenshots::get_user_documents_dir();
    let files = metadata_files(&documents);
    let mut numbers = numbers_from_files(&files, &schema);
    if numbers.is_none() {
        // The localized Steam name can differ from the Social Club table for
        // one or two entries; English is the fallback match list.
        let english = steam_language(language) != "english";
        if english {
            if let Some(english_schema) = fetch_steam_schema(def.steam_app_id, "english").await {
                numbers = numbers_from_files(&files, &english_schema);
            }
        }
    }
    match numbers {
        Some(numbers) => steam_response(def.steam_app_id, &schema, &numbers, &awarded),
        None => numbered_response(&awarded),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn metadata_table(strings: &[String], flag: u32, extra_offset: bool) -> Vec<u8> {
        let pool: Vec<u8> = strings.iter().flat_map(|s| s.as_bytes().to_vec()).collect();
        let mut ends = Vec::new();
        let mut end = 0u32;
        for s in strings {
            end += s.len() as u32;
            ends.push(end);
        }
        if extra_offset {
            ends.push(end);
        }
        let mut out = Vec::new();
        out.extend_from_slice(&METADATA_MAGIC);
        let header = [7u32, 99, flag, strings.len() as u32, ends.len() as u32, 0, (ends.len() * 2) as u32, pool.len() as u32];
        for value in header {
            out.extend_from_slice(&value.to_be_bytes());
        }
        for value in ends {
            out.extend_from_slice(&(value as u16).to_be_bytes());
        }
        out.extend_from_slice(&pool);
        out
    }

    fn triples(names: &[&str]) -> Vec<String> {
        names
            .iter()
            .flat_map(|name| [name.to_string(), format!("{name} earned"), format!("{name} locked")])
            .collect()
    }

    fn sample_metadata() -> Vec<u8> {
        let mut bytes = b"\0\0\0\x01META2024-02-01T15:54:51".to_vec();
        bytes.extend(metadata_table(&["Base Jumping".to_string(), "Darts".to_string()], 0, true));
        bytes.extend(metadata_table(&triples(&["Bienvenue a Los Santos", "Eclair", "Recherche mort ou vif"]), 1, false));
        bytes.extend(metadata_table(&triples(&["Welcome to Los Santos", "Blitzed", "Wanted: Alive Or Alive"]), 1, false));
        bytes
    }

    fn schema() -> Vec<CommunityAchievement> {
        vec![
            CommunityAchievement {
                api_name: "ACH00".into(),
                name: "Welcome to Los Santos".into(),
                ..Default::default()
            },
            CommunityAchievement {
                api_name: "ACH27".into(),
                name: "Wanted: Alive or Alive".into(),
                ..Default::default()
            },
            CommunityAchievement {
                api_name: "ACH42".into(),
                name: "Blitzed ".into(),
                ..Default::default()
            },
        ]
    }

    #[test]
    fn progress_only_entries_are_not_counted_as_unlocked() {
        let value: serde_json::Value = serde_json::from_str(
            r#"{"awardedAchievements":{
                "1":{"achieved":true,"dateAchieved":"2026-01-02 03:04:05"},
                "2":{"achieved":false,"dateAchieved":"2026-01-03 00:00:00"},
                "3":{"dateAchieved":"2026-01-04 00:00:00"}
            }}"#,
        )
        .unwrap();
        let rows = parse_awarded(&value);
        assert_eq!(rows.len(), 3);
        assert!(rows[0].achieved);
        assert_eq!(rows[0].date.as_deref(), Some("2026-01-02T03:04:05Z"));
        assert!(!rows[1].achieved);
        assert!(!rows[2].achieved);
        assert!(rows[2].date.is_none());
    }

    #[test]
    fn empty_or_malformed_answers_are_safe() {
        assert!(parse_awarded(&serde_json::json!({})).is_empty());
        assert!(parse_awarded(&serde_json::json!({"awardedAchievements": "nope"})).is_empty());
    }

    #[test]
    fn metadata_tables_are_read_in_rockstar_order() {
        let tables = parse_metadata(&sample_metadata());
        assert_eq!(tables.len(), 2);
        assert_eq!(tables[0][0], "Bienvenue a Los Santos");
        assert_eq!(tables[1], vec!["Welcome to Los Santos", "Blitzed", "Wanted: Alive Or Alive"]);
        let truncated = sample_metadata();
        assert!(!parse_metadata(&truncated[..truncated.len() - 5]).is_empty());
    }

    #[test]
    fn steam_names_map_to_rockstar_numbers() {
        let tables = parse_metadata(&sample_metadata());
        let numbers = numbers_for_schema(&tables, &schema()).expect("numbers");
        assert_eq!(numbers.get("ACH00"), Some(&1));
        assert_eq!(numbers.get("ACH42"), Some(&2));
        assert_eq!(numbers.get("ACH27"), Some(&3));
    }

    #[test]
    fn a_weak_match_is_rejected() {
        let tables = parse_metadata(&sample_metadata());
        let weak = vec![
            CommunityAchievement {
                api_name: "A".into(),
                name: "Welcome to Los Santos".into(),
                ..Default::default()
            },
            CommunityAchievement {
                api_name: "B".into(),
                name: "Totally different".into(),
                ..Default::default()
            },
        ];
        assert!(numbers_for_schema(&tables, &weak).is_none());
    }

    #[test]
    fn duplicate_names_are_not_numbered() {
        let tables = vec![vec![
            "Twin".to_string(),
            "Twin".to_string(),
            "Solo".to_string(),
            "Other".to_string(),
            "More".to_string(),
            "Last".to_string(),
            "Six".to_string(),
            "Seven".to_string(),
            "Eight".to_string(),
            "Nine".to_string(),
            "Ten".to_string(),
        ]];
        let list: Vec<CommunityAchievement> = tables[0]
            .iter()
            .enumerate()
            .map(|(index, name)| CommunityAchievement {
                api_name: format!("A{index}"),
                name: name.clone(),
                ..Default::default()
            })
            .collect();
        assert!(numbers_for_schema(&tables, &list).is_none());
    }
}
