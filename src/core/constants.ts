/**
 * Static constants and localStorage keys.
 *
 * `isTauri` decides whether the UI talks to the Rust backend or runs in a plain
 * browser (where most features are disabled).
 */

import type { DownloadFinishAction, EpicSort } from "./types";

/** True when running inside the Tauri shell. */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/* ------------------------------------------------------------------ */
/* localStorage keys and state hydration helpers.                      */
/* ------------------------------------------------------------------ */

/**
 * Internal sentinel stored in `EpicSummary.description` when the store item has
 * no description. It is never rendered raw (UI guards against it) and is kept
 * language-neutral in code so cache identity checks stay stable.
 */
export const NO_DESC = "__no_description__";

/** Selected UI language. */
export const LANG_KEY = "efxlve-lang";
/** Global screenshot hotkey (virtual key code). */
export const SS_HOTKEY_KEY = "efxlve-ss-hotkey";
/** Global screenshot hotkey display name. */
export const SS_HOTKEY_NAME_KEY = "efxlve-ss-hotkey-name";
/** Screenshot compression toggle. */
export const SS_COMPRESS_KEY = "efxlve-ss-compression";
/** Screenshot compression format (avif/webp/jpeg). */
export const SS_FORMAT_KEY = "efxlve-ss-format";
/** Screenshot compression quality. */
export const SS_QUALITY_KEY = "efxlve-ss-quality";
/** Capture feedback: the shutter sound and the saved toast; missing = on. */
export const SS_SOUND_KEY = "efxlve-ss-sound";
export const SS_NOTIFY_KEY = "efxlve-ss-notify";
/** Gallery defaults the drawer and the overlay both read. */
export const SS_SORT_KEY = "efxlve-ss-sort";
export const SS_DENSITY_KEY = "efxlve-ss-density";
/** Favorite screenshots: auto-cleanup never touches them. */
export const SS_FAVORITES_KEY = "efxlve-ss-favorites";
/** Auto-cleanup policy (`off` | `size` | `age`). */
export const SS_CLEANUP_KEY = "efxlve-ss-cleanup";
/** The user's own Discord webhook for one-click screenshot sharing. */
export const SS_WEBHOOK_KEY = "efxlve-ss-webhook";
/** The webhook list (one or many); the single key above is migrated into it. */
export const SS_WEBHOOKS_KEY = "efxlve-ss-webhooks";
/** Profile screenshot: copy to clipboard on capture (default true). */
export const SS_PROFILE_CLIPBOARD_KEY = "efxlve-ss-profile-clipboard";
/** Profile screenshot: save to file on capture (default true). */
export const SS_PROFILE_SAVE_FILE_KEY = "efxlve-ss-profile-save-file";
/** Profile screenshot: custom directory (null = default Pictures\\Efxlve Screenshots\\Profile). */
export const SS_PROFILE_DIR_KEY = "efxlve-ss-profile-dir";
/** Profile screenshot: reveal folder in Explorer after capture (default false). */
export const SS_PROFILE_OPEN_FOLDER_KEY = "efxlve-ss-profile-open-folder";
/** Game clip recording: enable, hotkey, frame rate and the length cap. */
export const CLIP_ENABLED_KEY = "efxlve-clip-enabled";
export const CLIP_HOTKEY_KEY = "efxlve-clip-hotkey";
export const CLIP_HOTKEY_NAME_KEY = "efxlve-clip-hotkey-name";
export const CLIP_FPS_KEY = "efxlve-clip-fps";
/** Frame height for clips; 0 keeps the screen's own size. */
export const CLIP_HEIGHT_KEY = "efxlve-clip-height";
export const CLIP_MAX_MIN_KEY = "efxlve-clip-max-min";
/** Task manager: which process groups are open (JSON map). */
export const TM_GROUPS_KEY = "efxlve-tm-groups";
/** Task manager: poll interval, pause state and the hide-idle toggle (JSON). */
export const TM_PREFS_KEY = "efxlve-tm-prefs";
/** Show download speed in bits per second instead of bytes. */
export const SPEED_BITS_KEY = "efxlve-speed-bits";
/** Pause active downloads while a game is running. */
export const PAUSE_ON_PLAY_KEY = "efxlve-pause-on-play";
/** Action after the last queued download: none, notify, sleep or shutdown. */
export const DOWNLOAD_FINISH_ACTION_KEY = "efxlve-download-finish-action";

/** Keeps a stored finish action inside the four supported values. */
export function normalizeDownloadFinishAction(value: string | null): DownloadFinishAction {
  return value === "notify" || value === "sleep" || value === "shutdown" ? value : "none";
}
/** Hide the Steam window on launch and quit Steam when the game closes. Default off. */
export const STEAM_EXIT_AFTER_PLAY_KEY = "efxlve-steam-exit-after-play";
/** Hand games installed by the official Epic Games Launcher back to it. */
export const DELEGATE_EPIC_KEY = "efxlve-delegate-epic";
/** Hand games installed by the official GOG Galaxy client back to it. */
export const DELEGATE_GOG_KEY = "efxlve-delegate-gog";
/** Hand games installed by the official Amazon Games App back to it. */
export const DELEGATE_AMAZON_KEY = "efxlve-delegate-amazon";

/** Settings > Controller: PlayStation pads are mapped to a virtual Xbox pad. */
export const CONTROLLER_BRIDGE_KEY = "efxlve-controller-bridge";

/** Store ids the user hid from the Stores bar (JSON array). */
export const HIDDEN_STORES_KEY = "efxlve-hidden-stores";
/** User-added third-party storefronts (JSON array of `{ id, name, url }`). */
export const CUSTOM_STORES_KEY = "efxlve-custom-stores";
/** Custom display order of storefront tabs in the header (JSON array of StoreId). */
export const STORE_ORDER_KEY = "efxlve-store-order";
/** Pre-warm default store webview on startup (disabled by default to preserve RAM). */
export const STORE_PREWARM_KEY = "efxlve-store-prewarm";
/** Number of store child webviews kept warm in memory (1 to 5, default 3). */
export const STORE_WARM_LIMIT_KEY = "efxlve-store-warm-limit";
/** Inactivity timeout in minutes before idle store webviews are destroyed (default 5, 0 = never). */
export const STORE_IDLE_TIMEOUT_KEY = "efxlve-store-idle-timeout";
/** Epic Games Store Assistant (owned badges & launcher integration). On by default. */
export const STORE_EPIC_ASSISTANT_KEY = "efxlve-store-epic-assistant";
/** Steam Store Turkish Lira (TRY) currency converter. On by default. */
export const STORE_STEAM_CURRENCY_KEY = "efxlve-store-steam-currency";
/** Cached USD to TRY exchange rate. */
export const STEAM_TRY_RATE_KEY = "efxlve-steam-try-rate";
export const STEAM_TRY_RATE_TIME_KEY = "efxlve-steam-try-rate-time";

/** Settings > System: send the launcher to the taskbar when a game starts. */
export const MINIMIZE_ON_GAME_KEY = "efxlve-minimize-on-game";
/** Settings > System: bring the launcher back when a game closes. Off by default. */
export const RESTORE_ON_GAME_EXIT_KEY = "efxlve-restore-on-game-exit";

/** Set once, so the "start with Windows" default never overrides a choice. */
export const AUTOSTART_INIT_KEY = "efxlve-autostart-init";
/** Persisted in-app notification history. */
export const NOTIF_KEY = "efxlve-notifications";
/** User declined the optional EOS overlay install notice. */
export const EOS_OVERLAY_DECLINE_KEY = "efxlve-eos-overlay-declined";
/** Last silent EOS service update check (epoch ms). */
export const EOS_UPDATE_CHECK_KEY = "efxlve-eos-update-check";
/** EOS build already announced through the notification center. */
export const EOS_UPDATE_NOTIFIED_KEY = "efxlve-eos-update-notified";
/** Hide to the system tray on close instead of quitting. */
export const MINIMIZE_TRAY_KEY = "efxlve-minimize-to-tray";
export const REDUCE_EFFECTS_KEY = "efxlve-reduce-effects";
export const UI_SCALE_KEY = "efxlve-ui-scale";
export const GAME_STATUS_KEY = "efxlve-game-status";
/** Playtime and achievement chips painted on library covers. On unless set to "false". */
export const COVER_STATS_KEY = "efxlve-cover-stats";
/** Show the game title under each cover tile in the library grid. */
export const COVER_TITLES_KEY = "efxlve-cover-titles";
/** Library grid cover density. "auto" follows the window; the rest set a target width. */
export const COVER_SIZE_KEY = "efxlve-cover-size";
export type CoverSize = "auto" | "micro" | "compact" | "standard" | "large" | "xl";
export const COVER_SIZE_VALUES: readonly CoverSize[] = ["auto", "micro", "compact", "standard", "large", "xl"];
/** Target cover width in CSS pixels for each manual density. */
export const COVER_SIZE_TARGET: Record<Exclude<CoverSize, "auto">, number> = {
  micro: 108,
  compact: 140,
  standard: 180,
  large: 210,
  xl: 260,
};
/** Library list row density: row height, cover size and how many details show. */
export const LIST_DENSITY_KEY = "efxlve-list-density";
export type ListDensity = "compact" | "standard" | "large";
export const LIST_DENSITY_VALUES: readonly ListDensity[] = ["compact", "standard", "large"];
/** Show a store source badge when viewing all stores. */
export const STORE_BADGE_KEY = "efxlve-store-badge";
/** Show the header button that starts the active store's official client. On by default. */
export const SHOW_STORE_LAUNCHER_KEY = "efxlve-store-launcher-button";
/** Show the storefront mark on every grid cover. Off by default. */
export const STORE_ICONS_KEY = "efxlve-store-icons";
/** Frame library covers in a physical retail box with a store header strip. Off by default. */
export const CASE_COVERS_KEY = "efxlve-case-covers";
/** Selected physical case frame design ("retail" | "clear" | "steelbook" | "jewel" | "holo"). */
export const CASE_COVER_STYLE_KEY = "efxlve-case-cover-style";
export type CaseCoverStyle = "retail" | "clear" | "steelbook" | "jewel" | "holo" | "gold" | "retro" | "neon" | "acrylic" | "aero" | "slipcase" | "titanium" | "carbon" | "leather" | "vhs" | "eco" | "digipak" | "laserdisc" | "arcade" | "bubble" | "cartridge" | "graded" | "floppy" | "tinbox" | "foilpack" | "cyberdeck" | "walnut" | "phosphor";
export const CASE_COVER_STYLES: readonly CaseCoverStyle[] = ["retail", "clear", "steelbook", "jewel", "holo", "gold", "retro", "neon", "acrylic", "aero", "slipcase", "titanium", "carbon", "leather", "vhs", "eco", "digipak", "laserdisc", "arcade", "bubble", "cartridge", "graded", "floppy", "tinbox", "foilpack", "cyberdeck", "walnut", "phosphor"];
export function normalizeCaseCoverStyle(raw: string | null | undefined): CaseCoverStyle {
  return (CASE_COVER_STYLES as readonly string[]).includes(raw ?? "") ? (raw as CaseCoverStyle) : "retail";
}
/** Case Covers: Show store logo in header (default true). */
export const CASE_SHOW_LOGO_KEY = "efxlve-case-show-logo";
/** Case Covers: Show store name in header (default true). */
export const CASE_SHOW_NAME_KEY = "efxlve-case-show-name";
/** Case Covers: Show OS badge in header (default true). */
export const CASE_SHOW_OS_KEY = "efxlve-case-show-os";
/** Case Covers: Show the whole header strip (default true). */
export const CASE_SHOW_HEADER_KEY = "efxlve-case-show-header";
/** Case Covers: Interactive cursor light & glare reflections (default true). */
export const CASE_GLARE_KEY = "efxlve-case-glare";
/** Case Covers: 3D perspective tilt on hover (default true). */
export const CASE_TILT_KEY = "efxlve-case-tilt";
/** Case Covers: Shelf contact shadow under boxes (default true). */
export const CASE_SHELF_SHADOW_KEY = "efxlve-case-shelf-shadow";
/** Case Covers: Surface gloss level ("high" | "satin" | "matte", default "high"). */
export const CASE_GLOSS_KEY = "efxlve-case-gloss";
export type CaseGloss = "high" | "satin" | "matte";
export const CASE_GLOSS_LEVELS: readonly CaseGloss[] = ["high", "satin", "matte"];
export function normalizeCaseGloss(raw: string | null | undefined): CaseGloss {
  return (CASE_GLOSS_LEVELS as readonly string[]).includes(raw ?? "") ? (raw as CaseGloss) : "high";
}
/** Case Covers: Store header color mode ("store" | "monochrome" | "accent", default "store"). */
export const CASE_COLOR_MODE_KEY = "efxlve-case-color-mode";
/** Case Covers: Custom store colors mapping JSON string. */
export const CASE_STORE_COLORS_KEY = "efxlve-case-store-colors";
/** Theme gallery: saved star/favourite ids. */
export const THEME_FAVORITES_KEY = "efxlve-theme-favorites";
export type CaseColorMode = "store" | "monochrome" | "accent";
export function normalizeCaseColorMode(raw: string | null | undefined): CaseColorMode {
  return raw === "monochrome" || raw === "accent" ? raw : "store";
}
/** Show every store copy of a multi-store game as its own card. Off = one combined card. */
export const SEPARATE_COPIES_KEY = "efxlve-separate-copies";
/** First-run welcome panel: the user chose "Skip for now" on an empty library. */
export const START_PANEL_SKIPPED_KEY = "efxlve-start-skipped";
/** One-time contextual hint flags. The id follows the prefix. */
export const TIP_HINT_PREFIX = "efxlve-tip-hint-";
/** In-game overlay: Shift+Tab hotkey enabled, managed by the overlay settings tab. */
export const OVERLAY_ENABLED_KEY = "efxlve-overlay-enabled";
/** In-game overlay: the one-time game-start hint has been shown. */
export const OVERLAY_HINT_SEEN_KEY = "efxlve-overlay-start-hint-seen";
/** In-game overlay: which key opens the panel ("shift+tab", "shift+f4", "ctrl+shift+o"). */
export const OVERLAY_HOTKEY_KEY = "efxlve-overlay-hotkey";
/** In-game overlay: always-on mini HUD, managed by the overlay settings tab. */
export const OVERLAY_HUD_KEY = "efxlve-overlay-hud";
/** In-game overlay: panel opacity percentage (0–100), managed by the overlay settings tab. */
export const OVERLAY_OPACITY_KEY = "efxlve-overlay-opacity";
/** In-game overlay: games the user opted out of, as a JSON app-name array. */
export const OVERLAY_DISABLED_KEY = "efxlve-overlay-disabled-games";
/** In-game overlay: anti-cheat games the user explicitly allowed anyway. */
export const OVERLAY_ANTI_CHEAT_OVERRIDE_KEY = "efxlve-overlay-anticheat-override";
/** Achievement cards: games whose notifications are muted, as a JSON app-name array. */
export const ACH_DISABLED_GAMES_KEY = "efxlve-ach-disabled-games";
/** Achievement cards: anti-cheat games whose notifications the user allowed. */
export const ACH_ANTI_CHEAT_ALLOW_KEY = "efxlve-ach-anticheat-allow";
/** Store game key → Steam AppID the player entered for its achievement list. */
export const STORE_STEAM_APP_IDS_KEY = "efxlve-store-steam-appids";
/** Store games whose achievements the player wants from Steam definitions. */
export const STORE_DEFINITION_SOURCES_KEY = "efxlve-store-definition-sources";
/** Library storefronts that stay visible. Missing means every store. */
export const SOURCE_FILTER_KEY = "efxlve-source-filter-v2";
/** Stores the filter already turned on once for a saved selection that predates them. */
export const SOURCE_FILTER_INTRODUCED_KEY = "efxlve-source-filter-introduced";
/** Canonical game title → library key of the store version the player picked. */
export const PREFERRED_VERSION_KEY = "efxlve-preferred-version";
/** Enter Full Screen Mode automatically when a controller connects. */
export const FULLSCREEN_AUTO_KEY = "efxlve-fullscreen-auto";
/** Master switch: "true" removes every path into Full Screen Mode. */
export const FULLSCREEN_DISABLED_KEY = "efxlve-fullscreen-disabled";
/** Saved full screen state. */
export const FULLSCREEN_MODE_KEY = "efxlve-fullscreen-mode";
/** Couch-shell preferences; all are opt-in except the two enabled defaults. */
export const FULLSCREEN_SWAP_AB_KEY = "efxlve-fullscreen-swap-ab";
export const FULLSCREEN_HAPTICS_KEY = "efxlve-fullscreen-haptics";
export const FULLSCREEN_KEYBOARD_KEY = "efxlve-fullscreen-keyboard";
export const FULLSCREEN_HINTS_KEY = "efxlve-fullscreen-hints";
/** One-time "B goes back" hint after the first controller entry. */
export const FULLSCREEN_HINT_KEY = "efxlve-fullscreen-hint-seen";

/** Spotify / Discord pages: missing = visible. The overlay follows these. */
export const SHOW_SPOTIFY_KEY = "efxlve-show-spotify";
/** YouTube Music / YouTube tabs of the media center: missing = visible. */
export const SHOW_YTMUSIC_KEY = "efxlve-show-ytmusic";
export const SHOW_YOUTUBE_KEY = "efxlve-show-youtube";
/** Embedded web apps: missing = visible. */
export const SHOW_APPLE_MUSIC_KEY = "efxlve-show-applemusic";
export const SHOW_TWITCH_KEY = "efxlve-show-twitch";
export const SHOW_KICK_KEY = "efxlve-show-kick";
export const SHOW_NETFLIX_KEY = "efxlve-show-netflix";
export const SHOW_PRIME_VIDEO_KEY = "efxlve-show-primevideo";
export const SHOW_DISNEY_PLUS_KEY = "efxlve-show-disneyplus";
export const SHOW_HBO_MAX_KEY = "efxlve-show-hbomax";
export const SHOW_CRUNCHYROLL_KEY = "efxlve-show-crunchyroll";
export const SHOW_APPLE_TV_KEY = "efxlve-show-appletv";
export const SHOW_PLEX_KEY = "efxlve-show-plex";
export const SHOW_SOUNDCLOUD_KEY = "efxlve-show-soundcloud";
export const SHOW_TIDAL_KEY = "efxlve-show-tidal";
export const SHOW_DEEZER_KEY = "efxlve-show-deezer";
export const SHOW_WHATSAPP_KEY = "efxlve-show-whatsapp";
export const SHOW_TELEGRAM_KEY = "efxlve-show-telegram";
export const SHOW_X_KEY = "efxlve-show-x";
export const SHOW_REDDIT_KEY = "efxlve-show-reddit";
export const SHOW_GEFORCE_NOW_KEY = "efxlve-show-geforcenow";
export const SHOW_XBOX_CLOUD_KEY = "efxlve-show-xboxcloud";
export const SHOW_STEAMDB_KEY = "efxlve-show-steamdb";
export const SHOW_HLTB_KEY = "efxlve-show-hltb";
export const SHOW_PCGAMINGWIKI_KEY = "efxlve-show-pcgamingwiki";
export const SHOW_NEXUSMODS_KEY = "efxlve-show-nexusmods";
/** Last same-site page per embedded web app (JSON object, fragment stripped). */
export const WEB_APP_URLS_KEY = "efxlve-webapp-urls";
/** User-added custom web apps (JSON array of CustomWebApp). */
export const CUSTOM_WEB_APPS_KEY = "efxlve-custom-web-apps";
/** Auto-unload timeout in minutes for idle silent embedded apps (0 = never). */
export const APP_IDLE_DISCARD_KEY = "efxlve-app-idle-discard-mins";
export const SHOW_MINI_PLAYER_KEY = "efxlve-show-mini-player";
export const SHOW_DISCORD_KEY = "efxlve-show-discord";
/** The Notes app is opt-in; the page is reached from Settings. */
export const SHOW_NOTES_SIDEBAR_KEY = "efxlve-notes-sidebar";
/** The Screenshots app: off unless the user asked for it. */
export const SHOW_SCREENSHOTS_SIDEBAR_KEY = "efxlve-screenshots-sidebar";
/** App ids pinned to the sidebar strip (JSON array, pin order). */
export const PINNED_APPS_KEY = "efxlve-pinned-apps";
/** Recently opened app ids, newest first (console Home / Apps shelves). */
export const RECENT_APPS_KEY = "efxlve-recent-apps";
/** Game keys pinned to the sidebar (JSON array, pin order). */
export const PINNED_GAMES_KEY = "efxlve-pinned-games";

/** The Efxlve community server. The About page, the settings card and the
 *  Discord page's header all link to it. */
export const DISCORD_INVITE_URL = "https://discord.gg/3TY8hNTx5M";

/** Native Steam Deck LCD/OLED panel, or a WebView2 UA that names the device. */
export function isSteamDeckDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("steamdeck") || ua.includes("steam deck") || ua.includes("neptune")) return true;
  const a = Math.min(window.screen.width, window.screen.height);
  const b = Math.max(window.screen.width, window.screen.height);
  return a === 800 && b === 1280;
}
/** Show a quick Play button next to the title for installed games on covers. */
export const INSTALLED_ICON_KEY = "efxlve-installed-icon";
/** Highlight installed games by subtly dimming uninstalled covers and titles. Default ON. */
export const HIGHLIGHT_INSTALLED_KEY = "efxlve-highlight-installed";
/** Show games owned by other saved accounts in the library. Default ON. */
export const SHOW_SHARED_LIBRARY_KEY = "efxlve-show-shared-library";
/** Dim covers and list rows for uninstalled games to make installed titles stand out. */
export const DIM_UNINSTALLED_KEY = "efxlve-dim-uninstalled";
/** Highlight installed game titles in bright white and uninstalled in darker tone. */
export const CONTRAST_TITLES_KEY = "efxlve-contrast-titles";
/** Optional page-by-page library browsing instead of progressive chunking. */
export const LIB_PAGINATION_KEY = "efxlve-lib-pagination";
/** Games rendered per library page when pagination is on. */
export const LIB_PAGE_SIZE_KEY = "efxlve-lib-page-size";
/** Default library tab on startup (all | installed | fav). */
export const STARTUP_TAB_KEY = "efxlve-startup-tab";
/** Allowed library page sizes (games per page). */
export const LIB_PAGE_SIZES = [24, 48, 96] as const;
/** Coerce a stored page size onto LIB_PAGE_SIZES (defaults to the smallest). */
export function normalizeLibraryPageSize(raw: string | number | null | undefined): number {
  const size = typeof raw === "number" ? raw : Number(raw);
  return (LIB_PAGE_SIZES as readonly number[]).includes(size) ? size : LIB_PAGE_SIZES[0];
}
/** Shell surface: a theme id from `core/themes.ts` ("black" is the default). */
export const SURFACE_KEY = "efxlve-surface";
/** User stylesheet from Settings > Appearance (`core/custom-css.ts`). */
export const CUSTOM_CSS_KEY = "efxlve-custom-css";
/** A stylesheet this long is a mistake, not a theme. */
export const CUSTOM_CSS_LIMIT = 20000;
export const APP_ICON_KEY = "efxlve-app-icon";
export const CUSTOM_APP_ICON_KEY = "efxlve-custom-icon";
/** Persisted left-sidebar width in CSS pixels. */
export const SIDEBAR_W_KEY = "efxlve-sidebar-w";
/** Last expanded sidebar width, restored when the drawer opens. */
export const SIDEBAR_EXPANDED_W_KEY = "efxlve-sidebar-expanded-w";
/** How many profile trophy cards render before "show more". */
export const PROFILE_CARD_CHUNK = 36;
/** Automatically back up local saves when a game closes. */
export const AUTO_BACKUP_KEY = "efxlve-auto-backup";
/** Scheduled automatic update: enabled flag and HH:MM time. */
export const AUTO_UPDATE_KEY = "efxlve-auto-update";
export const AUTO_UPDATE_TIME_KEY = "efxlve-auto-update-time";
/** Launcher self-update: automatically download new releases in the background. */
export const APP_AUTO_UPDATE_KEY = "efxlve-app-auto-update";
/** Optional xtool.exe path for the game archive precompressor. */
export const ARCHIVE_XTOOL_KEY = "efxlve-archive-xtool";
/** Last folder a backup was written to; reused as the next default. */
export const ARCHIVE_LAST_TARGET_KEY = "efxlve-archive-last-target";
/** Automatically create a desktop shortcut when a game installation completes. */
export const AUTO_SHORTCUT_KEY = "efxlve-auto-shortcut";
/** Custom portrait cover URLs keyed by app name. */
export const CUSTOM_COVERS_KEY = "efxlve-custom-covers";
/** Custom hero/landscape URLs keyed by app name. */
export const CUSTOM_HEROES_KEY = "efxlve-custom-heroes";
/** Custom transparent game logos keyed by app name. */
export const CUSTOM_LOGOS_KEY = "efxlve-custom-logos";
/** Game-page logo size per app name (`small`, `medium`, `large`). */
export const CUSTOM_LOGO_SIZES_KEY = "efxlve-custom-logo-sizes";
/** Game-page logo placement and scale per app name (`CustomLogoLayout`). */
export const CUSTOM_LOGO_LAYOUTS_KEY = "efxlve-custom-logo-layouts";
/** Custom per-game sorting titles ("Sort As") keyed by app name. */
export const CUSTOM_SORT_NAMES_KEY = "efxlve-custom-sort-names";
/** Custom visible game names keyed by library app name. */
export const CUSTOM_TITLES_KEY = "efxlve-custom-titles";
/** Library group-by mode ("none" | "status" | "rating" | "year" | "store" | "playtime" | "genre"). */
export const LIB_GROUP_BY_KEY = "efxlve-lib-group-by";
/** Collapsed library group headers (`<groupBy>:<groupId>`). */
export const LIB_COLLAPSED_GROUPS_KEY = "efxlve-lib-collapsed-groups";
/** Blurred game-art backdrop behind the launcher shell. */
export const GAME_SCENE_KEY = "efxlve-game-scene";
/** Custom profile avatars keyed by Epic account ID. */
export const CUSTOM_AVATARS_KEY = "efxlve-custom-avatars";
/** Custom user profile display name. */
export const CUSTOM_PROFILE_NAME_KEY = "efxlve-custom-profile-name";
/** Custom profile background banner games keyed by scope or account ID. */
export const CUSTOM_PROFILE_BANNERS_KEY = "efxlve-custom-profile-banners";
/** Last Epic player-profile answer, so the profile paints before the IPC. */
export const PROFILE_SNAPSHOT_KEY = "efxlve-profile-snapshot-v1";
/** Last local settings read, so Settings paints before the IPC batch. Bump when fields are added. */
export const SETTINGS_SNAPSHOT_KEY = "efxlve-settings-snapshot-v2";
/** Profile achievements view mode (grid or list). */
export const PROFILE_VIEW_MODE_KEY = "efxlve-profile-view-mode";
/** Profile achievement sort and play-activity range. */
export const PROFILE_SORT_KEY = "efxlve-profile-sort";
export const PROFILE_ACTIVITY_RANGE_KEY = "efxlve-profile-activity-range";
/** Favorited game ids. */
export const FAV_KEY = "efxlve-favorites";
/** Collection ids pinned to the top of the library rail's Collections section. */
export const PINNED_COLLECTIONS_KEY = "efxlve-pinned-collections";
/** Whether the library collections rail is collapsed on wide screens (legacy key). */
export const COL_RAIL_COLLAPSED_KEY = "efxlve-col-rail-collapsed";
/** Whether the library collections rail is pinned persistently beside the grid. Default off (full-width grid). */
export const COL_RAIL_PINNED_KEY = "efxlve-col-rail-pinned";
/** Collapsed sections of the library collections rail (JSON array of ids). */
export const COL_RAIL_SECTIONS_KEY = "efxlve-col-rail-sections";
/** App names hidden from the library, sidebar and search. */
export const HIDDEN_KEY = "efxlve-hidden-games";
/** Games whose pending update indicators/badges have been cleared/dismissed by the user. */
export const IGNORED_UPDATES_KEY = "efxlve-ignored-updates";
/** Cloud archives the user chose to play past at launch; per game, keyed by remote id. */
export const CLOUD_PRELAUNCH_SKIP_KEY = "efxlve-cloud-prelaunch-skip";
/** Achievement sandbox ids hidden from the profile list. Separate from hidden games. */
export const HIDDEN_ACH_KEY = "efxlve-hidden-achievements";
/** Hidden achievements whose spoiler the player opened; kept across sessions. */
export const REVEALED_ACH_KEY = "efxlve-revealed-achievements";
/** Achievement sets the player collapsed in the game page, keyed `app::set`. */
export const ACH_COLLAPSED_SETS_KEY = "efxlve-ach-collapsed-sets";
/** Recently launched game ids. */
export const RECENT_KEY = "efxlve-recent";
/** Last games opened from the command palette (JSON array, newest first). */
export const PALETTE_HISTORY_KEY = "efxlve-palette-history";
/** Fired after any library setter rebuilds the cross-store maps. */
export const LIBRARY_DATA_EVENT = "efxlve:library-data";
/** The library grid rebuilt its card set (tab, filter, sort or next page). */
export const LIBRARY_RESULTS_EVENT = "efxlve:library-results";
/** Last known per-game achievement summaries (EA, EOS/definitions, Xbox). */
export const ACH_SUMMARY_CACHE_KEY = "ach-summary-cache-v2";
/** Recently installed and updated game ids. */
export const RECENT_INSTALLS_KEY = "efxlve-recent-installs";
/** Initial number of library cards rendered before progressive chunking kicks in. */
export const INITIAL_CARD_CHUNK = 48;
/** Number of extra library cards appended per scroll sentinel hit. */
export const MORE_CARD_CHUNK = 36;
/** Covers just past the rendered chunk that are fetched while the window is idle. */
export const PREFETCH_COVERS = 24;

/** Real folder sizes measured off the filesystem, keyed by library key. */
export const FOLDER_SIZES_KEY = "efxlve-folder-sizes";

/** Per-tab library sort order; each tab remembers its own. */
export const SORT_TABS_KEY = "efxlve-sort-tabs";

/** Library views that keep a sort order of their own. */
export type SortTab = "all" | "installed" | "fav" | "platinum" | "updates" | "collections";

export const SORT_TAB_KEYS: readonly SortTab[] = ["all", "installed", "fav", "platinum", "updates", "collections"];

/**
 * Read the per-tab sort map. `fallback` is the retired single sort value: it
 * seeds every tab so an upgrade keeps the order the user already had.
 */
export function loadTabSorts(fallback: EpicSort): Record<SortTab, EpicSort> {
  const out = {} as Record<SortTab, EpicSort>;
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(localStorage.getItem(SORT_TABS_KEY) ?? "{}") as Record<string, unknown>;
  } catch {
    // A corrupt map falls back to the defaults below.
  }
  for (const tab of SORT_TAB_KEYS) {
    const value = raw[tab];
    out[tab] = typeof value === "string" && value ? (value as EpicSort) : fallback;
  }
  return out;
}

/** Persist one tab's sort order. */
export function saveTabSort(tab: SortTab, sort: EpicSort): void {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_TABS_KEY) ?? "{}") as Record<string, unknown>;
    raw[tab] = sort;
    localStorage.setItem(SORT_TABS_KEY, JSON.stringify(raw));
  } catch {
    // Storage is best-effort; the session value still applies.
  }
}

/** Read a string set from localStorage. */
export function loadStrSet(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** Persist a string set; an empty set removes the key. */
export function saveStrSet(key: string, values: Iterable<string>): void {
  try {
    const list = [...values];
    if (list.length === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Storage is best-effort; the session value still applies.
  }
}

/** Read measured folder sizes (library key -> bytes + timestamp). */
export function loadFolderSizes(): Map<string, { bytes: number; at: number }> {
  const out = new Map<string, { bytes: number; at: number }>();
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDER_SIZES_KEY) ?? "{}") as Record<string, unknown>;
    for (const [key, pair] of Object.entries(raw)) {
      if (Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1])) {
        out.set(key, { bytes: pair[0] as number, at: pair[1] as number });
      }
    }
  } catch {
    // A corrupt entry just re-measures on the next view.
  }
  return out;
}
