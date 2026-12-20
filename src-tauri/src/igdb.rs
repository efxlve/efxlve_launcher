//! IGDB (Twitch) client: search and game details for the game pages.
//!
//! Two transports, picked automatically:
//!
//! * **Proxy** (default): the launcher's shared Netlify function holds the
//!   Twitch credentials, so users install nothing and register nothing. See
//!   `services/igdb-proxy/`. The address is stored in `<app_data>/igdb/proxy.json`
//!   and defaults to [`DEFAULT_PROXY_URL`].
//! * **Direct** (opt-in): the user's own Twitch app. The secret stays on this
//!   machine — sealed with DPAPI, never shipped with the launcher and never
//!   committed — because a leaked secret lets anyone mint tokens for that app
//!   and burn its rate limit. Saving credentials switches the transport to
//!   direct; clearing them falls back to the proxy.
//!
//! Requests run here in Rust (the API refuses browser calls on purpose), keep
//! the 4 requests/second limit, and cache each game on disk: IGDB explicitly
//! asks for caching, and it keeps the limit free for the games users open.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const TOKEN_URL: &str = "https://id.twitch.tv/oauth2/token";
const API_BASE: &str = "https://api.igdb.com/v4";
/// The launcher's shared proxy: no user setup, the secret lives server-side.
const DEFAULT_PROXY_URL: &str = "https://efxlve.com/api/igdb";
/// The API allows 4 requests per second; one every 260 ms stays under it.
const MIN_REQUEST_GAP: Duration = Duration::from_millis(260);
/// How many screenshots / similar games a game page shows.
const MAX_SCREENSHOTS: usize = 6;
const MAX_SIMILAR: usize = 6;
/// Key art for the hero; four is more than a page ever cycles through.
const MAX_ARTWORKS: usize = 4;
/// DLC/expansion names IGDB returns; the page filters and caps them again.
const MAX_EXTRAS: usize = 40;

static TOKEN: Mutex<Option<CachedToken>> = Mutex::new(None);
static LAST_REQUEST: Mutex<Option<Instant>> = Mutex::new(None);

struct CachedToken {
    client_id: String,
    value: String,
    expires_at: Instant,
}

fn http() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_default()
    })
}

/* ---------- Credentials (sealed, machine-local) ---------- */

#[derive(Serialize, Deserialize, Clone, Default)]
struct Credentials {
    client_id: String,
    client_secret: String,
}

fn igdb_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("igdb"))
}

fn credentials_path(app: &AppHandle) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join("credentials.bin"))
}

fn load_credentials(app: &AppHandle) -> Option<Credentials> {
    let path = credentials_path(app)?;
    let sealed = std::fs::read(path).ok()?;
    let plain = crate::steam_auth::vault::dpapi::unprotect(&sealed).ok()?;
    let credentials: Credentials = serde_json::from_slice(&plain).ok()?;
    if credentials.client_id.trim().is_empty() || credentials.client_secret.trim().is_empty() {
        return None;
    }
    Some(credentials)
}

fn save_credentials(app: &AppHandle, credentials: &Credentials) -> Result<(), String> {
    let path = credentials_path(app).ok_or_else(|| "@t:igdb.noStore".to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| "@t:igdb.noStore".to_string())?;
    }
    let plain = serde_json::to_vec(credentials).map_err(|_| "@t:igdb.noStore".to_string())?;
    let sealed = crate::steam_auth::vault::dpapi::protect(&plain)?;
    std::fs::write(&path, sealed).map_err(|_| "@t:igdb.noStore".to_string())
}

/* ---------- Proxy address (not a secret) ---------- */

#[derive(Serialize, Deserialize, Clone, Default)]
struct ProxyConfig {
    url: String,
}

fn proxy_config_path(app: &AppHandle) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join("proxy.json"))
}

/// The proxy address in use: the stored one, or the launcher's shared server.
fn proxy_url(app: &AppHandle) -> String {
    let stored = proxy_config_path(app)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|raw| serde_json::from_slice::<ProxyConfig>(&raw).ok())
        .map(|config| config.url.trim().to_string())
        .unwrap_or_default();
    if stored.is_empty() {
        DEFAULT_PROXY_URL.to_string()
    } else {
        stored
    }
}

fn save_proxy_url(app: &AppHandle, url: &str) -> Result<(), String> {
    let path = proxy_config_path(app).ok_or_else(|| "@t:igdb.noStore".to_string())?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| "@t:igdb.noStore".to_string())?;
    }
    let config = ProxyConfig {
        url: url.trim().to_string(),
    };
    let raw = serde_json::to_vec(&config).map_err(|_| "@t:igdb.noStore".to_string())?;
    std::fs::write(&path, raw).map_err(|_| "@t:igdb.noStore".to_string())
}

/// How this machine reaches IGDB: the user's own credentials win, the shared
/// proxy is the default, and "off" means neither is usable.
enum Transport {
    Direct,
    Proxy(String),
    Off,
}

fn transport(app: &AppHandle) -> Transport {
    if load_credentials(app).is_some() {
        return Transport::Direct;
    }
    let url = proxy_url(app);
    if url.starts_with("https://") || url.starts_with("http://") {
        Transport::Proxy(url)
    } else {
        Transport::Off
    }
}

/* ---------- Tokens and requests ---------- */

/// The app access token, reused until it is close to expiring.
async fn app_token(app: &AppHandle) -> Result<(String, String), String> {
    let credentials = load_credentials(app).ok_or_else(|| "@t:igdb.notConfigured".to_string())?;
    if let Ok(guard) = TOKEN.lock() {
        if let Some(cached) = guard.as_ref() {
            if cached.client_id == credentials.client_id && cached.expires_at > Instant::now() {
                return Ok((credentials.client_id.clone(), cached.value.clone()));
            }
        }
    }

    wait_for_slot().await;
    #[derive(Serialize)]
    struct TokenQuery<'a> {
        client_id: &'a str,
        client_secret: &'a str,
        grant_type: &'a str,
    }
    let response = http()
        .post(TOKEN_URL)
        .query(&TokenQuery {
            client_id: credentials.client_id.as_str(),
            client_secret: credentials.client_secret.as_str(),
            grant_type: "client_credentials",
        })
        .send()
        .await
        .map_err(|_| "@t:igdb.network".to_string())?;

    if response.status() == reqwest::StatusCode::BAD_REQUEST
        || response.status() == reqwest::StatusCode::UNAUTHORIZED
    {
        return Err("@t:igdb.badCredentials".to_string());
    }
    if !response.status().is_success() {
        return Err("@t:igdb.network".to_string());
    }

    #[derive(Deserialize)]
    struct TokenResponse {
        access_token: String,
        #[serde(default)]
        expires_in: u64,
    }
    let token: TokenResponse = response
        .json()
        .await
        .map_err(|_| "@t:igdb.network".to_string())?;
    // Refresh a minute early so a long session never uses a dying token.
    let lifetime = token.expires_in.saturating_sub(60).max(60);
    if let Ok(mut guard) = TOKEN.lock() {
        *guard = Some(CachedToken {
            client_id: credentials.client_id.clone(),
            value: token.access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(lifetime),
        });
    }
    Ok((credentials.client_id, token.access_token))
}

/// One request every `MIN_REQUEST_GAP`, so the 4/second budget is never hit.
async fn wait_for_slot() {
    let wait = {
        let mut guard = LAST_REQUEST.lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        let wait = guard
            .map(|last| MIN_REQUEST_GAP.saturating_sub(now.duration_since(last)))
            .unwrap_or_default();
        *guard = Some(now + wait);
        wait
    };
    if !wait.is_zero() {
        tokio::time::sleep(wait).await;
    }
}

/// One IGDB query on whichever transport this machine uses.
async fn api_post(app: &AppHandle, endpoint: &str, body: &str) -> Result<serde_json::Value, String> {
    match transport(app) {
        Transport::Direct => direct_post(app, endpoint, body).await,
        Transport::Proxy(url) => proxy_get(&url, endpoint, body).await,
        Transport::Off => Err("@t:igdb.notConfigured".to_string()),
    }
}

/// The user's own credentials: token, then one POST, retried once on a stale
/// token.
async fn direct_post(app: &AppHandle, endpoint: &str, body: &str) -> Result<serde_json::Value, String> {
    for attempt in 0..2 {
        let (client_id, token) = app_token(app).await?;
        wait_for_slot().await;
        let response = http()
            .post(format!("{API_BASE}/{endpoint}"))
            .header("Client-ID", client_id)
            .header("Authorization", format!("Bearer {token}"))
            .header("Accept", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|_| "@t:igdb.network".to_string())?;

        if response.status() == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
            // The token died early (revoked app, rotated secret): take a fresh
            // one and try once more.
            if let Ok(mut guard) = TOKEN.lock() {
                *guard = None;
            }
            continue;
        }
        if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            return Err("@t:igdb.rateLimited".to_string());
        }
        if !response.status().is_success() {
            return Err("@t:igdb.request".to_string());
        }
        return response
            .json::<serde_json::Value>()
            .await
            .map_err(|_| "@t:igdb.parse".to_string());
    }
    Err("@t:igdb.auth".to_string())
}

/// The shared proxy: one GET, no credentials on this machine at all. A 404 —
/// or an HTML answer, which is what an undeployed path returns — means the
/// endpoint is not live, and the settings row explains what to do instead.
async fn proxy_get(url: &str, endpoint: &str, body: &str) -> Result<serde_json::Value, String> {
    wait_for_slot().await;
    let response = http()
        .get(url)
        .query(&[("endpoint", endpoint), ("q", body)])
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|_| "@t:igdb.network".to_string())?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("@t:igdb.proxyMissing".to_string());
    }
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("@t:igdb.rateLimited".to_string());
    }
    if !response.status().is_success() {
        return Err("@t:igdb.network".to_string());
    }
    let text = response
        .text()
        .await
        .map_err(|_| "@t:igdb.parse".to_string())?;
    // A site without the function answers with its own HTML page; saying
    // "the server is not deployed" beats "the answer could not be read".
    let trimmed = text.trim_start();
    if !trimmed.starts_with('[') && !trimmed.starts_with('{') {
        return Err("@t:igdb.proxyMissing".to_string());
    }
    serde_json::from_str::<serde_json::Value>(trimmed)
        .map_err(|_| "@t:igdb.parse".to_string())
}

/* ---------- Query building and mapping (pure, tested below) ---------- */

/// Apicalypse strings cannot carry quotes; a title never needs them. Typographic
/// punctuation is folded to ASCII first: store catalogs write `Marvel’s` where
/// IGDB has `Marvel's`, and the substring match is literal, so a curly apostrophe
/// silently finds nothing.
///
/// Store titles also carry `®`, `™`, `©` and underscores (`WATCH_DOGS® 2`).
/// IGDB's search treats those literally and returns an empty list, so they are
/// dropped before the query is built.
fn sanitize_query_text(text: &str) -> String {
    text.replace(['\u{2018}', '\u{2019}', '\u{02bc}'], "'")
        .replace(['\u{201c}', '\u{201d}', '\u{201e}'], " ")
        .replace(['\u{2013}', '\u{2014}'], "-")
        .replace('\u{00a0}', " ")
        .replace(
            ['\u{00ae}', '\u{2122}', '\u{00a9}', '\u{2120}', '\u{2117}'],
            "",
        )
        .replace(['"', '\\', '_'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn search_query(title: &str, limit: usize) -> String {
    format!(
        "search \"{}\"; {} limit {limit};",
        sanitize_query_text(title),
        MATCH_FIELDS
    )
}

/// Store catalogs append a platform or launcher to a game's name ("Minecraft
/// for Windows", "Minecraft Launcher"). IGDB indexes the plain title and its
/// ranked search returns nothing for the longer string, so the lookup gets one
/// more try with the suffix removed. A real edition name ("Java Edition") is
/// not in the list and keeps the exact search.
fn base_store_title(title: &str) -> Option<String> {
    const SUFFIXES: &[&str] = &[
        " for windows",
        " for pc",
        " launcher",
        " - windows edition",
        " windows edition",
        " - windows 10 edition",
        " windows 10 edition",
        " (windows)",
    ];
    let text = title.trim();
    let lower = text.to_lowercase();
    for suffix in SUFFIXES {
        if !lower.ends_with(suffix) {
            continue;
        }
        let base = text[..text.len() - suffix.len()].trim();
        if !base.is_empty() {
            return Some(base.to_string());
        }
    }
    None
}

/// The substring question, asked when the ranked search comes back with a bare
/// duplicate or only DLC chapters. IGDB's `search` ranks those above the game
/// itself (Dead by Daylight is the poster child), while `name ~` finds the entry
/// people actually rated.
fn name_like_query(title: &str, limit: usize) -> String {
    format!(
        "{} where name ~ *\"{}\"*; limit {limit};",
        MATCH_FIELDS,
        sanitize_query_text(title)
    )
}

/// What {@link pick_best_match} needs to tell a real entry from its neighbours.
const MATCH_FIELDS: &str = "fields name, first_release_date, cover.image_id, rating, \
     aggregated_rating, rating_count, version_parent, parent_game, game_type;";

/// Every field the game page maps; the by-id and batch queries share them.
const FULL_GAME_FIELDS: &str = "fields name, summary, url, first_release_date, rating, rating_count, aggregated_rating, \
     genres.name, themes.name, game_modes.name, player_perspectives.name, \
     involved_companies.company.name, involved_companies.developer, involved_companies.publisher, \
     franchise.name, franchises.name, collections.name, cover.image_id, screenshots.image_id, artworks.image_id, \
     similar_games.name, similar_games.first_release_date, similar_games.cover.image_id, \
     similar_games.slug, \
     dlcs.name, dlcs.first_release_date, dlcs.cover.image_id, dlcs.slug, \
     expansions.name, expansions.first_release_date, expansions.cover.image_id, expansions.slug, \
     websites.category, websites.url, age_ratings.organization, age_ratings.rating_category, \
     release_dates.platform, release_dates.date;";

fn game_query(id: i64) -> String {
    format!("{FULL_GAME_FIELDS} where id = {id};")
}

/// External ids (Steam/GOG/Amazon) turn a fuzzy title match into an exact one.
///
/// IGDB keeps them on their own endpoint and names the source field
/// `external_game_source`; the old `external_games.category` filter is a nested
/// field on `games`, which the API does not filter on and now answers with an
/// empty list. The `game` field is the IGDB id the caller wants.
fn external_query(category: i64, uid: &str) -> String {
    format!(
        "fields game, uid; where external_game_source = {category} & uid = \"{}\"; limit 1;",
        sanitize_query_text(uid)
    )
}

/// Batch external-id query (up to 25 store IDs per request). The answer only
/// maps each store id to an IGDB id; the games themselves are fetched by id so
/// a library row lands with its genres, rating and franchises.
fn external_batch_query(category: i64, uids: &[String]) -> String {
    let quoted = uids
        .iter()
        .map(|u| format!("\"{}\"", sanitize_query_text(u)))
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "fields game, uid; where external_game_source = {category} & uid = ({quoted}); limit {};",
        uids.len().max(1)
    )
}

/// The games behind a batch of resolved ids, in the shared field shape.
fn games_by_ids_query(ids: &[i64]) -> String {
    let list = ids
        .iter()
        .map(i64::to_string)
        .collect::<Vec<_>>()
        .join(",");
    format!("{FULL_GAME_FIELDS} where id = ({list}); limit {};", ids.len().max(1))
}

/// Store id → IGDB game id from an `external_games` answer.
fn external_uid_map(value: &serde_json::Value) -> Vec<(String, i64)> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let uid = item.get("uid")?.as_str()?.trim();
                    let game = item.get("game")?.as_i64()?;
                    (!uid.is_empty() && game > 0).then(|| (uid.to_string(), game))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The cover picker's search: covers and key art in one request.
fn covers_query(query: &str, limit: usize) -> String {
    format!(
        "search \"{}\"; fields name, first_release_date, cover.image_id, artworks.image_id, screenshots.image_id; limit {limit};",
        sanitize_query_text(query)
    )
}

fn year_of(timestamp: i64) -> i64 {
    // 1970 + seconds/31_556_952 is accurate enough for a release year.
    1970 + timestamp / 31_556_952
}

fn release_date(timestamp: i64) -> String {
    let days = timestamp / 86_400;
    let mut year = 1970;
    let mut remaining = days;
    loop {
        let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
        let length = if leap { 366 } else { 365 };
        if remaining < length {
            break;
        }
        remaining -= length;
        year += 1;
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let months = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut month = 1;
    for length in months {
        if remaining < length {
            break;
        }
        remaining -= length;
        month += 1;
    }
    format!("{year:04}-{month:02}-{:02}", remaining + 1)
}

fn string_field(value: &serde_json::Value, key: &str) -> String {
    value
        .get(key)
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn unique_names(names: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in names {
        let name = raw.trim();
        if name.is_empty() {
            continue;
        }
        if seen.insert(name.to_lowercase()) {
            out.push(name.to_string());
        }
    }
    out
}

fn name_list(value: &serde_json::Value, key: &str) -> Vec<String> {
    let Some(field) = value.get(key) else {
        return Vec::new();
    };
    match field {
        serde_json::Value::Array(items) => items
            .iter()
            .filter_map(|item| item.get("name").and_then(serde_json::Value::as_str))
            .map(str::to_string)
            .collect(),
        // `collection` is a single object from the legacy payloads; the plural
        // `collections` list is the current series field.
        serde_json::Value::Object(_) => field
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(|name| vec![name.to_string()])
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IgdbSearchHit {
    pub id: i64,
    pub name: String,
    pub year: Option<i64>,
    /// ISO `YYYY-MM-DD` when IGDB has a full date; empty for a year-only entry.
    #[serde(default)]
    pub release_date: String,
    #[serde(default)]
    pub release_timestamp: Option<i64>,
    pub cover_id: String,
    pub rating: Option<f64>,
    /// IGDB's URL name for the game: `igdb.com/games/<slug>` is the only link
    /// that works, the numeric id lands on a search page.
    #[serde(default)]
    pub slug: String,
}

impl IgdbSearchHit {
    /// The best hit for one library title: exact name first, then the year the
    /// store already knows, then community rating. Mirrors the page matcher.
    /// Only the calendar test calls it, so it stays out of the binary.
    #[cfg(test)]
    pub fn best_match<'a>(hits: &'a [Self], title: &str, year: Option<i64>) -> Option<&'a Self> {
        let wanted = normalize_title(title);
        let mut best: Option<(&Self, i32)> = None;
        for hit in hits {
            let normalized = normalize_title(&hit.name);
            if normalized.is_empty() {
                continue;
            }
            let mut score = 0;
            if normalized == wanted {
                score += 100;
            } else if normalized.contains(&wanted) || wanted.contains(&normalized) {
                score += 40;
            }
            if let (Some(wanted_year), Some(hit_year)) = (year, hit.year) {
                let distance = (wanted_year - hit_year).abs();
                score += if distance == 0 {
                    30
                } else if distance <= 1 {
                    20
                } else {
                    0
                };
            }
            score += hit.rating.unwrap_or(0.0).min(100.0) as i32 / 10;
            if best.map(|(_, best_score)| score > best_score).unwrap_or(true) {
                best = Some((hit, score));
            }
        }
        best.map(|(hit, _)| hit)
    }
}

/// One community channel from IGDB's `websites`: kind is "official",
/// "wikipedia", "twitter", "reddit" or "discord".
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct IgdbLink {
    pub kind: String,
    pub url: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct IgdbAgeRating {
    /// "ESRB", "PEGI", …
    pub organization: String,
    /// "M", "18", …
    pub rating: String,
}

/// The two small reference tables behind `age_ratings`, fetched once.
#[derive(Serialize, Deserialize, Clone, Default)]
struct AgeTables {
    organizations: std::collections::HashMap<i64, String>,
    /// id → (organization id, rating name)
    categories: std::collections::HashMap<i64, (i64, String)>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IgdbGame {
    pub id: i64,
    pub name: String,
    pub summary: String,
    pub url: String,
    pub release_date: String,
    pub release_year: Option<i64>,
    /// The PC release, when IGDB has one: this is a PC launcher, so a remaster's
    /// PS5 date must not stand in for the version on this machine.
    #[serde(default)]
    pub pc_release_date: String,
    #[serde(default)]
    pub pc_release_year: Option<i64>,
    /// IGDB's own 0-100 rating.
    pub rating: Option<f64>,
    pub genres: Vec<String>,
    pub themes: Vec<String>,
    pub modes: Vec<String>,
    pub developer: String,
    pub publisher: String,
    /// IGDB collections ("series") the game belongs to, the direct series first.
    #[serde(default)]
    pub collections: Vec<String>,
    /// IGDB franchise names: the main franchise first, then the wider umbrella.
    #[serde(default)]
    pub franchises: Vec<String>,
    pub cover_id: String,
    /// `images.igdb.com` image ids for the size templates.
    pub screenshots: Vec<String>,
    /// Wide key art, used as the hero when the store has no banner of its own.
    #[serde(default)]
    pub artworks: Vec<String>,
    pub similar: Vec<IgdbSearchHit>,
    /// Add-ons IGDB knows under `dlcs` / `expansions`. The store's own DLC list
    /// is the installation surface; these names fill the gaps it leaves.
    #[serde(default)]
    pub dlcs: Vec<IgdbSearchHit>,
    #[serde(default)]
    pub expansions: Vec<IgdbSearchHit>,
    pub website: String,
    /// ESRB/PEGI-style ratings, mapped through the reference tables.
    #[serde(default)]
    pub age_ratings: Vec<IgdbAgeRating>,
    /// Community channels, in the order the page shows them.
    pub links: Vec<IgdbLink>,
}

/// One cover-picker row: the game's portrait cover and its key art.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IgdbCoverHit {
    pub id: i64,
    pub name: String,
    pub year: Option<i64>,
    pub cover_id: String,
    pub artworks: Vec<String>,
    pub screenshots: Vec<String>,
}

fn map_search_hit(value: &serde_json::Value) -> IgdbSearchHit {
    let timestamp = value
        .get("first_release_date")
        .and_then(serde_json::Value::as_i64);
    IgdbSearchHit {
        id: value.get("id").and_then(serde_json::Value::as_i64).unwrap_or(0),
        name: string_field(value, "name"),
        year: timestamp.map(year_of),
        release_date: timestamp.map(release_date).unwrap_or_default(),
        release_timestamp: timestamp,
        cover_id: value
            .get("cover")
            .map(|cover| string_field(cover, "image_id"))
            .unwrap_or_default(),
        rating: value.get("rating").and_then(serde_json::Value::as_f64),
        slug: string_field(value, "slug"),
    }
}

fn map_cover_hit(value: &serde_json::Value) -> IgdbCoverHit {
    let images = |key: &str, max: usize| -> Vec<String> {
        value
            .get(key)
            .and_then(serde_json::Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("image_id").and_then(serde_json::Value::as_str))
                    .take(max)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    };
    let timestamp = value
        .get("first_release_date")
        .and_then(serde_json::Value::as_i64);
    IgdbCoverHit {
        id: value.get("id").and_then(serde_json::Value::as_i64).unwrap_or(0),
        name: string_field(value, "name"),
        year: timestamp.map(year_of),
        cover_id: value
            .get("cover")
            .map(|cover| string_field(cover, "image_id"))
            .unwrap_or_default(),
        artworks: images("artworks", 4),
        screenshots: images("screenshots", 2),
    }
}

fn map_game(value: &serde_json::Value, age_tables: &AgeTables) -> IgdbGame {
    let timestamp = value
        .get("first_release_date")
        .and_then(serde_json::Value::as_i64);
    let pc_timestamp = pc_release_timestamp(value);

    let mut developer = String::new();
    let mut publisher = String::new();
    if let Some(companies) = value.get("involved_companies").and_then(serde_json::Value::as_array) {
        for entry in companies {
            let name = entry
                .get("company")
                .map(|company| string_field(company, "name"))
                .unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            if entry.get("developer").and_then(serde_json::Value::as_bool).unwrap_or(false)
                && developer.is_empty()
            {
                developer = name.clone();
            }
            if entry.get("publisher").and_then(serde_json::Value::as_bool).unwrap_or(false)
                && publisher.is_empty()
            {
                publisher = name;
            }
        }
    }

    let screenshots = value
        .get("screenshots")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("image_id").and_then(serde_json::Value::as_str))
                .take(MAX_SCREENSHOTS)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let artworks = value
        .get("artworks")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("image_id").and_then(serde_json::Value::as_str))
                .take(MAX_ARTWORKS)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let similar = value
        .get("similar_games")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .take(MAX_SIMILAR)
                .map(map_search_hit)
                .collect()
        })
        .unwrap_or_default();

    let extras = |key: &str| -> Vec<IgdbSearchHit> {
        value
            .get(key)
            .and_then(serde_json::Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .take(MAX_EXTRAS)
                    .map(map_search_hit)
                    .collect()
            })
            .unwrap_or_default()
    };
    let dlcs = extras("dlcs");
    let expansions = extras("expansions");

    let website = value
        .get("websites")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            // Category 1 is the official site.
            items
                .iter()
                .find(|item| item.get("category").and_then(serde_json::Value::as_i64) == Some(1))
                .map(|item| string_field(item, "url"))
                .unwrap_or_default()
        })
        .unwrap_or_default();

    // The community channels IGDB already carries, kept apart so the page can
    // show one icon per channel instead of a single anonymous "website" link.
    // Categories: 1 official, 3 Wikipedia, 5 Twitter/X, 14 Reddit, 18 Discord.
    let links = value
        .get("websites")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            const WANTED: [(&str, i64); 5] = [
                ("official", 1),
                ("wikipedia", 3),
                ("twitter", 5),
                ("reddit", 14),
                ("discord", 18),
            ];
            WANTED
                .iter()
                .filter_map(|(kind, category)| {
                    let url = items
                        .iter()
                        .find(|item| item.get("category").and_then(serde_json::Value::as_i64) == Some(*category))
                        .map(|item| string_field(item, "url"))?;
                    if url.trim().is_empty() {
                        return None;
                    }
                    Some(IgdbLink {
                        kind: (*kind).to_string(),
                        url,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let age_ratings = value
        .get("age_ratings")
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let category = item
                        .get("rating_category")
                        .and_then(serde_json::Value::as_i64)?;
                    let (organization_id, rating) = age_tables.categories.get(&category)?;
                    if rating.trim().is_empty() {
                        return None;
                    }
                    Some(IgdbAgeRating {
                        organization: age_tables
                            .organizations
                            .get(organization_id)
                            .cloned()
                            .unwrap_or_default(),
                        rating: rating.clone(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    IgdbGame {
        id: value.get("id").and_then(serde_json::Value::as_i64).unwrap_or(0),
        name: string_field(value, "name"),
        summary: string_field(value, "summary"),
        url: string_field(value, "url"),
        release_date: timestamp.map(release_date).unwrap_or_default(),
        release_year: timestamp.map(year_of),
        pc_release_date: pc_timestamp.map(release_date).unwrap_or_default(),
        pc_release_year: pc_timestamp.map(year_of),
        rating: value.get("rating").and_then(serde_json::Value::as_f64),
        genres: name_list(value, "genres"),
        themes: name_list(value, "themes"),
        modes: name_list(value, "game_modes"),
        developer,
        publisher,
        collections: unique_names({
            let mut names = name_list(value, "collections");
            // Tolerate a legacy payload that still carries the singular field.
            if names.is_empty() {
                names = name_list(value, "collection");
            }
            names
        }),
        franchises: unique_names({
            let mut names = name_list(value, "franchise");
            names.extend(name_list(value, "franchises"));
            names
        }),
        cover_id: value
            .get("cover")
            .map(|cover| string_field(cover, "image_id"))
            .unwrap_or_default(),
        screenshots,
        artworks,
        similar,
        dlcs,
        expansions,
        website,
        links,
        age_ratings,
    }
}

/// IGDB platform 6 is PC (Microsoft Windows).
const PC_PLATFORM: i64 = 6;

/// The earliest PC release date, when the game has one. IGDB keeps one entry per
/// platform, so this is the date a PC launcher should show.
fn pc_release_timestamp(value: &serde_json::Value) -> Option<i64> {
    value
        .get("release_dates")
        .and_then(serde_json::Value::as_array)
        .and_then(|dates| {
            dates
                .iter()
                .filter(|entry| {
                    entry.get("platform").and_then(serde_json::Value::as_i64) == Some(PC_PLATFORM)
                })
                .filter_map(|entry| entry.get("date").and_then(serde_json::Value::as_i64))
                .min()
        })
}

/// Lowercase, letters and digits only: the key the title lookup caches under.
fn normalize_title(title: &str) -> String {
    title
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// True when a stored title match still fits the year the store knows. A
/// same-name entry from another year ("Portal" 1986 under Valve's 2007 game)
/// used to be served forever, because the lookup answered before any search.
/// One year of slack covers a store date and IGDB's straddling New Year.
fn lookup_year_fits(cached_year: Option<i64>, wanted_year: Option<i64>) -> bool {
    match (cached_year, wanted_year) {
        (Some(cached), Some(wanted)) => (cached - wanted).abs() <= 1,
        _ => true,
    }
}

/// The best search hit for a title: the exact name wins, then the year the
/// caller knows, then the first hit that looks like a game (no version parent).
fn pick_best_match(hits: &[serde_json::Value], title: &str, year: Option<i64>) -> Option<i64> {
    let wanted = normalize_title(title);
    let mut best: Option<(i64, i32)> = None;
    for hit in hits {
        let Some(id) = hit.get("id").and_then(serde_json::Value::as_i64) else {
            continue;
        };
        let name = string_field(hit, "name");
        let normalized = normalize_title(&name);
        if normalized.is_empty() {
            continue;
        }
        // A DLC, an expansion or a re-release names the game it belongs to. It is
        // not the page's game when the main entry is in the list — but a remaster
        // or a port is a real standalone release (Spider-Man Remastered is one),
        // so this is a penalty, never a skip.
        let parented = hit.get("parent_game").map(|v| !v.is_null()).unwrap_or(false);
        // Editions carry a version_parent; prefer the main game.
        let edition = hit.get("version_parent").map(|v| !v.is_null()).unwrap_or(false);
        let mut score = 0;
        if normalized == wanted {
            score += 100;
        } else if normalized.contains(&wanted) || wanted.contains(&normalized) {
            score += 40;
        }
        if let (Some(wanted_year), Some(hit_year)) = (
            year,
            hit.get("first_release_date")
                .and_then(serde_json::Value::as_i64)
                .map(year_of),
        ) {
            let distance = (wanted_year - hit_year).abs();
            score += if distance == 0 { 30 } else if distance <= 1 { 20 } else { 0 };
        }
        if edition {
            score -= 25;
        }
        if parented {
            score -= 40;
        }
        // Two entries can carry the same name — a bare duplicate with no data
        // next to the real one. The one people actually rated is the real one.
        let ratings = hit.get("rating_count").and_then(serde_json::Value::as_i64).unwrap_or(0);
        score += (ratings / 20).clamp(0, 25) as i32;
        if score > 0 {
            match best {
                Some((_, best_score)) if best_score >= score => {}
                _ => best = Some((id, score)),
            }
        }
    }
    best.map(|(id, _)| id)
}

/// True when the chosen hit carries something to show: a score or ratings. A
/// bare duplicate answers false, which is the cue to ask the substring question.
fn match_has_data(hits: &[serde_json::Value], id: Option<i64>) -> bool {
    let Some(id) = id else { return false };
    hits.iter().any(|hit| {
        hit.get("id").and_then(serde_json::Value::as_i64) == Some(id)
            && (hit.get("rating").map(|v| !v.is_null()).unwrap_or(false)
                || hit
                    .get("rating_count")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0)
                    > 0)
    })
}

/* ---------- Disk cache ---------- */

fn lookup_path(app: &AppHandle) -> Option<PathBuf> {
    // `-v2`: version 1 held title matches, and a wrong same-name entry (Portal
    // 1986 next to Valve's 2007 game) was served forever because a stored id
    // beat the search. The new list is rebuilt by the wider, year-aware search.
    igdb_dir(app).map(|dir| dir.join("lookup-v2.json"))
}

fn game_cache_path(app: &AppHandle, id: i64) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join(format!("game-{id}.json")))
}

fn read_lookup(app: &AppHandle) -> serde_json::Map<String, serde_json::Value> {
    read_map(lookup_path(app))
}

fn write_lookup(app: &AppHandle, lookup: &serde_json::Map<String, serde_json::Value>) {
    write_map(lookup_path(app), lookup);
}

/// Title lookups IGDB had no match for, with the epoch second of the miss.
/// `-v3`: v2 held the misses left by the plain search returning nothing for a
/// store title with a platform suffix ("Minecraft for Windows").
fn misses_path(app: &AppHandle) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join("misses-v3.json"))
}

fn read_misses(app: &AppHandle) -> serde_json::Map<String, serde_json::Value> {
    read_map(misses_path(app))
}

fn write_misses(app: &AppHandle, misses: &serde_json::Map<String, serde_json::Value>) {
    write_map(misses_path(app), misses);
}

/// External ids already resolved (`steam:620` → the IGDB game id), so a page
/// open does not repeat the exact-id query for a game it already mapped.
fn external_path(app: &AppHandle) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join("external.json"))
}

fn read_external(app: &AppHandle) -> serde_json::Map<String, serde_json::Value> {
    read_map(external_path(app))
}

fn write_external(app: &AppHandle, external: &serde_json::Map<String, serde_json::Value>) {
    write_map(external_path(app), external);
}

fn read_map(path: Option<PathBuf>) -> serde_json::Map<String, serde_json::Value> {
    path.and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|data| serde_json::from_str(&data).ok())
        .unwrap_or_default()
}

fn write_map(path: Option<PathBuf>, map: &serde_json::Map<String, serde_json::Value>) {
    let Some(path) = path else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(data) = serde_json::to_string(map) {
        let _ = std::fs::write(path, data);
    }
}

/// Bumped whenever `IgdbGame` gains a field: entries written by an older build
/// are fetched again instead of showing up half empty.
const CACHE_SCHEMA: u32 = 7;

/// The library summary reads name, rating, year, genres, companies and series.
/// Schema 5/6 entries still carry the score, year, genres and developer, so
/// they feed the library immediately; the frontend keeps their keys out of the
/// "enriched" set until the background pass refreshes the series fields.
const SUMMARY_MIN_SCHEMA: u32 = 5;

/// Bumped when `IgdbSearchHit` / `IgdbCoverHit` change shape.
/// Bumped when the cached hit shape changes. Version 2 added full release
/// dates, so old entries without them are not reused by the calendar.
const SEARCH_CACHE_SCHEMA: u32 = 2;

/// A search answer is stable, but IGDB adds games: a hit is trusted for a week,
/// a miss for the usual month (the same rule the title lookup follows).
const SEARCH_HIT_TTL_SECS: u64 = 7 * 24 * 3600;

/// A search cache file name, from the normalized query and the limit. Hashed on
/// purpose: `file_key` folds every non-ASCII character to `_`, so two Japanese
/// queries would otherwise share one file.
fn search_cache_name(kind: &str, query: &str, limit: usize) -> String {
    let digest = Sha256::digest(format!("{kind}\n{}\n{limit}", normalize_title(query)).as_bytes());
    digest
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn search_cache_path(app: &AppHandle, kind: &str, query: &str, limit: usize) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| {
        dir.join(format!(
            "{kind}-{}.json",
            search_cache_name(kind, query, limit)
        ))
    })
}

/// A stored search answer while it is still fresh. `None` asks for the network.
fn read_search_cache<T: serde::de::DeserializeOwned>(path: Option<&Path>) -> Option<Vec<T>> {
    let path = path?;
    let (hits, fetched_at) = crate::lookup_cache::read::<Vec<T>>(path, SEARCH_CACHE_SCHEMA)?;
    let ttl = if hits.is_empty() {
        crate::lookup_cache::MISS_TTL_SECS
    } else {
        SEARCH_HIT_TTL_SECS
    };
    crate::lookup_cache::fresh(fetched_at, ttl).then_some(hits)
}

fn write_search_cache<T: Serialize>(path: Option<&Path>, hits: &[T]) {
    if let Some(path) = path {
        crate::lookup_cache::write(path, SEARCH_CACHE_SCHEMA, hits);
    }
}

/// What actually lands on disk: the schema marker next to the game itself.
#[derive(Serialize, Deserialize)]
struct CachedGame {
    #[serde(default)]
    schema: u32,
    #[serde(flatten)]
    game: IgdbGame,
}

fn read_cached_game(app: &AppHandle, id: i64) -> Option<IgdbGame> {
    read_cached_game_file(&game_cache_path(app, id)?)
}

fn read_cached_game_file(path: &Path) -> Option<IgdbGame> {
    let data = std::fs::read_to_string(path).ok()?;
    let cached: CachedGame = serde_json::from_str(&data).ok()?;
    (cached.schema == CACHE_SCHEMA).then_some(cached.game)
}

fn write_cached_game(app: &AppHandle, game: &IgdbGame) {
    let Some(path) = game_cache_path(app, game.id) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let cached = CachedGame {
        schema: CACHE_SCHEMA,
        game: game.clone(),
    };
    if let Ok(data) = serde_json::to_string(&cached) {
        let _ = std::fs::write(path, data);
    }
}

/* ---------- Age rating reference tables ---------- */

fn age_tables_path(app: &AppHandle) -> Option<PathBuf> {
    igdb_dir(app).map(|dir| dir.join("age-ratings.json"))
}

fn read_age_tables(app: &AppHandle) -> Option<AgeTables> {
    let path = age_tables_path(app)?;
    let data = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&data).ok()
}

fn write_age_tables(app: &AppHandle, tables: &AgeTables) {
    let Some(path) = age_tables_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(data) = serde_json::to_string(tables) {
        let _ = std::fs::write(path, data);
    }
}

/// The two reference tables behind `age_ratings`: two small requests, once.
async fn ensure_age_tables(app: &AppHandle) -> AgeTables {
    if let Some(tables) = read_age_tables(app) {
        if !tables.categories.is_empty() {
            return tables;
        }
    }
    let mut tables = AgeTables::default();
    if let Ok(orgs) = api_post(app, "age_rating_organizations", "fields id, name; limit 50;").await {
        if let Some(items) = orgs.as_array() {
            for item in items {
                if let (Some(id), Some(name)) = (
                    item.get("id").and_then(serde_json::Value::as_i64),
                    item.get("name").and_then(serde_json::Value::as_str),
                ) {
                    tables.organizations.insert(id, name.to_string());
                }
            }
        }
    }
    if let Ok(cats) = api_post(app, "age_rating_categories", "fields id, organization, rating; limit 200;").await {
        if let Some(items) = cats.as_array() {
            for item in items {
                let Some(id) = item.get("id").and_then(serde_json::Value::as_i64) else {
                    continue;
                };
                let organization = item
                    .get("organization")
                    .and_then(serde_json::Value::as_i64)
                    .unwrap_or(0);
                let rating = item
                    .get("rating")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                tables.categories.insert(id, (organization, rating.to_string()));
            }
        }
    }
    if !tables.categories.is_empty() {
        write_age_tables(app, &tables);
    }
    tables
}

/// Does the response carry age ratings worth the two reference requests?
fn has_age_ratings(value: &serde_json::Value) -> bool {
    value
        .as_array()
        .and_then(|items| items.first())
        .and_then(|first| first.get("age_ratings"))
        .and_then(serde_json::Value::as_array)
        .map(|items| !items.is_empty())
        .unwrap_or(false)
}

/// Fetches one game's details and maps them, pulling the reference tables in
/// only when the game actually carries ratings.
async fn fetch_game(app: &AppHandle, id: i64) -> Result<IgdbGame, String> {
    let value = api_post(app, "games", &game_query(id)).await?;
    let tables = if has_age_ratings(&value) {
        ensure_age_tables(app).await
    } else {
        AgeTables::default()
    };
    let game = value
        .as_array()
        .and_then(|items| items.first())
        .map(|item| map_game(item, &tables))
        .ok_or_else(|| "@t:igdb.notFound".to_string())?;
    write_cached_game(app, &game);
    Ok(game)
}

/* ---------- Commands ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgdbStatus {
    pub configured: bool,
    /// The Client ID is not a secret; the settings row shows it back.
    pub client_id: String,
    /// `direct` (own Twitch app) | `proxy` (the shared server) | `off`.
    pub mode: String,
    /// The proxy address in use, so the row can show and edit it.
    pub proxy_url: String,
}

#[tauri::command]
pub fn igdb_status(app: AppHandle) -> IgdbStatus {
    let client_id = load_credentials(&app)
        .map(|credentials| credentials.client_id)
        .unwrap_or_default();
    match transport(&app) {
        Transport::Direct => IgdbStatus {
            configured: true,
            client_id,
            mode: "direct".to_string(),
            proxy_url: proxy_url(&app),
        },
        Transport::Proxy(url) => IgdbStatus {
            configured: true,
            client_id,
            mode: "proxy".to_string(),
            proxy_url: url,
        },
        Transport::Off => IgdbStatus {
            configured: false,
            client_id,
            mode: "off".to_string(),
            proxy_url: proxy_url(&app),
        },
    }
}

/// Stores the proxy address; an empty string restores the shared server.
#[tauri::command]
pub fn igdb_set_proxy_url(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !trimmed.is_empty() && !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("@t:igdb.badProxy".to_string());
    }
    save_proxy_url(&app, trimmed)
}

/// Stores the pair (the secret sealed with DPAPI) and drops any cached token.
#[tauri::command]
pub fn igdb_set_credentials(app: AppHandle, client_id: String, client_secret: String) -> Result<(), String> {
    let credentials = Credentials {
        client_id: client_id.trim().to_string(),
        client_secret: client_secret.trim().to_string(),
    };
    if credentials.client_id.is_empty() || credentials.client_secret.is_empty() {
        return Err("@t:igdb.missingFields".to_string());
    }
    save_credentials(&app, &credentials)?;
    if let Ok(mut guard) = TOKEN.lock() {
        *guard = None;
    }
    Ok(())
}

#[tauri::command]
pub fn igdb_clear_credentials(app: AppHandle) {
    if let Some(path) = credentials_path(&app) {
        let _ = std::fs::remove_file(path);
    }
    if let Ok(mut guard) = TOKEN.lock() {
        *guard = None;
    }
}

/// Proves the active transport works: one tiny search, whichever way it goes.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgdbTestResult {
    /// Which transport answered: `direct` or `proxy`.
    pub mode: String,
    /// The game IGDB returned, so the row can say what it found.
    pub name: String,
}

#[tauri::command]
pub async fn igdb_test(app: AppHandle) -> Result<IgdbTestResult, String> {
    let mode = match transport(&app) {
        Transport::Direct => "direct",
        Transport::Proxy(_) => "proxy",
        Transport::Off => return Err("@t:igdb.notConfigured".to_string()),
    };
    let value = api_post(&app, "games", &search_query("Halo", 1)).await?;
    let name = value
        .as_array()
        .and_then(|items| items.first())
        .map(|hit| string_field(hit, "name"))
        .unwrap_or_default();
    if name.is_empty() {
        return Err("@t:igdb.request".to_string());
    }
    Ok(IgdbTestResult {
        mode: mode.to_string(),
        name,
    })
}

/// The one bit of the shared proxy's state a settings row can show: whether the
/// endpoint answers with JSON at all, i.e. whether the function is deployed.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IgdbProxyProbe {
    pub url: String,
    pub reachable: bool,
}

#[tauri::command]
pub async fn igdb_probe_proxy(app: AppHandle) -> IgdbProxyProbe {
    let url = proxy_url(&app);
    let probe = async {
        wait_for_slot().await;
        let response = http()
            .get(&url)
            .query(&[("endpoint", "games"), ("q", "fields name; limit 1;")])
            .header("Accept", "application/json")
            .send()
            .await
            .ok()?;
        let text = response.text().await.ok()?;
        let trimmed = text.trim_start();
        Some(trimmed.starts_with('[') || trimmed.starts_with('{'))
    }
    .await;
    IgdbProxyProbe {
        url,
        reachable: probe.unwrap_or(false),
    }
}

#[tauri::command]
pub async fn igdb_search(app: AppHandle, query: String, limit: Option<usize>) -> Result<Vec<IgdbSearchHit>, String> {
    let limit = limit.unwrap_or(8).clamp(1, 30);
    if normalize_title(&query).is_empty() {
        return Ok(Vec::new());
    }
    let cache = search_cache_path(&app, "search", &query, limit);
    if let Some(hits) = read_search_cache::<IgdbSearchHit>(cache.as_deref()) {
        return Ok(hits);
    }
    let value = api_post(&app, "games", &search_query(&query, limit)).await?;
    let hits: Vec<IgdbSearchHit> = value
        .as_array()
        .map(|items| items.iter().map(map_search_hit).collect())
        .unwrap_or_default();
    write_search_cache(cache.as_deref(), &hits);
    Ok(hits)
}

/// One game by its IGDB id, cache first.
#[tauri::command]
pub async fn igdb_game(app: AppHandle, id: i64) -> Result<IgdbGame, String> {
    if let Some(cached) = read_cached_game(&app, id) {
        return Ok(cached);
    }
    fetch_game(&app, id).await
}

/// The cover picker's search: portraits and key art for one title.
#[tauri::command]
pub async fn igdb_covers(app: AppHandle, query: String, limit: Option<usize>) -> Result<Vec<IgdbCoverHit>, String> {
    let limit = limit.unwrap_or(6).clamp(1, 20);
    if normalize_title(&query).is_empty() {
        return Ok(Vec::new());
    }
    let cache = search_cache_path(&app, "covers", &query, limit);
    if let Some(hits) = read_search_cache::<IgdbCoverHit>(cache.as_deref()) {
        return Ok(hits);
    }
    let value = api_post(&app, "games", &covers_query(&query, limit)).await?;
    let hits: Vec<IgdbCoverHit> = value
        .as_array()
        .map(|items| items.iter().map(map_cover_hit).collect())
        .unwrap_or_default();
    write_search_cache(cache.as_deref(), &hits);
    Ok(hits)
}

/// One PC storefront the game can be bought from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpcomingStore {
    /// Stable kind: steam, epic, gog, xbox, itch, … or `official`.
    pub id: String,
    pub label: String,
    pub url: String,
}

/// One PC release in the upcoming-release calendar.
///
/// A release is not one date: IGDB's `human` string may carry only a year, a
/// quarter or a month. The calendar must not turn those into a made-up day, so
/// the precision travels with the release and only a `day` has a real date.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IgdbUpcomingRelease {
    pub id: i64,
    pub name: String,
    pub cover_id: String,
    pub url: String,
    pub slug: String,
    pub hypes: i64,
    /// IGDB's own label: "Dec 10, 2026", "Dec 2026", "Q2 2027" or "2027".
    pub human: String,
    /// Wide key art for the featured banner; empty when IGDB has none.
    #[serde(default)]
    pub artwork_id: String,
    /// day | month | quarter | year | unknown
    pub precision: String,
    pub year: Option<i64>,
    pub month: Option<u32>,
    pub day: Option<u32>,
    /// ISO date for `precision == "day"` only.
    pub date: Option<String>,
    /// Unix seconds for `precision == "day"` only.
    pub timestamp: Option<i64>,
    /// PC store links from IGDB, ready to open; empty when IGDB knows none.
    #[serde(default)]
    pub stores: Vec<UpcomingStore>,
}

/// A calendar full of undated shovelware helps nobody. IGDB's hype count is the
/// only forward-looking popularity signal before release, so the calendar asks
/// for titles at least five people follow.
const UPCOMING_MIN_HYPES: i64 = 5;
const UPCOMING_PAGE: usize = 500;

fn upcoming_query(from: i64, to: i64, offset: usize) -> String {
    format!(
        "fields name, hypes, cover.image_id, artworks.image_id, url, slug, websites.url, \
         release_dates.date, release_dates.human, release_dates.platform; \
         where release_dates.platform = 6 & release_dates.date >= {from} \
         & release_dates.date <= {to} & game_type = 0 & hypes >= {UPCOMING_MIN_HYPES}; \
         limit {UPCOMING_PAGE}; offset {offset};"
    )
}

/// Storefronts IGDB links by host. The label is the brand name shown in the
/// store picker; the id keeps the order stable and lets the UI place icons.
const STORE_SITES: &[(&str, &str, &str)] = &[
    ("steampowered.com", "steam", "Steam"),
    ("epicgames.com", "epic", "Epic Games"),
    ("gog.com", "gog", "GOG"),
    ("xbox.com", "xbox", "Microsoft Store"),
    ("apps.microsoft.com", "xbox", "Microsoft Store"),
    ("itch.io", "itch", "itch.io"),
    ("ea.com", "ea", "EA App"),
    ("origin.com", "ea", "EA App"),
    ("ubisoft.com", "ubisoft", "Ubisoft Connect"),
    ("uplay.com", "ubisoft", "Ubisoft Connect"),
    ("battle.net", "battlenet", "Battle.net"),
    ("blizzard.com", "battlenet", "Battle.net"),
    ("humblebundle.com", "humble", "Humble Store"),
    ("fanatical.com", "fanatical", "Fanatical"),
    ("greenmangaming.com", "gmg", "Green Man Gaming"),
    ("gamersgate.com", "gamersgate", "GamersGate"),
    ("nuuvem.com", "nuuvem", "Nuuvem"),
];

/// Links that are useful on the IGDB page but are not a place to buy the game.
const NON_STORE_SITES: &[&str] = &[
    "wikipedia.org",
    "fandom.com",
    "starcitizen.tools",
    "steamcommunity.com",
    "reddit.com",
    "twitter.com",
    "x.com",
    "facebook.com",
    "instagram.com",
    "youtube.com",
    "youtu.be",
    "twitch.tv",
    "discord.gg",
    "discord.com",
    "bsky.app",
    "tiktok.com",
    "linkedin.com",
    "pinterest.com",
    "threads.net",
    "telegram.org",
    "t.me",
    "vk.com",
    "tumblr.com",
    "playstation.com",
    "nintendo.com",
];

fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// `(id, label)` for one website URL. A publisher site is kept as `official`;
/// a social, wiki or console-only link is dropped because it cannot sell a PC
/// game.
fn store_site(url: &str) -> Option<(&'static str, &'static str)> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    if host == "amazon.com" || host.starts_with("amazon.") {
        return Some(("amazon", "Amazon"));
    }
    for (domain, id, label) in STORE_SITES {
        if domain_matches(&host, domain) {
            return Some((id, label));
        }
    }
    if NON_STORE_SITES
        .iter()
        .any(|domain| domain_matches(&host, domain))
    {
        return None;
    }
    Some(("official", "Official site"))
}

fn store_rank(id: &str) -> u8 {
    match id {
        "steam" => 0,
        "epic" => 1,
        "gog" => 2,
        "xbox" => 3,
        "itch" => 4,
        "ea" => 5,
        "ubisoft" => 6,
        "battlenet" => 7,
        "humble" => 8,
        "fanatical" => 9,
        "amazon" => 10,
        "gmg" => 11,
        "gamersgate" => 12,
        "nuuvem" => 13,
        _ => 14,
    }
}

/// Exact PC store links from IGDB's `websites`, deduplicated and ordered so
/// Steam, Epic and GOG lead. The official site closes the list.
fn stores_from_websites(value: &serde_json::Value) -> Vec<UpcomingStore> {
    let Some(sites) = value.get("websites").and_then(serde_json::Value::as_array) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut stores = Vec::new();
    for site in sites {
        let Some(url) = site.get("url").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let Some((id, label)) = store_site(url) else {
            continue;
        };
        if !seen.insert(id) {
            continue;
        }
        stores.push(UpcomingStore {
            id: id.to_string(),
            label: label.to_string(),
            url: url.to_string(),
        });
    }
    stores.sort_by(|left, right| {
        store_rank(&left.id)
            .cmp(&store_rank(&right.id))
            .then(left.label.cmp(&right.label))
    });
    stores.truncate(10);
    stores
}

fn month_number(value: &str) -> Option<u32> {
    match value.get(..3)?.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

/// Reads IGDB's human date into a precision plus the fields it really knows.
/// A "Q2 2027" entry has a year and a quarter, never a day.
fn parse_release_human(human: &str) -> (String, Option<i64>, Option<u32>, Option<u32>) {
    let parts: Vec<&str> = human.split_whitespace().collect();
    let year_of = |text: &str| -> Option<i64> {
        (text.len() == 4 && text.chars().all(|ch| ch.is_ascii_digit()))
            .then(|| text.parse().ok())
            .flatten()
    };
    match parts.as_slice() {
        [year] => match year_of(year) {
            Some(year) => ("year".to_string(), Some(year), None, None),
            None => ("unknown".to_string(), None, None, None),
        },
        [quarter, year] if quarter.starts_with('Q') && quarter.len() == 2 => {
            match (quarter[1..].parse::<u32>(), year_of(year)) {
                (Ok(q), Some(year)) if (1..=4).contains(&q) => {
                    ("quarter".to_string(), Some(year), None, None)
                }
                _ => ("unknown".to_string(), None, None, None),
            }
        }
        [month, year] => match (month_number(month), year_of(year)) {
            (Some(month), Some(year)) => ("month".to_string(), Some(year), Some(month), None),
            _ => ("unknown".to_string(), None, None, None),
        },
        [month, day, year] => {
            let day = day.trim_end_matches(',').parse::<u32>().ok();
            match (month_number(month), day, year_of(year)) {
                (Some(month), Some(day), Some(year)) if (1..=31).contains(&day) => (
                    "day".to_string(),
                    Some(year),
                    Some(month),
                    Some(day),
                ),
                _ => ("unknown".to_string(), None, None, None),
            }
        }
        _ => ("unknown".to_string(), None, None, None),
    }
}

/// The next PC release for one game. A game already released on PC is not
/// upcoming even when it has a later re-release entry, so any past PC date
/// disqualifies it.
fn next_pc_release(value: &serde_json::Value, from: i64) -> Option<(i64, String)> {
    let dates = value.get("release_dates")?.as_array()?;
    let mut best: Option<(i64, String)> = None;
    for release in dates {
        if release.get("platform").and_then(serde_json::Value::as_i64) != Some(6) {
            continue;
        }
        let Some(timestamp) = release.get("date").and_then(serde_json::Value::as_i64) else {
            continue;
        };
        if timestamp <= 0 {
            continue;
        }
        if timestamp < from {
            // Already out on PC. A future re-release does not make the game new.
            return None;
        }
        let human = release
            .get("human")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        if best
            .as_ref()
            .map(|(earliest, _)| timestamp < *earliest)
            .unwrap_or(true)
        {
            best = Some((timestamp, human));
        }
    }
    best
}

fn map_upcoming(value: &serde_json::Value, from: i64) -> Option<IgdbUpcomingRelease> {
    let id = value.get("id").and_then(serde_json::Value::as_i64)?;
    let name = string_field(value, "name").trim().to_string();
    if id <= 0 || name.is_empty() {
        return None;
    }
    let (timestamp, human) = next_pc_release(value, from)?;
    let (precision, year, month, day) = parse_release_human(&human);
    // An empty human still has a release year on the row; use that rather than
    // labelling the entry as completely unknown.
    let (precision, year) = if precision == "unknown" && year.is_none() {
        ("year".to_string(), Some(year_of(timestamp)))
    } else {
        (precision, year)
    };
    let exact = precision == "day";
    Some(IgdbUpcomingRelease {
        id,
        name,
        cover_id: value
            .get("cover")
            .map(|cover| string_field(cover, "image_id"))
            .unwrap_or_default(),
        artwork_id: value
            .get("artworks")
            .and_then(serde_json::Value::as_array)
            .and_then(|artworks| artworks.first())
            .map(|artwork| string_field(artwork, "image_id"))
            .unwrap_or_default(),
        url: string_field(value, "url"),
        slug: string_field(value, "slug"),
        hypes: value
            .get("hypes")
            .and_then(serde_json::Value::as_i64)
            .unwrap_or(0),
        human,
        precision,
        year,
        month,
        day,
        date: exact.then(|| release_date(timestamp)),
        timestamp: exact.then_some(timestamp),
        stores: stores_from_websites(value),
    })
}

/// Fetches upcoming PC releases between `from` and `to` (Unix seconds).
/// Pages until IGDB returns a short page, so a busy window cannot hide titles.
pub async fn igdb_upcoming_releases(
    app: &AppHandle,
    from: i64,
    to: i64,
) -> Result<Vec<IgdbUpcomingRelease>, String> {
    let mut out: Vec<IgdbUpcomingRelease> = Vec::new();
    let mut offset = 0usize;
    loop {
        let value = api_post(app, "games", &upcoming_query(from, to, offset)).await?;
        let items = value.as_array().cloned().unwrap_or_default();
        let count = items.len();
        out.extend(items.iter().filter_map(|item| map_upcoming(item, from)));
        if count < UPCOMING_PAGE || offset >= UPCOMING_PAGE * 3 {
            break;
        }
        offset += UPCOMING_PAGE;
    }
    // The API order is not guaranteed; the calendar wants exact days first,
    // then the part-known dates grouped by their year and month.
    out.sort_by(|left, right| match (left.timestamp, right.timestamp) {
        (Some(left_ts), Some(right_ts)) => left_ts
            .cmp(&right_ts)
            .then(left.name.to_lowercase().cmp(&right.name.to_lowercase())),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => left
            .year
            .cmp(&right.year)
            .then(left.month.cmp(&right.month))
            .then(right.hypes.cmp(&left.hypes))
            .then(left.name.to_lowercase().cmp(&right.name.to_lowercase())),
    });
    out.dedup_by_key(|release| release.id);
    Ok(out)
}

/// The game page's entry point: the player's own choice, then an exact external
/// id when the library knows one (Steam/GOG/Amazon), then the cached title
/// lookup, then a title search with the year as a tiebreaker. `None` when
/// nothing convincing matched.
#[tauri::command]
pub async fn igdb_enrich(
    app: AppHandle,
    title: String,
    year: Option<i64>,
    external_category: Option<i64>,
    external_uid: Option<String>,
    app_name: Option<String>,
) -> Result<Option<IgdbGame>, String> {
    // The shared proxy needs no credentials on this machine, so the guard asks
    // the transport, not the credential store: proxy mode used to bail out here
    // and game pages never got any IGDB data.
    if title.trim().is_empty() || matches!(transport(&app), Transport::Off) {
        return Ok(None);
    }
    let key = normalize_title(&title);
    if key.is_empty() {
        return Ok(None);
    }

    // A hand-picked entry is the page's game. It must not be written into the
    // shared title lookup: the choice belongs to this game, not to every copy
    // of a same-named title.
    let mut chosen = app_name
        .as_deref()
        .and_then(crate::game_match::igdb_id);
    let from_choice = chosen.is_some();
    let mut id: Option<i64> = chosen.take();

    // An external id is exact: it beats every fuzzy match. The resolved id is
    // kept on disk, so the exact-id request runs once per game, not per open.
    if !from_choice {
        if let (Some(category), Some(uid)) = (
            external_category,
            external_uid
                .as_deref()
                .map(str::trim)
                .filter(|uid| !uid.is_empty()),
        ) {
            let external_key = format!("{category}:{uid}");
            let mut external = read_external(&app);
            id = external
                .get(&external_key)
                .and_then(serde_json::Value::as_i64)
                .filter(|id| *id > 0);
            if id.is_none() {
                // A failed exact-id request must not lose an answer that is
                // already on disk: the title lookup below still gets its turn.
                if let Ok(value) =
                    api_post(&app, "external_games", &external_query(category, uid)).await
                {
                    let found = external_uid_map(&value).first().map(|(_, game)| *game);
                    if let Some(found) = found {
                        external.insert(external_key, serde_json::Value::from(found));
                        write_external(&app, &external);
                    }
                    id = found;
                }
            }
        }
    }

    let mut lookup = read_lookup(&app);
    if id.is_none() {
        let stored = lookup
            .get(&key)
            .and_then(serde_json::Value::as_i64)
            .filter(|id| *id > 0);
        if let Some(stored) = stored {
            // A stored id is trusted only while the game behind it still fits
            // the known year; otherwise the search below gets to correct it.
            let fits = match read_cached_game(&app, stored) {
                Some(game) => lookup_year_fits(game.pc_release_year.or(game.release_year), year),
                None => true,
            };
            if fits {
                id = Some(stored);
            }
        }
    }

    // A title that had no match is not searched again for a month: the page
    // would otherwise run the same two queries on every open. IGDB adds games,
    // so the miss expires instead of being permanent.
    let mut misses = read_misses(&app);
    if id.is_none() {
        if let Some(at) = misses.get(&key).and_then(serde_json::Value::as_u64) {
            if crate::lookup_cache::fresh(at, crate::lookup_cache::MISS_TTL_SECS) {
                return Ok(None);
            }
        }
    }

    if id.is_none() {
        // A same-name game from another year can sit behind the first eight
        // ranked hits ("Portal" 2007 is ninth for "Portal"): the list is wide
        // enough that the year and the rating can pick the right one.
        let value = api_post(&app, "games", &search_query(&title, 20)).await?;
        let mut hits = value.as_array().cloned().unwrap_or_default();
        id = pick_best_match(&hits, &title, year);
        // A bare duplicate (an exact name with no ratings) usually means the real
        // entry sits outside the ranked results, so ask the substring question
        // and pick from both lists together.
        if !match_has_data(&hits, id) {
            let value = api_post(&app, "games", &name_like_query(&title, 20)).await?;
            if let Some(more) = value.as_array() {
                hits.extend(more.iter().cloned());
            }
            id = pick_best_match(&hits, &title, year).or(id);
        }
        // A platform/launcher suffix keeps IGDB's ranked search empty, so the
        // plain title gets one more try before the miss is recorded.
        if id.is_none() {
            if let Some(base) = base_store_title(&title) {
                let value = api_post(&app, "games", &search_query(&base, 20)).await?;
                let more = value.as_array().cloned().unwrap_or_default();
                id = pick_best_match(&more, &base, year);
            }
        }
    }

    if let Some(found) = id {
        if from_choice {
            // The shared title lookup keeps its automatic answer; the choice is
            // stored with the game, not with the title.
            return Ok(Some(match read_cached_game(&app, found) {
                Some(cached) => cached,
                None => fetch_game(&app, found).await?,
            }));
        }
        if lookup.get(&key).and_then(serde_json::Value::as_i64) != Some(found) {
            lookup.insert(key.clone(), serde_json::Value::from(found));
            write_lookup(&app, &lookup);
        }
        if misses.remove(&key).is_some() {
            write_misses(&app, &misses);
        }
    } else {
        misses.insert(key, serde_json::Value::from(crate::lookup_cache::now_secs()));
        write_misses(&app, &misses);
    }

    let Some(id) = id else { return Ok(None) };
    if let Some(cached) = read_cached_game(&app, id) {
        return Ok(Some(cached));
    }
    Ok(Some(fetch_game(&app, id).await?))
}

/// Stores the IGDB entry the player picked for one game and answers with its
/// full record. The cached file is written here, so the page and the library
/// see the choice on the next open without a request.
#[tauri::command]
pub async fn igdb_choose_match(
    app: AppHandle,
    app_name: String,
    id: i64,
) -> Result<IgdbGame, String> {
    if id <= 0 {
        return Err("@t:match.invalid".to_string());
    }
    let game = match read_cached_game(&app, id) {
        Some(cached) => cached,
        None => fetch_game(&app, id).await?,
    };
    crate::game_match::set_igdb(&app_name, id)?;
    Ok(game)
}

/// Returns one game to the automatic IGDB match.
#[tauri::command]
pub async fn igdb_clear_match(app_name: String) -> Result<(), String> {
    crate::game_match::clear_igdb(&app_name)
}

/// Slim summary of an already-cached IGDB entry on disk, used to hydrate
/// library ratings, release years, genres, developers and franchise series
/// ordering at startup with zero network traffic.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IgdbCachedSummary {
    pub id: i64,
    pub name: String,
    pub normalized_title: String,
    pub lookup_keys: Vec<String>,
    pub external_keys: Vec<String>,
    pub rating: Option<u32>,
    pub release_year: Option<i64>,
    pub developer: String,
    pub genres: Vec<String>,
    #[serde(default)]
    pub themes: Vec<String>,
    #[serde(default)]
    pub collections: Vec<String>,
    pub franchises: Vec<String>,
    /// Library keys the player matched by hand. The frontend stores what the
    /// summary carries under these keys directly, so a chosen entry wins over a
    /// same-named title's automatic one.
    #[serde(default)]
    pub app_keys: Vec<String>,
    /// Cache schema the summary was read from (5/6 predate split series fields).
    pub schema: u32,
}

fn summary_from_game(
    game: IgdbGame,
    lookup_keys: Vec<String>,
    external_keys: Vec<String>,
    schema: u32,
) -> IgdbCachedSummary {
    let rating = game
        .rating
        .map(|r| (r.round() as i64).clamp(0, 100) as u32)
        .filter(|r| *r > 0);
    let release_year = game.pc_release_year.or(game.release_year);
    let normalized_title = normalize_title(&game.name);
    IgdbCachedSummary {
        id: game.id,
        name: game.name,
        normalized_title,
        lookup_keys,
        external_keys,
        rating,
        release_year,
        developer: game.developer,
        genres: game.genres,
        themes: game.themes,
        collections: game.collections,
        franchises: game.franchises,
        app_keys: Vec::new(),
        schema,
    }
}

fn read_cached_library_dir(dir: &Path) -> Vec<IgdbCachedSummary> {
    use std::collections::HashMap;

    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut lookups: HashMap<i64, Vec<String>> = HashMap::new();
    for (k, v) in read_map(Some(dir.join("lookup-v2.json"))) {
        if let Some(id) = v.as_i64().filter(|id| *id > 0) {
            lookups.entry(id).or_default().push(k);
        }
    }
    let mut externals: HashMap<i64, Vec<String>> = HashMap::new();
    for (k, v) in read_map(Some(dir.join("external.json"))) {
        if let Some(id) = v.as_i64().filter(|id| *id > 0) {
            externals.entry(id).or_default().push(k);
        }
    }

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("game-") || !name.ends_with(".json") {
            continue;
        }
        let Ok(data) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(cached) = serde_json::from_str::<CachedGame>(&data) else {
            continue;
        };
        if cached.schema < SUMMARY_MIN_SCHEMA {
            continue;
        }
        let id = cached.game.id;
        out.push(summary_from_game(
            cached.game,
            lookups.remove(&id).unwrap_or_default(),
            externals.remove(&id).unwrap_or_default(),
            cached.schema,
        ));
    }
    out.sort_by_key(|item| item.id);
    out
}

/// Reads every enriched IGDB entry already cached on disk without touching the
/// network, so library sorting/filtering by rating, release year, genre and
/// series works immediately on boot.
#[tauri::command]
pub async fn igdb_cached_library(app: AppHandle) -> Vec<IgdbCachedSummary> {
    let Some(dir) = igdb_dir(&app) else {
        return Vec::new();
    };
    tokio::task::spawn_blocking(move || {
        let mut rows = read_cached_library_dir(&dir);
        // Hand-picked entries join the same list, keyed by the game's own
        // library key. The boot index then has the right developer, year and
        // genre for a game whose automatic title match pointed elsewhere.
        for (app_name, choice) in crate::game_match::all() {
            let Some(id) = choice.igdb_id.filter(|id| *id > 0) else {
                continue;
            };
            let Some(game) = read_cached_game_file(&dir.join(format!("game-{id}.json"))) else {
                continue;
            };
            let mut summary = summary_from_game(game, Vec::new(), Vec::new(), CACHE_SCHEMA);
            summary.app_keys = vec![app_name];
            rows.push(summary);
        }
        rows
    })
    .await
    .unwrap_or_default()
}

/// Enriches up to 25 external store IDs (`1` Steam, `5` GOG, `20` Amazon) in a
/// single IGDB query, persisting each matched game to disk so subsequent boots
/// and game-page opens are instant and offline.
#[tauri::command]
pub async fn igdb_enrich_external_batch(
    app: AppHandle,
    category: i64,
    uids: Vec<String>,
) -> Result<Vec<IgdbCachedSummary>, String> {
    if !matches!(category, 1 | 5 | 20) || uids.is_empty() || matches!(transport(&app), Transport::Off) {
        return Ok(Vec::new());
    }

    let mut seen = HashSet::new();
    let mut clean_uids = Vec::new();
    for raw in uids {
        let u = raw.trim();
        if u.is_empty()
            || u.len() > 64
            || !u.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            continue;
        }
        if seen.insert(u.to_ascii_lowercase()) {
            clean_uids.push(u.to_string());
            if clean_uids.len() >= 25 {
                break;
            }
        }
    }
    if clean_uids.is_empty() {
        return Ok(Vec::new());
    }

    let mut external = read_external(&app);
    let mut lookup = read_lookup(&app);
    let mut misses = read_misses(&app);
    let mut out = Vec::new();
    let mut pending = Vec::new();

    for uid in clean_uids {
        let ext_key = format!("{category}:{uid}");
        if let Some(id) = external
            .get(&ext_key)
            .and_then(serde_json::Value::as_i64)
            .filter(|id| *id > 0)
        {
            if let Some(cached) = read_cached_game(&app, id) {
                out.push(summary_from_game(cached, Vec::new(), vec![ext_key], CACHE_SCHEMA));
                continue;
            }
        }
        let miss_key = format!("ext:{category}:{}", uid.to_ascii_lowercase());
        if let Some(at) = misses.get(&miss_key).and_then(serde_json::Value::as_u64) {
            if crate::lookup_cache::fresh(at, crate::lookup_cache::MISS_TTL_SECS) {
                continue;
            }
        }
        pending.push(uid);
    }

    if pending.is_empty() {
        return Ok(out);
    }
    pending.sort();

    // Store ids answer on `external_games`; the games behind them come from a
    // second request so a hydrated row carries every field the page shows.
    let links = api_post(&app, "external_games", &external_batch_query(category, &pending)).await?;
    let mut links_by_game: HashMap<i64, Vec<String>> = HashMap::new();
    for (uid, game_id) in external_uid_map(&links) {
        if let Some(orig) = pending.iter().find(|p| p.eq_ignore_ascii_case(&uid)) {
            links_by_game.entry(game_id).or_default().push(orig.clone());
        }
    }
    let mut ids: Vec<i64> = links_by_game.keys().copied().collect();
    ids.sort_unstable();
    let value = if ids.is_empty() {
        serde_json::Value::Array(Vec::new())
    } else {
        api_post(&app, "games", &games_by_ids_query(&ids)).await?
    };
    let tables = if has_age_ratings(&value) {
        ensure_age_tables(&app).await
    } else {
        AgeTables::default()
    };

    let mut matched_lower = HashSet::new();
    let mut external_dirty = false;
    let mut lookup_dirty = false;
    let mut misses_dirty = false;

    if let Some(items) = value.as_array() {
        for item in items {
            let game = map_game(item, &tables);
            if game.id <= 0 {
                continue;
            }
            write_cached_game(&app, &game);

            let mut ext_keys = Vec::new();
            for orig in links_by_game.get(&game.id).cloned().unwrap_or_default() {
                matched_lower.insert(orig.to_ascii_lowercase());
                let key = format!("{category}:{orig}");
                if external.get(&key).and_then(serde_json::Value::as_i64) != Some(game.id) {
                    external.insert(key.clone(), serde_json::Value::from(game.id));
                    external_dirty = true;
                }
                let miss_key = format!("ext:{category}:{}", orig.to_ascii_lowercase());
                if misses.remove(&miss_key).is_some() {
                    misses_dirty = true;
                }
                ext_keys.push(key);
            }

            let norm = normalize_title(&game.name);
            let mut lookup_keys = Vec::new();
            if !norm.is_empty() {
                if lookup.get(&norm).and_then(serde_json::Value::as_i64) != Some(game.id) {
                    lookup.insert(norm.clone(), serde_json::Value::from(game.id));
                    lookup_dirty = true;
                }
                lookup_keys.push(norm);
            }
            out.push(summary_from_game(game, lookup_keys, ext_keys, CACHE_SCHEMA));
        }
    }

    let now = crate::lookup_cache::now_secs();
    for uid in &pending {
        let lower = uid.to_ascii_lowercase();
        if !matched_lower.contains(&lower) {
            misses.insert(format!("ext:{category}:{lower}"), serde_json::Value::from(now));
            misses_dirty = true;
        }
    }

    if external_dirty {
        write_external(&app, &external);
    }
    if lookup_dirty {
        write_lookup(&app, &lookup);
    }
    if misses_dirty {
        write_misses(&app, &misses);
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_text_drops_quotes() {
        assert_eq!(sanitize_query_text("  Halo \"Infinite\"  "), "Halo Infinite");
        assert!(search_query("Halo", 3).contains("search \"Halo\";"));
        assert!(game_query(42).contains("where id = 42;"));
    }

    #[test]
    fn query_text_folds_typographic_punctuation() {
        // A store catalog title against IGDB's ASCII spelling.
        assert_eq!(
            sanitize_query_text("Marvel\u{2019}s Spider-Man: Miles Morales"),
            "Marvel's Spider-Man: Miles Morales"
        );
        assert_eq!(sanitize_query_text("Half\u{2013}Life"), "Half-Life");
        assert_eq!(sanitize_query_text("A\u{00a0}B"), "A B");
        assert_eq!(sanitize_query_text("\u{201c}Quoted\u{201d}"), "Quoted");
    }

    #[test]
    fn query_text_drops_trademarks_and_store_separators() {
        // These exact store titles used to send IGDB an empty answer.
        assert_eq!(sanitize_query_text("Far Cry\u{00ae} 3"), "Far Cry 3");
        assert_eq!(sanitize_query_text("WATCH_DOGS\u{00ae} 2"), "WATCH DOGS 2");
        assert_eq!(
            sanitize_query_text("GRIME\u{2122}: Definitive Edition"),
            "GRIME: Definitive Edition"
        );
        assert_eq!(
            sanitize_query_text("Assassin\u{2019}s Creed\u{00ae} Unity"),
            "Assassin's Creed Unity"
        );
        assert_eq!(sanitize_query_text("A  B\u{00a9}"), "A B");
        assert!(search_query("WATCH_DOGS\u{00ae} 2", 5).contains("search \"WATCH DOGS 2\";"));
    }

    #[test]
    fn release_date_counts_leap_years() {
        assert_eq!(release_date(0), "1970-01-01");
        // 2024-02-29 (leap day), seconds since epoch.
        assert_eq!(release_date(1_709_164_800), "2024-02-29");
        assert_eq!(year_of(1_709_164_800), 2024);
    }

    #[test]
    fn best_match_prefers_the_exact_name_and_the_year() {
        let hits = serde_json::json!([
            { "id": 1, "name": "Halo 3: ODST", "first_release_date": 1_224_057_600_i64 },
            { "id": 2, "name": "Halo 3", "first_release_date": 1_193_769_600_i64 },
            { "id": 3, "name": "Halo 3", "first_release_date": 1_193_769_600_i64, "version_parent": 2 }
        ]);
        let hits = hits.as_array().cloned().unwrap_or_default();
        assert_eq!(pick_best_match(&hits, "Halo 3", Some(2007)), Some(2));
        assert_eq!(pick_best_match(&hits, "Halo 3", None), Some(2));
        assert_eq!(pick_best_match(&hits, "Something else", None), None);
    }

    #[test]
    fn best_match_keeps_the_main_entry_over_its_dlc_and_accepts_a_remaster() {
        let hits = serde_json::json!([
            { "id": 10, "name": "Dead by Daylight: Headcase", "first_release_date": 1_496_880_000_i64, "parent_game": 18866, "rating_count": 12 },
            { "id": 11, "name": "Dead By DayLight", "first_release_date": 1_615_248_000_i64 },
            { "id": 12, "name": "Dead by Daylight", "first_release_date": 1_465_862_400_i64, "rating_count": 434, "rating": 70.6 }
        ]);
        let hits = hits.as_array().cloned().unwrap_or_default();
        // The DLC belongs to another game, and the bare duplicate loses to the
        // entry people actually rated.
        assert_eq!(pick_best_match(&hits, "Dead by Daylight", Some(2016)), Some(12));
        assert!(match_has_data(&hits, Some(12)));
        assert!(!match_has_data(&hits, Some(11)));
        assert!(!match_has_data(&hits, None));

        // A standalone re-release is parented too. Alone in the list it still
        // has to win: this is Spider-Man Remastered.
        let remaster = serde_json::json!([
            { "id": 138949, "name": "Marvel's Spider-Man Remastered", "first_release_date": 1_660_000_000_i64, "parent_game": 19565, "rating_count": 295, "rating": 84.0 }
        ]);
        let remaster = remaster.as_array().cloned().unwrap_or_default();
        assert_eq!(
            pick_best_match(&remaster, "Marvel's Spider-Man Remastered", Some(2022)),
            Some(138949)
        );
    }

    #[test]
    fn name_like_query_asks_for_a_substring_and_drops_quotes() {
        let query = name_like_query("Dead \"by\" Daylight", 20);
        assert!(query.contains("where name ~ *\"Dead by Daylight\"*;"));
        assert!(query.contains("limit 20;"));
        assert!(query.contains("rating_count"));
    }

    #[test]
    fn a_platform_or_launcher_suffix_falls_back_to_the_plain_title() {
        // IGDB's search returns nothing for these store names, while the game
        // itself is indexed as "Minecraft".
        assert_eq!(
            base_store_title("Minecraft for Windows").as_deref(),
            Some("Minecraft")
        );
        assert_eq!(
            base_store_title("Minecraft Launcher").as_deref(),
            Some("Minecraft")
        );
        assert_eq!(
            base_store_title("Cities: Skylines - Windows 10 Edition").as_deref(),
            Some("Cities: Skylines")
        );
        // A real edition name is part of the IGDB title and must not be cut.
        assert_eq!(base_store_title("Minecraft: Java Edition"), None);
        assert_eq!(base_store_title("No Man's Sky"), None);
    }

    #[test]
    fn the_pc_release_date_wins_over_a_console_first_release() {
        // Spider-Man Remastered: PS5 in 2020, PC in 2022.
        let sample = serde_json::json!({
            "id": 138949,
            "name": "Marvel's Spider-Man Remastered",
            "first_release_date": 1_605_139_200_i64,
            "release_dates": [
                { "platform": 6, "date": 1_660_262_400_i64 },
                { "platform": 167, "date": 1_605_139_200_i64 }
            ]
        });
        let game = map_game(&sample, &AgeTables::default());
        assert_eq!(game.release_year, Some(2020));
        assert_eq!(game.pc_release_date, "2022-08-12");
        assert_eq!(game.pc_release_year, Some(2022));
    }

    #[test]
    fn a_game_without_a_pc_release_keeps_the_pc_fields_empty() {
        let sample = serde_json::json!({
            "id": 1,
            "name": "Console Only",
            "first_release_date": 1_605_139_200_i64,
            "release_dates": [{ "platform": 167, "date": 1_605_139_200_i64 }]
        });
        let game = map_game(&sample, &AgeTables::default());
        assert!(game.pc_release_date.is_empty());
        assert_eq!(game.pc_release_year, None);
    }

    /// The community row shows one icon per channel, so the mapping has to keep
    /// the categories apart — and ignore the ones the page does not show
    /// (Facebook, Instagram, Twitch).
    #[test]
    fn mapping_keeps_the_community_channels_apart() {
        let sample = serde_json::json!({
            "id": 1942,
            "name": "The Witcher 3: Wild Hunt",
            "websites": [
                { "category": 5, "url": "https://twitter.com/witchergame" },
                { "category": 1, "url": "https://thewitcher.com" },
                { "category": 14, "url": "https://www.reddit.com/r/witcher" },
                { "category": 4, "url": "https://facebook.com/thewitcher" },
                { "category": 18, "url": "https://discord.gg/witcher" }
            ]
        });
        let game = map_game(&sample, &AgeTables::default());
        let kinds: Vec<&str> = game.links.iter().map(|link| link.kind.as_str()).collect();
        assert_eq!(kinds, vec!["official", "twitter", "reddit", "discord"]);
        assert_eq!(game.links[0].url, "https://thewitcher.com");
        assert_eq!(game.website, "https://thewitcher.com");
    }

    #[test]
    fn mapping_reads_companies_screenshots_and_similar_games() {
        let sample = serde_json::json!({
            "id": 1942,
            "name": "The Witcher 3: Wild Hunt",
            "summary": "RPG",
            "url": "https://www.igdb.com/games/the-witcher-3-wild-hunt",
            "first_release_date": 1_431_993_600_i64,
            "rating": 92.5,
            "genres": [{ "name": "Role-playing (RPG)" }],
            "themes": [{ "name": "Fantasy" }],
            "game_modes": [{ "name": "Single player" }],
            "involved_companies": [
                { "company": { "name": "CD Projekt RED" }, "developer": true, "publisher": false },
                { "company": { "name": "CD Projekt" }, "developer": false, "publisher": true }
            ],
            "franchise": { "name": "The Witcher" },
            "franchises": [{ "name": "The Witcher" }],
            "collections": [{ "name": "The Witcher" }],
            "cover": { "image_id": "coa1" },
            "artworks": [{ "image_id": "ar1" }, { "image_id": "ar2" }],
            "screenshots": [
                { "image_id": "s1" }, { "image_id": "s2" }, { "image_id": "s3" },
                { "image_id": "s4" }, { "image_id": "s5" }, { "image_id": "s6" }, { "image_id": "s7" }
            ],
            "similar_games": [
                { "id": 10, "name": "Skyrim", "first_release_date": 1_320_624_000_i64, "cover": { "image_id": "sky" } }
            ],
            "dlcs": [
                { "id": 11, "name": "Hearts of Stone", "first_release_date": 1_445_020_800_i64, "cover": { "image_id": "hos" }, "slug": "hearts-of-stone" }
            ],
            "expansions": [
                { "id": 12, "name": "Blood and Wine", "first_release_date": 1_464_566_400_i64, "cover": { "image_id": "baw" }, "slug": "blood-and-wine" }
            ],
            "websites": [
                { "category": 3, "url": "https://store.example" },
                { "category": 1, "url": "https://thewitcher.com" }
            ]
        });
        let game = map_game(&sample, &AgeTables::default());
        assert_eq!(game.id, 1942);        assert_eq!(game.developer, "CD Projekt RED");
        assert_eq!(game.publisher, "CD Projekt");
        assert_eq!(game.release_year, Some(2015));
        assert_eq!(game.release_date, "2015-05-19");
        assert_eq!(game.cover_id, "coa1");
        assert_eq!(game.artworks, vec!["ar1".to_string(), "ar2".to_string()]);
        assert_eq!(game.screenshots.len(), MAX_SCREENSHOTS);
        assert_eq!(game.similar.len(), 1);
        assert_eq!(game.similar[0].name, "Skyrim");
        assert_eq!(game.dlcs.len(), 1);
        assert_eq!(game.dlcs[0].name, "Hearts of Stone");
        assert_eq!(game.dlcs[0].cover_id, "hos");
        assert_eq!(game.expansions.len(), 1);
        assert_eq!(game.expansions[0].slug, "blood-and-wine");
        assert_eq!(game.franchises, vec!["The Witcher".to_string()]);
        assert_eq!(game.collections, vec!["The Witcher".to_string()]);
        assert_eq!(game.website, "https://thewitcher.com");
        assert_eq!(game.genres, vec!["Role-playing (RPG)".to_string()]);
        // Without the reference tables the ratings stay out.
        assert!(game.age_ratings.is_empty());
    }

    #[test]
    fn age_ratings_map_through_the_reference_tables() {
        let mut tables = AgeTables::default();
        tables.organizations.insert(1, "ESRB".to_string());
        tables.organizations.insert(2, "PEGI".to_string());
        tables.categories.insert(11, (1, "M".to_string()));
        tables.categories.insert(5, (2, "18".to_string()));

        let sample = serde_json::json!({
            "id": 1,
            "name": "Game",
            "age_ratings": [
                { "organization": 1, "rating_category": 11 },
                { "organization": 2, "rating_category": 5 },
                { "organization": 3, "rating_category": 99 }
            ]
        });
        let game = map_game(&sample, &tables);
        assert_eq!(game.age_ratings.len(), 2);
        assert_eq!(game.age_ratings[0].organization, "ESRB");
        assert_eq!(game.age_ratings[0].rating, "M");
        assert_eq!(game.age_ratings[1].organization, "PEGI");
        assert_eq!(game.age_ratings[1].rating, "18");
    }

    #[test]
    fn external_and_cover_queries_are_well_formed() {
        // IGDB renamed the source field and keeps store ids on their own
        // endpoint: filtering `games` by `external_games.category` now returns
        // an empty list, which used to fall back to a fuzzy title match.
        let query = external_query(1, "570");
        assert!(query.contains("external_game_source = 1"));
        assert!(query.contains("uid = \"570\""));
        assert!(!query.contains("category"));
        assert!(external_query(5, "1234").contains("limit 1;"));
        let covers = covers_query("Halo", 6);
        assert!(covers.contains("cover.image_id"));
        assert!(covers.contains("artworks.image_id"));
        assert!(covers.contains("limit 6;"));
    }

    #[test]
    fn external_answers_map_store_ids_to_games() {
        let answer = serde_json::json!([
            { "game": 71, "uid": "400" },
            { "game": 0, "uid": "bad" },
            { "uid": "missing-game" },
            { "game": 26401, "uid": "C0GWTPD0S8S1" }
        ]);
        let pairs = external_uid_map(&answer);
        assert_eq!(
            pairs,
            vec![
                ("400".to_string(), 71),
                ("C0GWTPD0S8S1".to_string(), 26401)
            ]
        );

        let batch = external_batch_query(1, &["730".to_string(), "1091500".to_string()]);
        assert!(batch.contains("external_game_source = 1"));
        assert!(batch.contains("uid = (\"730\",\"1091500\")"));
        let games = games_by_ids_query(&[71, 26401]);
        assert!(games.contains("where id = (71,26401);"));
        assert!(games.contains("involved_companies"));
    }

    #[test]
    #[ignore = "talks to the shared IGDB proxy"]
    fn live_portal_lookup_probe() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let fetch = |endpoint: &str, query: String| -> serde_json::Value {
            let mut url = url::Url::parse("https://efxlve.com/api/igdb").expect("proxy url");
            url.query_pairs_mut()
                .append_pair("endpoint", endpoint)
                .append_pair("q", &query);
            runtime.block_on(async {
                let response = reqwest::get(url).await.expect("proxy request");
                assert!(response.status().is_success(), "proxy status");
                response.json().await.expect("proxy json")
            })
        };

        // The store id path: Steam 400 is Valve's Portal (IGDB 71), not 1986.
        let externals = fetch("external_games", external_query(1, "400"));
        let picked = external_uid_map(&externals);
        assert_eq!(picked.first().map(|(_, game)| *game), Some(71));

        // The title path: the wider list must put Valve's game ahead of the
        // 1986 entry that used to sit in the first eight hits.
        let hits = fetch("games", search_query("Portal", 20));
        let hits = hits.as_array().cloned().unwrap_or_default();
        assert_eq!(pick_best_match(&hits, "Portal", Some(2007)), Some(71));
    }

    #[test]
    fn a_cached_match_from_another_year_is_dropped() {
        assert!(lookup_year_fits(Some(2007), Some(2007)));
        // A store date and IGDB's can straddle New Year.
        assert!(lookup_year_fits(Some(2006), Some(2007)));
        // "Portal" 1986 must not answer for the 2007 game.
        assert!(!lookup_year_fits(Some(1986), Some(2007)));
        // With no year to check against, the name match stays usable.
        assert!(lookup_year_fits(None, Some(2007)));
        assert!(lookup_year_fits(Some(1986), None));
    }

    #[test]
    fn normalize_title_keeps_letters_and_digits() {
        assert_eq!(normalize_title("The Witcher 3: Wild Hunt!"), "thewitcher3wildhunt");
    }

    #[test]
    fn search_cache_names_separate_kind_query_and_limit() {
        let base = search_cache_name("search", "Life is Strange", 8);
        assert_eq!(base, search_cache_name("search", "life-is-strange!", 8));
        assert_ne!(base, search_cache_name("search", "Life is Strange", 20));
        assert_ne!(base, search_cache_name("covers", "Life is Strange", 8));
        // `file_key` would fold both of these to underscores.
        assert_ne!(
            search_cache_name("search", "ライフイズストレンジ", 8),
            search_cache_name("search", "ライフソウル", 8)
        );
    }

    #[test]
    fn a_search_hit_carries_the_full_release_date() {
        let hit = map_search_hit(&serde_json::json!({
            "id": 2,
            "name": "Halo 3",
            "first_release_date": 1_193_769_600_i64,
            "rating": 88.0
        }));
        assert!(hit.release_date.starts_with("2007-"));
        assert!(hit.release_timestamp.is_some());
        assert_eq!(hit.year, Some(2007));
    }

    #[test]
    fn release_precision_never_invents_a_day() {
        assert_eq!(
            parse_release_human("Dec 10, 2026"),
            ("day".to_string(), Some(2026), Some(12), Some(10))
        );
        assert_eq!(
            parse_release_human("Dec 31 2026"),
            ("day".to_string(), Some(2026), Some(12), Some(31))
        );
        assert_eq!(
            parse_release_human("Dec 2026"),
            ("month".to_string(), Some(2026), Some(12), None)
        );
        assert_eq!(
            parse_release_human("Q2 2027"),
            ("quarter".to_string(), Some(2027), None, None)
        );
        assert_eq!(
            parse_release_human("2027"),
            ("year".to_string(), Some(2027), None, None)
        );
        assert_eq!(
            parse_release_human("TBA"),
            ("unknown".to_string(), None, None, None)
        );
        assert_eq!(
            parse_release_human("Q9 2027"),
            ("unknown".to_string(), None, None, None)
        );
    }

    #[test]
    fn an_upcoming_release_uses_its_pc_entry_and_keeps_partial_precision() {
        let value = serde_json::json!({
            "id": 19128,
            "name": "Squadron 42",
            "hypes": 61,
            "url": "https://www.igdb.com/games/squadron-42",
            "slug": "squadron-42",
            "cover": { "image_id": "cod3pg" },
            "artworks": [{ "image_id": "art1" }],
            "release_dates": [
                { "platform": 49, "date": 1_800_000_000_i64, "human": "2027" },
                { "platform": 6, "date": 1_814_313_600_i64, "human": "Q2 2027" }
            ],
            "websites": [
                { "url": "https://store.steampowered.com/app/4045720" },
                { "url": "https://www.reddit.com/r/Squadron42" },
                { "url": "https://squadron42.com/" }
            ]
        });
        let release = map_upcoming(&value, 1_793_884_219).expect("upcoming");
        assert_eq!(release.precision, "quarter");
        assert_eq!(release.year, Some(2027));
        assert_eq!(release.date, None);
        assert_eq!(release.timestamp, None);
        assert_eq!(release.cover_id, "cod3pg");
        assert_eq!(release.artwork_id, "art1");
        assert_eq!(release.human, "Q2 2027");
        assert_eq!(
            release
                .stores
                .iter()
                .map(|store| store.id.as_str())
                .collect::<Vec<_>>(),
            ["steam", "official"]
        );
    }

    #[test]
    fn an_exact_day_release_carries_an_iso_date() {
        let value = serde_json::json!({
            "id": 7,
            "name": "Witchbrook",
            "hypes": 74,
            "release_dates": [
                { "platform": 6, "date": 1_801_094_400_i64, "human": "Jan 28, 2027" }
            ]
        });
        let release = map_upcoming(&value, 1_793_884_219).expect("upcoming");
        assert_eq!(release.precision, "day");
        assert_eq!(release.date.as_deref(), Some("2027-01-28"));
        assert_eq!(release.timestamp, Some(1_801_094_400));
    }

    #[test]
    fn a_game_already_out_on_pc_is_not_upcoming() {
        let value = serde_json::json!({
            "id": 9,
            "name": "Old Game",
            "release_dates": [
                { "platform": 6, "date": 1_500_000_000_i64, "human": "Jul 2017" },
                { "platform": 6, "date": 1_800_000_000_i64, "human": "2027" }
            ]
        });
        assert!(map_upcoming(&value, 1_793_884_219).is_none());
    }

    #[test]
    fn the_upcoming_query_asks_for_followed_pc_main_games() {
        let query = upcoming_query(1_793_884_219, 1_840_540_219, 500);
        assert!(query.contains("release_dates.platform = 6"));
        assert!(query.contains("game_type = 0"));
        assert!(query.contains("hypes >= 5"));
        assert!(query.contains("offset 500"));
        assert!(query.contains("release_dates.human"));
        assert!(query.contains("websites.url"));
        assert!(query.contains("artworks.image_id"));
    }

    #[test]
    fn store_links_map_to_pc_storefronts() {
        assert_eq!(
            store_site("https://store.steampowered.com/app/4045720"),
            Some(("steam", "Steam"))
        );
        assert_eq!(
            store_site("https://store.epicgames.com/en-US/p/shadow-of-the-road"),
            Some(("epic", "Epic Games"))
        );
        assert_eq!(
            store_site("https://www.gog.com/en/game/shadow_of_the_road"),
            Some(("gog", "GOG"))
        );
        assert_eq!(
            store_site("https://www.xbox.com/en-us/games/store/fable/9pmn4dgrt1ln"),
            Some(("xbox", "Microsoft Store"))
        );
        assert_eq!(
            store_site("https://tanatb.itch.io/building-relationships"),
            Some(("itch", "itch.io"))
        );
        assert_eq!(
            store_site("https://www.amazon.co.uk/dp/B0EXAMPLE"),
            Some(("amazon", "Amazon"))
        );
        assert_eq!(
            store_site("https://squadron42.com/"),
            Some(("official", "Official site"))
        );
        // Social, wiki and console-only pages cannot sell the PC game.
        assert_eq!(store_site("https://www.reddit.com/r/Squadron42"), None);
        assert_eq!(store_site("https://en.wikipedia.org/wiki/Squadron_42"), None);
        assert_eq!(store_site("https://store.playstation.com/en-us/concept/1"), None);
    }

    #[test]
    fn store_links_are_deduplicated_and_ordered() {
        let value = serde_json::json!({
            "websites": [
                { "url": "https://www.gog.com/game/example" },
                { "url": "https://store.steampowered.com/app/1" },
                { "url": "https://store.steampowered.com/app/1?utm=x" },
                { "url": "https://www.reddit.com/r/example" },
                { "url": "https://x.com/example" }
            ]
        });
        let stores = stores_from_websites(&value);
        assert_eq!(
            stores.iter().map(|store| store.id.as_str()).collect::<Vec<_>>(),
            ["steam", "gog"]
        );
        assert_eq!(stores[0].url, "https://store.steampowered.com/app/1");
    }

    #[test]
    #[ignore = "talks to the shared IGDB proxy"]
    fn live_upcoming_release_query() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let query = upcoming_query(now, now + 400 * 86_400, 0);
        let mut url = url::Url::parse("https://efxlve.com/api/igdb").expect("proxy url");
        url.query_pairs_mut()
            .append_pair("endpoint", "games")
            .append_pair("q", &query);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let value: serde_json::Value = runtime.block_on(async {
            let response = reqwest::get(url).await.expect("proxy request");
            assert!(response.status().is_success(), "proxy status");
            response.json().await.expect("proxy json")
        });
        let items = value.as_array().expect("an array of games");
        assert!(items.len() >= 20, "the live schedule should not be empty");
        let mapped: Vec<IgdbUpcomingRelease> = items
            .iter()
            .filter_map(|item| map_upcoming(item, now))
            .collect();
        assert!(mapped.len() >= 10);
        assert!(mapped.iter().any(|release| release.precision == "day"));
        assert!(mapped
            .iter()
            .any(|release| release.precision == "quarter" || release.precision == "year"));
        assert!(
            mapped.iter().any(|release| !release.stores.is_empty()),
            "IGDB should carry at least one PC store link in this sample"
        );
        println!(
            "live upcoming: {} mapped; first {:?}",
            mapped.len(),
            mapped.first()
        );
    }

    #[test]
    fn a_calendar_match_prefers_the_exact_title_and_year() {
        let hits = vec![
            map_search_hit(&serde_json::json!({
                "id": 1, "name": "Halo 3: ODST", "first_release_date": 1_224_057_600_i64
            })),
            map_search_hit(&serde_json::json!({
                "id": 2, "name": "Halo 3", "first_release_date": 1_193_769_600_i64
            })),
        ];
        let hit = IgdbSearchHit::best_match(&hits, "Halo 3", Some(2007)).expect("match");
        assert_eq!(hit.name, "Halo 3");
        assert_eq!(hit.id, 2);
    }

    #[test]
    fn cached_library_reads_ratings_years_and_franchises_from_disk() {
        let dir = std::env::temp_dir().join(format!("efxlve_igdb_cache_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut lookup = serde_json::Map::new();
        lookup.insert("cyberpunk2077".into(), serde_json::Value::from(1877));
        write_map(Some(dir.join("lookup-v2.json")), &lookup);

        let mut external = serde_json::Map::new();
        external.insert("1:1091500".into(), serde_json::Value::from(1877));
        write_map(Some(dir.join("external.json")), &external);

        let sample = serde_json::json!({
            "id": 1877,
            "name": "Cyberpunk 2077",
            "first_release_date": 1_607_558_400_i64,
            "rating": 86.4,
            "genres": [{ "name": "Role-playing (RPG)" }],
            "themes": [{ "name": "Action" }, { "name": "Science fiction" }],
            "collections": [{ "name": "Cyberpunk" }],
            "franchises": [{ "name": "Cyberpunk" }],
            "involved_companies": [{ "developer": true, "company": { "name": "CD Projekt RED" } }]
        });
        let cached = CachedGame {
            schema: CACHE_SCHEMA,
            game: map_game(&sample, &AgeTables::default()),
        };
        std::fs::write(
            dir.join("game-1877.json"),
            serde_json::to_string(&cached).unwrap(),
        )
        .unwrap();

        let items = read_cached_library_dir(&dir);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].rating, Some(86));
        assert_eq!(items[0].release_year, Some(2020));
        assert_eq!(items[0].external_keys, vec!["1:1091500"]);
        assert_eq!(items[0].lookup_keys, vec!["cyberpunk2077"]);
        assert_eq!(items[0].themes, vec!["Action", "Science fiction"]);
        assert_eq!(items[0].collections, vec!["Cyberpunk"]);
        assert_eq!(items[0].franchises, vec!["Cyberpunk"]);
        assert_eq!(items[0].developer, "CD Projekt RED");
        assert_eq!(items[0].schema, CACHE_SCHEMA);
        let batch_q = external_batch_query(1, &["730".to_string(), "1091500".to_string()]);
        assert!(batch_q.contains("external_game_source = 1"));
        assert!(batch_q.contains("uid = (\"730\",\"1091500\")"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn collections_and_franchises_stay_separate_and_deduplicated() {
        let sample = serde_json::json!({
            "id": 1,
            "name": "Yakuza 0",
            "collections": [{ "name": "Yakuza: Like a Dragon" }],
            "franchise": { "name": "Yakuza: Like a Dragon" },
            "franchises": [
                { "name": "Yakuza: Like a Dragon" },
                { "name": "SEGA" }
            ]
        });
        let game = map_game(&sample, &AgeTables::default());
        assert_eq!(game.collections, vec!["Yakuza: Like a Dragon".to_string()]);
        assert_eq!(
            game.franchises,
            vec!["Yakuza: Like a Dragon".to_string(), "SEGA".to_string()]
        );
    }

    #[test]
    fn legacy_singular_collection_still_maps_to_series() {
        let sample = serde_json::json!({
            "id": 2,
            "name": "Yakuza Kiwami",
            "collection": { "name": "Yakuza: Like a Dragon" }
        });
        let game = map_game(&sample, &AgeTables::default());
        assert_eq!(game.collections, vec!["Yakuza: Like a Dragon".to_string()]);
        assert!(game.franchises.is_empty());
    }

    #[test]
    fn legacy_summary_cache_keeps_scores_while_full_game_cache_refetches() {
        let dir = std::env::temp_dir().join(format!(
            "efxlve_igdb_schema_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let sample = serde_json::json!({
            "id": 5,
            "name": "Old Cache",
            "first_release_date": 1_086_048_000_i64,
            "rating": 81.2,
            "genres": [{ "name": "Action" }],
            "franchises": [{ "name": "Legacy Series" }],
            "involved_companies": [{ "developer": true, "company": { "name": "Old Studio" } }]
        });
        let legacy = CachedGame {
            schema: CACHE_SCHEMA - 1,
            game: map_game(&sample, &AgeTables::default()),
        };
        let legacy_path = dir.join("game-5.json");
        std::fs::write(&legacy_path, serde_json::to_string(&legacy).unwrap()).unwrap();
        let ancient = CachedGame {
            schema: SUMMARY_MIN_SCHEMA - 1,
            game: map_game(&serde_json::json!({ "id": 4, "name": "Too Old" }), &AgeTables::default()),
        };
        std::fs::write(
            dir.join("game-4.json"),
            serde_json::to_string(&ancient).unwrap(),
        )
        .unwrap();

        // Opening the full page must fetch the current shape, while the boot
        // summary still supplies the score, year, genres and developer.
        assert!(read_cached_game_file(&legacy_path).is_none());
        let items = read_cached_library_dir(&dir);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].schema, CACHE_SCHEMA - 1);
        assert_eq!(items[0].rating, Some(81));
        assert_eq!(items[0].release_year, Some(2004));
        assert_eq!(items[0].genres, vec!["Action"]);
        assert_eq!(items[0].developer, "Old Studio");
        assert!(items[0].collections.is_empty());
        assert_eq!(items[0].franchises, vec!["Legacy Series"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
