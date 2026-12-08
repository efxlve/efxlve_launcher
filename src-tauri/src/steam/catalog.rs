//! Store page details, the client `appinfo.vdf` cache, and the Web API key.
//!
//! Store text is cached on disk for six hours. The language and app id are
//! checked before they become a cache file name.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::runtime::steam_install_path;

/* ---------- Store details (network, cached on disk) ---------- */

/// How long a store description stays fresh.
pub(super) const DETAILS_TTL_SECS: u64 = 6 * 60 * 60;

/// Store metadata shown on the game page.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamGameDetails {
    pub app_id: String,
    pub name: String,
    pub short_description: String,
    pub description: String,
    pub developers: Vec<String>,
    pub publishers: Vec<String>,
    pub genres: Vec<String>,
    /// Store category ids (1 multi-player, 2 single-player, 9 co-op, 36 online PvP ...).
    /// Ids are used instead of the labels because the labels are localized.
    #[serde(default)]
    pub categories: Vec<u32>,
    pub release_date: String,
    pub header_image: String,
    pub website: String,
    /// DLC app ids listed by the store (names would need one call each).
    pub dlc: Vec<String>,
    /// Requirement bullets (tags stripped, one per line).
    pub requirements_min: Vec<String>,
    pub requirements_rec: Vec<String>,
    /// Steam store field naming the third-party account / launcher, if any.
    #[serde(default)]
    pub ext_user_account_notice: String,
    /// Steam store DRM / anti-cheat blurb (Easy Anti-Cheat, BattlEye, …).
    #[serde(default)]
    pub drm_notice: String,
    /// Store Metacritic block (`score` + review URL) when Steam publishes one.
    #[serde(default)]
    pub metacritic_score: Option<u32>,
    #[serde(default)]
    pub metacritic_url: Option<String>,
    /// Store-reported supported operating systems (`windows`, `mac`, `linux`).
    #[serde(default)]
    pub platforms: Vec<String>,
}

/// Bump whenever the parsed shape changes so stale entries refetch once.
pub(super) const DETAILS_CACHE_VERSION: u32 = 7;

/* ---------- appinfo.vdf: the Steam client's own app metadata ---------- */

/// Magic of the 2023+ appinfo format (no string table) and the newer one.
pub(super) const APPINFO_MAGIC_V40: u32 = 0x0756_4428;
pub(super) const APPINFO_MAGIC_V41: u32 = 0x0756_4429;

pub(super) fn read_u32_at(data: &[u8], pos: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(pos..pos + 4)?.try_into().ok()?))
}

/// The client string table: a u32 count followed by that many C strings.
pub(super) fn parse_appinfo_strings(data: &[u8], offset: usize) -> Option<Vec<String>> {
    let count = read_u32_at(data, offset)? as usize;
    if count == 0 || count > 2_000_000 {
        return None;
    }
    let mut pos = offset + 4;
    let mut strings = Vec::with_capacity(count);
    for _ in 0..count {
        let start = pos;
        while pos < data.len() && data[pos] != 0 {
            pos += 1;
        }
        if pos >= data.len() {
            return None;
        }
        strings.push(String::from_utf8_lossy(&data[start..pos]).into_owned());
        pos += 1;
    }
    Some(strings)
}

/// Walks one appinfo KV blob. Keys are string-table indices in v41 and C
/// strings in v40. Shared by the single-string and string-list lookups.
struct AppInfoReader<'a> {
    data: &'a [u8],
    pos: usize,
    table: &'a Option<Vec<String>>,
}

impl AppInfoReader<'_> {
    fn read_key(&mut self) -> Option<String> {
        if let Some(table) = self.table {
            let index = read_u32_at(self.data, self.pos)? as usize;
            self.pos += 4;
            table.get(index).cloned()
        } else {
            self.read_cstring()
        }
    }

    fn read_cstring(&mut self) -> Option<String> {
        let start = self.pos;
        while self.pos < self.data.len() && self.data[self.pos] != 0 {
            self.pos += 1;
        }
        if self.pos >= self.data.len() {
            return None;
        }
        let text = String::from_utf8_lossy(&self.data[start..self.pos]).into_owned();
        self.pos += 1;
        Some(text)
    }

    fn skip_simple(&mut self, tag: u8) -> Option<()> {
        match tag {
            2 | 3 | 4 | 6 => self.pos += 4,
            5 => {
                while self.pos + 1 < self.data.len()
                    && u16::from_le_bytes([self.data[self.pos], self.data[self.pos + 1]]) != 0
                {
                    self.pos += 2;
                }
                self.pos += 2;
            }
            // 7 = uint64, 10 = int64: both eight bytes. Missing 10 shifted every
            // following key, so `appinfo/common/name` was lost for those apps.
            7 | 10 => self.pos += 8,
            _ => return None,
        }
        Some(())
    }

    /// First string value stored under `wanted` anywhere in the tree.
    fn find(&mut self, wanted: &str) -> Option<String> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return None;
            }
            let key = self.read_key()?;
            match tag {
                0 => {
                    if let Some(found) = self.find(wanted) {
                        return Some(found);
                    }
                }
                1 => {
                    let value = self.read_cstring()?;
                    if key == wanted {
                        return Some(value);
                    }
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// Skips one nested object, including its end tag.
    fn skip_object(&mut self) -> Option<()> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return Some(());
            }
            self.read_key()?;
            match tag {
                0 => self.skip_object()?,
                1 => {
                    self.read_cstring()?;
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// String value at `path` (`appinfo/common/name`). Keys only match at their
    /// own level, so an association's developer `name` cannot win.
    fn find_path(&mut self, path: &[&str]) -> Option<String> {
        let (head, rest) = path.split_first()?;
        if rest.is_empty() {
            return self.find_entry_field(head);
        }
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return None;
            }
            let key = self.read_key()?;
            match tag {
                0 => {
                    if key == *head {
                        if let Some(found) = self.find_path(rest) {
                            return Some(found);
                        }
                    } else {
                        self.skip_object()?;
                    }
                }
                1 => {
                    self.read_cstring()?;
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// Direct string field of the current object; nested objects are skipped.
    fn find_entry_field(&mut self, wanted: &str) -> Option<String> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return None;
            }
            let key = self.read_key()?;
            match tag {
                1 => {
                    let value = self.read_cstring()?;
                    if key == wanted {
                        return Some(value);
                    }
                }
                0 => self.skip_object()?,
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// All string or integer values in the current object (`genres` nests numeric
    /// keys over string descriptions or PICS integer genre IDs).
    fn collect_strings(&mut self, out: &mut Vec<String>) -> Option<()> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return Some(());
            }
            let _key = self.read_key()?;
            match tag {
                0 => self.collect_strings(out)?,
                1 => {
                    let value = self.read_cstring()?;
                    let value = value.trim();
                    if !value.is_empty() {
                        out.push(value.to_string());
                    }
                }
                2 => {
                    let value = read_u32_at(self.data, self.pos)?;
                    self.pos += 4;
                    out.push(value.to_string());
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// Walks an appinfo KV blob once to gather studio, genres, release year,
    /// OS support and Metacritic score from both string and binary `u32` tags.
    fn collect_metadata(&mut self, acc: &mut RawAppMetadata) -> Option<()> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return Some(());
            }
            let key = self.read_key()?;
            match tag {
                0 => {
                    if key == "genres" && acc.raw_genres.is_empty() {
                        self.collect_strings(&mut acc.raw_genres)?;
                    } else if key == "associations" && acc.assoc_developer.is_none() {
                        self.collect_associations(&mut acc.assoc_developer)?;
                    } else {
                        self.collect_metadata(acc)?;
                    }
                }
                1 => {
                    let value = self.read_cstring()?;
                    let trimmed = value.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match key.as_str() {
                        "developer" if acc.developer.is_none() => {
                            acc.developer = Some(trimmed.to_string());
                        }
                        "primary_genre" if acc.primary_genre.is_none() => {
                            acc.primary_genre = normalize_steam_genre(trimmed);
                        }
                        "original_release_date" if acc.original_release_year.is_none() => {
                            acc.original_release_year = year_from_epoch_or_text(trimmed);
                        }
                        "steam_release_date" if acc.steam_release_year.is_none() => {
                            acc.steam_release_year = year_from_epoch_or_text(trimmed);
                        }
                        "release_date" if acc.text_release_year.is_none() => {
                            acc.text_release_year = year_from_text(trimmed);
                        }
                        "oslist" if acc.oslist.is_none() => {
                            acc.oslist = Some(trimmed.to_ascii_lowercase());
                        }
                        "metacritic_score" if acc.metacritic_score.is_none() => {
                            acc.metacritic_score = trimmed
                                .parse::<u32>()
                                .ok()
                                .filter(|s| (1..=100).contains(s));
                        }
                        _ => {}
                    }
                }
                2 => {
                    let value = read_u32_at(self.data, self.pos)?;
                    self.pos += 4;
                    match key.as_str() {
                        "primary_genre" if acc.primary_genre.is_none() => {
                            acc.primary_genre = normalize_steam_genre(&value.to_string());
                        }
                        "original_release_date" if acc.original_release_year.is_none() => {
                            acc.original_release_year = year_from_epoch(u64::from(value));
                        }
                        "steam_release_date" if acc.steam_release_year.is_none() => {
                            acc.steam_release_year = year_from_epoch(u64::from(value));
                        }
                        "metacritic_score" if acc.metacritic_score.is_none() => {
                            if (1..=100).contains(&value) {
                                acc.metacritic_score = Some(value);
                            }
                        }
                        _ => {}
                    }
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }

    /// Reads `common.associations` (`{ "0": { "type": "developer", "name": "..." } }`).
    fn collect_associations(&mut self, developer: &mut Option<String>) -> Option<()> {
        loop {
            let tag = *self.data.get(self.pos)?;
            self.pos += 1;
            if tag == 8 {
                return Some(());
            }
            let _key = self.read_key()?;
            match tag {
                0 => {
                    let mut kind = String::new();
                    let mut name = String::new();
                    loop {
                        let inner_tag = *self.data.get(self.pos)?;
                        self.pos += 1;
                        if inner_tag == 8 {
                            break;
                        }
                        let inner_key = self.read_key()?;
                        match inner_tag {
                            0 => self.collect_associations(developer)?,
                            1 => {
                                let v = self.read_cstring()?;
                                if inner_key == "type" {
                                    kind = v;
                                } else if inner_key == "name" {
                                    name = v;
                                }
                            }
                            _ => self.skip_simple(inner_tag)?,
                        }
                    }
                    if developer.is_none()
                        && kind.trim().eq_ignore_ascii_case("developer")
                        && !name.trim().is_empty()
                    {
                        *developer = Some(name.trim().to_string());
                    }
                }
                1 => {
                    self.read_cstring()?;
                }
                _ => self.skip_simple(tag)?,
            }
        }
    }
}

#[derive(Default)]
struct RawAppMetadata {
    developer: Option<String>,
    assoc_developer: Option<String>,
    primary_genre: Option<String>,
    raw_genres: Vec<String>,
    original_release_year: Option<u32>,
    steam_release_year: Option<u32>,
    text_release_year: Option<u32>,
    oslist: Option<String>,
    metacritic_score: Option<u32>,
}

/// Maps Steam PICS numeric genre IDs (`1` → `"Action"`, `28` → `"Simulation"`, …)
/// while passing descriptive names through and dropping non-genre content IDs.
fn normalize_steam_genre(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.bytes().all(|b| b.is_ascii_digit()) {
        let mapped = match trimmed {
            "1" => "Action",
            "2" => "Strategy",
            "3" => "RPG",
            "4" => "Casual",
            "9" => "Racing",
            "18" => "Sports",
            "23" => "Indie",
            "25" => "Adventure",
            "28" => "Simulation",
            "29" => "Massively Multiplayer",
            "37" => "Free to Play",
            "70" => "Early Access",
            _ => return None,
        };
        return Some(mapped.to_string());
    }
    Some(trimmed.to_string())
}

/// Civil release year from a Unix epoch timestamp (`0` / pre-1972 means unset in PICS).
fn year_from_epoch(secs: u64) -> Option<u32> {
    if secs < 63_072_000 {
        return None;
    }
    let mut days = secs / 86_400;
    let mut year = 1970u32;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let len = if leap { 366 } else { 365 };
        if days < len {
            break;
        }
        days -= len;
        year += 1;
        if year > 2100 {
            return None;
        }
    }
    (1972..=2100).contains(&year).then_some(year)
}

fn year_from_epoch_or_text(text: &str) -> Option<u32> {
    let trimmed = text.trim();
    if trimmed.len() >= 8 && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(secs) = trimmed.parse::<u64>() {
            return year_from_epoch(secs);
        }
    }
    year_from_text(trimmed)
}

/// Walks one appinfo KV blob and returns the first string value stored under
/// `wanted`. Keys are string-table indices in v41 and C strings in v40.
pub(super) fn appinfo_find_string(
    data: &[u8],
    table: &Option<Vec<String>>,
    wanted: &str,
) -> Option<String> {
    let mut reader = AppInfoReader {
        data,
        pos: 0,
        table,
    };
    reader.find(wanted)
}

pub(super) fn appinfo_extract_metadata(
    data: &[u8],
    table: &Option<Vec<String>>,
) -> SteamAppMetadata {
    let mut reader = AppInfoReader {
        data,
        pos: 0,
        table,
    };
    let mut raw = RawAppMetadata::default();
    let _ = reader.collect_metadata(&mut raw);

    let name = {
        let mut reader = AppInfoReader {
            data,
            pos: 0,
            table,
        };
        reader
            .find_path(&["appinfo", "common", "name"])
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };

    let mut genres = Vec::new();
    if let Some(primary) = raw.primary_genre {
        genres.push(primary);
    }
    for item in raw.raw_genres {
        for part in item.split(',') {
            if let Some(mapped) = normalize_steam_genre(part) {
                if !genres.iter().any(|g: &String| g.eq_ignore_ascii_case(&mapped)) {
                    genres.push(mapped);
                }
            }
        }
    }

    SteamAppMetadata {
        name,
        developer: raw.developer.or(raw.assoc_developer),
        genres,
        release_year: raw
            .original_release_year
            .or(raw.steam_release_year)
            .or(raw.text_release_year),
        oslist: raw.oslist,
        metacritic_score: raw.metacritic_score,
    }
}

/// First four-digit year in a release-date text ("13 Sep, 2020" → 2020).
fn year_from_text(text: &str) -> Option<u32> {
    let bytes = text.as_bytes();
    for i in 0..bytes.len().saturating_sub(3) {
        if bytes[i..i + 4].iter().all(|b| b.is_ascii_digit()) {
            if let Ok(year) = text[i..i + 4].parse::<u32>() {
                if (1970..=2100).contains(&year) {
                    return Some(year);
                }
            }
        }
    }
    None
}

/// DLC app ids from the client's own `appcache/appinfo.vdf`.
///
/// The store API only lists DLCs that are still on sale, so delisted episode
/// packs (for example Life is Strange's) would otherwise disappear; the client
/// keeps them in `extended.listofdlc`.
pub fn parse_appinfo_dlc_ids(data: &[u8], app_id: &str) -> Vec<String> {
    let Some(magic) = read_u32_at(data, 0) else {
        return Vec::new();
    };
    let (table, mut pos, apps_end) = match magic {
        APPINFO_MAGIC_V41 => {
            let Some(offset) = data
                .get(8..16)
                .and_then(|b| b.try_into().ok())
                .map(u64::from_le_bytes)
                .map(|v| v as usize)
            else {
                return Vec::new();
            };
            if offset >= data.len() {
                return Vec::new();
            }
            (parse_appinfo_strings(data, offset), 16usize, offset)
        }
        APPINFO_MAGIC_V40 => (None, 8usize, data.len()),
        _ => return Vec::new(),
    };
    let Ok(target) = app_id.parse::<u32>() else {
        return Vec::new();
    };

    while pos + 68 <= apps_end {
        let Some(entry_id) = read_u32_at(data, pos) else {
            break;
        };
        if entry_id == 0 {
            break;
        }
        let Some(size) = read_u32_at(data, pos + 4).map(|v| v as usize) else {
            break;
        };
        if size < 60 || pos + 8 + size > data.len() {
            break;
        }
        if entry_id == target {
            let blob = &data[pos + 68..pos + 8 + size];
            let list = appinfo_find_string(blob, &table, "listofdlc").unwrap_or_default();
            return list
                .split(',')
                .map(|v| v.trim())
                .filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit()))
                .map(str::to_string)
                .collect();
        }
        pos += 8 + size;
    }
    Vec::new()
}

/// Client-cached metadata for one Steam app: name, studio, genres and release
/// year.
///
/// The client keeps this cache for every app it knows, so the library can
/// offer genre/year filters, studio names and a real title without one store
/// request per game.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamAppMetadata {
    /// `appinfo/common/name`. Used when a manifest only carries the app id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub developer: Option<String>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub oslist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metacritic_score: Option<u32>,
}

/// True when a manifest or store name is only the app id: `appid_637650`,
/// `app_id-637650`, `appid 637650` or the bare id.
///
/// Steam writes that while it cannot resolve a title (an update in flight, a
/// manifest written by a depot tool, an app the client does not know), and
/// repacks copy the field. It must never reach the library as a game title.
pub fn is_placeholder_app_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    let rest = match lower.strip_prefix("app") {
        Some(after_app) => {
            let Some(after_id) = after_app.trim_start_matches([' ', '_', '-']).strip_prefix("id")
            else {
                return false;
            };
            after_id.trim_start_matches([' ', '_', '-', '.', ':'])
        }
        None => lower.as_str(),
    };
    !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit())
}

/// Metadata for every app in the client's own `appcache/appinfo.vdf`.
pub fn parse_appinfo_metadata(data: &[u8]) -> std::collections::HashMap<String, SteamAppMetadata> {
    use std::collections::HashMap;

    let Some(magic) = read_u32_at(data, 0) else {
        return HashMap::new();
    };
    let (table, mut pos, apps_end) = match magic {
        APPINFO_MAGIC_V41 => {
            let Some(offset) = data
                .get(8..16)
                .and_then(|b| b.try_into().ok())
                .map(u64::from_le_bytes)
                .map(|v| v as usize)
            else {
                return HashMap::new();
            };
            if offset >= data.len() {
                return HashMap::new();
            }
            (parse_appinfo_strings(data, offset), 16usize, offset)
        }
        APPINFO_MAGIC_V40 => (None, 8usize, data.len()),
        _ => return HashMap::new(),
    };

    let mut out = HashMap::new();
    while pos + 68 <= apps_end {
        let Some(entry_id) = read_u32_at(data, pos) else {
            break;
        };
        if entry_id == 0 {
            break;
        }
        let Some(size) = read_u32_at(data, pos + 4).map(|v| v as usize) else {
            break;
        };
        if size < 60 || pos + 8 + size > data.len() {
            break;
        }
        let blob = &data[pos + 68..pos + 8 + size];
        let meta = appinfo_extract_metadata(blob, &table);
        if meta.name.is_some()
            || meta.developer.is_some()
            || !meta.genres.is_empty()
            || meta.release_year.is_some()
            || meta.oslist.is_some()
            || meta.metacritic_score.is_some()
        {
            out.insert(entry_id.to_string(), meta);
        }
        pos += 8 + size;
    }
    out
}

/// App ids whose client metadata says `releasestate` is `preloadonly`.
///
/// Those installs sit on disk before release. Steam sets `UpdateRequired` so
/// Play stays locked, but the client itself shows the game as up to date.
pub fn parse_appinfo_preload_ids(data: &[u8]) -> std::collections::HashSet<u32> {
    let Some(magic) = read_u32_at(data, 0) else {
        return std::collections::HashSet::new();
    };
    let (table, mut pos, apps_end) = match magic {
        APPINFO_MAGIC_V41 => {
            let Some(offset) = data
                .get(8..16)
                .and_then(|b| b.try_into().ok())
                .map(u64::from_le_bytes)
                .map(|v| v as usize)
            else {
                return std::collections::HashSet::new();
            };
            if offset >= data.len() {
                return std::collections::HashSet::new();
            }
            (parse_appinfo_strings(data, offset), 16usize, offset)
        }
        APPINFO_MAGIC_V40 => (None, 8usize, data.len()),
        _ => return std::collections::HashSet::new(),
    };

    let mut out = std::collections::HashSet::new();
    while pos + 68 <= apps_end {
        let Some(entry_id) = read_u32_at(data, pos) else {
            break;
        };
        if entry_id == 0 {
            break;
        }
        let Some(size) = read_u32_at(data, pos + 4).map(|v| v as usize) else {
            break;
        };
        if size < 60 || pos + 8 + size > data.len() {
            break;
        }
        let blob = &data[pos + 68..pos + 8 + size];
        if appinfo_find_string(blob, &table, "releasestate").as_deref() == Some("preloadonly") {
            out.insert(entry_id);
        }
        pos += 8 + size;
    }
    out
}

pub(super) static PRELOAD_CACHE: std::sync::Mutex<
    Option<(
        Option<std::time::SystemTime>,
        std::collections::HashSet<u32>,
    )>,
> = std::sync::Mutex::new(None);

/// Preload app ids from `appcache/appinfo.vdf`, reused until that file changes.
pub(super) fn cached_preload_ids(steam: &Path) -> std::collections::HashSet<u32> {
    let path = steam.join("appcache").join("appinfo.vdf");
    let mtime = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
    let mut guard = PRELOAD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((cached_mtime, set)) = guard.as_ref() {
        if cached_mtime == &mtime {
            return set.clone();
        }
    }
    let set = std::fs::read(&path)
        .map(|data| parse_appinfo_preload_ids(&data))
        .unwrap_or_default();
    *guard = Some((mtime, set.clone()));
    set
}

/// Reads the client's DLC ids for one app from disk (empty when unavailable).
pub fn read_client_dlc_ids(steam: &Path, app_id: &str) -> Vec<String> {
    let Ok(data) = std::fs::read(steam.join("appcache").join("appinfo.vdf")) else {
        return Vec::new();
    };
    parse_appinfo_dlc_ids(&data, app_id)
}

/// Bump when `SteamAppMetadata` or the cache shape changes.
///
/// 4: the appinfo walk skips int64 values again, so entries written by older
/// builds can lack `name`. A same-mtime cache would otherwise keep the old gap.
const METADATA_CACHE_SCHEMA: u32 = 4;

#[derive(Serialize, Deserialize)]
struct MetadataCacheFile {
    schema: u32,
    source: String,
    source_len: u64,
    modified_ms: u64,
    apps: std::collections::HashMap<String, SteamAppMetadata>,
}

pub(super) static METADATA_CACHE: std::sync::Mutex<
    Option<(
        String,
        Option<std::time::SystemTime>,
        u64,
        std::collections::HashMap<String, SteamAppMetadata>,
    )>,
> = std::sync::Mutex::new(None);

fn metadata_cache_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("steam").join("appinfo_metadata.json"))
}

fn metadata_cache_matches(
    cache: &MetadataCacheFile,
    source: &str,
    source_len: u64,
    modified_ms: u64,
) -> bool {
    cache.schema == METADATA_CACHE_SCHEMA
        && cache.source == source
        && cache.source_len == source_len
        && cache.modified_ms == modified_ms
}

fn write_metadata_cache(
    path: &Path,
    source: &str,
    source_len: u64,
    modified_ms: u64,
    apps: &std::collections::HashMap<String, SteamAppMetadata>,
) {
    let cache = MetadataCacheFile {
        schema: METADATA_CACHE_SCHEMA,
        source: source.to_string(),
        source_len,
        modified_ms,
        apps: apps.clone(),
    };
    let Ok(data) = serde_json::to_vec(&cache) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, data).is_err() {
        return;
    }
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(path);
        let _ = std::fs::rename(&tmp, path);
    }
}

/// App id → client metadata from `appinfo.vdf`, reused until that file changes.
///
/// Parsing the 5 MB VDF costs ~130 ms on the dev machine; the parsed 1,800-app
/// map is only ~125 kB of JSON. The disk copy makes a warm boot read that
/// instead of walking the client cache again. Source path, `mtime` and length
/// are the invalidation key, so a Steam update or a moved install forces one
/// new parse.
pub(super) fn cached_app_metadata(
    steam: &Path,
    cache_path: Option<&Path>,
) -> std::collections::HashMap<String, SteamAppMetadata> {
    let path = steam.join("appcache").join("appinfo.vdf");
    let source = path.display().to_string();
    let metadata = std::fs::metadata(&path).ok();
    let mtime = metadata.as_ref().and_then(|m| m.modified().ok());
    let source_len = metadata.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified_ms = mtime
        .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64);

    let mut guard = METADATA_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((cached_source, cached_mtime, cached_len, map)) = guard.as_ref() {
        if cached_source == &source && cached_mtime == &mtime && *cached_len == source_len {
            return map.clone();
        }
    }

    if let (Some(cache_path), Some(modified_ms)) = (cache_path, modified_ms) {
        if let Ok(data) = std::fs::read(cache_path) {
            if let Ok(cache) = serde_json::from_slice::<MetadataCacheFile>(&data) {
                if metadata_cache_matches(&cache, &source, source_len, modified_ms) {
                    *guard = Some((source.clone(), mtime, source_len, cache.apps.clone()));
                    return cache.apps;
                }
            }
        }
    }

    let map = std::fs::read(&path)
        .map(|data| parse_appinfo_metadata(&data))
        .unwrap_or_default();
    *guard = Some((source.clone(), mtime, source_len, map.clone()));
    if let (Some(cache_path), Some(modified_ms)) = (cache_path, modified_ms) {
        write_metadata_cache(cache_path, &source, source_len, modified_ms, &map);
    }
    map
}

/// Fills missing metadata and Metacritic scores from previously cached store
/// detail files (`<app_data>/steam/details/{app_id}_{lang}.json`), with zero
/// network traffic.
fn merge_cached_store_details(
    details_dir: &Path,
    out: &mut std::collections::HashMap<String, SteamAppMetadata>,
) {
    let Ok(entries) = std::fs::read_dir(details_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some((app_id, _lang)) = stem.split_once('_') else {
            continue;
        };
        if app_id.is_empty() || !app_id.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Some((details, _)) =
            crate::lookup_cache::read::<SteamGameDetails>(&path, DETAILS_CACHE_VERSION)
        else {
            continue;
        };
        let meta = out.entry(app_id.to_string()).or_default();
        // The store's own title is the last name source when neither the
        // manifest nor `appinfo.vdf` carries a real one (a placeholder app id
        // must not win).
        if meta.name.as_deref().is_none_or(is_placeholder_app_name) {
            let name = details.name.trim();
            if !name.is_empty() && !is_placeholder_app_name(name) {
                meta.name = Some(name.to_string());
            }
        }
        if meta.metacritic_score.is_none() {
            meta.metacritic_score = details.metacritic_score.filter(|s| *s > 0 && *s <= 100);
        }
        if meta.release_year.is_none() {
            meta.release_year = year_from_text(&details.release_date);
        }
        if meta.developer.is_none() {
            meta.developer = details
                .developers
                .iter()
                .map(|d| d.trim())
                .find(|d| !d.is_empty())
                .map(str::to_string);
        }
        if meta.genres.is_empty() && !details.genres.is_empty() {
            meta.genres = details.genres;
        }
    }
}

/// Studio, genres and release year for the whole Steam library, read once from
/// the client's own app cache. Empty when Steam or its cache is missing.
#[tauri::command]
pub fn steam_app_metadata(
    app: tauri::AppHandle,
) -> std::collections::HashMap<String, SteamAppMetadata> {
    use tauri::Manager;
    let timer = crate::perf::Timer::start("rust:steam_app_metadata");
    let cache_path = metadata_cache_path(&app);
    let mut result = steam_install_path()
        .map(|steam| cached_app_metadata(&steam, cache_path.as_deref()))
        .unwrap_or_default();
    if let Ok(app_dir) = app.path().app_data_dir() {
        merge_cached_store_details(&app_dir.join("steam").join("details"), &mut result);
    }
    timer.done_global();
    result
}

/// Drops tags and decodes the few entities Steam actually uses.
pub fn strip_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push('\n');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    let decoded = out
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ");
    decoded
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn html_lines(value: &serde_json::Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(|html| {
            strip_html(html)
                .lines()
                .map(|l| l.to_string())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

pub(super) fn string_list(value: &serde_json::Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("description").and_then(|d| d.as_str()))
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default()
}

/// `strip_html` turns `<strong>OS:</strong> Windows 10` into two lines; a
/// label-only line is joined back with the value that follows so the spec rows
/// keep their "OS: Windows 10" shape. A run of labels ("Minimum:", "OS:") is
/// left alone because the next label line also ends with a colon.
pub fn join_label_lines(lines: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in lines {
        if let Some(prev) = out.last_mut() {
            if prev.ends_with(':') && !line.ends_with(':') {
                prev.push(' ');
                prev.push_str(&line);
                continue;
            }
        }
        out.push(line);
    }
    out
}

/// Turns one `appdetails` payload into the flat structure the game page uses.
pub fn parse_app_details(app_id: &str, data: &serde_json::Value) -> SteamGameDetails {
    let requirements = data
        .get("pc_requirements")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    SteamGameDetails {
        app_id: app_id.to_string(),
        name: data
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        short_description: data
            .get("short_description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        description: data
            .get("detailed_description")
            .and_then(|v| v.as_str())
            .map(strip_html)
            .unwrap_or_default(),
        developers: data
            .get("developers")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        publishers: data
            .get("publishers")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        genres: string_list(data, "genres"),
        categories: data
            .get("categories")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|c| c.get("id").and_then(|id| id.as_u64()))
                    .filter_map(|id| u32::try_from(id).ok())
                    .collect()
            })
            .unwrap_or_default(),
        release_date: data
            .get("release_date")
            .and_then(|v| v.get("date"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        header_image: data
            .get("header_image")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        website: data
            .get("website")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        dlc: data
            .get("dlc")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|v| v.to_string()).collect())
            .unwrap_or_default(),
        requirements_min: join_label_lines(html_lines(&requirements, "minimum")),
        requirements_rec: join_label_lines(html_lines(&requirements, "recommended")),
        ext_user_account_notice: data
            .get("ext_user_account_notice")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        drm_notice: data
            .get("drm_notice")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        metacritic_score: data
            .get("metacritic")
            .and_then(|m| m.get("score"))
            .and_then(|v| v.as_u64())
            .and_then(|n| u32::try_from(n).ok()),
        metacritic_url: data
            .get("metacritic")
            .and_then(|m| m.get("url"))
            .and_then(|v| v.as_str())
            .map(str::to_string),
        platforms: ["windows", "mac", "linux"]
            .into_iter()
            .filter(|os| {
                data.get("platforms")
                    .and_then(|p| p.get(*os))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
            })
            .map(str::to_string)
            .collect(),
    }
}

/// Steam store language codes are a single alphanumeric token (`english`, `schinese`).
/// Separators would escape the details cache directory.
pub(super) fn safe_store_language(language: String) -> Result<String, String> {
    if (1..=32).contains(&language.len()) && language.bytes().all(|b| b.is_ascii_alphanumeric()) {
        Ok(language)
    } else {
        Err("Invalid Steam language".into())
    }
}

pub(super) fn details_cache_path(app: &tauri::AppHandle, app_id: &str, language: &str) -> PathBuf {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("steam")
        .join("details");
    let _ = std::fs::create_dir_all(&dir);
    dir.join(format!("{app_id}_{language}.json"))
}

/// Bump when the exact-match search answer gains a field.
const STORE_SEARCH_SCHEMA: u32 = 1;

fn store_search_cache_path(app: &tauri::AppHandle, wanted: &str, language: &str) -> PathBuf {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
        .join("steam")
        .join("search");
    dir.join(format!(
        "{}_{}.json",
        crate::lookup_cache::file_key(wanted),
        language
    ))
}

/// Transport errors from `reqwest` print the request URL in their `Display`
/// output, and the achievement endpoints carry the Web API key inside that URL,
/// so every message handed to the UI drops the URL first.
pub(super) fn transport_error(context: &str, error: reqwest::Error) -> String {
    format!("{context}: {}", error.without_url())
}

/// Store description, developer and requirements for one game.
///
/// The Steam store API is rate limited, so a disk cache answers repeated opens.
/// An aged entry is served as it is and refreshed behind the page: opening a
/// game page never waits for the store.
#[tauri::command]
pub async fn steam_get_game_details(
    app: tauri::AppHandle,
    app_id: String,
    language: Option<String>,
    force: Option<bool>,
) -> Result<SteamGameDetails, String> {
    if app_id.is_empty() || !app_id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Invalid Steam app id".into());
    }
    let language = safe_store_language(language.unwrap_or_else(|| "english".into()))?;
    let cache = details_cache_path(&app, &app_id, &language);
    if force != Some(true) {
        if let Some((cached, fetched_at)) =
            crate::lookup_cache::read::<SteamGameDetails>(&cache, DETAILS_CACHE_VERSION)
        {
            if !crate::lookup_cache::fresh(fetched_at, DETAILS_TTL_SECS) {
                let refresh = app.clone();
                let refresh_id = app_id.clone();
                let refresh_language = language.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(details) = fetch_store_details(&refresh_id, &refresh_language).await {
                        let path = details_cache_path(&refresh, &refresh_id, &refresh_language);
                        crate::lookup_cache::write(&path, DETAILS_CACHE_VERSION, &details);
                    }
                });
            }
            return Ok(cached);
        }
    }

    let details = fetch_store_details(&app_id, &language).await?;
    crate::lookup_cache::write(&cache, DETAILS_CACHE_VERSION, &details);
    Ok(details)
}

/// The store request behind `steam_get_game_details`, without the cache.
async fn fetch_store_details(app_id: &str, language: &str) -> Result<SteamGameDetails, String> {
    let url = format!("https://store.steampowered.com/api/appdetails?appids={app_id}&l={language}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("efxlve-launcher")
        .build()
        .map_err(|e| e.to_string())?;
    let payload: serde_json::Value = client
        .get(&url)
        .send()
        .await
        .map_err(|e| transport_error("Steam store could not be reached", e))?
        .json()
        .await
        .map_err(|e| transport_error("Steam store answered with an unexpected payload", e))?;
    let entry = payload
        .get(app_id)
        .ok_or("Steam store has no record for this app")?;
    if entry.get("success").and_then(|v| v.as_bool()) != Some(true) {
        return Err("Steam store has no record for this app".into());
    }
    let data = entry.get("data").ok_or("Steam store returned no data")?;
    let mut details = parse_app_details(app_id, data);
    // The store only lists DLCs that are still on sale; the client's own cache
    // also keeps delisted packs (episodic releases from older games).
    if let Some(steam) = steam_install_path() {
        for dlc in read_client_dlc_ids(&steam, app_id) {
            if !details.dlc.contains(&dlc) {
                details.dlc.push(dlc);
            }
        }
    }
    Ok(details)
}

/// One Steam store search hit.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamStoreHit {
    pub app_id: String,
    pub name: String,
}

/// Lowercase, punctuation-free, edition tails removed. Used only to accept an
/// exact store match, never a fuzzy one: a wrong app id would show another
/// game's requirements.
pub(crate) fn normalize_store_title(name: &str) -> String {
    let mut s = name.to_lowercase();
    for tail in [
        "standard edition",
        "deluxe edition",
        "gold edition",
        "ultimate edition",
        "complete edition",
        "definitive edition",
        "special edition",
        "enhanced edition",
        "game of the year edition",
        "game of the year",
        "goty edition",
        "goty",
        "remastered",
        "director's cut",
        "directors cut",
    ] {
        s = s.replace(tail, "");
    }
    s.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Finds the Steam store app whose title matches exactly. Companion games use
/// it for system requirements, add-on counts and developer names their own
/// client does not publish.
///
/// The exact match is stable, so the answer is cached on disk; a stored miss is
/// retried after a month in case the game reaches Steam later. An aged entry is
/// served while the search runs again behind the page.
#[tauri::command]
pub async fn steam_find_store_app(
    app: tauri::AppHandle,
    query: String,
    language: Option<String>,
) -> Result<Option<SteamStoreHit>, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(None);
    }
    let language = safe_store_language(language.unwrap_or_else(|| "english".into()))?;
    let wanted = normalize_store_title(&query);
    if wanted.is_empty() {
        return Ok(None);
    }
    let cache = store_search_cache_path(&app, &wanted, &language);
    if let Some((hit, fetched_at)) =
        crate::lookup_cache::read::<Option<SteamStoreHit>>(&cache, STORE_SEARCH_SCHEMA)
    {
        if !crate::lookup_cache::fresh(fetched_at, crate::lookup_cache::MISS_TTL_SECS) {
            let refresh = app.clone();
            let refresh_query = query.clone();
            let refresh_wanted = wanted.clone();
            let refresh_language = language.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(hit) =
                    fetch_store_search(&refresh_query, &refresh_wanted, &refresh_language).await
                {
                    let path =
                        store_search_cache_path(&refresh, &refresh_wanted, &refresh_language);
                    crate::lookup_cache::write(&path, STORE_SEARCH_SCHEMA, &hit);
                }
            });
        }
        return Ok(hit);
    }

    let hit = fetch_store_search(&query, &wanted, &language).await?;
    crate::lookup_cache::write(&cache, STORE_SEARCH_SCHEMA, &hit);
    Ok(hit)
}

/// The search request behind `steam_find_store_app`, without the cache.
async fn fetch_store_search(
    query: &str,
    wanted: &str,
    language: &str,
) -> Result<Option<SteamStoreHit>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .user_agent("efxlve-launcher")
        .build()
        .map_err(|e| e.to_string())?;
    let payload: serde_json::Value = client
        .get("https://store.steampowered.com/api/storesearch/")
        .query(&[("term", query), ("l", language), ("cc", "US")])
        .send()
        .await
        .map_err(|e| transport_error("Steam search could not be reached", e))?
        .json()
        .await
        .map_err(|e| transport_error("Steam search answered with an unexpected payload", e))?;
    let hit = payload
        .get("items")
        .and_then(|v| v.as_array())
        .and_then(|items| {
            items.iter().find_map(|item| {
                if item.get("type").and_then(|v| v.as_str()) != Some("app") {
                    return None;
                }
                let id = item.get("id").and_then(|v| v.as_u64())?;
                let name = item.get("name").and_then(|v| v.as_str())?.trim();
                (normalize_store_title(name) == wanted).then(|| SteamStoreHit {
                    app_id: id.to_string(),
                    name: name.to_string(),
                })
            })
        });
    Ok(hit)
}

/// Steam Web API key stored in settings.json (next to the SteamGridDB key).
#[tauri::command]
pub fn steam_get_api_key(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .steam_api_key
        .filter(|k| !k.trim().is_empty())
}

#[tauri::command]
pub fn steam_set_api_key(app: tauri::AppHandle, api_key: String) -> Result<(), String> {
    let mut settings = crate::load_settings(&app);
    let trimmed = api_key.trim().to_string();
    settings.steam_api_key = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    };
    crate::save_settings(&app, &settings);
    super::achievements::clear_unauthenticated_caches(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_id_names_are_placeholders() {
        assert!(is_placeholder_app_name("appid_637650"));
        assert!(is_placeholder_app_name("appid 637650"));
        assert!(is_placeholder_app_name("app_id-637650"));
        assert!(is_placeholder_app_name(" 637650 "));
        assert!(!is_placeholder_app_name("FINAL FANTASY XV WINDOWS EDITION"));
        assert!(!is_placeholder_app_name("Portal 2"));
        assert!(!is_placeholder_app_name("appid"));
        assert!(!is_placeholder_app_name(""));
    }

    #[test]
    fn an_int64_value_does_not_break_the_key_walk() {
        // tag 10 (int64) in front of the real string field: the reader must step
        // over its eight bytes and keep reading. It used to stop there, which lost
        // `appinfo/common/name` for every app whose blob holds an int64.
        let mut data = vec![10u8];
        data.extend_from_slice(b"x\0");
        data.extend_from_slice(&[0u8; 8]);
        data.push(1);
        data.extend_from_slice(b"name\0");
        data.extend_from_slice(b"Portal\0");
        data.push(8);

        let table: Option<Vec<String>> = None;
        let mut reader = AppInfoReader {
            data: &data,
            pos: 0,
            table: &table,
        };
        assert_eq!(reader.find("name"), Some("Portal".to_string()));
    }

    #[test]
    #[ignore]
    fn probe_appinfo_metadata_cache_cost() {
        let Some(steam) = steam_install_path() else {
            return;
        };
        let dir = std::env::temp_dir().join(format!("efxlve-appinfo-{}", std::process::id()));
        let cache = dir.join("appinfo_metadata.json");
        let _ = std::fs::remove_file(&cache);
        METADATA_CACHE.lock().unwrap().take();

        let started = std::time::Instant::now();
        let first = cached_app_metadata(&steam, Some(&cache));
        eprintln!("parse + write {:?}, {} apps", started.elapsed(), first.len());
        assert!(cache.is_file());

        METADATA_CACHE.lock().unwrap().take();
        let started = std::time::Instant::now();
        let second = cached_app_metadata(&steam, Some(&cache));
        eprintln!("disk cache read {:?}, {} apps", started.elapsed(), second.len());
        assert_eq!(first.len(), second.len());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn appinfo_metadata_cache_matches_only_the_same_source() {
        let mut apps = std::collections::HashMap::new();
        apps.insert(
            "10".to_string(),
            SteamAppMetadata {
                name: Some("Hades".to_string()),
                developer: Some("Supergiant Games".to_string()),
                genres: vec!["Role-playing (RPG)".to_string()],
                release_year: Some(2020),
                oslist: Some("windows".to_string()),
                metacritic_score: None,
            },
        );
        let cache = MetadataCacheFile {
            schema: METADATA_CACHE_SCHEMA,
            source: "C:\\Steam\\appcache\\appinfo.vdf".to_string(),
            source_len: 5_441_249,
            modified_ms: 123,
            apps,
        };
        let text = serde_json::to_string(&cache).expect("cache json");
        let decoded: MetadataCacheFile = serde_json::from_str(&text).expect("cache");
        assert!(metadata_cache_matches(
            &decoded,
            "C:\\Steam\\appcache\\appinfo.vdf",
            5_441_249,
            123
        ));
        assert!(!metadata_cache_matches(
            &decoded,
            "D:\\Steam\\appcache\\appinfo.vdf",
            5_441_249,
            123
        ));
        assert!(!metadata_cache_matches(
            &decoded,
            "C:\\Steam\\appcache\\appinfo.vdf",
            5_441_250,
            123
        ));
        assert!(!metadata_cache_matches(
            &decoded,
            "C:\\Steam\\appcache\\appinfo.vdf",
            5_441_249,
            124
        ));
        assert_eq!(
            decoded.apps["10"].developer.as_deref(),
            Some("Supergiant Games")
        );
    }

    use super::super::playtime::read_playtimes;
    use super::super::runtime::steam_install_path;

    #[test]
    fn store_language_rejects_path_separators() {
        assert!(safe_store_language("english".into()).is_ok());
        assert!(safe_store_language("schinese".into()).is_ok());
        assert!(safe_store_language("../x".into()).is_err());
        assert!(safe_store_language(r"..\x".into()).is_err());
        assert!(safe_store_language(String::new()).is_err());
        assert!(safe_store_language("en glish".into()).is_err());
    }

    #[test]
    fn store_titles_normalize_editions_and_punctuation() {
        assert_eq!(normalize_store_title("Watch Dogs 2"), "watch dogs 2");
        assert_eq!(normalize_store_title("Watch_Dogs™ 2"), "watch dogs 2");
        assert_eq!(normalize_store_title("Far Cry 3 Deluxe Edition"), "far cry 3");
        assert_eq!(normalize_store_title("Assassin's Creed IV Black Flag"), "assassin s creed iv black flag");
        assert_ne!(normalize_store_title("Watch Dogs"), normalize_store_title("Watch Dogs 2"));
    }
    #[test]
    fn html_is_flattened_into_clean_lines() {
        let html = "<strong>Minimum:</strong><br><ul class=\"bb_ul\"><li>OS: Windows 10</li><li>Memory: 8 GB &amp; up</li></ul>";
        assert_eq!(
            strip_html(html),
            "Minimum:\nOS: Windows 10\nMemory: 8 GB & up"
        );
        assert_eq!(strip_html(""), "");
    }
    #[test]
    fn appinfo_dlc_ids_come_from_the_client_cache() {
        fn key(index: u32) -> [u8; 4] {
            index.to_le_bytes()
        }
        let mut vdf = Vec::new();
        vdf.push(0);
        vdf.extend_from_slice(&key(0)); // "appinfo"
        vdf.push(0);
        vdf.extend_from_slice(&key(1)); // "extended"
        vdf.push(1);
        vdf.extend_from_slice(&key(2)); // "listofdlc"
        vdf.extend_from_slice(b"329880,329910,432670\0");
        vdf.push(8);
        vdf.push(8);
        vdf.push(8);

        let entry_size = 60 + vdf.len();
        let table_offset = 16 + 8 + entry_size;
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&319630u32.to_le_bytes());
        data.extend_from_slice(&(entry_size as u32).to_le_bytes());
        data.extend_from_slice(&[0u8; 60]);
        data.extend_from_slice(&vdf);
        data.extend_from_slice(&3u32.to_le_bytes());
        data.extend_from_slice(b"appinfo\0extended\0listofdlc\0");

        assert_eq!(
            parse_appinfo_dlc_ids(&data, "319630"),
            vec!["329880", "329910", "432670"]
        );
        assert!(parse_appinfo_dlc_ids(&data, "730").is_empty());
        assert!(parse_appinfo_dlc_ids(b"junk", "730").is_empty());
    }
    #[test]
    fn appinfo_preloadonly_is_collected() {
        fn key(index: u32) -> [u8; 4] {
            index.to_le_bytes()
        }
        let mut vdf = Vec::new();
        vdf.push(0);
        vdf.extend_from_slice(&key(0)); // common
        vdf.push(1);
        vdf.extend_from_slice(&key(1)); // releasestate
        vdf.extend_from_slice(b"preloadonly\0");
        vdf.push(8);
        vdf.push(8);

        let entry_size = 60 + vdf.len();
        let table_offset = 16 + 8 + entry_size;
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&3962600u32.to_le_bytes());
        data.extend_from_slice(&(entry_size as u32).to_le_bytes());
        data.extend_from_slice(&[0u8; 60]);
        data.extend_from_slice(&vdf);
        data.extend_from_slice(&2u32.to_le_bytes());
        data.extend_from_slice(b"common\0releasestate\0");

        let ids = parse_appinfo_preload_ids(&data);
        assert!(ids.contains(&3962600));
        assert_eq!(ids.len(), 1);
    }
    #[test]
    fn appinfo_developers_come_from_the_client_cache() {
        fn key(index: u32) -> [u8; 4] {
            index.to_le_bytes()
        }
        fn entry(app_id: u32, vdf: &[u8]) -> Vec<u8> {
            let size = 60 + vdf.len();
            let mut data = Vec::new();
            data.extend_from_slice(&app_id.to_le_bytes());
            data.extend_from_slice(&(size as u32).to_le_bytes());
            data.extend_from_slice(&[0u8; 60]);
            data.extend_from_slice(vdf);
            data
        }

        // 620: appinfo/extended/developer. 730: no developer key anywhere.
        let mut with_dev = Vec::new();
        with_dev.push(0);
        with_dev.extend_from_slice(&key(0)); // appinfo
        with_dev.push(0);
        with_dev.extend_from_slice(&key(1)); // extended
        with_dev.push(1);
        with_dev.extend_from_slice(&key(2)); // developer
        with_dev.extend_from_slice(b"Valve\0");
        with_dev.push(8);
        with_dev.push(8);

        let mut without_dev = Vec::new();
        without_dev.push(0);
        without_dev.extend_from_slice(&key(0)); // appinfo
        without_dev.push(0);
        without_dev.extend_from_slice(&key(3)); // widget
        without_dev.push(1);
        without_dev.extend_from_slice(&key(4)); // name
        without_dev.extend_from_slice(b"Team Fortress 2\0");
        without_dev.push(8);
        without_dev.push(8);

        let a = entry(620, &with_dev);
        let b = entry(730, &without_dev);
        let table_offset = 16 + a.len() + b.len();
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&a);
        data.extend_from_slice(&b);
        data.extend_from_slice(&5u32.to_le_bytes());
        data.extend_from_slice(b"appinfo\0extended\0developer\0widget\0name\0");

        let map = parse_appinfo_metadata(&data);
        assert_eq!(
            map.get("620").and_then(|meta| meta.developer.as_deref()),
            Some("Valve")
        );
        assert!(!map.contains_key("730"));
        assert!(parse_appinfo_metadata(b"junk").is_empty());
    }

    #[test]
    fn appinfo_names_come_from_common_not_associations() {
        fn key(index: u32) -> [u8; 4] {
            index.to_le_bytes()
        }
        fn entry(app_id: u32, vdf: &[u8]) -> Vec<u8> {
            let size = 60 + vdf.len();
            let mut data = Vec::new();
            data.extend_from_slice(&app_id.to_le_bytes());
            data.extend_from_slice(&(size as u32).to_le_bytes());
            data.extend_from_slice(&[0u8; 60]);
            data.extend_from_slice(vdf);
            data
        }

        // A developer association carries its own "name" before the app name.
        let mut named = Vec::new();
        named.push(0);
        named.extend_from_slice(&key(0)); // appinfo
        named.push(0);
        named.extend_from_slice(&key(1)); // common
        named.push(0);
        named.extend_from_slice(&key(2)); // associations
        named.push(0);
        named.extend_from_slice(&key(3)); // "0"
        named.push(1);
        named.extend_from_slice(&key(4)); // type
        named.extend_from_slice(b"developer\0");
        named.push(1);
        named.extend_from_slice(&key(5)); // name
        named.extend_from_slice(b"Square Enix\0");
        named.push(8); // "0"
        named.push(8); // associations
        named.push(1);
        named.extend_from_slice(&key(5)); // common/name
        named.extend_from_slice(b"FINAL FANTASY XV WINDOWS EDITION\0");
        named.push(8); // common
        named.push(8); // appinfo

        // A name alone is enough to keep the entry.
        let mut name_only = Vec::new();
        name_only.push(0);
        name_only.extend_from_slice(&key(0)); // appinfo
        name_only.push(0);
        name_only.extend_from_slice(&key(1)); // common
        name_only.push(1);
        name_only.extend_from_slice(&key(5)); // name
        name_only.extend_from_slice(b"ValveTestApp739\0");
        name_only.push(8); // common
        name_only.push(8); // appinfo

        let a = entry(637650, &named);
        let b = entry(739, &name_only);
        let table_offset = 16 + a.len() + b.len();
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&a);
        data.extend_from_slice(&b);
        data.extend_from_slice(&6u32.to_le_bytes());
        data.extend_from_slice(b"appinfo\0common\0associations\0");
        data.extend_from_slice(b"0\0type\0name\0");

        let map = parse_appinfo_metadata(&data);
        let meta = map.get("637650").expect("named app");
        assert_eq!(
            meta.name.as_deref(),
            Some("FINAL FANTASY XV WINDOWS EDITION")
        );
        assert_eq!(meta.developer.as_deref(), Some("Square Enix"));
        assert_eq!(
            map.get("739").and_then(|entry| entry.name.as_deref()),
            Some("ValveTestApp739")
        );
    }

    #[test]
    fn appinfo_metadata_reads_genres_and_release_year() {
        fn key(index: u32) -> [u8; 4] {
            index.to_le_bytes()
        }
        let mut vdf = Vec::new();
        vdf.push(0);
        vdf.extend_from_slice(&key(0)); // appinfo
        vdf.push(0);
        vdf.extend_from_slice(&key(1)); // extended
        vdf.push(1);
        vdf.extend_from_slice(&key(2)); // developer
        vdf.extend_from_slice(b"Valve\0");
        vdf.push(0);
        vdf.extend_from_slice(&key(3)); // genres
        vdf.push(0);
        vdf.extend_from_slice(&key(4)); // "0"
        vdf.push(1);
        vdf.extend_from_slice(&key(5)); // description
        vdf.extend_from_slice(b"Action\0");
        vdf.push(8);
        vdf.push(0);
        vdf.extend_from_slice(&key(6)); // "1"
        vdf.push(1);
        vdf.extend_from_slice(&key(5)); // description
        vdf.extend_from_slice(b"Adventure\0");
        vdf.push(8);
        vdf.push(8); // genres
        vdf.push(1);
        vdf.extend_from_slice(&key(7)); // release_date
        vdf.extend_from_slice(b"13 Sep, 2020\0");
        vdf.push(8); // extended
        vdf.push(8); // appinfo

        let entry_size = 60 + vdf.len();
        let table_offset = 16 + 8 + entry_size;
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&620u32.to_le_bytes());
        data.extend_from_slice(&(entry_size as u32).to_le_bytes());
        data.extend_from_slice(&[0u8; 60]);
        data.extend_from_slice(&vdf);
        data.extend_from_slice(&8u32.to_le_bytes());
        data.extend_from_slice(b"appinfo\0extended\0developer\0genres\0");
        data.extend_from_slice(b"0\0description\0");
        data.extend_from_slice(b"1\0release_date\0");

        let map = parse_appinfo_metadata(&data);
        let meta = map.get("620").expect("metadata");
        assert_eq!(meta.developer.as_deref(), Some("Valve"));
        assert_eq!(meta.genres, vec!["Action", "Adventure"]);
        assert_eq!(meta.release_year, Some(2020));
    }
    #[test]
    fn appinfo_metadata_decodes_binary_pics_genre_ids_epoch_and_metacritic() {
        let key = |i: u32| i.to_le_bytes();
        let mut vdf = Vec::new();
        vdf.push(0);
        vdf.extend_from_slice(&key(0)); // appinfo
        vdf.push(0);
        vdf.extend_from_slice(&key(1)); // common
        vdf.push(2);
        vdf.extend_from_slice(&key(2)); // primary_genre = 9 (Racing)
        vdf.extend_from_slice(&9u32.to_le_bytes());
        vdf.push(0);
        vdf.extend_from_slice(&key(3)); // genres
        vdf.push(2);
        vdf.extend_from_slice(&key(4)); // "0" = 1 (Action)
        vdf.extend_from_slice(&1u32.to_le_bytes());
        vdf.push(2);
        vdf.extend_from_slice(&key(5)); // "1" = 28 (Simulation)
        vdf.extend_from_slice(&28u32.to_le_bytes());
        vdf.push(2);
        vdf.extend_from_slice(&key(6)); // "2" = 73 (non-genre descriptor)
        vdf.extend_from_slice(&73u32.to_le_bytes());
        vdf.push(8); // end genres
        vdf.push(2);
        vdf.extend_from_slice(&key(7)); // original_release_date = 0 (unset)
        vdf.extend_from_slice(&0u32.to_le_bytes());
        vdf.push(2);
        vdf.extend_from_slice(&key(8)); // steam_release_date = 1_636_416_000 (2021)
        vdf.extend_from_slice(&1_636_416_000u32.to_le_bytes());
        vdf.push(2);
        vdf.extend_from_slice(&key(9)); // metacritic_score = 92
        vdf.extend_from_slice(&92u32.to_le_bytes());
        vdf.push(0);
        vdf.extend_from_slice(&key(10)); // associations
        vdf.push(0);
        vdf.extend_from_slice(&key(4)); // "0"
        vdf.push(1);
        vdf.extend_from_slice(&key(11)); // type
        vdf.extend_from_slice(b"developer\0");
        vdf.push(1);
        vdf.extend_from_slice(&key(12)); // name
        vdf.extend_from_slice(b"Playground Games\0");
        vdf.push(8); // end "0"
        vdf.push(8); // end associations
        vdf.push(8); // end common
        vdf.push(8); // end appinfo

        let entry_size = 60 + vdf.len();
        let table_offset = 16 + 8 + entry_size;
        let mut data = Vec::new();
        data.extend_from_slice(&APPINFO_MAGIC_V41.to_le_bytes());
        data.extend_from_slice(&1u32.to_le_bytes());
        data.extend_from_slice(&(table_offset as u64).to_le_bytes());
        data.extend_from_slice(&1551360u32.to_le_bytes());
        data.extend_from_slice(&(entry_size as u32).to_le_bytes());
        data.extend_from_slice(&[0u8; 60]);
        data.extend_from_slice(&vdf);
        data.extend_from_slice(&13u32.to_le_bytes());
        data.extend_from_slice(
            b"appinfo\0common\0primary_genre\0genres\00\01\02\0original_release_date\0steam_release_date\0metacritic_score\0associations\0type\0name\0",
        );

        let map = parse_appinfo_metadata(&data);
        let meta = map.get("1551360").expect("metadata");
        assert_eq!(meta.developer.as_deref(), Some("Playground Games"));
        assert_eq!(meta.genres, vec!["Racing", "Action", "Simulation"]);
        assert_eq!(meta.release_year, Some(2021));
        assert_eq!(meta.metacritic_score, Some(92));
    }
    #[test]
    fn label_only_requirement_lines_join_with_their_values() {
        // Real Steam pages use `<strong>OS:</strong> Windows 10`; strip_html
        // splits that into "OS:" and "Windows 10".
        let html = "<strong>Minimum:</strong><br><ul class=\"bb_ul\"><li><strong>OS:</strong> Windows® 10<br></li>\
            <li><strong>Processor:</strong> 4 hardware CPU threads - Intel® Core™ i5 750 or higher<br></li>\
            <li><strong>Additional Notes:</strong> <br></li></ul>";
        let raw: Vec<String> = strip_html(html)
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let lines = join_label_lines(raw);
        assert_eq!(lines[0], "Minimum:");
        assert_eq!(lines[1], "OS: Windows® 10");
        assert_eq!(
            lines[2],
            "Processor: 4 hardware CPU threads - Intel® Core™ i5 750 or higher"
        );
        assert_eq!(lines[3], "Additional Notes:");

        let data = serde_json::json!({
            "name": "Counter-Strike 2",
            "pc_requirements": { "minimum": html }
        });
        let details = parse_app_details("730", &data);
        assert!(details
            .requirements_min
            .iter()
            .any(|l| l.starts_with("OS: ")));
        assert!(details
            .requirements_min
            .iter()
            .any(|l| l.starts_with("Processor: ")));
    }
    #[test]
    fn app_details_map_to_the_game_page_shape() {
        let data = serde_json::json!({
            "name": "Portal 2",
            "short_description": "Puzzle platformer",
            "detailed_description": "<p>Think with portals</p>",
            "developers": ["Valve"],
            "publishers": ["Valve"],
            "genres": [{ "description": "Action" }, { "description": "Adventure" }],
            "categories": [{ "id": 2, "description": "Single-player" }, { "id": 9, "description": "Co-op" }],
            "release_date": { "date": "18 Apr, 2011" },
            "header_image": "https://cdn/header.jpg",
            "website": "https://thinkwithportals.com",
            "dlc": [1234, 5678],
            "pc_requirements": { "minimum": "<li>OS: Windows 7</li>", "recommended": "<li>OS: Windows 10</li>" }
        });
        let details = parse_app_details("620", &data);
        assert_eq!(details.name, "Portal 2");
        assert_eq!(details.description, "Think with portals");
        assert_eq!(details.genres, vec!["Action", "Adventure"]);
        assert_eq!(details.categories, vec![2, 9]);
        assert_eq!(details.release_date, "18 Apr, 2011");
        assert_eq!(details.dlc, vec!["1234", "5678"]);
        assert_eq!(details.requirements_min, vec!["OS: Windows 7"]);
        assert_eq!(details.requirements_rec, vec!["OS: Windows 10"]);
        assert_eq!(details.ext_user_account_notice, "");
        assert_eq!(details.drm_notice, "");
    }
    #[test]
    fn app_details_keep_third_party_and_drm_notices() {
        let data = serde_json::json!({
            "name": "Battlefield 2042",
            "developers": ["DICE"],
            "publishers": ["Electronic Arts"],
            "ext_user_account_notice": "EA App",
            "drm_notice": "Easy Anti-Cheat"
        });
        let details = parse_app_details("1517290", &data);
        assert_eq!(details.developers, vec!["DICE"]);
        assert_eq!(details.ext_user_account_notice, "EA App");
        assert_eq!(details.drm_notice, "Easy Anti-Cheat");
        assert_eq!(details.metacritic_score, None);
    }
    #[test]
    fn app_details_keep_metacritic_block() {
        let data = serde_json::json!({
            "name": "Portal 2",
            "metacritic": { "score": 95, "url": "https://www.metacritic.com/game/pc/portal-2" }
        });
        let details = parse_app_details("620", &data);
        assert_eq!(details.metacritic_score, Some(95));
        assert_eq!(
            details.metacritic_url.as_deref(),
            Some("https://www.metacritic.com/game/pc/portal-2")
        );
    }
    #[test]
    fn merge_cached_details_hydrates_metacritic_and_missing_fields() {
        let dir = std::env::temp_dir().join(format!(
            "efxlve_steam_details_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let details = parse_app_details(
            "620",
            &serde_json::json!({
                "name": "Portal 2",
                "developers": ["Valve"],
                "genres": [{ "description": "Action" }],
                "release_date": { "date": "18 Apr, 2011" },
                "metacritic": { "score": 95, "url": "https://www.metacritic.com/game/pc/portal-2" }
            }),
        );
        crate::lookup_cache::write(
            &dir.join("620_english.json"),
            DETAILS_CACHE_VERSION,
            &details,
        );
        let mut out = std::collections::HashMap::new();
        merge_cached_store_details(&dir, &mut out);
        let meta = out.get("620").expect("merged 620");
        assert_eq!(meta.metacritic_score, Some(95));
        assert_eq!(meta.release_year, Some(2011));
        assert_eq!(meta.developer.as_deref(), Some("Valve"));
        assert_eq!(meta.genres, vec!["Action"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
    /// Live check for the client's own DLC list (`appcache/appinfo.vdf`).
    /// Run: `cargo test live_steam_client_dlc -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_steam_client_dlc() {
        let Some(steam) = steam_install_path() else {
            println!("Steam is not installed on this machine");
            return;
        };
        for app in ["319630", "730", "620"] {
            let ids = read_client_dlc_ids(&steam, app);
            println!("{app}: {} dlc -> {ids:?}", ids.len());
        }
    }
    /// Live check for playtime + store details (network).
    /// Run: `cargo test live_steam_playtime_and_details -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn live_steam_playtime_and_details() {
        let Some(path) = steam_install_path() else {
            println!("Steam is not installed on this machine");
            return;
        };
        let playtimes = read_playtimes(&path);
        println!("playtime records: {}", playtimes.len());
        for (app_id, record) in playtimes.iter().take(10) {
            println!(
                "  {app_id} | {} min | last {:?}",
                record.seconds / 60,
                record.last_played
            );
        }
        let rt = tokio::runtime::Runtime::new().unwrap();
        let details = rt.block_on(async {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .user_agent("efxlve-launcher")
                .build()
                .unwrap();
            let payload: serde_json::Value = client
                .get("https://store.steampowered.com/api/appdetails?appids=620&l=english")
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            parse_app_details("620", payload.get("620").unwrap().get("data").unwrap())
        });
        println!(
            "details: {} | {} | genres {:?} | min req {} lines",
            details.name,
            details.release_date,
            details.genres,
            details.requirements_min.len()
        );
    }
}
