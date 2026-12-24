//! EA App, Ubisoft Connect, Xbox and Battle.net.
//!
//! The games stay inside those clients, the same way GOG Galaxy's community
//! plugins read a local catalog and hand launch back. Linking an account
//! imports that catalog (installed and, where the client cached it, owned).
//! Passwords and third-party client secrets are not stored here.

mod accounts;
pub(crate) use signin::{accept_library as accept_bnet_library, watch_script as bnet_watch_script};
mod battlenet;
mod battlenet_direct;
mod client_diet;
mod covers;
mod ea;
mod ea_cloud;
mod ea_content;
mod ea_direct;
mod ea_elevated;
mod ea_install;
mod ea_license;
mod ea_login;
mod ea_lsx;
mod ea_machine;
mod ea_vault;
mod launch;
pub(crate) use client_diet::{client_running, note_launch as note_client_launch};
pub(crate) use launch::{client_installed, client_path};
pub(crate) use ubi_direct::save_path_for_product as ubi_save_path_for_product;
mod pcsign;
mod proto;
mod riot;
mod rockstar;
mod rockstar_achievements;
mod rockstar_direct;
mod rockstar_login;
mod rockstar_vault;
mod scan;
mod signin;
mod ubi_achievements;
mod ubi_direct;
mod ubi_installs;
mod ubisoft;
mod ubisoft_login;
mod ubi_vault;
mod xbox_catalog;
mod xbox_deploy;
mod xbox_direct;
mod xbox_entitlements;
mod xbox_installed;
mod xbox_login;
mod xbox_services;
mod xbox_store;
mod xbox_subscription;
mod xbox_vault;
pub(crate) use ubisoft_login::{accept_session as accept_ubi_session, watch_script as ubi_watch_script};
use ubisoft_login::UbiSync;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::legendary::models::{GameAchievementSummary, GameAchievementsResponse};

pub use accounts::{CompanionAccount, CompanionStoreStatus};
pub use covers::{CoverHit, CoverQuery};
use accounts::load_accounts;
use covers::{cached_art, load_cache};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FoundGame {
    pub store: String,
    pub id: String,
    pub name: String,
    pub install_path: String,
    pub installed: bool,
    pub store_id: String,
    pub launch_exe: String,
    pub launch_uri: String,
    /// Client protocol that opens the install prompt (empty when unknown).
    pub install_uri: String,
    /// Client protocol that removes the game (empty when unknown).
    pub uninstall_uri: String,
    /// Box art from the owned catalog (empty when the client art is used).
    pub cover_url: String,
    /// Wide art from the owned catalog (empty when the client art is used).
    pub hero_url: String,
    /// Store description from the owned catalog (empty when the client has none).
    pub description: String,
}

/// The elevated worker's command-line contract, checked before Tauri boots.
pub(crate) fn ea_worker_args(
    args: impl Iterator<Item = String>,
) -> Option<(String, String, String, f64)> {
    ea_elevated::worker_args(args)
}

/// Runs one elevated EA install. This never starts Tauri or the window.
pub(crate) fn ea_worker_run(job_id: &str, game_id: &str, locale: &str) -> i32 {
    ea_elevated::run_worker(job_id, game_id, locale)
}

/// A headless EA LSX capture for support and field tests.
///
/// It starts the listener, launches Mirror's Edge Catalyst through the direct
/// path and keeps the process alive so the game can connect. Run it elevated
/// when the EA background service has to be stopped first.
pub(crate) fn ea_lsx_test() {
    let path = r"C:\Program Files (x86)\Steam\steamapps\common\Mirrors Edge Catalyst";
    let content_id = "1026480";
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("EA LSX test runtime");
    let result = runtime.block_on(ea_direct::launch_path(path, content_id));
    println!("EA LSX launch: {result:?}");
    std::thread::sleep(std::time::Duration::from_secs(60));
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionGame {
    pub store: String,
    pub id: String,
    pub name: String,
    pub install_path: String,
    pub installed: bool,
    pub cover_url: String,
    pub hero_url: String,
    pub store_id: String,
    pub description: String,
    /// Studio resolved from the store page or the client's own catalog.
    pub developer: String,
    /// True while the owning client is downloading this game (Ubisoft writes a
    /// `uplay_download` folder before the files are complete).
    pub downloading: bool,
    /// Bytes already written under that `uplay_download` folder. Zero when the
    /// client has not written any content yet.
    pub download_bytes: u64,
    /// Total transfer size; zero until the client exposes it.
    pub download_total: u64,
    /// Bulk achievement progress from the account's own service (Xbox title
    /// history today). Zero when the store only answers per game.
    pub achievements_unlocked: u32,
    pub achievements_total: u32,
    pub achievements_xp: u32,
    pub achievements_total_xp: u32,
    /// The account's Mythic state from the Xbox title history. The detailed
    /// base/add-on counts come from the achievement feed in the summary pass.
    pub is_mythic: bool,
    /// Store page id of an Xbox title, empty when the store answers none.
    pub product_id: String,
    /// True while the public Game Pass catalog lists this Xbox title.
    pub game_pass: bool,
    /// False when the catalog on disk was missing or stale; the app refreshes
    /// it once in the background and re-reads the library.
    pub game_pass_checked: bool,
    /// What the signed-in Store account can do with this title right now.
    pub access: CompanionAccess,
}

/// Store-side access to one companion title. `unknown` must keep the normal
/// install button: a cache that failed to answer is not proof of no purchase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CompanionAccess {
    /// Purchased, shared, or otherwise licensed in the Store library.
    Owned,
    /// Covered by an active Game Pass subscription.
    GamePass,
    /// No purchase and no active subscription; the card offers buy/subscribe.
    None,
    /// The local Store caches did not answer.
    Unknown,
}

const STORES: &[&str] = &["ea", "ubisoft", "xbox", "battlenet", "riot", "rockstar"];

fn discover(store: &str) -> Vec<FoundGame> {
    let installed = scan::uninstall_games();
    match store {
        "ea" => {
            let mut games = ea::merged_games(&installed);
            ea_login::merge_owned(&mut games);
            games
        }
        "ubisoft" => ubisoft::merged_games(&installed),
        "xbox" => xbox_login::merged_games(&xbox_installed::installed_games()),
        "battlenet" => battlenet::merged_games(&installed),
        "riot" => riot::games(),
        "rockstar" => rockstar::discover(),
        _ => Vec::new(),
    }
}

fn library_games() -> Vec<FoundGame> {
    let linked: HashSet<String> = load_accounts(&accounts::accounts_file()).into_iter().map(|a| a.store).collect();
    let played = load_local_playtimes();
    let mut games = Vec::new();
    let mut seen = HashSet::new();
    for store in STORES {
        let riot = *store == "riot";
        for game in visible_games(store, discover(store), &played) {
            // Riot's free catalog is already down to the installed or played
            // titles; the other stores need a link or an install.
            if !riot && !linked.contains(*store) && !game.installed {
                continue;
            }
            let key = format!("{}::{}", game.store, game.id);
            if !seen.insert(key) {
                continue;
            }
            games.push(game);
        }
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    games
}

/// Games a store should report as present. Riot's catalog is free to play, so
/// `discover` always returns its four titles; only the ones the player
/// installed or has already played count as their games.
fn visible_games(
    store: &str,
    discovered: Vec<FoundGame>,
    played: &std::collections::HashMap<String, u64>,
) -> Vec<FoundGame> {
    if store != "riot" {
        return discovered;
    }
    discovered
        .into_iter()
        .filter(|game| {
            game.installed || played.contains_key(&format!("{}::{}", game.store, game.id))
        })
        .collect()
}

fn to_public(game: &FoundGame, cover: &str, hero: &str, developer: &str) -> CompanionGame {
    CompanionGame {
        store: game.store.clone(),
        id: game.id.clone(),
        name: game.name.clone(),
        install_path: game.install_path.clone(),
        installed: game.installed,
        cover_url: cover.to_string(),
        hero_url: hero.to_string(),
        store_id: game.store_id.clone(),
        description: game.description.clone(),
        developer: developer.to_string(),
        downloading: game.store == "ubisoft" && ubisoft::connect_downloading(&game.name),
        download_bytes: if game.store == "ubisoft" {
            ubisoft::connect_download_state(&game.name).unwrap_or(0)
        } else {
            0
        },
        download_total: 0,
        achievements_unlocked: 0,
        achievements_total: 0,
        achievements_xp: 0,
        achievements_total_xp: 0,
        is_mythic: false,
        product_id: String::new(),
        game_pass: false,
        game_pass_checked: false,
        access: CompanionAccess::Unknown,
    }
}

/// Bulk progress row from the Xbox title history behind one library game.
fn xbox_progress<'a>(game: &FoundGame, owned: &'a [xbox_login::OwnedGame]) -> Option<&'a xbox_login::OwnedGame> {
    if game.store != "xbox" {
        return None;
    }
    if let Some(row) = owned
        .iter()
        .find(|row| !row.pfn.is_empty() && row.pfn.eq_ignore_ascii_case(&game.id))
    {
        return Some(row);
    }
    let wanted = ea::normalize_title(&game.name);
    if wanted.is_empty() {
        return None;
    }
    owned.iter().find(|row| ea::normalize_title(&row.name) == wanted)
}

/// The Game Pass titles known on disk, matched by package family name first and
/// by normalized title when the catalog ships no package (EA Play titles).
#[derive(Default)]
struct GamePassIndex {
    pfns: HashSet<String>,
    titles: HashSet<String>,
    /// True when the on-disk catalog is inside its refresh window.
    fresh: bool,
}

impl GamePassIndex {
    fn load() -> Self {
        let (titles, fresh) = xbox_catalog::cached_titles();
        let mut pfns = HashSet::new();
        let mut names = HashSet::new();
        for title in titles {
            if !title.pfn.is_empty() {
                pfns.insert(title.pfn.to_ascii_lowercase());
            }
            let name = ea::normalize_title(&title.title);
            if !name.is_empty() {
                names.insert(name);
            }
        }
        Self { pfns, titles: names, fresh }
    }

    fn contains(&self, pfn: &str, name: &str) -> bool {
        (!pfn.is_empty() && self.pfns.contains(&pfn.to_ascii_lowercase()))
            || self.titles.contains(&ea::normalize_title(name))
    }
}

/// What the Store account can do with one Xbox title. A title the player once
/// played through Game Pass stays in the history but is absent from the Store
/// library, so it offers a purchase or a new subscription instead of a download.
fn xbox_access(
    row: &xbox_login::OwnedGame,
    entitlements: &xbox_entitlements::Snapshot,
    game_pass: bool,
    subscription: Option<bool>,
) -> CompanionAccess {
    if !entitlements.known {
        return CompanionAccess::Unknown;
    }
    if !row.product_id.is_empty() && entitlements.owned.contains(&row.product_id) {
        return CompanionAccess::Owned;
    }
    if game_pass {
        return match (subscription, row.product_id.is_empty()) {
            (Some(true), _) => CompanionAccess::GamePass,
            // Without a product id there is no Store page to buy from, so the
            // row keeps its install action instead of an unusable Buy button.
            (Some(false), false) => CompanionAccess::None,
            _ => CompanionAccess::Unknown,
        };
    }
    // No product id means no way to compare against the Store library; never
    // claim a purchase is missing.
    if row.product_id.is_empty() {
        return CompanionAccess::Unknown;
    }
    CompanionAccess::None
}

fn with_cached_art(games: &[FoundGame]) -> Vec<CompanionGame> {
    let cache = load_cache();
    // The account's own title history already carries per-game achievement
    // progress and gamerscore; attach it here so the profile needs no network
    // round trip per game.
    let xbox_owned = xbox_login::cached_owned();
    // Only the Xbox rows need the Store and subscription caches; other stores
    // should not pay for a file read they cannot use.
    let has_xbox = games.iter().any(|game| game.store == "xbox");
    let entitlements = if has_xbox {
        xbox_entitlements::snapshot()
    } else {
        xbox_entitlements::Snapshot::default()
    };
    let game_pass = if has_xbox { GamePassIndex::load() } else { GamePassIndex::default() };
    let subscription = if has_xbox { xbox_subscription::active() } else { None };
    games
        .iter()
        .map(|game| {
            // The account catalog art wins over the Steam-search fallback.
            let art = cached_art(&cache, &game.store, &game.id);
            let cover = if game.cover_url.is_empty() { art.cover } else { game.cover_url.clone() };
            let hero = if game.hero_url.is_empty() { art.hero } else { game.hero_url.clone() };
            let mut public = to_public(game, &cover, &hero, &art.developer);
            if let Some(row) = xbox_progress(game, &xbox_owned) {
                public.achievements_unlocked = row.achievement_current;
                public.achievements_total = row.achievement_total;
                public.achievements_xp = row.gamerscore;
                public.achievements_total_xp = row.total_gamerscore;
                public.is_mythic = row.is_mythic;
                public.product_id = row.product_id.clone();
                public.game_pass = game_pass.contains(&row.pfn, &row.name);
                public.game_pass_checked = game_pass.fresh;
                public.access = xbox_access(row, &entitlements, public.game_pass, subscription);
            }
            public
        })
        .collect()
}

/// Games a store should report as present. Riot's catalog is free to play, so
/// `discover` always returns its four titles; they are only the player's games
/// once installed or actually played.
fn status_rows() -> Vec<CompanionStoreStatus> {
    let accounts = load_accounts(&accounts::accounts_file());
    STORES
        .iter()
        .map(|store| {
            let saved = accounts.iter().find(|a| a.store == *store);
            let detected = accounts::detected_name(store);
            let name = saved.map(|a| a.name.clone()).filter(|n| !n.is_empty()).unwrap_or(detected);
            let linked = saved.is_some();
            let client_installed = launch::client_installed(store);
            CompanionStoreStatus {
                store: (*store).to_string(),
                client_installed,
                account_name: name,
                linked,
                needs_login: saved.map(|a| a.needs_login).unwrap_or(false),
                game_count: visible_games(store, discover(store), &load_local_playtimes()).len() as u32,
            }
        })
        .collect()
}

/// Installed games, plus the owned catalog of every linked account.
#[tauri::command]
pub async fn companion_installed_games() -> Vec<CompanionGame> {
    // Walks every store's catalogs and install folders; a sync command would
    // run this on the main thread and freeze the window.
    tokio::task::spawn_blocking(companion_games_sync)
        .await
        .unwrap_or_default()
}

/// Same list as `companion_installed_games`. Kept so the accounts page can ask
/// for the library by the name it uses.
#[tauri::command]
pub async fn companion_library() -> Vec<CompanionGame> {
    let timer = crate::perf::Timer::start("rust:companion_library");
    let games = tokio::task::spawn_blocking(companion_games_sync)
        .await
        .unwrap_or_default();
    timer.done_global();
    games
}

fn companion_games_sync() -> Vec<CompanionGame> {
    let t_library = std::time::Instant::now();
    let games = library_games();
    crate::perf::write_line_global(&format!(
        "{:>6} ms  rust:companion/library_games",
        t_library.elapsed().as_millis()
    ));
    let t_art = std::time::Instant::now();
    let result = with_cached_art(&games);
    crate::perf::write_line_global(&format!(
        "{:>6} ms  rust:companion/art",
        t_art.elapsed().as_millis()
    ));
    result
}

#[tauri::command]
pub async fn companion_store_status() -> Vec<CompanionStoreStatus> {
    tokio::task::spawn_blocking(status_rows)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub fn companion_link(store: String) -> Result<CompanionAccount, String> {
    clear_achievement_cache();
    accounts::link_store(&store)
}

#[tauri::command]
pub fn companion_unlink(store: String) -> Result<(), String> {
    clear_achievement_cache();
    if store == "ubisoft" {
        ubi_vault::clear();
    }
    if store == "ea" {
        ea_vault::clear();
        ea_login::clear_session();
        ea_login::clear_owned();
    }
    if store == "xbox" {
        xbox_vault::clear();
        xbox_login::clear_session();
        xbox_login::clear_owned();
    }
    if store == "rockstar" {
        rockstar_vault::clear();
        rockstar_login::clear_session();
        rockstar::clear_owned();
    }
    accounts::unlink_store(&store)
}

/// One background refresh result for a companion account.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSyncReport {
    pub updated: bool,
    pub count: u32,
    pub needs_login: bool,
}

/// True when the Battle.net owned list needs one account-page visit: the
/// library refresh cannot read it without that page's web session, so the
/// store tab opens it before the shop instead of showing stale games.
#[tauri::command]
pub fn companion_bnet_needs_import() -> bool {
    accounts::is_linked("battlenet")
        && battlenet::needs_import(std::time::Duration::from_secs(7 * 24 * 60 * 60))
}

/// Refreshes a linked account from its own service. Ubisoft and EA keep a
/// refreshable session; the other stores are local-only and report what the
/// disk scan found.
#[tauri::command]
pub async fn companion_sync(
    app: tauri::AppHandle,
    store: String,
) -> Result<CompanionSyncReport, String> {
    if !accounts::is_store(&store) {
        return Err("Unknown store".into());
    }
    if store == "ubisoft" && !ubi_direct_on(&app) {
        // Connect-owned mode (A1): never touch Ubisoft's web/Demux session.
        return Ok(CompanionSyncReport {
            updated: false,
            count: discover("ubisoft").len() as u32,
            needs_login: false,
        });
    }
    if store == "ea" {
        if !accounts::is_linked("ea") {
            return Ok(CompanionSyncReport {
                updated: false,
                count: discover("ea").len() as u32,
                needs_login: false,
            });
        }
        return Ok(match ea_login::sync_owned().await {
            Ok(count) => CompanionSyncReport { updated: true, count: count as u32, needs_login: false },
            Err(message) if message == "@t:accounts.eaSessionExpired" => CompanionSyncReport {
                updated: false,
                count: 0,
                needs_login: true,
            },
            Err(message) => return Err(message),
        });
    }
    if store == "xbox" {
        if !accounts::is_linked("xbox") {
            return Ok(CompanionSyncReport {
                updated: false,
                count: discover("xbox").len() as u32,
                needs_login: false,
            });
        }
        return Ok(match xbox_login::sync_owned().await {
            Ok(count) => CompanionSyncReport { updated: true, count: count as u32, needs_login: false },
            Err(message) if message == "@t:accounts.xboxSessionExpired" => CompanionSyncReport {
                updated: false,
                count: 0,
                needs_login: true,
            },
            Err(message) => return Err(message),
        });
    }
    if store == "rockstar" {
        if !accounts::is_linked("rockstar") {
            return Ok(CompanionSyncReport {
                updated: false,
                count: discover("rockstar").len() as u32,
                needs_login: false,
            });
        }
        return Ok(match rockstar_login::sync_owned().await {
            Ok(count) => CompanionSyncReport { updated: true, count: count as u32, needs_login: false },
            Err(message) if message == "@t:accounts.rockstarSessionExpired" => {
                let _ = accounts::mark_needs_login("rockstar", true);
                CompanionSyncReport {
                    updated: false,
                    count: 0,
                    needs_login: true,
                }
            }
            Err(message) => return Err(message),
        });
    }
    if store != "ubisoft" {
        return Ok(CompanionSyncReport {
            updated: false,
            count: discover(&store).len() as u32,
            needs_login: false,
        });
    }
    Ok(match ubisoft_login::sync_owned().await {
        UbiSync::Updated(count) => {
            let _ = accounts::mark_needs_login("ubisoft", false);
            CompanionSyncReport { updated: true, count: count as u32, needs_login: false }
        }
        UbiSync::Unchanged(count) => {
            let _ = accounts::mark_needs_login("ubisoft", false);
            CompanionSyncReport { updated: false, count: count as u32, needs_login: false }
        }
        UbiSync::NoSession => {
            // A linked account with no sealed session (linked before this
            // existed): ask for one sign-in so auto-sync can take over.
            let linked = accounts::is_linked("ubisoft");
            if linked {
                let _ = accounts::mark_needs_login("ubisoft", true);
            }
            CompanionSyncReport { updated: false, count: 0, needs_login: linked }
        }
        UbiSync::AuthLost | UbiSync::NeedsLogin => {
            // AuthLost dropped the vault; NeedsLogin kept it because Connect is
            // installed and the ticket must not be re-minted behind its back.
            // Both need the Accounts row to offer Sign In again.
            let _ = accounts::mark_needs_login("ubisoft", true);
            CompanionSyncReport { updated: false, count: 0, needs_login: true }
        }
        UbiSync::Failed(err) => return Err(err),
    })
}

/// Refreshes linked companion stores while the launcher runs. A game bought on
/// another machine then shows up without touching the Accounts page.
pub fn start_ubi_sync(app: tauri::AppHandle) {
    use tauri::Emitter;
    tauri::async_runtime::spawn(async move {
        // The frontend syncs once at boot; this timer keeps a long session
        // fresh without jumping the user anywhere.
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15 * 60)).await;
            // Once the row asks for Sign In, polling the dead ticket again
            // only adds failing requests; the store sign-in resets the flag.
            if !ubi_direct_on(&app) || !accounts::is_linked("ubisoft") || accounts::needs_login("ubisoft") {
                continue;
            }
            match ubisoft_login::sync_owned().await {
                UbiSync::Updated(_) => {
                    let _ = app.emit("companion-store-changed", "ubisoft");
                }
                UbiSync::AuthLost => {
                    let _ = accounts::mark_needs_login("ubisoft", true);
                    let _ = app.emit("companion-signin-failed", "@t:accounts.ubiSessionExpired");
                    let _ = app.emit("companion-store-changed", "ubisoft");
                }
                UbiSync::NeedsLogin => {
                    // Connect is installed and the ticket is dead: keep the
                    // cached library and flag the row so Accounts offers Sign In.
                    let _ = accounts::mark_needs_login("ubisoft", true);
                    let _ = app.emit("companion-store-changed", "ubisoft");
                }
                _ => {}
            }
        }
    });
}

#[tauri::command]
pub async fn companion_resolve_covers(queries: Vec<CoverQuery>) -> Vec<CoverHit> {
    covers::resolve_covers(queries).await
}

#[tauri::command]
pub async fn companion_show_login(app: tauri::AppHandle, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    signin::show_login(app, x, y, width, height).await
}

#[tauri::command]
pub fn companion_hide_login(app: tauri::AppHandle) {
    signin::hide_login(&app);
}

/// Opens Ubisoft's own in-page sign-in on the store tab.
#[tauri::command]
pub fn ubi_store_signin(app: tauri::AppHandle) -> Result<(), String> {
    ubisoft_login::open_store_signin(&app)
}

/// Opens the EA sign-in window (PKCE + PC signature) over the main window.
#[tauri::command]
pub async fn ea_login_open(app: tauri::AppHandle) -> Result<(), String> {
    ea_login::open_login(app).await
}

#[tauri::command]
pub fn ea_login_hide(app: tauri::AppHandle) {
    ea_login::hide_login(&app);
}

/// Opens the Microsoft sign-in window for the Xbox account.
#[tauri::command]
pub async fn xbox_login_open(app: tauri::AppHandle) -> Result<(), String> {
    xbox_login::open_login(app).await
}

#[tauri::command]
pub fn xbox_login_hide(app: tauri::AppHandle) {
    xbox_login::hide_login(&app);
}

/// Opens the Rockstar Games sign-in page over the main window.
#[tauri::command]
pub async fn rockstar_login_open(app: tauri::AppHandle) -> Result<(), String> {
    rockstar_login::open_login(app).await
}

#[tauri::command]
pub fn rockstar_login_hide(app: tauri::AppHandle) {
    rockstar_login::hide_login(&app);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RockstarDirectStatus {
    pub enabled: bool,
}

#[tauri::command]
pub fn rockstar_direct_status(app: tauri::AppHandle) -> RockstarDirectStatus {
    RockstarDirectStatus {
        enabled: rockstar_direct::enabled(&app),
    }
}

/// Experimental direct CDN downloads are opt-in and off by default.
#[tauri::command]
pub fn rockstar_direct_set_enabled(app: tauri::AppHandle, enabled: bool) {
    let mut settings = crate::load_settings(&app);
    settings.rockstar_direct_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub fn rockstar_direct_default_install_dir() -> String {
    rockstar_direct::default_install_dir()
}

#[tauri::command]
pub fn rockstar_direct_install_dir(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .rockstar_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

#[tauri::command]
pub fn rockstar_direct_set_install_dir(app: tauri::AppHandle, path: Option<String>) {
    let mut settings = crate::load_settings(&app);
    settings.rockstar_install_dir = path
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub async fn rockstar_direct_plan(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<rockstar_direct::RockstarDirectPlan, String> {
    rockstar_direct::plan(&app, &id, path).await
}

#[tauri::command]
pub fn rockstar_direct_install(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<(), String> {
    rockstar_direct::start_install(app, id, path)
}

#[tauri::command]
pub fn rockstar_direct_cancel(id: String) {
    rockstar_direct::cancel(&id);
}

/// Removes a folder installed by the experimental direct path. The normal
/// Rockstar Games Launcher uninstall stays with the client.
#[tauri::command]
pub fn rockstar_direct_uninstall(id: String) -> Result<(), String> {
    rockstar_direct::uninstall_game(&id)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BnetDirectStatus {
    pub enabled: bool,
}

#[tauri::command]
pub fn battlenet_direct_status(app: tauri::AppHandle) -> BnetDirectStatus {
    BnetDirectStatus {
        enabled: battlenet_direct::enabled(&app),
    }
}

/// Experimental Battle.net CDN downloads are opt-in and off by default.
#[tauri::command]
pub fn battlenet_direct_set_enabled(app: tauri::AppHandle, enabled: bool) {
    let mut settings = crate::load_settings(&app);
    settings.battlenet_direct_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub fn battlenet_direct_default_install_dir() -> String {
    battlenet_direct::default_install_dir()
}

#[tauri::command]
pub fn battlenet_direct_install_dir(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .battlenet_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

#[tauri::command]
pub fn battlenet_direct_set_install_dir(app: tauri::AppHandle, path: Option<String>) {
    let mut settings = crate::load_settings(&app);
    settings.battlenet_install_dir = path
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub async fn battlenet_direct_plan(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<battlenet_direct::BnetDirectPlan, String> {
    battlenet_direct::plan(&app, &id, path).await
}

#[tauri::command]
pub fn battlenet_direct_install(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<(), String> {
    battlenet_direct::start_install(app, id, path)
}

#[tauri::command]
pub fn battlenet_direct_cancel(id: String) {
    battlenet_direct::cancel(&id);
}

#[tauri::command]
pub fn battlenet_direct_uninstall(id: String) -> Result<(), String> {
    battlenet_direct::uninstall_game(&id)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XboxDirectStatus {
    pub enabled: bool,
}

#[tauri::command]
pub fn xbox_direct_status(app: tauri::AppHandle) -> XboxDirectStatus {
    XboxDirectStatus {
        enabled: xbox_direct::enabled(&app),
    }
}

/// Experimental Xbox package downloads are opt-in and off by default.
#[tauri::command]
pub fn xbox_direct_set_enabled(app: tauri::AppHandle, enabled: bool) {
    let mut settings = crate::load_settings(&app);
    settings.xbox_direct_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub fn xbox_direct_default_install_dir() -> String {
    xbox_direct::default_install_dir()
}

#[tauri::command]
pub fn xbox_direct_install_dir(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .xbox_download_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

#[tauri::command]
pub fn xbox_direct_set_install_dir(app: tauri::AppHandle, path: Option<String>) {
    let mut settings = crate::load_settings(&app);
    settings.xbox_download_dir = path
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub async fn xbox_direct_plan(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<xbox_direct::XboxDirectPlan, String> {
    xbox_direct::plan(&app, &id, path).await
}

#[tauri::command]
pub fn xbox_direct_download(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
) -> Result<(), String> {
    xbox_direct::start_download(app, id, path)
}

#[tauri::command]
pub fn xbox_direct_cancel(id: String) {
    xbox_direct::cancel(&id);
}

#[tauri::command]
pub fn xbox_direct_downloaded() -> Vec<xbox_direct::DownloadRecord> {
    xbox_direct::downloaded_records()
}

#[tauri::command]
pub fn companion_open_client(store: String) -> Result<(), String> {
    launch::open_client(&store)
}

/// Close Ubisoft Connect (`upc.exe`) before a launcher CDN download so Demux
/// does not kick a live Connect session out with `MultipleLogin`. Refuses when
/// an installed Ubisoft game is currently running.
#[tauri::command]
pub async fn ubi_close_client() -> Result<(), String> {
    let game_running = tokio::task::spawn_blocking(|| {
        discover("ubisoft").into_iter().any(|game| {
            game.installed
                && !game.install_path.is_empty()
                && crate::legendary::transfers::is_game_process_running(
                    Some(std::path::Path::new(&game.install_path)),
                    &[],
                )
        })
    })
    .await
    .unwrap_or(false);
    if game_running {
        return Err("@t:accounts.ubiGameRunning".to_string());
    }
    if !client_diet::client_running("ubisoft") {
        return Ok(());
    }
    close_client("ubisoft");
    for _ in 0..25 {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        if !client_diet::client_running("ubisoft") {
            return Ok(());
        }
    }
    Err("@t:accounts.ubiClientRunning".to_string())
}

/// Store clients running right now (used to guard Ubisoft Demux installs while
/// Connect is open).
#[tauri::command]
pub async fn companion_running_clients() -> Vec<String> {
    tokio::task::spawn_blocking(|| {
        client_diet::running_clients(&[
            "ubisoft",
            "ea",
            "battlenet",
            "epic",
            "gog",
            "riot",
            "amazon",
            "rockstar",
        ])
    })
    .await
    .unwrap_or_default()
}

/// Direct EA installs, updates and launches are on by default, like Ubisoft's
/// CDN path: the launcher owns the download and answers the game itself, and
/// the EA App is the fallback for the titles that still need it. `None` is an
/// untouched setting from an older profile, which used to be opt-in.
fn ea_direct_enabled(value: Option<bool>) -> bool {
    value.unwrap_or(true)
}

fn track_companion_session(
    app: &tauri::AppHandle,
    game: &FoundGame,
    install_path: Option<std::path::PathBuf>,
    minimize_client: bool,
    close_client: bool,
) {
    if game.store == "ubisoft" {
        return;
    }
    let app_name = format!("{}::{}", game.store, game.id);
    crate::legendary::screenshots::set_active_running_game(
        &app_name,
        &game.name,
        install_path.clone(),
        Vec::new(),
    );
    watch_companion_exit(
        app.clone(),
        Some(app_name),
        game.store.clone(),
        install_path,
        minimize_client,
        close_client,
    );
}

#[tauri::command]
pub async fn companion_launch(app: tauri::AppHandle, store: String, id: String) -> Result<(), String> {
    if !accounts::is_store(&store) || id.is_empty() {
        return Err("Unknown game".into());
    }
    let games = discover(&store);
    let Some(found) = games.iter().find(|g| g.id == id).cloned() else {
        client_diet::note_launch(&store);
        return launch::open_client(&store);
    };
    // The Store "Minecraft: Java Edition" package is only an activation splash
    // that tells the player to use the Minecraft Launcher. Open the installed
    // launcher directly instead of the splash (and its Store redirect).
    let game = if store == "xbox" && xbox_installed::is_minecraft_java_stub(&found) {
        if let Some(launcher) = xbox_installed::installed_minecraft_launcher(&games) {
            launcher
        } else {
            let uri = match xbox_installed::minecraft_launcher_aumid() {
                Some(aumid) => format!("aumid:{aumid}"),
                None => "ms-windows-store://pdp/?ProductId=9PGW18NPBZV5".to_string(),
            };
            return launch::open_game(&uri, "");
        }
    } else {
        found
    };
    let settings = crate::load_settings(&app);
    let direct = game.store == "ea" && ea_direct_enabled(settings.ea_direct_launch);
    // The screenshot hotkey needs to know which game is on screen. The install
    // folder is enough to match the process; client protocols do not expose the
    // executable name. Ubisoft Connect has its own F12 screenshot tool, so only
    // its close-after-play watcher is worth spawning. An EA title that still
    // has to hand off to the EA App (anti-cheat, legacy) drops that window to
    // the tray once the game itself is running.
    let install_path = std::path::Path::new(&game.install_path)
        .is_dir()
        .then(|| std::path::PathBuf::from(&game.install_path));
    // The opt-in EA path reads the game's own installer manifest and starts it
    // with the account token, without touching the EA App. Only a fallback to
    // the EA App below notes the client state or minimizes/closes it.
    if direct {
        // A running EA App already owns the client connection; a direct launch
        // would only fight it for port 3216 and leave the game on a black
        // screen. The game goes to the App instead, except for a launcher-owned
        // copy the App may not know about.
        let managed = ea_install::managed_root(std::path::Path::new(&game.install_path));
        if !ea_direct::ea_app_open() || managed {
            match ea_direct::launch(&game).await {
                Ok(_) => {
                    track_companion_session(&app, &game, install_path, false, false);
                    return Ok(());
                }
                Err(err) => {
                    ea_direct::remember_error(&err);
                    // A launcher-owned install is not registered with the EA App.
                    // Silently handing it to origin2:// would make the EA App
                    // download a second copy; show the direct failure instead.
                    let eaac = err.to_lowercase().contains("anti-cheat");
                    if !eaac && managed {
                        return Err(err);
                    }
                }
            }
        }
    }
    // A game the launcher installed from Ubisoft's CDN has its own install
    // record. Launch through it: a title without a Uplay loader starts on its
    // own, and one that imports a loader is handed to the client.
    if store == "ubisoft" && !game.install_path.is_empty() {
        if let Some(installed) = ubi_installs::load()
            .into_iter()
            .find(|row| row.install_dir.eq_ignore_ascii_case(&game.install_path))
        {
            let launched = ubi_direct::launch_game(installed.product_id).await;
            if let Ok(target) = launched {
                track_direct_ubi_session(&app, &installed, Some(&game.id), target);
                if target == ubi_direct::LaunchTarget::Direct {
                    schedule_update_check(&app, installed.product_id);
                }
            }
            return launched.map(|_| ());
        }
    }
    // Note the client's state right before a client-mediated hand-off, so the
    // exit watcher never quits or minimizes a client the player already had open.
    client_diet::note_launch(&store);
    if store == "rockstar" {
        let res = rockstar::launch_game(&game);
        if res.is_ok() {
            track_companion_session(&app, &game, install_path, false, true);
        }
        return res;
    }
    // Riot hands every action to RiotClientServices.exe with a product flag.
    if store == "riot" {
        let res = match riot::action_command(&id, "launch") {
            Some((exe, args)) => launch::run_command(&exe, &args),
            None => launch::open_client(&store),
        };
        if res.is_ok() {
            track_companion_session(&app, &game, install_path, false, true);
        }
        return res;
    }
    if store == "ubisoft" && game.launch_uri.is_empty() && game.launch_exe.is_empty() {
        // A client-installed row carries the product id but no launch protocol.
        // Use it first; the Demux lookup below is only for rows without one.
        if let Ok(id) = game.store_id.parse::<u32>() {
            if id > 0 {
                let res = launch::open_game(&format!("uplay://launch/{id}/0"), "");
                if res.is_ok() {
                    watch_ubisoft_client_launch(&app, install_path);
                }
                return res;
            }
        }
        if ubi_direct_on(&app) {
            if let Some(uri) = ubisoft_uri_for("launch", &game.name).await {
                let res = launch::open_game(&uri, "");
                if res.is_ok() {
                    watch_ubisoft_client_launch(&app, install_path);
                }
                return res;
            }
        }
    }
    if !game.launch_uri.is_empty() || !game.launch_exe.is_empty() {
        let res = launch::open_game(&game.launch_uri, &game.launch_exe);
        if res.is_ok() {
            if store == "ubisoft" && game.launch_uri.starts_with("uplay://launch/") {
                watch_ubisoft_client_launch(&app, install_path);
            } else {
                track_companion_session(&app, &game, install_path, game.store == "ea", true);
            }
        }
        return res;
    }
    let res = launch::open_client(&store);
    if res.is_ok() {
        track_companion_session(&app, &game, install_path, game.store == "ea", true);
    }
    res
}

/// Direct Ubisoft CDN installs are on by default (A2): the launcher
/// downloads and verifies from Ubisoft's CDN and hands launch to Ubisoft
/// Connect. Turning this off switches to Connect-owned mode (A1): installs go
/// to Ubisoft Connect and Demux/session calls stay off. `None` is an untouched
/// setting from an older profile.
fn ubi_direct_enabled(value: Option<bool>) -> bool {
    value.unwrap_or(true)
}

fn ubi_direct_on(app: &tauri::AppHandle) -> bool {
    ubi_direct_enabled(crate::load_settings(app).ubi_direct_enabled)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UbiDirectStatus {
    pub enabled: bool,
}

#[tauri::command]
pub fn ubi_direct_status(app: tauri::AppHandle) -> UbiDirectStatus {
    UbiDirectStatus {
        enabled: ubi_direct_on(&app),
    }
}

#[tauri::command]
pub fn ubi_direct_set_enabled(app: tauri::AppHandle, enabled: bool) {
    let mut settings = crate::load_settings(&app);
    settings.ubi_direct_enabled = Some(enabled);
    crate::save_settings(&app, &settings);
    if !enabled {
        // Switching to Connect-owned mode drops any stale session-expired prompt.
        let _ = accounts::mark_needs_login("ubisoft", false);
    }
}

/// `<home>/Games/Ubisoft`, the default base folder shown in Settings.
#[tauri::command]
pub fn ubi_default_install_dir() -> String {
    ubi_direct::install::default_base()
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
pub fn ubi_install_dir(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .ubi_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

#[tauri::command]
pub fn ubi_set_install_dir(app: tauri::AppHandle, path: String) {
    let mut settings = crate::load_settings(&app);
    let trimmed = path.trim().to_string();
    settings.ubi_install_dir = (!trimmed.is_empty()).then_some(trimmed);
    crate::save_settings(&app, &settings);
}

#[tauri::command]
pub async fn ubi_direct_probe(app: tauri::AppHandle) -> Result<ubi_direct::UbiDirectProbe, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    ubi_direct::probe().await
}

/// Read an owned product's manifest and return the install size and slice
/// layout. This is the confirmation step before a direct install.
#[tauri::command]
pub async fn ubi_direct_plan(
    app: tauri::AppHandle,
    product_id: u32,
    path: Option<String>,
) -> Result<ubi_direct::install::InstallPlan, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    let dir = path
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| ubi_direct::install::default_install_dir(product_id));
    ubi_direct::plan_game(product_id, dir).await
}

/// A direct install has no client auto-updater: check after the game is already
/// starting, so a slow CDN response never delays the launch.
pub(crate) fn schedule_update_check(app: &tauri::AppHandle, product_id: u32) {
    if !ubi_direct_on(app) || ubi_direct::is_downloading() {
        return;
    }
    // Launches can repeat quickly while a user tests a title; a half-hour
    // throttle keeps the ownership service out of the startup path.
    static LAST_CHECK: std::sync::Mutex<Option<std::collections::HashMap<u32, std::time::Instant>>> =
        std::sync::Mutex::new(None);
    if let Ok(mut lock) = LAST_CHECK.lock() {
        let checks = lock.get_or_insert_with(std::collections::HashMap::new);
        if checks
            .get(&product_id)
            .map(|last| last.elapsed() < std::time::Duration::from_secs(30 * 60))
            .unwrap_or(false)
        {
            return;
        }
        checks.insert(product_id, std::time::Instant::now());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        if let Ok(check) = ubi_direct::check_update(product_id).await {
            if check.update {
                let name = ubi_installs::find(product_id)
                    .map(|game| game.name)
                    .unwrap_or_default();
                let _ = handle.emit(
                    "ubi-direct-update",
                    serde_json::json!({ "productId": product_id, "name": name }),
                );
            }
        }
    });
}

/// Watch a Ubisoft Connect launch so Connect's window is minimized once the
/// game process appears (never during sign-in or updates), and close Connect on
/// exit if the user enabled close-after-play.
fn watch_ubisoft_client_launch(
    app: &tauri::AppHandle,
    install_path: Option<std::path::PathBuf>,
) {
    if install_path.is_none() {
        return;
    }
    watch_companion_exit(
        app.clone(),
        None,
        "ubisoft".to_string(),
        install_path,
        true,
        true,
    );
}

/// Direct Ubisoft launches bypass Ubisoft Connect, so the launcher owns the
/// active-game screenshot hotkey and local session playtime watcher. Launches
/// handed to Connect minimize Connect once the game appears and keep Connect's
/// own screenshot tool and playtime tracking.
fn track_direct_ubi_session(
    app: &tauri::AppHandle,
    installed: &ubi_installs::InstalledGame,
    card_id: Option<&str>,
    target: ubi_direct::LaunchTarget,
) {
    let install_dir = std::path::PathBuf::from(&installed.install_dir);
    if target == ubi_direct::LaunchTarget::Client {
        watch_ubisoft_client_launch(app, Some(install_dir));
        return;
    }
    let id = card_id
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .or_else(|| {
            discover("ubisoft")
                .into_iter()
                .find(|g| g.install_path.eq_ignore_ascii_case(&installed.install_dir))
                .map(|g| g.id)
        })
        .unwrap_or_else(|| installed.product_id.to_string());
    let app_name = format!("ubisoft::{id}");
    crate::legendary::screenshots::set_active_running_game(
        &app_name,
        &installed.name,
        Some(install_dir.clone()),
        Vec::new(),
    );
    watch_companion_exit(
        app.clone(),
        Some(app_name),
        "ubisoft".to_string(),
        Some(install_dir),
        false,
        false,
    );
}

/// Start a game the launcher installed. A loader title goes to Ubisoft Connect.
#[tauri::command]
pub async fn ubi_direct_launch(app: tauri::AppHandle, product_id: u32) -> Result<(), String> {
    let launched = ubi_direct::launch_game(product_id).await;
    if let Ok(target) = launched {
        if let Some(installed) = ubi_installs::find(product_id) {
            track_direct_ubi_session(&app, &installed, None, target);
        }
        if target == ubi_direct::LaunchTarget::Direct {
            schedule_update_check(&app, product_id);
        }
    }
    launched.map(|_| ())
}

/// Forget a direct-install record without touching the game files.
#[tauri::command]
pub fn ubi_direct_forget(product_id: u32) {
    ubi_installs::remove(product_id);
}

/// Remove a direct install and optionally its folder.
#[tauri::command]
pub async fn ubi_direct_uninstall(product_id: u32, delete_files: bool) -> Result<(), String> {
    ubi_direct::uninstall_game(product_id, delete_files).await
}

/// Ask a running direct install to stop; the partial file is kept for resume.
#[tauri::command]
pub fn ubi_direct_cancel(product_id: u32) {
    ubi_direct::cancel_game(product_id);
}

/// Check a direct install against its manifest; with `repair`, re-download the
/// files that fail the slice hashes.
#[tauri::command]
pub async fn ubi_direct_verify(
    app: tauri::AppHandle,
    install_path: String,
    repair: bool,
) -> Result<ubi_direct::verify::VerifyReport, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    let record = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .ok_or_else(|| "this folder is not a direct install".to_string())?;
    ubi_direct::verify_game(app, record.product_id, repair).await
}

/// Whether this direct install hands its launch to Ubisoft Connect; `None`
/// when the folder is managed by the client instead of a direct install.
#[tauri::command]
pub fn ubi_direct_launch_mode(install_path: String) -> Option<bool> {
    ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .map(|record| record.client_launch)
}

/// Where this Ubisoft title keeps its saves, or `None` when no shim, client or
/// documents folder exists yet.
#[tauri::command]
pub fn ubi_save_path(
    product_id: u32,
    install_path: Option<String>,
    title: Option<String>,
) -> Option<String> {
    let install = install_path.map(std::path::PathBuf::from);
    ubi_direct::save_path(product_id, install.as_deref(), title.as_deref())
        .map(|path| path.to_string_lossy().to_string())
}

/// Opens the resolved save folder in the system file manager.
#[tauri::command]
pub fn ubi_open_saves(
    product_id: u32,
    install_path: Option<String>,
    title: Option<String>,
) -> Result<(), String> {
    let install = install_path.map(std::path::PathBuf::from);
    let path = ubi_direct::save_path(product_id, install.as_deref(), title.as_deref())
        .ok_or_else(|| "@t:manage.ubiNoSaveFolder".to_string())?;
    crate::open_in_file_manager(&path)
}

/// Compare the installed build with the current Ubisoft CDN manifest.
#[tauri::command]
pub async fn ubi_direct_update_check(
    app: tauri::AppHandle,
    install_path: String,
) -> Result<ubi_direct::UpdateCheck, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    let record = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .ok_or_else(|| "this folder is not a direct install".to_string())?;
    ubi_direct::check_update(record.product_id).await
}

/// Check every launcher-managed Ubisoft install against the live CDN manifest.
/// Skipped (`None`) when CDN downloads are off, a CDN transfer is active or
/// Ubisoft Connect is running so Demux never logs the client out.
#[tauri::command]
pub async fn ubi_direct_check_updates(
    app: tauri::AppHandle,
) -> Result<Option<Vec<ubi_direct::UbiUpdateEntry>>, String> {
    if !ubi_direct_on(&app)
        || ubi_direct::ubisoft_client_running()
        || ubi_direct::is_downloading()
    {
        return Ok(None);
    }
    ubi_direct::check_all_updates().await.map(Some)
}

/// Adopt an install Ubisoft Connect created, without re-downloading it.
#[tauri::command]
pub async fn ubi_direct_adopt(
    app: tauri::AppHandle,
    product_id: u32,
    install_path: String,
    title: Option<String>,
) -> Result<ubi_direct::AdoptedInstall, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    ubi_direct::adopt_game(
        product_id,
        std::path::Path::new(&install_path),
        title.as_deref(),
    )
    .await
}

/// Hand an adopted install back to Ubisoft Connect and restore its loaders.
#[tauri::command]
pub fn ubi_direct_release(product_id: u32) -> Result<usize, String> {
    ubi_direct::release_game(product_id)
}

/// Copy the classic Connect save slots into a direct install on demand, for a
/// user who wants the progress before the first launch.
#[tauri::command]
pub fn ubi_direct_import_saves(install_path: String) -> Result<usize, String> {
    let record = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .ok_or_else(|| "this folder is not a launcher-managed Ubisoft install".to_string())?;
    let install = std::path::PathBuf::from(&record.install_dir);
    let exe_dir = if record.exe.trim().is_empty() {
        None
    } else {
        let exe = install.join(record.exe.replace('\\', std::path::MAIN_SEPARATOR_STR));
        exe.parent().map(std::path::Path::to_path_buf)
    };
    ubi_direct::import_connect_saves(
        record.product_id,
        record.uplay_id,
        &install,
        exe_dir.as_deref(),
    )
}

/// Download the slots Ubisoft keeps in its own cloud into the game's save
/// folder. Read-only: the cloud copy is never replaced and a local slot wins.
#[tauri::command]
pub async fn ubi_direct_cloud_saves(
    app: tauri::AppHandle,
    install_path: String,
) -> Result<usize, String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    cloud_saves_for_path(install_path).await
}

async fn cloud_saves_for_path(install_path: String) -> Result<usize, String> {
    let install = std::path::PathBuf::from(&install_path);
    let direct = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path));
    let (product_id, uplay_id, title, exe_dir) = match direct.as_ref() {
        Some(record) => {
            let exe_dir = if record.exe.trim().is_empty() {
                None
            } else {
                let exe = install.join(record.exe.replace('\\', std::path::MAIN_SEPARATOR_STR));
                exe.parent().map(std::path::Path::to_path_buf)
            };
            (
                record.product_id,
                record.uplay_id,
                record.name.clone(),
                exe_dir,
            )
        }
        None => {
            // A client-managed copy has no direct-install record. Its library
            // row still carries the numeric product id and the Uplay launch id.
            let game = discover("ubisoft")
                .into_iter()
                .find(|game| game.install_path.eq_ignore_ascii_case(&install_path))
                .ok_or_else(|| "Unknown Ubisoft install".to_string())?;
            let product_id = game.store_id.parse::<u32>().unwrap_or(0);
            let uplay_id = game
                .id
                .parse::<u32>()
                .ok()
                .filter(|id| *id > 0)
                .unwrap_or(product_id);
            (product_id, uplay_id, game.name, None)
        }
    };
    let destination = ubi_direct::cloud_destination(
        product_id,
        uplay_id,
        &install,
        exe_dir.as_deref(),
        Some(&title),
    );
    let count = match ubi_direct::download_cloud_saves(product_id, uplay_id, &destination).await {
        Err(error) if ubi_direct::is_transient_service_close(&error) => {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            ubi_direct::download_cloud_saves(product_id, uplay_id, &destination).await?
        }
        other => other?,
    };
    // A direct install reads the shim layout. Newer 36-byte cloud slots stay in
    // the Connect folder; classic slots are copied beside the shim now.
    if direct.is_some() {
        let _ = ubi_direct::import_connect_saves(product_id, uplay_id, &install, exe_dir.as_deref());
    }
    Ok(count)
}

/// Move a direct install into another folder and update its record/registry.
#[tauri::command]
pub fn ubi_direct_move(
    install_path: String,
    destination: String,
) -> Result<ubi_direct::MovedInstall, String> {
    let record = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .ok_or_else(|| "this folder is not a direct install".to_string())?;
    ubi_direct::move_game(record.product_id, std::path::Path::new(&destination))
}

/// Every Ubisoft client download currently writing files, with its byte count.
#[tauri::command]
pub fn ubi_client_downloads() -> Vec<ubisoft::ClientDownload> {
    ubisoft::active_client_downloads()
}

/// Switch one launcher-managed Ubisoft install between direct launch (when
/// loaderless) and always handing launch to Ubisoft Connect.
#[tauri::command]
pub fn ubi_direct_set_client_launch(install_path: String, enabled: bool) -> Result<(), String> {
    let record = ubi_installs::load()
        .into_iter()
        .find(|record| record.install_dir.eq_ignore_ascii_case(&install_path))
        .ok_or_else(|| "this folder is not a direct install".to_string())?;
    if ubi_installs::set_client_launch(record.product_id, enabled) {
        Ok(())
    } else {
        Err("the direct-install record could not be updated".to_string())
    }
}

pub(crate) fn ubi_direct_downloading() -> bool {
    ubi_direct::is_downloading()
}

/// Start a direct install in the background. Progress arrives on
/// `ubi-direct-progress`, completion on `ubi-direct-done`, and a failure on
/// `ubi-direct-failed`.
#[tauri::command]
pub async fn ubi_direct_install(
    app: tauri::AppHandle,
    product_id: u32,
    path: Option<String>,
) -> Result<(), String> {
    if !ubi_direct_on(&app) {
        return Err("Ubisoft direct installs are turned off".to_string());
    }
    let dir = path
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| ubi_direct::install::default_install_dir(product_id));
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        match ubi_direct::install_game(app.clone(), product_id, dir).await {
            Ok(summary) => {
                let _ = app.emit("ubi-direct-done", summary);
            }
            Err(error) => {
                let _ = app.emit(
                    "ubi-direct-failed",
                    serde_json::json!({ "productId": product_id, "error": error }),
                );
            }
        }
    });
    Ok(())
}

/// The diagnostics behind the opt-in direct EA path.
#[tauri::command]
pub fn ea_direct_probe(store: String, id: String) -> Result<ea_direct::EaDirectProbe, String> {
    if store != "ea" || id.is_empty() {
        return Err("Unknown game".into());
    }
    let Some(game) = discover("ea").into_iter().find(|g| g.id == id) else {
        return Err("Unknown game".into());
    };
    Ok(ea_direct::probe(&game))
}

/// Whether the opt-in direct EA path is on, plus the last failure.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EaDirectStatus {
    pub enabled: bool,
    pub last_error: String,
}

#[tauri::command]
pub fn ea_direct_status(app: tauri::AppHandle) -> EaDirectStatus {
    EaDirectStatus {
        enabled: ea_direct_enabled(crate::load_settings(&app).ea_direct_launch),
        last_error: ea_direct::last_error().unwrap_or_default(),
    }
}

#[tauri::command]
pub fn ea_direct_set_enabled(app: tauri::AppHandle, enabled: bool) {
    let mut settings = crate::load_settings(&app);
    settings.ea_direct_launch = Some(enabled);
    crate::save_settings(&app, &settings);
}

/// `<home>/Games/EA`, the default base folder shown in Settings.
#[tauri::command]
pub fn ea_default_install_dir() -> String {
    ea_install::default_base().to_string_lossy().to_string()
}

/// The saved EA base folder, or `None` when the default is used.
#[tauri::command]
pub fn ea_install_dir(app: tauri::AppHandle) -> Option<String> {
    crate::load_settings(&app)
        .ea_install_dir
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty())
}

#[tauri::command]
pub fn ea_set_install_dir(app: tauri::AppHandle, path: Option<String>) -> Result<(), String> {
    let mut settings = crate::load_settings(&app);
    settings.ea_install_dir = path
        .map(|path| path.trim().to_string())
        .filter(|path| !path.is_empty());
    ea_install::remember_base(settings.ea_install_dir.as_deref());
    crate::save_settings(&app, &settings);
    Ok(())
}

/* ---------- EA content service: install, update, repair ---------- */

/// The live package for one owned EA game, plus what the local folder says.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EaContentPlan {
    /// Library key, the value the UI already has.
    pub id: String,
    /// Origin offer id, the content service's identity.
    pub offer_id: String,
    pub name: String,
    /// Live build id (the package's own identity on the content service).
    pub build_id: String,
    pub version: String,
    pub installed_version: String,
    pub installed: bool,
    pub update_available: bool,
    /// EA anti-cheat titles stay on the EA App for install, update and repair.
    pub eaac: bool,
    /// The package ships the OOA activation runtime. Files can be installed
    /// here, but the game itself hands its launch to the EA App.
    pub ooa: bool,
    /// This plan installs an add-on into the folder of its base game.
    pub dlc: bool,
    /// A pre-DiP/disc package; its installer must run through the EA App.
    pub legacy: bool,
    /// The pre-DiP package has the `<executable>` installer block, so the
    /// launcher can install it without the EA App.
    pub legacy_installable: bool,
    pub root: String,
    /// Compressed package bytes to fetch on a fresh install.
    pub download_bytes: u64,
    /// Uncompressed bytes on disk.
    pub install_bytes: u64,
    pub files: usize,
}

/// One launcher-managed EA install with a newer live build.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EaContentUpdate {
    /// Library id, the value the UI already has.
    pub id: String,
    pub name: String,
    /// Live build version, empty when the package carries none.
    pub version: String,
    pub installed_version: String,
    /// Compressed package bytes this update has to fetch at most.
    pub download_bytes: u64,
    pub install_bytes: u64,
}

/// One progress tick for `ea-content-progress`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EaContentProgress {
    id: String,
    offer_id: String,
    name: String,
    phase: String,
    files: usize,
    bytes: u64,
    skipped: usize,
    skipped_bytes: u64,
    done_bytes: u64,
    total_files: usize,
    total_bytes: u64,
}

/// The owned catalog row behind an installed or catalog EA game.
fn ea_owned_row(game: &FoundGame) -> Option<ea_login::OwnedGame> {
    // An add-on is not a game's account row: it carries no launch entry and its
    // title and slug belong to the add-on, so it never backs a library row.
    let owned: Vec<_> = ea_login::cached_owned()
        .into_iter()
        .filter(|row| !row.dlc)
        .collect();
    if let Some(row) = owned.iter().find(|row| row.id == game.id) {
        return Some(row.clone());
    }
    if let Some(row) = owned.iter().find(|row| {
        !row.content_id.is_empty()
            && game
                .store_id
                .split(',')
                .any(|id| id.trim() == row.content_id)
    }) {
        return Some(row.clone());
    }
    let wanted = ea::normalize_title(&game.name);
    if let Some(row) = owned
        .iter()
        .find(|row| ea::normalize_title(&row.name) == wanted)
    {
        return Some(row.clone());
    }
    let slug = scan::slug(&game.name);
    owned.iter().find(|row| row.slug == slug).cloned()
}

/// The recorded build only describes this folder, not another copy.
fn same_install_root(recorded: &str, root: &std::path::Path) -> bool {
    if recorded.trim().is_empty() {
        return false;
    }
    let left = recorded.trim_end_matches(['\\', '/']);
    let right = root.to_string_lossy();
    let right = right.trim_end_matches(['\\', '/']);
    if cfg!(windows) {
        left.eq_ignore_ascii_case(right)
    } else {
        left == right
    }
}

/// Resolves the library row and its folder. An explicit path wins over the
/// discovered install path, then the default EA library folder.
/// The library row an owned entry resolves to, by offer id, content id or title.
fn library_row_for(games: &[FoundGame], owned: &ea_login::OwnedGame) -> Option<FoundGame> {
    let title = ea::normalize_title(&owned.name);
    games
        .iter()
        .find(|game| {
            game.id == owned.id
                || (!owned.content_id.is_empty()
                    && game.store_id.split(',').any(|part| part.trim() == owned.content_id))
                || (!title.is_empty() && ea::normalize_title(&game.name) == title)
        })
        .cloned()
}

fn ea_content_target(    id: &str,
    path: Option<String>,
) -> Result<(FoundGame, ea_login::OwnedGame, std::path::PathBuf), String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let games = discover("ea");
    // An add-on is not a library row. It ships into the game it belongs to, so
    // the base supplies the folder and the add-on supplies the package; the
    // base has to be installed already or there is nothing to add to.
    if let Some((dlc, base)) = ea_login::dlc_target(id) {
        let game =
            library_row_for(&games, &base).ok_or_else(|| "@t:ea.dlcNeedsBase".to_string())?;
        let root = path
            .filter(|path| !path.trim().is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| {
                (!game.install_path.is_empty())
                    .then(|| std::path::PathBuf::from(&game.install_path))
            })
            .ok_or_else(|| "@t:ea.dlcNeedsBase".to_string())?;
        return Ok((game, dlc, root));
    }
    let game = games
        .into_iter()
        .find(|game| game.id == id)
        .ok_or_else(|| "Unknown game".to_string())?;
    let owned = ea_owned_row(&game)
        .ok_or_else(|| "This EA game is not in the linked account".to_string())?;
    let root = path
        .filter(|path| !path.trim().is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            (!game.install_path.is_empty()).then(|| std::path::PathBuf::from(&game.install_path))
        })
        .unwrap_or_else(|| ea_install::preferred_root(&game.name));
    Ok((game, owned, root))
}

/// Reads the live build and the local folder for one EA game. No download.
#[tauri::command]
pub async fn ea_content_plan(
    id: String,
    path: Option<String>,
) -> Result<EaContentPlan, String> {
    let (game, owned, root) = ea_content_target(&id, path)?;
    let access = ea_login::ensure_access().await?;
    let plan = ea_content::plan_install(&access, &owned.id, &root).await?;
    // An add-on lands in a folder that already holds its base game, so the
    // base's version says nothing about whether the add-on is installed.
    let dlc = owned.dlc;
    let installed_version = if dlc {
        String::new()
    } else {
        ea_install::installed_version(&root).unwrap_or_default()
    };
    let installed = !dlc && ea_install::has_install(&root);
    let local_build = ea_content::recorded_install(&owned.id)
        .filter(|record| same_install_root(&record.root, &root))
        .map(|record| record.build_id)
        .unwrap_or_default();
    let changed = if !installed_version.is_empty() && !plan.version.is_empty() {
        installed_version != plan.version
    } else if !local_build.is_empty() {
        local_build != plan.build_id
    } else {
        false
    };
    Ok(EaContentPlan {
        id: game.id,
        offer_id: owned.id,
        name: if dlc { owned.name } else { game.name },
        dlc,
        build_id: plan.build_id.clone(),
        version: plan.version.clone(),
        update_available: installed && changed,
        installed_version,
        installed,
        eaac: plan.eaac,
        ooa: plan.ooa,
        legacy: plan.legacy,
        legacy_installable: plan.legacy_installable,
        root: root.to_string_lossy().to_string(),
        download_bytes: plan.total_compressed(),
        install_bytes: plan.total_uncompressed(),
        files: plan.manifest.entries.len(),
    })
}

/// One live plan reduced to the fact the library needs: is a newer build
/// waiting, and may this launcher install it?
fn ea_update_from_plan(plan: EaContentPlan) -> Option<EaContentUpdate> {
    // EA anti-cheat updates stay on the EA App; the launcher refuses them.
    if plan.eaac || !plan.update_available {
        return None;
    }
    Some(EaContentUpdate {
        id: plan.id,
        name: plan.name,
        version: plan.version,
        installed_version: plan.installed_version,
        download_bytes: plan.download_bytes,
        install_bytes: plan.install_bytes,
    })
}

/// The update pass itself, without the settings check, so a field test can
/// exercise the same code the command runs.
async fn ea_content_pending_updates() -> Result<Vec<EaContentUpdate>, String> {
    let records = ea_content::installed_records();
    if records.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    // Only a folder the launcher installed itself is checked. EA App copies
    // carry no content record and update through the client.
    for game in discover("ea") {
        if !game.installed || game.install_path.is_empty() {
            continue;
        }
        let root = std::path::Path::new(&game.install_path);
        if !records
            .iter()
            .any(|(_, record)| same_install_root(&record.root, root))
        {
            continue;
        }
        // The plan reuses the install dialog's own answer: live build, version
        // and the EA App flags. A failed lookup leaves the install unpainted.
        let Ok(plan) = ea_content_plan(game.id.clone(), Some(game.install_path.clone())).await else {
            continue;
        };
        if let Some(update) = ea_update_from_plan(plan) {
            out.push(update);
        }
    }
    Ok(out)
}

/// Checks every launcher-managed EA install against its live build. This runs
/// in the background after the library paints; it never downloads game files.
#[tauri::command]
pub async fn ea_content_check_updates(app: tauri::AppHandle) -> Result<Vec<EaContentUpdate>, String> {
    // The direct path owns updates by default; turning it off hands them back
    // to the EA App.
    if !ea_direct_enabled(crate::load_settings(&app).ea_direct_launch) {
        return Ok(Vec::new());
    }
    ea_content_pending_updates().await
}

/// Checks every local file against the live package. No download; missing and
/// damaged files are counted so the UI can offer a repair.
#[tauri::command]
pub async fn ea_content_verify(
    id: String,
    path: Option<String>,
) -> Result<ea_content::VerifyReport, String> {
    let (_, owned, root) = ea_content_target(&id, path)?;
    let access = ea_login::ensure_access().await?;
    let plan = ea_content::plan_install(&access, &owned.id, &root).await?;
    ea_content::verify_install(&plan, usize::MAX, u64::MAX, u64::MAX).await
}

/// The EA cleanup tools carry `requireAdministrator` even when their folder is
/// writable, and every Program Files path needs the elevated copy.
fn uninstall_needs_elevation(program: &std::path::Path) -> bool {
    let text = program.to_string_lossy().to_ascii_lowercase();
    text.contains("program files")
        || program
            .parent()
            .map(|parent| !ea_install::folder_writable(parent))
            .unwrap_or(false)
}

/// Runs one EA uninstall command, elevated when the cleanup tool needs it.
async fn run_uninstall_command(command: &ea_install::UninstallCommand) -> Result<(), String> {
    if uninstall_needs_elevation(&command.program) {
        let program = command.program.clone();
        let args = command.args.clone();
        match tokio::task::spawn_blocking(move || ea_elevated::run_elevated(&program, &args)).await
        {
            Ok(Ok(0)) => Ok(()),
            Ok(Ok(code)) => Err(format!("EA uninstaller exited with {code}")),
            Ok(Err(error)) => Err(error),
            Err(error) => Err(format!("EA uninstall: {error}")),
        }
    } else {
        ea_install::run_uninstall(command).await
    }
}

/// True when this folder carries another client's own uninstall record — an EA
/// App copy under `Program Files`, which Epic hands off at install time.
pub(crate) fn has_foreign_uninstaller(root: &std::path::Path) -> bool {
    ea_install::uninstall_command(root).is_some()
}

/// Uninstalls a copy the launcher did not install through that client's own
/// cleanup tool, so the client's uninstall record goes with the files. A
/// cancelled prompt or a failing tool leaves the folder alone; the caller
/// reports what is left.
pub(crate) async fn uninstall_foreign_copy(root: &std::path::Path) -> Result<(), String> {
    let command = ea_install::uninstall_command(root)
        .ok_or_else(|| format!("@t:ea.noUninstaller\u{1f}{}", root.display()))?;
    run_uninstall_command(&command).await
}

/// Removes an EA install through the game's own uninstall registry record.
///
/// A launcher-owned folder without a registry record is removed directly; an
/// EA App folder keeps its own `Cleanup.exe`. Program Files uninstallers may
/// still need an elevated launcher.
#[tauri::command]
pub async fn ea_content_uninstall(id: String) -> Result<(), String> {
    let (_, owned, root) = ea_content_target(&id, None)?;
    let managed = ea_install::managed_root(&root);
    if let Some(command) = ea_install::uninstall_command(&root) {
        if let Err(error) = run_uninstall_command(&command).await {
            // A launcher-owned folder can still be removed when the EA cleanup
            // tool refuses (for example because HKLM needs elevation).
            if !managed {
                return Err(error);
            }
        }
    } else if managed {
        tokio::fs::remove_dir_all(&root)
            .await
            .map_err(|error| format!("EA uninstall: {error}"))?;
    } else {
        return Err(format!(
            "@t:ea.noUninstaller\u{1f}{}",
            root.display()
        ));
    }
    ea_content::forget_install(&owned.id);
    if managed && tokio::fs::metadata(&root).await.is_ok() {
        let _ = tokio::fs::remove_dir_all(&root).await;
    }
    if !managed && tokio::fs::metadata(&root).await.is_ok() {
        return Err(format!("@t:ea.uninstallLeftFiles\u{1f}{}", root.display()));
    }
    Ok(())
}

/// Starts a background install, update or repair. Progress arrives on
/// `ea-content-progress`; the end is `ea-content-done` or `ea-content-failed`.
#[tauri::command]
pub async fn ea_content_install(
    app: tauri::AppHandle,
    id: String,
    path: Option<String>,
    locale: Option<String>,
) -> Result<(), String> {
    let (game, owned, root) = ea_content_target(&id, path)?;
    let locale = locale.unwrap_or_else(|| "en_US".into());
    if !ea_install::folder_writable(&root) {
        // A folder under Program Files is writable only with the same rights
        // the EA App's own installer uses. Start one elevated copy for an
        // existing install; a new game must go to a user folder.
        if ea_elevated::supported()
            && ea_install::has_install(&root)
            && !game.install_path.is_empty()
            && same_install_root(&game.install_path, &root)
        {
            // The worker re-resolves the target from this id, so an add-on has
            // to travel as its own offer id and not as the base game's row.
            let job_game = if owned.dlc { owned.id.clone() } else { game.id.clone() };
            let job_name = if owned.dlc { owned.name.clone() } else { game.name.clone() };
            tauri::async_runtime::spawn(async move {
                ea_elevated::install(app, job_game, job_name, locale).await;
            });
            return Ok(());
        }
        return Err(format!(
            "@t:ea.folderNotWritable\u{1f}{}",
            root.display()
        ));
    }
    let game_id = if owned.dlc { owned.id.clone() } else { game.id.clone() };
    let name = if owned.dlc { owned.name.clone() } else { game.name.clone() };
    let offer_id = owned.id.clone();
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        let flag = ea_content::begin_job(&offer_id);
        let progress = |tick: ea_install::InstallTick<'_>| {
            let metrics = tick.progress.unwrap_or_default();
            let _ = app.emit(
                "ea-content-progress",
                EaContentProgress {
                    id: game_id.clone(),
                    offer_id: offer_id.clone(),
                    name: name.clone(),
                    phase: tick.phase.to_string(),
                    files: metrics.files,
                    bytes: metrics.bytes,
                    skipped: metrics.skipped,
                    skipped_bytes: metrics.skipped_bytes,
                    done_bytes: metrics.done_bytes,
                    total_files: metrics.total_files,
                    total_bytes: metrics.total_bytes,
                },
            );
        };
        let result = async {
            let access = ea_login::ensure_access().await?;
            ea_install::install_with_progress(&access, &offer_id, &root, &locale, &flag, progress)
                .await
        }
        .await;
        ea_content::end_job(&offer_id);
        match result {
            Ok(report) => {
                ea_content::record_install(
                    &offer_id,
                    ea_content::InstallRecord {
                        build_id: report.build_id.clone(),
                        version: report.version.clone(),
                        root: root.to_string_lossy().to_string(),
                        files: report.download.files,
                        bytes: report.download.bytes,
                        locale: locale.clone(),
                    },
                );
                let _ = app.emit(
                    "ea-content-done",
                    serde_json::json!({
                        "id": game_id,
                        "name": name,
                        "version": report.version,
                        "buildId": report.build_id,
                        "mode": report.mode.as_str(),
                        "files": report.download.files,
                        "bytes": report.download.bytes,
                        "skipped": report.download.skipped,
                        "touchupError": report.touchup_error,
                    }),
                );
            }
            Err(error) => {
                let _ = app.emit(
                    "ea-content-failed",
                    serde_json::json!({ "id": game_id, "name": name, "error": error }),
                );
            }
        }
    });
    Ok(())
}

/// Stops an install after the files in flight finish. Completed files stay, so
/// the next install resumes from them.
#[tauri::command]
pub fn ea_content_cancel(id: String) {
    if let Ok((game, owned, _)) = ea_content_target(&id, None) {
        ea_content::cancel_job(&owned.id);
        ea_elevated::cancel(&owned.id);
        if game.id != owned.id {
            ea_elevated::cancel(&game.id);
        }
        return;
    }
    ea_content::cancel_job(&id);
    ea_elevated::cancel(&id);
}

/* ---------- Locally tracked companion playtime ---------- */

fn playtime_cache_path() -> std::path::PathBuf {
    accounts::data_dir().join("companion_playtime.json")
}

fn load_local_playtimes() -> std::collections::HashMap<String, u64> {
    let Ok(text) = std::fs::read_to_string(playtime_cache_path()) else {
        return std::collections::HashMap::new();
    };
    let value: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
    value
        .as_object()
        .map(|map| {
            map.iter()
                .filter_map(|(key, row)| Some((key.clone(), row.as_u64()?)))
                .collect()
        })
        .unwrap_or_default()
}

/// Adds one finished session to the local companion playtime cache. The generic
/// process watcher also calls this, so games started outside the launcher count.
pub(crate) fn add_local_playtime(app_name: &str, seconds: u64) {
    if seconds == 0 {
        return;
    }
    let mut map = load_local_playtimes();
    let entry = map.entry(app_name.to_string()).or_insert(0);
    *entry = entry.saturating_add(seconds);
    let path = playtime_cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let value = serde_json::Value::Object(
        map.into_iter()
            .map(|(key, seconds)| (key, serde_json::Value::from(seconds)))
            .collect(),
    );
    if let Ok(text) = serde_json::to_string(&value) {
        let _ = std::fs::write(path, text);
    }
}

/* ---------- Per-client behavior (close after playing) ---------- */

/// Client behavior toggles from the Integrations page, stored beside the
/// playtime cache. A store that is absent means "off".
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionClientSettings {
    #[serde(default)]
    pub close_after_play: std::collections::HashMap<String, bool>,
}

fn client_settings_path() -> std::path::PathBuf {
    accounts::data_dir().join("companion_settings.json")
}

fn load_client_settings() -> CompanionClientSettings {
    std::fs::read_to_string(client_settings_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn close_after_play_enabled(store: &str) -> bool {
    load_client_settings()
        .close_after_play
        .get(store)
        .copied()
        .unwrap_or(false)
}

/// Stores that can be quit once their game closes. The companion clients live
/// in `accounts::is_store`; the managed stores (Epic, GOG, Amazon) are not
/// linked accounts here, they only carry this behavior toggle.
fn is_close_after_play_store(store: &str) -> bool {
    accounts::is_store(store) || matches!(store, "epic" | "gog" | "amazon")
}

/// True while any new experimental CDN install job (Battle.net, Xbox,
/// Rockstar) is running, so the window close/tray quit guard keeps it alive.
pub(crate) fn companion_direct_downloads_active() -> bool {
    battlenet_direct::active() || xbox_direct::active() || rockstar_direct::active()
}

/// Whether a launcher-owned install folder may be removed recursively.
///
/// Refuses a drive root, the home directory, any ancestor of the home
/// directory, and the usual shell folders under it, so a stale or tampered
/// install record can never point `remove_dir_all` at user data.
pub(crate) fn safe_install_remove_target(folder: &Path, home: &Path) -> bool {
    let folder = folder.canonicalize().unwrap_or_else(|_| folder.to_path_buf());
    let home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    if folder.parent().is_none() {
        return false;
    }
    if folder == home || home.starts_with(&folder) {
        return false;
    }
    for name in [
        "Documents",
        "Desktop",
        "Downloads",
        "Games",
        "Saved Games",
        "Pictures",
        "Videos",
        "Music",
        "AppData",
        "Application Data",
        "Local Settings",
    ] {
        let protected = home.join(name);
        if folder == protected || protected.starts_with(&folder) {
            return false;
        }
    }
    true
}

/// Quits a store client by image name. Ubisoft Connect is terminated without
/// `/T` (targeting only `upc.exe`, `UbisoftConnect.exe`, and `UplayWebCore.exe`)
/// so child game processes launched via Steam or Epic are never killed.
fn close_client(store: &str) {
    let (images, kill_tree): (&[&str], bool) = if store == "ubisoft" {
        (&["upc.exe", "UbisoftConnect.exe", "UplayWebCore.exe"], false)
    } else {
        (client_diet::client_images(store), true)
    };
    if images.is_empty() {
        return;
    }
    for image in images {
        let mut cmd = std::process::Command::new("taskkill");
        if kill_tree {
            cmd.args(["/IM", image, "/T", "/F"]);
        } else {
            cmd.args(["/IM", image, "/F"]);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let _ = cmd.spawn();
    }
}

/// Called by the session watchers of every store. Epic, GOG and Amazon run
/// games directly, so their launches end here too instead of in a companion
/// watcher.
pub(crate) fn close_client_if_enabled(store: &str) {
    if !close_after_play_enabled(store) {
        return;
    }
    // The player may already have had this client open before the launch.
    if client_diet::started_by_launch(store) == Some(false) {
        return;
    }
    close_client(store);
}

/// Client behavior toggles for the Integrations page.
#[tauri::command]
pub fn companion_get_client_settings() -> CompanionClientSettings {
    load_client_settings()
}

#[tauri::command]
pub fn companion_set_close_after_play(store: String, enabled: bool) -> Result<(), String> {
    if !is_close_after_play_store(&store) {
        return Err("Unknown store".into());
    }
    let mut settings = load_client_settings();
    if enabled {
        settings.close_after_play.insert(store, true);
    } else {
        settings.close_after_play.remove(&store);
    }
    let path = client_settings_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&settings) {
        let _ = std::fs::write(path, text);
    }
    Ok(())
}
/// Resolves a library game id (slug for locally installed EA games, content id,
/// or Origin offer id) to the linked account's Origin offer id.
fn resolve_ea_offer_id(id: &str) -> String {
    if let Some(offer) = discover("ea")
        .iter()
        .find(|game| game.id == id)
        .and_then(ea_owned_row)
        .map(|row| row.id)
    {
        return offer;
    }
    ea_login::offer_for_content(id).unwrap_or_else(|| id.to_string())
}

/// Lists the account's remote cloud saves for one EA game. Read only: the lock
/// is taken, the manifest is read and the lock is handed straight back.
#[tauri::command]
pub async fn ea_cloud_status(id: String) -> Result<ea_cloud::CloudStatus, String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let offer = resolve_ea_offer_id(&id);
    ea_cloud::status(&offer).await
}

/// Replaces the differing and missing local saves of one EA game with the cloud
/// copies. Every file it replaces is snapshotted first.
#[tauri::command]
pub async fn ea_cloud_restore(id: String) -> Result<ea_cloud::RestoreReport, String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let offer = resolve_ea_offer_id(&id);
    ea_cloud::restore(&offer).await
}

/// Pushes the local saves the cloud is missing into the account.
#[tauri::command]
pub async fn ea_cloud_upload(id: String) -> Result<ea_cloud::UploadReport, String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    let offer = resolve_ea_offer_id(&id);
    ea_cloud::upload(&offer).await
}

/// One add-on the account owns for a game.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EaDlc {
    /// Origin offer id; `ea_content_plan` and `ea_content_install` take it.
    pub id: String,
    pub name: String,
    /// The launcher installed this add-on into the game's folder.
    pub installed: bool,
}

/// True when the base game's own installer manifest lists this add-on.
///
/// The manifest carries content ids, so the add-on answers to its content id;
/// its offer id is matched too for the packages that register that instead.
fn dlc_is_listed(listed: &[String], offer_id: &str, content_id: &str) -> bool {
    listed.iter().any(|id| {
        (!content_id.is_empty() && id.eq_ignore_ascii_case(content_id))
            || id.eq_ignore_ascii_case(offer_id)
    })
}

/// Lists the add-ons the account owns for one EA game. Read only: the game page
/// decides what to install and hands the id back to the content path.
#[tauri::command]
pub fn ea_dlc_list(id: String) -> Vec<EaDlc> {
    let games = discover("ea");
    let game = games.iter().find(|game| game.id == id);
    let key = game
        .and_then(ea_owned_row)
        .map(|row| row.id)
        .unwrap_or_else(|| id.clone());
    let root = game.map(|game| game.install_path.clone()).unwrap_or_default();
    let root_path = std::path::Path::new(&root);
    // The add-on is installed when this launcher wrote a record for it, or when
    // the game's own manifest lists its content id: the second covers a copy the
    // EA App installed into the same folder.
    let listed = ea::installed_content_ids(root_path);
    ea_login::dlcs_for_base(&key)
        .into_iter()
        .map(|dlc| {
            let recorded = ea_content::recorded_install(&dlc.id)
                .map(|record| root.is_empty() || same_install_root(&record.root, root_path))
                .unwrap_or(false);
            EaDlc {
                installed: recorded || dlc_is_listed(&listed, &dlc.id, &dlc.content_id),
                id: dlc.id,
                name: dlc.name,
            }
        })
        .collect()
}

/// Clears the screenshot hotkey's active game once the process exits, adds the
/// session to the locally tracked playtime, and quits the client when the user
/// asked for it. The client protocol returns before the game window exists, so
/// the watcher waits for a process first, then for it to disappear. Riot and
/// Battle.net can spend minutes updating before the game window appears, hence
/// the long grace. `app_name` is `None` for stores whose screenshot tool stays
/// the client's own (Ubisoft). `minimize_client` drops the client window this
/// launch opened to the tray once the game itself runs, so an EA title that
/// needs the EA App never leaves that window over the running game.
fn watch_companion_exit(
    app: tauri::AppHandle,
    app_name: Option<String>,
    store: String,
    install_path: Option<std::path::PathBuf>,
    minimize_client: bool,
    close_client: bool,
) {
    tauri::async_runtime::spawn(async move {
        use tauri::Emitter;
        let started = std::time::Instant::now();
        let mut detected_at: Option<std::time::Instant> = None;
        let mut minimize_passes_left: u8 =
            if minimize_client && client_diet::should_minimize_on_game_start(&store) {
                2
            } else {
                0
            };
        let mut missing = 0u32;
        loop {
            if crate::legendary::transfers::is_game_process_running(install_path.as_deref(), &[]) {
                detected_at.get_or_insert_with(std::time::Instant::now);
                missing = 0;
                // Minimize the client only after the real game process is
                // running so sign-in and update windows are never touched. One
                // follow-up pass catches a late hand-off raise without fighting
                // the player if they restore the client later.
                if minimize_passes_left > 0 {
                    let _ = client_diet::minimize_client_windows(&store);
                    minimize_passes_left -= 1;
                }
            } else if detected_at.is_some() {
                missing += 1;
                if missing >= 3 {
                    break;
                }
            } else if started.elapsed() > std::time::Duration::from_secs(300) {
                // The client only opened an install/login prompt; nothing to watch.
                break;
            }
            let wait_secs = if detected_at.is_none() || minimize_passes_left > 0 {
                2
            } else {
                5
            };
            tokio::time::sleep(std::time::Duration::from_secs(wait_secs)).await;
        }
        if let Some(app_name) = &app_name {
            crate::legendary::screenshots::clear_active_running_game(app_name);
        }
        if let Some(detected) = detected_at {
            // Opt-in: quit the store client now that its game has closed.
            if close_client {
                close_client_if_enabled(&store);
            }
            if let Some(app_name) = &app_name {
                let seconds = detected.elapsed().as_secs();
                if seconds >= 5 {
                    add_local_playtime(app_name, seconds);
                    // The cards and the open page re-read the cache.
                    let _ = app.emit("companion-store-changed", store);
                }
            }
        }
    });
}

/// Playtime rows keyed by library id. Ubisoft and EA report it through their
/// services; the other clients have no playtime API, so the sessions this
/// launcher started are summed from the local cache.
#[tauri::command]
pub async fn companion_playtimes(
    app: tauri::AppHandle,
    store: String,
) -> Vec<ubisoft_login::PlaytimeRow> {
    if store == "ubisoft" {
        return ubisoft_playtimes(ubi_direct_on(&app)).await;
    }
    if store == "ea" {
        return ea_playtimes().await;
    }
    if store == "xbox" {
        return xbox_playtimes().await;
    }
    let prefix = format!("{store}::");
    load_local_playtimes()
        .into_iter()
        .filter_map(|(key, seconds)| {
            key.strip_prefix(&prefix)
                .map(|id| ubisoft_login::PlaytimeRow {
                    id: id.to_string(),
                    total_seconds: seconds,
                })
        })
        .collect()
}

/// Ubisoft's service totals, plus sessions started directly without Ubisoft
/// Connect (which never report to `/statscard`). In Connect-owned mode (`!allow_api`)
/// the launcher skips the session API call and returns local sessions only.
async fn ubisoft_playtimes(allow_api: bool) -> Vec<ubisoft_login::PlaytimeRow> {
    let api_rows = if allow_api {
        ubisoft_login::playtimes().await
    } else {
        Vec::new()
    };
    let local: std::collections::HashMap<String, u64> = load_local_playtimes()
        .into_iter()
        .filter_map(|(key, seconds)| {
            key.strip_prefix("ubisoft::")
                .map(|id| (id.to_string(), seconds))
        })
        .collect();
    merge_ubisoft_playtimes(api_rows, local)
}

fn merge_ubisoft_playtimes(
    api_rows: Vec<ubisoft_login::PlaytimeRow>,
    mut local: std::collections::HashMap<String, u64>,
) -> Vec<ubisoft_login::PlaytimeRow> {
    let mut rows: Vec<ubisoft_login::PlaytimeRow> = api_rows
        .into_iter()
        .map(|mut row| {
            if let Some(extra) = local.remove(&row.id) {
                row.total_seconds = row.total_seconds.saturating_add(extra);
            }
            row
        })
        .collect();
    for (id, total_seconds) in local {
        if total_seconds > 0 {
            rows.push(ubisoft_login::PlaytimeRow { id, total_seconds });
        }
    }
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows
}

/// EA's own totals, with the locally tracked sessions as the fallback. The
/// service works in game slugs; the id the UI uses depends on whether the
/// game is installed, so the merged library is consulted for the row id.
async fn ea_playtimes() -> Vec<ubisoft_login::PlaytimeRow> {
    let mut totals: std::collections::HashMap<String, u64> = load_local_playtimes()
        .into_iter()
        .filter_map(|(key, seconds)| key.strip_prefix("ea::").map(|id| (id.to_string(), seconds)))
        .collect();
    if accounts::is_linked("ea") {
        if let Ok(access) = ea_login::ensure_access().await {
            if let Ok(api_rows) = ea_login::fetch_playtimes(&access).await {
                let games = discover("ea");
                for (slug, seconds) in api_rows {
                    let Some(owned) = ea_login::owned_for_slug(&slug) else {
                        continue;
                    };
                    let title = ea::normalize_title(&owned.name);
                    let id = games
                        .iter()
                        .find(|game| {
                            game.id == owned.id
                                || (!owned.content_id.is_empty()
                                    && game.store_id.split(',').any(|part| part.trim() == owned.content_id))
                                || (!title.is_empty() && ea::normalize_title(&game.name) == title)
                        })
                        .map(|game| game.id.clone())
                        .unwrap_or_else(|| owned.id.clone());
                    let entry = totals.entry(id).or_insert(0);
                    *entry = (*entry).max(seconds);
                }
            }
        }
    }
    let mut rows: Vec<ubisoft_login::PlaytimeRow> = totals
        .into_iter()
        .map(|(id, total_seconds)| ubisoft_login::PlaytimeRow { id, total_seconds })
        .collect();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows
}

/// Xbox's own totals, with the locally tracked sessions as the fallback. The
/// service works in title ids; the library id depends on whether the game came
/// from the local scan, so the merged library is consulted for the row id.
async fn xbox_playtimes() -> Vec<ubisoft_login::PlaytimeRow> {
    let mut totals: std::collections::HashMap<String, u64> = load_local_playtimes()
        .into_iter()
        .filter_map(|(key, seconds)| key.strip_prefix("xbox::").map(|id| (id.to_string(), seconds)))
        .collect();
    if accounts::is_linked("xbox") {
        if let Ok(api_rows) = xbox_login::fetch_playtimes().await {
            let games = discover("xbox");
            for (title_id, seconds) in api_rows {
                let Some(owned) = xbox_login::owned_for_title(&title_id) else {
                    continue;
                };
                let title = ea::normalize_title(&owned.name);
                let id = games
                    .iter()
                    .find(|game| {
                        (!owned.pfn.is_empty() && game.id.eq_ignore_ascii_case(&owned.pfn))
                            || game.id == owned.title_id
                            || (!title.is_empty() && ea::normalize_title(&game.name) == title)
                    })
                    .map(|game| game.id.clone())
                    .unwrap_or_else(|| owned.pfn.clone());
                if id.is_empty() {
                    continue;
                }
                let entry = totals.entry(id).or_insert(0);
                *entry = (*entry).max(seconds);
            }
        }
    }
    let mut rows: Vec<ubisoft_login::PlaytimeRow> = totals
        .into_iter()
        .map(|(id, total_seconds)| ubisoft_login::PlaytimeRow { id, total_seconds })
        .collect();
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    rows
}

/// Short-lived answers for the two network-backed companion stores. A drawer
/// open and the running-session poll ask for the same game; the second open
/// should not spend another EA GraphQL or Xbox REST request.
const COMPANION_ACHIEVEMENTS_TTL: std::time::Duration = std::time::Duration::from_secs(60);
static COMPANION_ACHIEVEMENTS_CACHE: std::sync::Mutex<
    Option<HashMap<String, (std::time::Instant, GameAchievementsResponse)>>,
> = std::sync::Mutex::new(None);

fn cached_companion_achievements(key: &str) -> Option<GameAchievementsResponse> {
    let cache = COMPANION_ACHIEVEMENTS_CACHE.lock().ok()?;
    let (at, data) = cache.as_ref()?.get(key)?;
    (at.elapsed() < COMPANION_ACHIEVEMENTS_TTL).then(|| data.clone())
}

fn store_companion_achievements(key: String, data: GameAchievementsResponse) {
    if let Ok(mut cache) = COMPANION_ACHIEVEMENTS_CACHE.lock() {
        let map = cache.get_or_insert_with(HashMap::new);
        map.retain(|_, (at, _)| at.elapsed() < COMPANION_ACHIEVEMENTS_TTL);
        map.insert(key, (std::time::Instant::now(), data));
    }
}

fn clear_achievement_cache() {
    if let Ok(mut cache) = COMPANION_ACHIEVEMENTS_CACHE.lock() {
        if let Some(map) = cache.as_mut() {
            map.clear();
        }
    }
}

/// Achievements the store's own service reports. Ubisoft's client cache needs
/// no session; EA reads the achievement set of the owned offer with the sealed
/// account session. The id is the library card id, `title` the fallback
/// matcher for installed rows that kept their own id.
#[tauri::command]
pub async fn companion_achievements(
    app: tauri::AppHandle,
    store: String,
    id: String,
    title: Option<String>,
    language: Option<String>,
    force_refresh: Option<bool>,
) -> GameAchievementsResponse {
    let cacheable = store == "ea" || store == "xbox" || store == "rockstar";
    let cache_key = format!("{store}:{id}:{}", language.as_deref().unwrap_or(""));
    if cacheable && !force_refresh.unwrap_or(false) {
        if let Some(cached) = cached_companion_achievements(&cache_key) {
            return cached;
        }
    }

    let data = if store == "ea" {
        ea_login::achievements(&id, title.as_deref().unwrap_or("")).await
    } else if store == "xbox" {
        let Some(title_id) = xbox_login::title_id_for(&id, title.as_deref().unwrap_or("")) else {
            return GameAchievementsResponse::default();
        };
        xbox_login::achievements(&title_id).await
    } else if store == "rockstar" {
        rockstar_achievements::achievements_for(
            &app,
            &id,
            title.as_deref().unwrap_or(""),
            language.as_deref().unwrap_or("en"),
        )
        .await
    } else if store == "ubisoft" {
        let title_text = title.as_deref().unwrap_or("");
        let language_text = language.as_deref().unwrap_or("en");
        let allow_demux = ubi_direct_on(&app);
        // A signed-in account can fill a missing schema from Ubisoft's asset
        // CDN; in Connect-owned mode skip Demux and use only local/cached specs.
        ubi_achievements::ensure_schema(&id, title_text, language_text, allow_demux).await;
        let mut data = ubi_achievements::achievements_for(&id, title_text, language_text);
        // No local spool (the game was never installed here) does not mean no
        // progress: ask the account's achievement service when direct mode is on.
        if allow_demux && data.user_unlocked == 0 {
            let product_id = ubi_achievements::product_id_for(&id, title_text);
            // The service answers by the product configuration's sync id, not
            // the numeric product id. A cached schema can skip the metadata
            // refresh, so make sure the sync id is known first.
            if product_id.is_some() && ubi_achievements::sync_id_for(&id, title_text).is_none() {
                ubi_achievements::ensure_account_metadata().await;
            }
            if let Some(sync_id) = ubi_achievements::sync_id_for(&id, title_text) {
                let fetched = tokio::time::timeout(
                    std::time::Duration::from_secs(10),
                    ubi_direct::remote_achievements(&sync_id),
                )
                .await;
                if let Ok(Ok(earned)) = fetched {
                    ubi_achievements::apply_earned(&mut data, &earned);
                }
            }
            // Some titles have no sync id; the working clients use the numeric
            // product id for those.
            if data.user_unlocked == 0 {
                if let Some(product_id) = product_id {
                    let fetched = tokio::time::timeout(
                        std::time::Duration::from_secs(8),
                        ubi_direct::remote_achievements(&product_id),
                    )
                    .await;
                    if let Ok(Ok(earned)) = fetched {
                        ubi_achievements::apply_earned(&mut data, &earned);
                    }
                }
            }
        }
        ubi_direct::merge_achievements(data, &id, title_text)
    } else {
        return GameAchievementsResponse::default();
    };
    // Do not cache an empty answer: it can mean "the session is still being
    // linked", and the next open should retry instead of showing stale empty.
    if cacheable && data.total_achievements > 0 {
        store_companion_achievements(cache_key, data.clone());
    }
    data
}

/// Library-keyed Xbox summaries. The store answers achievements per title,
/// but the account-wide feed pages in bulk; the per-title totals are mapped
/// onto the same library rows the title history maps onto.
async fn xbox_achievements_summary() -> std::collections::HashMap<String, GameAchievementSummary> {
    let Ok(totals) = xbox_login::achievement_totals().await else {
        return std::collections::HashMap::new();
    };
    let owned = xbox_login::cached_owned();
    let games = tokio::task::spawn_blocking(library_games).await.unwrap_or_default();
    let mut rows = std::collections::HashMap::new();
    for game in games.iter().filter(|game| game.store == "xbox") {
        let Some(achievement) = xbox_progress(game, &owned).and_then(|row| totals.get(&row.title_id)) else {
            continue;
        };
        if achievement.total == 0 {
            continue;
        }
        let key = format!("xbox::{}", game.id);
        rows.insert(
            key.clone(),
            GameAchievementSummary {
                app_name: key,
                user_unlocked: achievement.unlocked,
                total_achievements: achievement.total,
                user_xp: achievement.xp,
                total_xp: achievement.total_xp,
                // Xbox has no platinum trophy; its completion state is the
                // separate Mythic flag, so the profile's platinum count and the
                // Epic XP bonus never include an Xbox game.
                is_platinum: false,
                base_achievements: achievement.base_total,
                base_unlocked: achievement.base_unlocked,
                is_mythic: achievement.is_mythic,
                supported: true,
                progress_known: true,
                ..Default::default()
            },
        );
    }
    rows
}

/// Bulk achievement summaries for a store. Ubisoft writes every game's set
/// into the client's own cache, so one pass over the library is cheap and
/// offline. Xbox pages the account's own achievement service — the title
/// history zeroes its totals once a title has progress. EA answers per game
/// only and stays on its game pages.
#[tauri::command]
pub async fn companion_achievements_summary(
    store: String,
    language: Option<String>,
) -> std::collections::HashMap<String, GameAchievementSummary> {
    if store == "xbox" {
        return xbox_achievements_summary().await;
    }
    if store != "ubisoft" {
        return std::collections::HashMap::new();
    }
    let language = language.unwrap_or_else(|| "en".to_string());
    tokio::task::spawn_blocking(move || {
        let mut rows = std::collections::HashMap::new();
        for game in library_games() {
            if game.store != "ubisoft" {
                continue;
            }
            let response = ubi_achievements::achievements_for(&game.id, &game.name, &language);
            let response = ubi_direct::merge_achievements(response, &game.id, &game.name);
            if response.total_achievements == 0 {
                continue;
            }
            let key = format!("ubisoft::{}", game.id);
            rows.insert(
                key.clone(),
                GameAchievementSummary {
                    app_name: key,
                    user_unlocked: response.user_unlocked,
                    total_achievements: response.total_achievements,
                    user_xp: response.user_xp,
                    total_xp: response.total_xp,
                    is_platinum: response.is_platinum,
                    supported: true,
                    progress_known: true,
                    ..Default::default()
                },
            );
        }
        rows
    })
    .await
    .unwrap_or_default()
}

/// The Game Pass PC catalog. Public store metadata: no account, no licence and
/// no package content, so it also answers before an Xbox account is linked.
#[tauri::command]
pub async fn xbox_gamepass_catalog() -> Vec<xbox_catalog::GamePassTitle> {
    xbox_catalog::catalog().await
}

/// One Game Pass page: description, art, screenshots and the package to install.
#[tauri::command]
pub async fn xbox_gamepass_detail(product_id: String) -> Option<xbox_catalog::GamePassDetail> {
    xbox_catalog::detail(&product_id).await
}

/// Opens the Store page for a product the launcher cannot install itself. The
/// id is a twelve-character Store product id, the same shape the catalog ships.
#[tauri::command]
pub fn xbox_open_store(product_id: String) -> Result<(), String> {
    if product_id.len() != 12 || !product_id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Unknown game".into());
    }
    launch::open_game(&format!("ms-windows-store://pdp/?ProductId={product_id}"), "")
}

/// Opens the PC Game Pass plan in the Store, for a title the account played
/// through a subscription that is no longer active.
#[tauri::command]
pub fn xbox_open_game_pass() -> Result<(), String> {
    // Global Store product id for PC Game Pass; the Store resolves the market
    // and offers the plans the account can actually buy.
    const PC_GAME_PASS: &str = "CFQ7TTC0KGQ8";
    launch::open_game(
        &format!("ms-windows-store://pdp/?ProductId={PC_GAME_PASS}"),
        "",
    )
}

/// Reads the Windows service in-game Xbox achievements depend on. No writes:
/// a privacy service is never started or reconfigured here.
#[tauri::command]
pub fn xbox_service_status() -> xbox_services::XboxServiceStatus {
    xbox_services::diagtrack_status()
}

/// Opens the Services console so the player can fix the service themselves.
#[tauri::command]
pub fn xbox_open_services() -> Result<(), String> {
    xbox_services::open_services()
}

/// Starts the Store install for one Xbox package and reports when it lands.
/// The download and the licence work stay with the Store.
#[tauri::command]
pub fn xbox_install(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    xbox_deploy::start(app, id)
}

/// Stops watching an install. The Store keeps downloading.
#[tauri::command]
pub fn xbox_install_cancel(id: String) {
    xbox_deploy::cancel(&id);
}

/// Removes one installed Xbox title through the deployment service.
#[tauri::command]
pub async fn xbox_uninstall(id: String) -> Result<(), String> {
    if id.is_empty() {
        return Err("Unknown game".into());
    }
    tokio::task::spawn_blocking(move || xbox_deploy::uninstall(&id))
        .await
        .map_err(|error| error.to_string())?
}

/// Build the Connect protocol link for one action. The client's install and
/// uninstall handlers take the numeric product id; a launch prefers the Uplay
/// id, which differs for titles such as Far Cry 3 (product 599, Uplay 46).
fn ubisoft_deep_link(action: &str, product_id: u32, uplay_id: u32) -> String {
    match action {
        "install" => format!("uplay://install/{product_id}"),
        "uninstall" => format!("uplay://uninstall/{product_id}"),
        _ => {
            let launch_id = if uplay_id != 0 { uplay_id } else { product_id };
            format!("uplay://launch/{launch_id}/0")
        }
    }
}

/// A catalog row carries a space id, not the numeric id the client's protocol
/// handler needs. Resolve it through Demux by title, then build the link. This
/// is what turns a bare "open the client" click into the game's install page.
async fn ubisoft_uri_for(action: &str, title: &str) -> Option<String> {
    let key = scan::slug(title);
    if key.is_empty() {
        return None;
    }
    let probe = ubi_direct::probe().await.ok()?;
    let game = probe
        .games
        .iter()
        .filter(|game| scan::slug(&game.name) == key)
        .max_by_key(|game| game.installable)?;
    Some(ubisoft_deep_link(action, game.product_id, game.uplay_id))
}

/// Install, uninstall or launch a companion game. Install and uninstall use the
/// client's own protocol handlers or tools: the client does the work, the
/// launcher only starts it. A game without a known id falls back to opening the
/// client.
///
/// The boolean is true when this launcher removed the files itself (a direct
/// Ubisoft uninstall); false means the client owns the rest of the flow.
#[tauri::command]
pub async fn companion_game_action(
    app: tauri::AppHandle,
    store: String,
    id: String,
    action: String,
) -> Result<bool, String> {
    if !accounts::is_store(&store) || id.is_empty() {
        return Err("Unknown game".into());
    }
    let Some(game) = discover(&store).into_iter().find(|g| g.id == id) else {
        return Err("Unknown game".into());
    };
    let install_path = std::path::Path::new(&game.install_path)
        .is_dir()
        .then(|| std::path::PathBuf::from(&game.install_path));
    if store == "ubisoft" && action == "launch" && !game.install_path.is_empty() {
        if let Some(installed) = ubi_installs::load()
            .into_iter()
            .find(|row| row.install_dir.eq_ignore_ascii_case(&game.install_path))
        {
            let launched = ubi_direct::launch_game(installed.product_id).await;
            if let Ok(target) = launched {
                track_direct_ubi_session(&app, &installed, Some(&game.id), target);
                if target == ubi_direct::LaunchTarget::Direct {
                    schedule_update_check(&app, installed.product_id);
                }
            }
            return launched.map(|_| false);
        }
    }
    if action == "launch" {
        client_diet::note_launch(&store);
    }
    if store == "ubisoft" && action == "uninstall" && !game.install_path.is_empty() {
        if let Some(installed) = ubi_installs::load()
            .into_iter()
            .find(|row| row.install_dir.eq_ignore_ascii_case(&game.install_path))
        {
            return ubi_direct::uninstall_game(installed.product_id, true)
                .await
                .map(|_| true);
        }
    }
    // A catalog-only row has no numeric launch/install id, so the generic match
    // below would open the client at its default page. Resolve the id from
    // Demux first and open the game's own page instead.
    if store == "ubisoft" {
        let missing = match action.as_str() {
            "install" => game.install_uri.is_empty(),
            "uninstall" => game.uninstall_uri.is_empty(),
            "launch" => game.launch_uri.is_empty(),
            _ => false,
        };
        if missing {
            if action == "launch" {
                if let Ok(id) = game.store_id.parse::<u32>() {
                    if id > 0 {
                        let res = launch::open_game(&format!("uplay://launch/{id}/0"), "");
                        if res.is_ok() {
                            watch_ubisoft_client_launch(&app, install_path);
                        }
                        return res.map(|_| false);
                    }
                }
            }
            if ubi_direct_on(&app) {
                if let Some(uri) = ubisoft_uri_for(&action, &game.name).await {
                    let res = launch::open_game(&uri, "");
                    if res.is_ok() && action == "launch" {
                        watch_ubisoft_client_launch(&app, install_path);
                    }
                    return res.map(|_| false);
                }
            }
        }
    }
    // Battle.net: experimental direct CDN installs are opt-in; uninstalling a
    // launcher-managed copy removes its folder, and every other action stays
    // with the client.
    if store == "battlenet" && action == "install" && battlenet_direct::enabled(&app) {
        battlenet_direct::start_install(app.clone(), game.id.clone(), None)?;
        return Ok(false);
    }
    if store == "battlenet" && action == "uninstall" {
        let wanted = scan::slug(&game.name);
        let record = battlenet_direct::installed_records().into_iter().find(|record| {
            record.id.eq_ignore_ascii_case(&game.id)
                || (!wanted.is_empty() && scan::slug(&record.name) == wanted)
        });
        if let Some(record) = record {
            battlenet_direct::uninstall_game(&record.id)?;
            return Ok(true);
        }
    }
    // Rockstar: direct CDN downloads are experimental and opt-in; the default
    // path hands install/uninstall to Launcher.exe and launch to its redirector.
    if store == "rockstar" {
        return match action.as_str() {
            "launch" => rockstar::launch_game(&game).map(|_| false),
            "install" => {
                if rockstar_direct::enabled(&app) {
                    rockstar_direct::start_install(app.clone(), game.id.clone(), None)?;
                    return Ok(false);
                }
                match rockstar::launcher_action(&game.id, "install") {
                    Ok(()) => Ok(false),
                    Err(_) => launch::open_client("rockstar").map(|_| false),
                }
            }
            "uninstall" => {
                let wanted = scan::slug(&game.name);
                let record = rockstar_direct::installed_records().into_iter().find(|record| {
                    record.id.eq_ignore_ascii_case(&game.id)
                        || (!wanted.is_empty() && scan::slug(&record.name) == wanted)
                });
                if let Some(record) = record {
                    rockstar_direct::uninstall_game(&record.id)?;
                    return Ok(true);
                }
                match rockstar::launcher_action(&game.id, "uninstall") {
                    Ok(()) => Ok(false),
                    Err(_) => launch::open_client("rockstar").map(|_| false),
                }
            }
            _ => launch::open_client("rockstar").map(|_| false),
        };
    }
    // Riot: launch, install and uninstall are product flags on the client exe.
    if store == "riot" {
        return match riot::action_command(&game.id, &action) {
            Some((exe, args)) => launch::run_command(&exe, &args).map(|_| false),
            None => launch::open_client(&store).map(|_| false),
        };
    }
    match action.as_str() {
        // EA has no headless uninstaller: the EA app's library owns the flow.
        "uninstall" if store == "ea" => launch::open_client(&store).map(|_| false),
        // Battle.net ships an official headless uninstaller in the agent folder.
        "uninstall" if store == "battlenet" => {
            match battlenet::uninstall_command(&game.id, &game.name) {
                Some((exe, args)) => launch::run_command(&exe, &args).map(|_| false),
                None => launch::open_client(&store).map(|_| false),
            }
        }
        "install" if !game.install_uri.is_empty() => {
            launch::open_game(&game.install_uri, "").map(|_| false)
        }
        "uninstall" if !game.uninstall_uri.is_empty() => {
            launch::open_game(&game.uninstall_uri, "").map(|_| false)
        }
        "launch" if !game.launch_uri.is_empty() || !game.launch_exe.is_empty() => {
            let res = launch::open_game(&game.launch_uri, &game.launch_exe);
            if res.is_ok() && store == "ubisoft" && game.launch_uri.starts_with("uplay://launch/") {
                watch_ubisoft_client_launch(&app, install_path);
            }
            res.map(|_| false)
        }
        // No install protocol: open the client on the product's own page, where
        // it offers install or uninstall.
        "install" | "uninstall" if !game.launch_uri.is_empty() => {
            launch::open_game(&game.launch_uri, "").map(|_| false)
        }
        _ => launch::open_client(&store).map(|_| false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn content_plan(update: bool, eaac: bool) -> EaContentPlan {
        EaContentPlan {
            id: "dead-space-2".into(),
            offer_id: "OFB-EAST:55619".into(),
            name: "Dead Space 2".into(),
            build_id: "build-2".into(),
            version: "1.1.0.0".into(),
            installed_version: "1.0.0.0".into(),
            installed: true,
            update_available: update,
            eaac,
            ooa: false,
            dlc: false,
            legacy: false,
            legacy_installable: false,
            root: String::new(),
            download_bytes: 10,
            install_bytes: 20,
            files: 3,
        }
    }

    #[test]
    fn only_a_newer_non_eaac_build_is_an_update() {
        let update = ea_update_from_plan(content_plan(true, false)).expect("a newer build");
        assert_eq!(update.id, "dead-space-2");
        assert_eq!(update.version, "1.1.0.0");
        assert_eq!(update.installed_version, "1.0.0.0");
        assert_eq!(update.download_bytes, 10);
        // Up to date: nothing to offer.
        assert!(ea_update_from_plan(content_plan(false, false)).is_none());
        // An anti-cheat title updates through the EA App, never here.
        assert!(ea_update_from_plan(content_plan(true, true)).is_none());
    }

    #[test]
    fn close_after_play_covers_companion_and_managed_stores() {
        for store in ["ea", "ubisoft", "battlenet", "riot", "rockstar", "epic", "gog", "amazon"] {
            assert!(is_close_after_play_store(store), "{store} should be accepted");
        }
        // `xbox` is a companion store even though it has no close row.
        assert!(is_close_after_play_store("xbox"));
        for store in ["", "steam"] {
            assert!(!is_close_after_play_store(store), "{store} should be rejected");
        }
    }

    #[test]
    fn install_folder_safety_refuses_home_and_shell_ancestors() {
        let root = std::env::temp_dir().join(format!("efxlve-remove-guard-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        let game = home.join("Games").join("Rockstar").join("GTA V");
        let documents = home.join("Documents");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::create_dir_all(&documents).unwrap();
        assert!(!safe_install_remove_target(&home, &home));
        assert!(!safe_install_remove_target(&home.join("Games"), &home));
        assert!(!safe_install_remove_target(&documents, &home));
        assert!(!safe_install_remove_target(&root, &home));
        assert!(safe_install_remove_target(&game, &home));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_xbox_title_is_owned_or_needs_a_purchase() {
        let mut entitlements = xbox_entitlements::Snapshot {
            known: true,
            ..Default::default()
        };
        entitlements.owned.insert("BQVQTL3PCH05".into());
        let owned = xbox_login::OwnedGame {
            product_id: "BQVQTL3PCH05".into(),
            ..Default::default()
        };
        assert_eq!(
            xbox_access(&owned, &entitlements, false, Some(false)),
            CompanionAccess::Owned
        );

        let twelve = xbox_login::OwnedGame {
            product_id: "9P55TJKCL1BC".into(),
            ..Default::default()
        };
        // A title with no Store id cannot offer a purchase page; keep Install.
        assert_eq!(
            xbox_access(
                &xbox_login::OwnedGame::default(),
                &entitlements,
                true,
                Some(false)
            ),
            CompanionAccess::Unknown
        );
        // Left Game Pass, never bought: a purchase is the only path back.
        assert_eq!(
            xbox_access(&twelve, &entitlements, false, Some(false)),
            CompanionAccess::None
        );
        // Still on Game Pass with no active plan: subscribe or buy.
        assert_eq!(
            xbox_access(&twelve, &entitlements, true, Some(false)),
            CompanionAccess::None
        );
        // Active plan: the install action stays.
        assert_eq!(
            xbox_access(&twelve, &entitlements, true, Some(true)),
            CompanionAccess::GamePass
        );
        // The Xbox app has not answered: never hide the install action.
        assert_eq!(
            xbox_access(&twelve, &entitlements, true, None),
            CompanionAccess::Unknown
        );
        // A Store cache that did not answer is not "not owned".
        assert_eq!(
            xbox_access(&twelve, &xbox_entitlements::Snapshot::default(), false, Some(false)),
            CompanionAccess::Unknown
        );
    }

    #[test]
    fn ubisoft_deep_links_use_the_install_id_for_installs_and_the_uplay_id_for_launches() {
        assert_eq!(ubisoft_deep_link("install", 3539, 3539), "uplay://install/3539");
        assert_eq!(ubisoft_deep_link("uninstall", 3539, 3539), "uplay://uninstall/3539");
        assert_eq!(ubisoft_deep_link("launch", 599, 46), "uplay://launch/46/0");
        assert_eq!(ubisoft_deep_link("launch", 80, 0), "uplay://launch/80/0");
        assert_eq!(ubisoft_deep_link("install", 599, 46), "uplay://install/599");
    }

    #[tokio::test]
    #[ignore = "needs a linked Ubisoft session; set EFXLVE_UBI_TEST_TITLE"]
    async fn live_resolves_a_catalog_install_uri() {
        let title = std::env::var("EFXLVE_UBI_TEST_TITLE")
            .unwrap_or_else(|_| "Assassin's Creed® Origins".to_string());
        let probe = ubi_direct::probe().await.expect("probe");
        let wanted = scan::slug(&title);
        for game in &probe.games {
            if scan::slug(&game.name).contains("assassin") {
                println!("{} -> {} (product {})", game.name, scan::slug(&game.name), game.product_id);
            }
        }
        println!("wanted -> {wanted}");
        let uri = ubisoft_uri_for("install", &title).await.expect("a URI");
        println!("{title} -> {uri}");
        assert_eq!(uri, "uplay://install/3539");
    }

    #[tokio::test]
    #[ignore = "refreshes the Ubisoft catalogue; needs a linked session"]
    async fn live_sync_assigns_product_ids_to_catalog_rows() {
        let _ = ubisoft_login::sync_owned().await;
        let owned = ubisoft::load_owned();
        let origins = owned
            .iter()
            .find(|game| game.name.contains("Origins"))
            .expect("Assassin's Creed Origins in the cache");
        println!("{} -> product {}", origins.name, origins.product_id);
        assert_eq!(origins.product_id, 3539);
        let games = discover("ubisoft");
        let row = games
            .iter()
            .find(|game| game.name.contains("Origins"))
            .expect("the library row");
        println!("{} -> {}", row.name, row.install_uri);
        assert_eq!(row.install_uri, "uplay://install/3539");
    }

    #[test]
    #[ignore = "reads the client install tree; needs Rainbow Six Siege installed"]
    fn live_r6_is_installed_and_not_downloading() {
        let game = discover("ubisoft")
            .into_iter()
            .find(|game| {
                let name = game.name.to_lowercase();
                name.contains("rainbow six") && name.contains("siege")
            })
            .expect("Rainbow Six is in the client library");
        let public = to_public(&game, "", "", "");
        println!(
            "path={} installed={} downloading={} bytes={}",
            game.install_path, game.installed, public.downloading, public.download_bytes
        );
        assert!(game.installed, "Rainbow Six is not marked installed");
        assert!(!public.downloading, "the empty playgo folder is still a download");
        assert_eq!(public.download_bytes, 0);
        assert!(
            ubisoft::active_client_downloads().is_empty(),
            "an empty download folder was reported as active"
        );
    }

    #[tokio::test]
    #[ignore = "needs a linked Ubisoft session"]
    async fn live_resolves_r6_launch_uri() {
        let uri = ubisoft_uri_for("launch", "Tom Clancy's Rainbow Six Siege")
            .await
            .expect("a launch URI");
        println!("{uri}");
        assert_eq!(uri, "uplay://launch/635/0");
    }

    #[test]
    #[ignore = "prints Ubisoft rows that have no install or launch URI"]
    fn live_print_ubisoft_rows_without_uris() {
        for game in discover("ubisoft") {
            if game.install_uri.is_empty() || game.launch_uri.is_empty() {
                println!(
                    "id={} name={} installed={} store_id='{}' install_uri='{}' launch_uri='{}' path='{}'",
                    game.id,
                    game.name,
                    game.installed,
                    game.store_id,
                    game.install_uri,
                    game.launch_uri,
                    game.install_path
                );
            }
        }
    }

    fn game(id: &str, installed: bool) -> FoundGame {
        FoundGame {
            store: "riot".into(),
            id: id.into(),
            name: id.into(),
            install_path: if installed { format!("C:\\Riot Games\\{id}") } else { String::new() },
            installed,
            store_id: String::new(),
            launch_exe: String::new(),
            launch_uri: String::new(),
            install_uri: String::new(),
            uninstall_uri: String::new(),
            cover_url: String::new(),
            hero_url: String::new(),
            description: String::new(),
        }
    }

    #[test]
    fn riot_catalog_shrinks_to_installed_and_played_titles() {
        let games = vec![
            game("league_of_legends", true),
            game("valorant", false),
            game("bacon", false),
        ];
        let mut played = std::collections::HashMap::new();
        played.insert("riot::valorant".to_string(), 120u64);
        let visible = visible_games("riot", games, &played);
        assert_eq!(visible.len(), 2);
        assert!(visible.iter().any(|g| g.id == "league_of_legends"));
        assert!(visible.iter().any(|g| g.id == "valorant"));
        assert!(!visible.iter().any(|g| g.id == "bacon"));
    }

    #[test]
    fn other_stores_keep_every_discovered_game() {
        let games = vec![game("x", false)];
        let visible = visible_games("ea", games, &std::collections::HashMap::new());
        assert_eq!(visible.len(), 1);
    }

    #[test]
    fn a_companion_achievement_answer_is_cached_for_the_next_open() {
        let key = format!("companion-cache-test-{}", std::process::id());
        let data = GameAchievementsResponse {
            total_achievements: 5,
            ..Default::default()
        };
        store_companion_achievements(key.clone(), data);
        let cached = cached_companion_achievements(&key).expect("cached answer");
        assert_eq!(cached.total_achievements, 5);
    }

    #[tokio::test]
    #[ignore = "downloads the real Rainbow Six cloud slots; needs a linked session"]
    async fn live_cloud_saves_command_reads_rainbow_six() {
        let game = discover("ubisoft")
            .into_iter()
            .find(|game| {
                game.installed
                    && !game.install_path.is_empty()
                    && game.name.to_lowercase().contains("rainbow six")
            })
            .expect("Rainbow Six install");
        println!("path={}", game.install_path);
        let count = cloud_saves_for_path(game.install_path)
            .await
            .expect("cloud save command");
        println!("{count} new cloud slot(s)");
    }

    #[test]
    #[ignore = "reads the real Watch Dogs Connect saves"]
    fn live_import_saves_command_copies_watch_dogs_slots() {
        let _guard = ubi_installs::test_lock().lock().unwrap();
        let root = std::env::temp_dir().join(format!(
            "efxlve-ubi-import-command-{}",
            std::process::id()
        ));
        let install = root.join("Watch_Dogs");
        std::fs::create_dir_all(&install).unwrap();
        std::fs::write(install.join("Watch_Dogs.exe"), b"exe").unwrap();
        let record_file = root.join("installs.json");
        let previous = std::env::var_os("EFXLVE_UBI_INSTALLS_FILE");
        std::env::set_var("EFXLVE_UBI_INSTALLS_FILE", &record_file);
        ubi_installs::save(&ubi_installs::InstalledGame {
            product_id: 274,
            name: "Watch Dogs".into(),
            install_dir: install.display().to_string(),
            exe: "Watch_Dogs.exe".into(),
            installed_at: 1,
            uplay_id: 274,
            ..Default::default()
        });

        let copied = ubi_direct_import_saves(install.display().to_string()).expect("import");
        println!("imported {copied} slot(s) into {}", install.display());
        assert!(copied >= 3);
        assert!(install.join("Saves").join("274").join("1.save").is_file());
        match previous {
            Some(value) => std::env::set_var("EFXLVE_UBI_INSTALLS_FILE", value),
            None => std::env::remove_var("EFXLVE_UBI_INSTALLS_FILE"),
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_content_record_only_matches_its_own_folder() {
        let root = std::path::Path::new("C:\\Games\\A Way Out\\");
        assert!(same_install_root("C:\\Games\\A Way Out", root));
        #[cfg(windows)]
        assert!(same_install_root("c:\\games\\a way out\\", root));
        #[cfg(not(windows))]
        assert!(!same_install_root("c:\\games\\a way out\\", root));
        assert!(!same_install_root("C:\\Games\\Other", root));
        assert!(!same_install_root("", root));
    }

    #[test]
    fn direct_ea_paths_default_on_and_honor_explicit_setting() {
        // Untouched profiles, and profiles written before the setting existed,
        // install and launch without the EA App; explicit false hands the title
        // back to the client.
        assert!(ea_direct_enabled(None));
        assert!(ea_direct_enabled(Some(true)));
        assert!(!ea_direct_enabled(Some(false)));
    }

    #[test]
    fn direct_ubisoft_installs_default_on_and_honor_explicit_setting() {
        // Untouched profiles default to launcher CDN downloads (A2); explicit
        // false switches to Connect-owned mode (A1).
        assert!(ubi_direct_enabled(None));
        assert!(ubi_direct_enabled(Some(true)));
        assert!(!ubi_direct_enabled(Some(false)));
    }

    #[test]
    fn ea_uninstallers_in_program_files_need_elevation() {
        assert!(uninstall_needs_elevation(std::path::Path::new(
            r"C:\Program Files (x86)\Common Files\EAInstaller\Dead Space 2\Cleanup.exe"
        )));
    }

    #[test]
    fn an_add_on_counts_as_installed_when_the_manifest_lists_it() {
        let listed = vec!["194814".to_string(), "195500".to_string()];
        // The content id the installer registers is the usual answer.
        assert!(dlc_is_listed(&listed, "Origin.OFR.50.0009001", "195500"));
        // A package that registers the offer id instead still matches.
        assert!(dlc_is_listed(&listed, "194814", ""));
        // Another add-on, or the base game itself, is not listed.
        assert!(!dlc_is_listed(&listed, "Origin.OFR.50.0009002", "195501"));
        assert!(!dlc_is_listed(&[], "Origin.OFR.50.0009001", "195500"));
    }

    #[test]
    fn ubisoft_playtimes_sum_service_rows_and_local_direct_sessions() {
        let api = vec![ubisoft_login::PlaytimeRow {
            id: "80".into(),
            total_seconds: 1200,
        }];
        let mut local = std::collections::HashMap::new();
        local.insert("80".to_string(), 300u64);
        local.insert("1651".to_string(), 600u64);
        let merged = merge_ubisoft_playtimes(api, local);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].id, "1651");
        assert_eq!(merged[0].total_seconds, 600);
        assert_eq!(merged[1].id, "80");
        assert_eq!(merged[1].total_seconds, 1500);
    }

    #[test]
    #[ignore = "reads the real user library and direct-install record"]
    fn live_direct_install_is_in_the_ubisoft_library() {        let games = discover("ubisoft");
        let game = games
            .iter()
            .find(|game| game.name.eq_ignore_ascii_case("Rayman Origins"))
            .expect("Rayman Origins must be in the Ubisoft library");
        println!(
            "id={} installed={} path={} launch_uri={}",
            game.id, game.installed, game.install_path, game.launch_uri
        );
        assert!(game.installed);
        let record = ubi_installs::load()
            .into_iter()
            .find(|record| record.install_dir.eq_ignore_ascii_case(&game.install_path))
            .expect("the library row must resolve to the direct-install record");
        assert_eq!(record.product_id, 80);
        assert_eq!(record.exe, "Rayman Origins.exe");
    }

    #[tokio::test]
    #[ignore = "talks to EA's content service with the signed-in account"]
    async fn live_ea_content_plan_resolves_an_owned_title_and_its_folder() {
        let games = discover("ea");
        let game = games
            .iter()
            .find(|game| game.name.contains("A Way Out"))
            .expect("A Way Out must be in the EA library");
        let plan = ea_content_plan(game.id.clone(), None)
            .await
            .expect("A Way Out plan");
        println!(
            "id={} offer={} version={} installed={} update={} ooa={} root={} download={} install={} files={}",
            plan.id,
            plan.offer_id,
            plan.version,
            plan.installed,
            plan.update_available,
            plan.ooa,
            plan.root,
            plan.download_bytes,
            plan.install_bytes,
            plan.files
        );
        assert_eq!(plan.offer_id, "Origin.OFR.50.0002412");
        assert!(!plan.version.is_empty());
        assert!(!plan.eaac);
        assert!(plan.ooa);
        assert!(plan.download_bytes > 0);
        assert!(plan.install_bytes >= plan.download_bytes);
    }

    #[tokio::test]
    #[ignore = "talks to EA's content service for the legacy Mirror's Edge package"]
    async fn live_legacy_package_is_flagged_for_the_ea_app() {
        let access = ea_login::ensure_access().await.expect("access");
        let plan = ea_content::plan_install(
            &access,
            "DR:106999100",
            &std::env::temp_dir().join("efxlve-ea-legacy-probe"),
        )
        .await
        .expect("legacy plan");
        println!(
            "legacy={} eaac={} entries={}",
            plan.legacy,
            plan.eaac,
            plan.manifest.entries.len()
        );
        assert!(plan.legacy);
        assert!(!plan.eaac);
    }

    #[tokio::test]
    #[ignore = "reads the real EA library and talks to the content service"]
    async fn live_ea_content_plan_matches_the_installed_version() {        let games = discover("ea");
        let game = games
            .iter()
            .find(|game| game.name.contains("2042"))
            .expect("Battlefield 2042 must be in the EA library");
        println!(
            "library id={} name={} installed={} path={} store_id={}",
            game.id, game.name, game.installed, game.install_path, game.store_id
        );
        let plan = ea_content_plan(game.id.clone(), None)
            .await
            .expect("Battlefield 2042 plan");
        println!(
            "offer={} version={} installed_version={} update={} files={}",
            plan.offer_id,
            plan.version,
            plan.installed_version,
            plan.update_available,
            plan.files
        );
        assert!(plan.installed);
        assert!(plan.eaac);
        assert_eq!(plan.version, plan.installed_version);
        assert!(!plan.update_available);
    }
}
