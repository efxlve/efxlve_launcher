//! Steam client metadata. One folder, one job per file.
//!
//! Callers still use `crate::steam::steam_status`, `parse_vdf`, and the other
//! names below. This module reads the Steam client's files and hands actions
//! back through `steam://`. It does not replace the Steam client.

mod achievements;
mod awacy;
mod deck;
mod download_live;
mod catalog;
mod cloud;
mod collections;
mod community;
mod direct;
mod library;
mod launch_mode;
mod news;
mod playtime;
mod protondb;
mod protocol;
mod runtime;
mod shots;
mod users;
mod vdf;

// achievements.rs: unix_date, read_local_achievements, steam_get_achievements, steam_get_achievements_summary
#[allow(unused_imports)]
pub use achievements::*;

// awacy.rs: AntiCheatStatus, steam_anticheat_status
#[allow(unused_imports)]
pub use awacy::*;

// deck.rs: DeckStatus, steam_deck_status
#[allow(unused_imports)]
pub use deck::*;

// catalog.rs: SteamAppMetadata, SteamGameDetails, parse_appinfo_dlc_ids, parse_appinfo_metadata, parse_appinfo_preload_ids, read_client_dlc_ids, strip_html, join_label_lines, parse_app_details, steam_app_metadata, steam_get_game_details, steam_get_api_key, steam_set_api_key
#[allow(unused_imports)]
pub use catalog::*;

// cloud.rs: SteamCloudStatus, steam_cloud_status
#[allow(unused_imports)]
pub use cloud::*;

// direct/*: Steam direct install, update, verify and uninstall commands.
#[allow(unused_imports)]
pub use direct::*;
pub(crate) use direct::cancel_all_jobs;

// collections.rs: steam_import_collections
#[allow(unused_imports)]
pub use collections::*;

// community.rs: SteamAchievementCommunity, parse_guide_hits, parse_thread_hits,
// steam_get_achievement_community
#[allow(unused_imports)]
pub use community::*;

// news.rs: SteamNewsItem, steam_news
#[allow(unused_imports)]
pub use news::*;

pub use library::{
    installed_game,
    installed_games,
    library_folders,
};

// playtime.rs: SteamPlaytime, read_playtimes, steam_sync_playtime
#[allow(unused_imports)]
pub use playtime::*;

// launch_mode.rs: SteamLaunchPref, SteamLoginAccount, steam_login_accounts,
// steam_launch_prefs, steam_set_launch_pref, steam_launch_game
#[allow(unused_imports)]
pub use launch_mode::*;

// protondb.rs: ProtonDbSummary, steam_protondb_summary
#[allow(unused_imports)]
pub use protondb::*;

// download_live.rs: SteamLiveDownload, steam_download_live
#[allow(unused_imports)]
pub use download_live::*;

// protocol.rs: SteamStatus, steam_status, steam_open_client, steam_open_downloads, steam_list_installed, steam_game_action
#[allow(unused_imports)]
pub use protocol::*;

#[allow(unused_imports)]
pub use runtime::{
    steam_install_path,
};

// shots.rs: steam_get_game_screenshots
#[allow(unused_imports)]
pub use shots::*;

#[allow(unused_imports)]
pub use users::{
    active_steam_user,
    active_steam_id,
};

#[allow(unused_imports)]
pub use vdf::{
    Vdf,
    parse_vdf,
};

