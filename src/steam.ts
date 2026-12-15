/**
 * Steam integration API.
 *
 * Steamworks DRM means a game cannot run without the Steam client, so the
 * launcher reads the client's own metadata from disk (install path, library
 * folders, app manifests) and hands every game action back to Steam through
 * its `steam://` protocol. No game files are touched.
 *
 * The optional account sign-in (ROADMAP §13) additionally reads the owned
 * library through Steam's own auth service; the password is never stored and
 * the refresh token is sealed with Windows DPAPI.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./core/constants";

export interface SteamStatus {
  installed: boolean;
  path: string;
  games: number;
  /** Persona name signed in to the Steam client (empty when unknown). */
  userName: string;
}

/** One installed Steam game read from `appmanifest_<id>.acf`. */
export interface SteamGame {
  appId: string;
  name: string;
  installDir: string;
  sizeBytes: number;
  /** Steam StateFlags: 4 = fully installed, 2 = update required. */
  stateFlags: number;
  library: string;
  /** True while the Steam client is downloading this app. */
  downloading: boolean;
  bytesDownloaded: number;
  bytesToDownload: number;
  /** Release build is not out yet. Steam still sets the update flag. */
  preloaded?: boolean;
}

/** Playtime from the Steam client's own local config, in seconds. */
export interface SteamPlaytime {
  seconds: number;
  lastPlayed: number | null;
}

/** Store metadata shown on the game page (cached on disk for 6 hours). */
export interface SteamGameDetails {
  appId: string;
  name: string;
  shortDescription: string;
  description: string;
  developers: string[];
  publishers: string[];
  genres: string[];
  /** Store category ids (1 multi-player, 2 single-player, 9 co-op, 36 online PvP ...). */
  categories: number[];
  releaseDate: string;
  headerImage: string;
  website: string;
  /** DLC app ids listed by the store (names would need one call each). */
  dlc: string[];
  requirementsMin: string[];
  requirementsRec: string[];
  /** Steam store field naming the third-party account / launcher, if any. */
  extUserAccountNotice: string;
  /** Steam store DRM / anti-cheat blurb (Easy Anti-Cheat, BattlEye, …). */
  drmNotice: string;
  metacriticScore?: number | null;
  metacriticUrl?: string | null;
  /** Store-reported supported operating systems (`windows`, `mac`, `linux`). */
  platforms?: string[];
}

/** One announcement from Steam's public news feed. */
export interface SteamNewsItem {
  title: string;
  url: string;
  /** Epoch seconds. */
  date: number;
  feed: string;
  /** Steam tagged it as a patch note. */
  patchNotes: boolean;
  /** The first picture in the body, when it has one. */
  image: string;
  /** The opening of the body as plain text. */
  snippet: string;
}

/** The last few announcements for a Steam app. Cached in Rust for half an hour. */
export const steamNews = (appId: string, count = 3) => invoke<SteamNewsItem[]>("steam_news", { appId, count });

export const steamStatus = () => invoke<SteamStatus>("steam_status");
/** Opens the Steam client itself (no game launch). */
export const steamOpenClient = () => invoke<void>("steam_open_client");
/** Opens Steam's own Downloads window (pause and queue live there). */
export const steamOpenDownloads = () => invoke<void>("steam_open_downloads");
export const steamListInstalled = () => invoke<SteamGame[]>("steam_list_installed");

/** Games family members share with the signed-in account (Steam Families). */
export const steamFamilySharedApps = (force = false) =>
  invoke<SteamSharedGame[]>("steam_family_shared_apps", { force });

/** One app's metadata, read from the Steam client's own `appcache/appinfo.vdf`. */
export interface SteamAppMetadata {
  /** `appinfo/common/name`; the fallback when a manifest only carries an app id. */
  name?: string;
  developer?: string;
  genres: string[];
  releaseYear?: number;
  oslist?: string;
  metacriticScore?: number;
}

/** App id → client-cached name, studio, genres and release year. */
export const steamAppMetadata = () => invoke<Record<string, SteamAppMetadata>>("steam_app_metadata");

/** ProtonDB's community Linux/Steam Deck compatibility tier. */
export interface ProtonDbSummary {
  tier: string;
  bestReportedTier: string | null;
  trendingTier: string | null;
  confidence: string | null;
  score: number | null;
  total: number | null;
}

export const steamProtonDbSummary = (appId: string, offline = false) =>
  invoke<ProtonDbSummary | null>("steam_protondb_summary", { appId, offline });

/** Are We Anti-Cheat Yet?'s Linux/Wine status for a Steam app. */
export interface AntiCheatStatus {
  status: string;
  anticheats: string[];
  slug: string;
}

export const steamAntiCheatStatus = (appId: string, offline = false) =>
  invoke<AntiCheatStatus | null>("steam_anticheat_status", { appId, offline });

/** The same anti-cheat row for an Epic catalog namespace. */
export const epicAntiCheatStatus = (namespace: string, offline = false) =>
  invoke<AntiCheatStatus | null>("epic_anticheat_status", { namespace, offline });

/** Valve's Steam Deck category: 1 unsupported, 2 playable, 3 verified. */
export interface DeckStatus {
  category: number;
}

export const steamDeckStatus = (appId: string, offline = false) =>
  invoke<DeckStatus | null>("steam_deck_status", { appId, offline });

/** One Steam transfer, with the byte counter moved forward since the last exact sample. */
export interface SteamLiveDownload {
  appId: string;
  bytesDownloaded: number;
  bytesToDownload: number;
  bytesPerSec: number;
}

/** Live download rows. Steam does not write the byte total every second. */
export const steamDownloadLive = () => invoke<SteamLiveDownload[]>("steam_download_live");
export const steamCloudStatus = (appId: string) =>
  invoke<{ appId: string; lastSync: number | null }>("steam_cloud_status", { appId });
/** Hands an action (launch/install/uninstall/validate) to the Steam client. */
export const steamGameAction = (appId: string, action: "launch" | "install" | "update" | "uninstall" | "validate") =>
  invoke<void>("steam_game_action", { appId, action });
/** After a launch: hide Steam's window, then quit Steam when the game closes. */
export const steamWatchSession = (appId: string) =>
  invoke<void>("steam_watch_session", { appId });
/** Steam's own Running flag, so games started outside the launcher show up. */
export const steamWatchRunning = () =>
  invoke<string[]>("steam_watch_running");
export const steamSyncPlaytime = () =>
  invoke<Record<string, SteamPlaytime>>("steam_sync_playtime");
export const steamGetGameDetails = (appId: string, language?: string, force = false) =>
  invoke<SteamGameDetails>("steam_get_game_details", { appId, language: language ?? null, force });

/** One Steam store search hit (used for companion games' specs and add-ons). */
export interface SteamStoreHit {
  appId: string;
  name: string;
}

/**
 * Finds the Steam store app whose title matches exactly, or null. The match is
 * exact so another game's requirements can never appear on the page.
 */
export const steamFindStoreApp = (query: string, language?: string) =>
  invoke<SteamStoreHit | null>("steam_find_store_app", { query, language: language ?? null });

/* ---------- Achievements (opt-in: needs a Steam Web API key) ---------- */

export const steamGetApiKey = () => invoke<string | null>("steam_get_api_key");
export const steamSetApiKey = (apiKey: string) => invoke<void>("steam_set_api_key", { apiKey });

/**
 * Imports the Steam library collections (read-only) and returns the merged
 * collection list plus the games the user hid in Steam.
 */
export const steamImportCollections = () =>
  invoke<import("./epic").CollectionImport>("steam_import_collections");

export interface SteamLibraryArt {
  cover: string;
  hero: string;
  header: string;
  logo?: string;
}

/** Current library portraits and heroes for app ids whose flat CDN capsule 404s. */
export const steamLibraryArt = (appIds: string[]) =>
  invoke<Record<string, SteamLibraryArt>>("steam_library_art", { appIds });
/** Schema + the player's unlocks + global rarity; cached on disk for an hour. */
export const steamGetAchievements = (appId: string, force = false, language?: string) =>
  invoke<import("./epic").EpicAchievementsData>("steam_get_achievements", {
    appId,
    force,
    language: language ?? null,
  });

/**
 * Achievements for a custom/emulator-owned title: definitions from the public
 * Steam Community schema, unlocks from the local achievements.ini/json.
 */
export const steamGetEmulatorAchievements = (
  appId: string,
  force = false,
  installDir?: string,
  language?: string,
) =>
  invoke<import("./epic").EpicAchievementsData>("steam_get_emulator_achievements", {
    appId,
    force,
    installDir: installDir ?? null,
    language: language ?? null,
  });

/** What an install folder says about achievements without a Steam login. */
export interface SteamAchievementProbe {
  /** AppID named by `steam_appid.txt` or an emulator ini; empty when unknown. */
  appId: string;
  /** The game imports the Steamworks DLL. */
  steamworks: boolean;
  /** The Steamworks DLL that was found. */
  dll: string | null;
  /** The game imports the Epic Online Services SDK. */
  eos: boolean;
  /** The EOS SDK DLL that was found. */
  eosDll: string | null;
  /** Achievement file a local emulator already wrote, when one exists. */
  emulator: string | null;
}

/** Read-only probe: the Steamworks DLL and any emulator achievement file.
 *  `appName` makes the answer stick, so an uninstalled game keeps its source. */
export const steamAchievementProbe = (
  appId: string,
  installDir?: string | null,
  appName?: string | null,
) =>
  invoke<SteamAchievementProbe>("steam_achievement_probe", {
    appId: appId || null,
    installDir: installDir ?? null,
    appName: appName || null,
  });

/**
 * Writes `steam_settings/achievements.json` from the public Steam Community
 * schema. Earned flags already in the file are kept.
 */
export const steamWriteEmulatorAchievements = (
  appId: string,
  installDir: string,
  language?: string,
) =>
  invoke<string>("steam_write_emulator_achievements", {
    appId,
    installDir,
    language: language ?? null,
  });
/** Cached summaries for library covers (disk only, no network). */
export const steamGetAchievementsSummary = () =>
  invoke<Record<string, import("./epic").EpicAchievementSummary>>("steam_get_achievements_summary");

export interface SteamGuideHit {
  title: string;
  url: string;
  author: string;
  description: string;
  rating?: number | null;
}

export interface SteamThreadHit {
  title: string;
  url: string;
  snippet: string;
  replies: number;
  date: string;
}

export interface SteamAchievementCommunity {
  guides: SteamGuideHit[];
  threads: SteamThreadHit[];
  supported: boolean;
}

/**
 * Public Steam Community guides and discussions for one achievement. Results
 * are cached by the backend for a day; the rows open the real pages.
 */
export const steamGetAchievementCommunity = (appId: string, query: string) =>
  invoke<SteamAchievementCommunity>("steam_get_achievement_community", { appId, query });
export interface AchievementSourceConfig {
  mode: "auto" | "custom" | "disabled";
  customPath?: string;
  detectedPath?: string;
}

export const steamGetAchievementSource = (appId: string) =>
  invoke<AchievementSourceConfig>("steam_get_achievement_source", { appId });

export const steamSetAchievementSource = (appId: string, mode: string, customPath?: string) =>
  invoke<void>("steam_set_achievement_source", { appId, mode, customPath });

export const steamDetectAchievementPath = (appId: string) =>
  invoke<string | null>("steam_detect_achievement_path", { appId });

export interface AchievementNotificationOptions {
  enabled: boolean;
  sound: boolean;
  overlay: boolean;
  volume: number;
  durationMs: number;
  position: string;
  size: string;
  customSound: boolean;
  customSoundName: string | null;
  /** "gold", "launcher", "rarity", "cyber", "emerald", "crimson", or "amethyst". */
  cardTheme: string;
  /** One animation for the whole card: "minimal", "slide", "soft" or "pop". */
  animStyle: string;
  /** Store keys whose achievement notifications are disabled ("steam", "epic", "gog", "ubisoft", "ea", "xbox", "custom"). */
  disabledStores?: string[];
  /**
   * 0 announces every unlock; 5, 10 or 25 only achievements whose global
   * unlock rate is at or below that percent. A store without a rarity figure
   * is always announced.
   */
  minRarityPercent?: number;
  /** Save a screenshot of the moment to the game's screenshot folder. */
  unlockScreenshots?: boolean;
  /** Card opacity 50-100 (percentage). */
  opacity?: number;
  /** Custom accent color hex (e.g. "#00f0ff") when cardTheme is "custom". */
  customAccent?: string;
  /** Screen edge margin offset in px (0-100). */
  offset?: number;
  /** When true, hides the top rarity/count tag line on the card. */
  hideTag?: boolean;
  /** When true, hides the achievement description text. */
  hideDesc?: boolean;
  /** When true, renders an animated set progress bar across the bottom of the card. */
  showProgress?: boolean;
  /** True when a separate rare/platinum sound is configured. */
  rareCustomSound?: boolean;
  rareCustomSoundName?: string | null;
}

/** The card palette, resolved from the live CSS tokens by the frontend. */
export interface AchievementCardColors {
  background: string;
  accent: string;
  border: string;
  icon: string;
  title: string;
  body: string;
}

export const achievementGetNotificationOptions = () =>
  isTauri
    ? invoke<AchievementNotificationOptions>("achievement_get_notification_options")
    : Promise.resolve({
        enabled: true,
        overlay: true,
        position: "top-right",
        durationMs: 5000,
        sound: true,
        volume: 100,
        size: "normal",
        customSound: false,
        customSoundName: null,
        cardTheme: "rarity",
        animStyle: "minimal",
        customAccent: "#00f0ff",
        opacity: 100,
        showProgress: true,
      } as unknown as AchievementNotificationOptions);

export const achievementSetNotificationOptions = (options: AchievementNotificationOptions) =>
  isTauri
    ? invoke<void>("achievement_set_notification_options", { options })
    : Promise.resolve();

export const achievementSetNotificationColors = (colors: AchievementCardColors) =>
  isTauri
    ? invoke<void>("achievement_set_notification_colors", { colors })
    : Promise.resolve();

/** Plays the configured chime or custom sound once, without a card. */
export const achievementAuditionSound = (
  options: AchievementNotificationOptions,
  tier: number,
) =>
  isTauri
    ? invoke<void>("achievement_audition_sound", {
        options,
        tier: Math.max(0, Math.min(4, tier)),
      })
    : Promise.resolve();

/** One newly unlocked achievement in a store poll burst. */
export interface StoreUnlockAnnouncement {
  name: string;
  displayName: string;
  description: string;
  iconUrl: string;
  rarityPercent: number | null;
  tierName: string | null;
}

/** Announces a whole store poll burst with one card and one set of events. */
export const achievementAnnounceStoreUnlocks = (
  appId: string,
  unlockedCount: number,
  totalCount: number,
  unlocks: StoreUnlockAnnouncement[],
) =>
  invoke<void>("achievement_announce_store_unlocks", {
    appId,
    unlockedCount,
    totalCount,
    unlocks,
  });

/** Saves the current frame as an unlock souvenir; null when it was not taken. */
export const achievementCaptureSouvenir = (appName: string, title?: string) =>
  invoke<string | null>("achievement_capture_souvenir", { appName, title: title ?? null });

export const achievementTestNotification = (
  title: string,
  body: string,
  rarityTier?: number,
  appId?: string,
  achName?: string,
  iconUrl?: string,
  unlockedCount?: number,
  totalCount?: number,
  isRealUnlock?: boolean,
) =>
  invoke<void>("achievement_test_notification", {
    title,
    body,
    rarityTier: rarityTier ?? null,
    appId: appId ?? null,
    achName: achName ?? null,
    iconUrl: iconUrl ?? null,
    unlockedCount: unlockedCount ?? null,
    totalCount: totalCount ?? null,
    isRealUnlock: isRealUnlock ?? null,
  });

export const achievementPickCustomSound = () =>
  invoke<string | null>("achievement_pick_custom_sound");

export const achievementClearCustomSound = () =>
  invoke<void>("achievement_clear_custom_sound");

export const achievementPickRareCustomSound = () =>
  invoke<string | null>("achievement_pick_rare_custom_sound");

export const achievementClearRareCustomSound = () =>
  invoke<void>("achievement_clear_rare_custom_sound");

export const steamStartAchievementWatcher = (appId: string, language?: string) =>
  invoke<void>("steam_start_achievement_watcher", { appId, language: language ?? null });

export const steamSetAchievementNotifications = (appId: string, enabled: boolean) =>
  invoke<void>("steam_set_achievement_notifications", { appId, enabled });

export const steamStartEmulatorWatcher = (
  appId: string,
  installDir?: string,
  language?: string,
  payloadAppId?: string,
) =>
  invoke<void>("steam_start_emulator_watcher", {
    appId,
    installDir: installDir ?? null,
    language: language ?? null,
    payloadAppId: payloadAppId ?? null,
  });

export const steamStopAchievementWatcher = (appId: string) =>
  invoke<void>("steam_stop_achievement_watcher", { appId });
/**
 * Screenshots taken by the Steam client for one app (read-only gallery: the
 * files belong to the client, so they are never edited or deleted here).
 */
export const steamGetGameScreenshots = (appId: string) =>
  invoke<import("./epic").GameScreenshotItem[]>("steam_get_game_screenshots", { appId });

/** Full-resolution data URL for one Steam screenshot, read on demand. */
export const steamGetScreenshotFullData = (appId: string, filePath: string) =>
  invoke<string>("steam_get_screenshot_full_data", { appId, filePath });

/* ---------- Account sign-in (ROADMAP §13, the web auth flow) ---------- */

/** Sign-in state from `steam_login_begin` / `steam_login_code` / `steam_login_status`. */
export interface SteamLoginStatus {
  /** `idle` | `code` | `confirm` | `pending` | `signed_in` */
  state: "idle" | "code" | "confirm" | "pending" | "signed_in";
  accountName: string;
  steamId: string;
  /** Email domain hint when Steam Guard sent a code by mail. */
  emailHint: string;
  /** Poll interval suggested by Steam, in seconds. */
  interval: number;
  /**
   * Steam also accepts a one-tap approval in the mobile app (or an email link)
   * for this session, so the code is optional.
   */
  confirm: boolean;
}

/** One owned Steam game read through `IPlayerService/GetOwnedGames`. */
export interface SteamOwnedGame {
  appId: string;
  name: string;
  /** Total playtime in minutes (Steam's own unit). */
  playtimeForever: number;
  playtimeTwoWeeks: number;
  iconUrl: string;
}

export interface SteamOwnedGames {
  gameCount: number;
  games: SteamOwnedGame[];
}

/** One game shared with the account through Steam Families. */
export interface SteamSharedGame {
  appId: string;
  name: string;
  /** True when this is the account's own copy inside the family group. */
  owned: boolean;
  /** Steam ids of the members whose copy is being shared. */
  ownerSteamIds: string[];
}

/**
 * Starts a sign-in: the password is sent RSA encrypted for this one request and
 * is never stored. `remember` seals the refresh token with Windows DPAPI.
 */
export const steamLoginBegin = (accountName: string, password: string, remember: boolean) =>
  invoke<SteamLoginStatus>("steam_login_begin", { accountName, password, remember });
/** QR sign-in: the phone scans the code; no password is involved. */
export interface SteamQrLogin {
  challengeUrl: string;
  /** Inline SVG markup for the QR code. */
  svg: string;
  interval: number;
}
export const steamLoginQrBegin = (remember = true) =>
  invoke<SteamQrLogin>("steam_login_qr_begin", { remember });
/** Submits the Steam Guard code (email or mobile authenticator). */
export const steamLoginCode = (code: string) => invoke<SteamLoginStatus>("steam_login_code", { code });
/**
 * Reports the current session, and polls the pending sign-in while one exists
 * (no login in flight means no network request at all).
 */
export const steamLoginStatus = () => invoke<SteamLoginStatus>("steam_login_status");
/** Drops the session from memory and deactivates the sealed token file. */
export const steamLogout = () => invoke<void>("steam_logout");

/** One saved Steam account in the vault (sealed refresh token). */
export interface SteamSavedAccount {
  steamId: string;
  accountName: string;
  lastUsed: number;
  isActive: boolean;
}

export const steamGetSavedAccounts = () => invoke<SteamSavedAccount[]>("steam_get_saved_accounts");
export const steamSwitchAccount = (steamId: string) =>
  invoke<SteamLoginStatus>("steam_switch_account", { steamId });
export const steamRemoveSavedAccount = (steamId: string) =>
  invoke<void>("steam_remove_saved_account", { steamId });

/** One account already present in the client's own `loginusers.vdf`. */
export interface SteamLoginAccount {
  id: string;
  accountName: string;
  personaName: string;
  mostRecent: boolean;
}

/** Per-game launch choice: account to sign in and whether to start offline. */
export interface SteamLaunchPref {
  accountId: string;
  offline: boolean;
}

export const steamLoginAccounts = () =>
  invoke<SteamLoginAccount[]>("steam_login_accounts");

export const steamLaunchPrefs = () =>
  invoke<Record<string, SteamLaunchPref>>("steam_launch_prefs");

export const steamSetLaunchPref = (appId: string, accountId: string, offline: boolean) =>
  invoke<void>("steam_set_launch_pref", { appId, accountId, offline });

/** Applies the saved launch choice, then hands the game to the client. */
export const steamLaunchGame = (appId: string) =>
  invoke<void>("steam_launch_game", { appId });
/** Every owned game (installed or not); refreshes the access token silently. */
export const steamOwnedGames = (force = false) =>
  invoke<SteamOwnedGames>("steam_owned_games", { force });

/* ---------- Direct downloads (experimental) ---------- */

export interface SteamDirectAuthStatus {
  state: "idle" | "pending" | "signed_in" | "failed";
  accountName: string;
  steamId: string;
  error: string;
}

export interface SteamDirectStatus {
  enabled: boolean;
  installed: boolean;
  clientRunning: boolean;
  auth: SteamDirectAuthStatus;
  active: string[];
  lastError: string;
}

export interface SteamDirectQr {
  challengeUrl: string;
  svg: string;
  interval: number;
}

export interface SteamDirectPasswordLogin {
  /** `signed_in` when Steam needed no guard code, `code` when it did. */
  state: "signed_in" | "code";
  /** Accepted code kinds: `email` and/or `device`. */
  guardKinds: string[];
}

export interface SteamDirectLibrary {
  path: string;
  label: string;
  freeBytes: number;
  isDefault: boolean;
}

export interface SteamDirectPlanDepot {
  depotId: string;
  manifestId: string;
  sizeBytes: number;
  downloadBytes: number;
}

export interface SteamDirectSharedDepot {
  depotId: string;
  fromApp: string;
}

export interface SteamDirectPlan {
  appId: string;
  name: string;
  installDir: string;
  libraryPath: string;
  targetPath: string;
  language: string;
  buildId: string;
  downloadBytes: number;
  installBytes: number;
  depots: SteamDirectPlanDepot[];
  sharedDepots: SteamDirectSharedDepot[];
  warnings: string[];
  installed: boolean;
  installedLibrary: string;
  installedDir: string;
  updateAvailable: boolean;
}

export interface SteamDirectProgress {
  appId: string;
  name: string;
  phase: string;
  doneBytes: number;
  totalBytes: number;
  bytesPerSec: number;
  filesDone: number;
  totalFiles: number;
  file: string;
}

export interface SteamDirectSummary {
  appId: string;
  name: string;
  installDir: string;
  bytes: number;
  files: number;
  mode: string;
  buildId: string;
}

export interface SteamDirectUpdate {
  appId: string;
  name: string;
  installDir: string;
  installedBuildId: string;
  latestBuildId: string;
  updateAvailable: boolean;
  downloadBytes: number;
  installBytes: number;
}

export interface SteamDirectVerifyReport {
  files: number;
  checked: number;
  missing: number;
  corrupt: number;
  repaired: number;
  badFiles: string[];
}

export interface SteamDirectMove {
  appId: string;
  name: string;
  fromLibrary: string;
  toLibrary: string;
  installDir: string;
  leftoverSource?: string;
}

export const steamDirectStatus = () => invoke<SteamDirectStatus>("steam_direct_status");

export const steamDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("steam_direct_set_enabled", { enabled });

export const steamDirectQrBegin = () => invoke<SteamDirectQr>("steam_direct_qr_begin");

export const steamDirectQrCancel = () => invoke<void>("steam_direct_qr_cancel");

export const steamDirectLoginCredentials = (account: string, password: string) =>
  invoke<SteamDirectPasswordLogin>("steam_direct_login_credentials", { account, password });

export const steamDirectLoginCode = (code: string, kind?: "email" | "device") =>
  invoke<SteamDirectAuthStatus>("steam_direct_login_code", { code, kind });

export const steamDirectLoginCancel = () => invoke<void>("steam_direct_login_cancel");

export const steamDirectLoginLocal = () =>
  invoke<SteamDirectAuthStatus>("steam_direct_login_local");

export const steamDirectLogout = () => invoke<void>("steam_direct_logout");

export const steamDirectLibraries = () => invoke<SteamDirectLibrary[]>("steam_direct_libraries");

export const steamDirectRegisterLibrary = (path: string) =>
  invoke<SteamDirectLibrary[]>("steam_direct_register_library", { path });

export const steamDirectMove = (appId: string, destination: string) =>
  invoke<SteamDirectMove>("steam_direct_move", { appId, destination });

export const steamDirectPlan = (
  appId: string,
  libraryPath?: string | null,
  language?: string | null,
) =>
  invoke<SteamDirectPlan>("steam_direct_plan", {
    appId,
    libraryPath: libraryPath || null,
    language: language || null,
  });

export const steamDirectInstall = (
  appId: string,
  libraryPath?: string | null,
  language?: string | null,
) =>
  invoke<void>("steam_direct_install", {
    appId,
    libraryPath: libraryPath || null,
    language: language || null,
  });

export const steamDirectCancel = (appId: string) =>
  invoke<void>("steam_direct_cancel", { appId });

export const steamDirectVerify = (appId: string, repair = false) =>
  invoke<SteamDirectVerifyReport>("steam_direct_verify", { appId, repair });

export const steamDirectUninstall = (appId: string, deleteFiles = true) =>
  invoke<void>("steam_direct_uninstall", { appId, deleteFiles });

export const steamDirectCheckUpdate = (appId: string) =>
  invoke<SteamDirectUpdate>("steam_direct_check_update", { appId });

export const steamDirectCheckUpdates = () =>
  invoke<SteamDirectUpdate[]>("steam_direct_check_updates");
