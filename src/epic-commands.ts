/**
 * Epic `invoke` wrappers.
 *
 * The object keys are camelCase (`appName`). The Rust command name stays snake_case.
 */

import { invoke } from "@tauri-apps/api/core";

import type {
  EpicGame,
  EpicInstalled,
  GameCollection,
  CollectionKind,
  SetupStatus,
  CachedLibrary,
  SavedAccount,
} from "./epic-model";
import type { CollectionRules } from "./core/collection-rules";
import type { ControllerKind } from "./core/types";

/* ---------- Command wrappers ---------- */

export const epicSetupStatus = () => invoke<SetupStatus>("epic_setup_status");
export const epicEnsureBinary = () => invoke<string>("epic_ensure_binary");
export const epicListGames = () => invoke<EpicGame[]>("epic_list_games");
export const epicListInstalled = () => invoke<EpicInstalled[]>("epic_list_installed");
export const epicLoginWithCode = (code: string) =>
  invoke<string>("epic_login_with_code", { code });
export const epicLoginOpen = (fresh = false) =>
  invoke<void>("epic_login_open", { fresh });
export const epicImportEgl = () => invoke<string>("epic_import_egl");
export const epicLogout = () => invoke<string>("epic_logout");
export const epicGetSavedAccounts = () => invoke<SavedAccount[]>("epic_get_saved_accounts");
export const epicSwitchAccount = (accountId: string) =>
  invoke<SavedAccount>("epic_switch_account", { accountId });
export const epicRemoveSavedAccount = (accountId: string) =>
  invoke<void>("epic_remove_saved_account", { accountId });
export const epicListSkipped = () => invoke<string[]>("epic_list_skipped");
export const epicCachedLibrary = () => invoke<CachedLibrary>("epic_cached_library");

export interface DownloadFailedEvent {
  id: string;
  message: string;
}

export interface DownloadCancelledEvent {
  id: string;
}

export interface EpicSettings {
  /** legendary.exe the user picked; null means the launcher's own copy. */
  legendary_path?: string | null;
  install_dir: string | null;
  network_profile?: string | null;
  /** Epic download cap in Mbit/s; 0 or null means unlimited. */
  download_limit_mbps?: number | null;
  offline_mode?: boolean | null;
  steamgrid_api_key?: string | null;
  presence_enabled?: boolean | null;
  presence_client_id?: string | null;
  /** Windows Discord access relay (embedded ByeDPI); applies on the next start. */
  discord_access_enabled?: boolean | null;
  preferred_cdn?: string | null;
  screenshot_dir?: string | null;
  /** Games with screenshot capture turned off (F12 does nothing there). */
  screenshot_disabled_games?: string[] | null;
  /** Run Comet (GOG Communication Service) during GOG sessions. */
  gog_comet_enabled?: boolean | null;
  /** Linux/macOS compatibility manager (managed by its own commands). */
  compat_runner?: string | null;
  compat_runner_tag?: string | null;
  compat_runner_path?: string | null;
  compat_prefix_dir?: string | null;
  compat_umu_enabled?: boolean | null;
}

export const epicInstallGame = (appName: string, installDir?: string) =>
  // Note: Tauri command arguments are camelCase by default (even if Rust uses snake_case)!
  invoke<string>("epic_install_game", { appName, installDir: installDir ?? null });
/** Folder a paused/crashed transfer already writes to, if any. */
export const epicPendingInstallDir = (appName: string) =>
  invoke<string | null>("epic_pending_install_dir", { appName });

/** An unfinished install whose partial files are still on disk. */
export interface EpicResumableDownload {
  appName: string;
  installDir: string;
  installTags: string[];
  repair: boolean;
  /** Last percentage legendary reported, 0 when the transfer never started. */
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
}

/** Unfinished installs to offer after a launcher restart. */
export const epicResumableDownloads = () =>
  invoke<EpicResumableDownload[]>("epic_resumable_downloads");
export const epicResumePendingDownload = () =>
  invoke<string>("epic_resume_pending_download");
/** Verifies the installed files and redownloads the missing/corrupt ones. */
export const epicRepairGame = (appName: string) =>
  invoke<string>("epic_repair_game", { appName });
export const epicCancelDownload = (appName: string) =>
  invoke<string>("epic_cancel_download", { appName });
export const epicUninstallGame = (appName: string, keepFiles = false) =>
  invoke<string>("epic_uninstall_game", { appName, keepFiles });
export const epicLaunchGame = (appName: string) =>
  invoke<string>("epic_launch_game", { appName });
/** Whether a title can only start through the Epic Games Launcher, and whether
 * that launcher is installed (Rockstar's Epic stubs need it as the parent). */
export interface EpicLaunchSupport {
  needsEpicLauncher: boolean;
  epicLauncherInstalled: boolean;
}
export const epicLaunchSupport = (appName: string) =>
  invoke<EpicLaunchSupport>("epic_launch_support", { appName });
export const epicStopGame = (appName: string) =>
  invoke<string>("epic_stop_game", { appName });
/** Stops a game the launcher did not start by its install folder. */
export const stopGameAtPath = (appName: string, installPath: string) =>
  invoke<string>("stop_game_at_path", { appName, installPath });
/** Game requested by a desktop shortcut (`--launch <app>`), consumed once. */
export const epicTakePendingLaunch = () => invoke<string | null>("epic_take_pending_launch");

/** One game that belongs to another saved account (shared library). */
export interface SharedGame {
  key: string;
  title: string;
  cover: string | null;
  store: string;
  ownerKey: string;
  ownerName: string;
}
export interface SharedLibraryIndex {
  games: SharedGame[];
}
/** Union of every saved account's library (read from disk snapshots, no network). */
export const sharedLibraryIndex = () => invoke<SharedLibraryIndex>("shared_library_index");

/** Controller bridging layers present on this machine (Settings > Controller). */
export interface ControllerSupportStatus {
  viEmBus: boolean;
  steam: boolean;
  steamPath: string;
  bridgeRunning: boolean;
  bridgeDevice: string;
}
export const controllerSupportStatus = () =>
  invoke<ControllerSupportStatus>("controller_support_status");

/**
 * A pad the OS reports, before Chromium exposes it to the page. The Gamepad API
 * withholds a connected pad until one of its buttons is pressed.
 */
export interface ConnectedController {
  name: string;
  kind: ControllerKind;
}
export const controllerConnectedPads = (force = false) =>
  invoke<ConnectedController[]>("controller_connected_pads", { force });

/** XInput bridge state: running plus the pad it currently bridges. */
export interface ControllerBridgeStatus {
  running: boolean;
  device: string;
}
export const controllerBridgeStart = () =>
  invoke<ControllerBridgeStatus>("controller_bridge_start");
export const controllerBridgeStop = () =>
  invoke<ControllerBridgeStatus>("controller_bridge_stop");

/** Store client detection for Settings > Launchers. */
export interface LauncherStatus {
  id: string;
  name: string;
  installed: boolean;
  path: string;
  downloadUrl: string;
}
export const launchersStatus = () =>
  invoke<LauncherStatus[]>("launchers_status");
export const epicGetSettings = () => invoke<EpicSettings>("epic_get_settings");

/** Stores a legendary.exe the user picked (null clears it). The backend runs
 *  `legendary -V` first and rejects a file that is not a working binary. */
export const epicSetLegendaryPath = (path: string | null) =>
  invoke<string | null>("epic_set_legendary_path", { path });

/** Discord Rich Presence: enable/disable and set the Discord application id. */
export const epicPresenceConfigure = (enabled: boolean, clientId: string) =>
  invoke<void>("epic_presence_configure", { enabled, clientId });

/** GOG in-game achievements via Comet: enable/disable the session service. */
export const epicSetGogComet = (enabled: boolean) =>
  invoke<void>("epic_set_gog_comet", { enabled });

/** Pre-downloads the Comet binary so the first GOG launch is instant. */
export const epicPrepareComet = () => invoke<boolean>("comet_prepare");
/** Discord Rich Presence: push a localized activity (details + state).
 *  `endMs` with `listening`/`watching` draws the track with Discord's time bar. */
export const epicPresenceUpdate = (
  details: string,
  state: string,
  largeImage = "",
  largeText = "",
  smallImage = "",
  startMs = 0,
  endMs = 0,
  listening = false,
  watching = false,
) => invoke<void>("epic_presence_update", { details, state, largeImage, largeText, smallImage, startMs, endMs, listening, watching });
/** Discord Rich Presence: clear the current activity. */
export const epicPresenceClear = () => invoke<void>("epic_presence_clear");

/** CDN speed probe result (time-to-first-byte in ms). */
export interface CdnProbe {
  host: string;
  url: string;
  ms: number;
}

/** Measures the Epic CDNs in `baseUrls` and returns them fastest-first. */
export const epicMeasureCdns = (baseUrls: string[]) =>
  invoke<CdnProbe[]>("epic_measure_cdns", { baseUrls });
/** Persists the preferred CDN hostname (null clears it). */
export const epicSetPreferredCdn = (host: string | null) =>
  invoke<void>("epic_set_preferred_cdn", { host });
/** Removes legendary's temporary/metadata/manifest files. */
export const epicCleanupCache = () => invoke<string>("epic_cleanup_cache");

/** EOS Overlay presence (installed system-wide by the Epic Games Launcher). */
export interface EosOverlayStatus {
  installed: boolean;
  path: string;
  version: string;
  overlaySupported: boolean;
}
export const eosOverlayStatus = () => invoke<EosOverlayStatus>("eos_overlay_status");

/** Result of Epic's own host update check. */
export interface EosUpdateStatus {
  installedVersion: string;
  pendingVersion: string;
  updateAvailable: boolean;
}
export const eosCheckUpdate = () => invoke<EosUpdateStatus>("eos_check_update");

/** Applies the staged EOS service update and returns the fresh overlay status. */
export interface EosUpdateOutcome {
  status: EosOverlayStatus;
  updated: boolean;
}
export const eosApplyUpdate = () => invoke<EosUpdateOutcome>("eos_apply_update");

/** Whether a game's install directory bundles the EOS SDK runtime. */
export const epicDetectEos = (installPath: string) =>
  invoke<boolean>("epic_detect_eos", { installPath });

/** Result of checking an installed game's folder on disk. */
export type InstallPathStateValue = "ok" | "missing" | "driveMissing" | "unknown";

export interface InstallPathState {
  state: InstallPathStateValue;
  /** Windows drive letter without the colon, when the path has one. */
  drive: string;
}

/** Checks the folder and, when it is gone, whether its drive is still mounted. */
export const checkInstallPathState = (path: string) =>
  invoke<InstallPathState>("check_install_path_state", { path });

/** Opens an arbitrary folder path in the OS file manager (returns a @t: status message). */
export const epicOpenFolderPath = (path: string) => invoke<string>("open_folder", { path });
export const epicDefaultInstallDir = () => invoke<string>("epic_default_install_dir");
export const epicImportInstalledFolder = (path: string) =>
  invoke<{ imported: number; relinked: number }>("epic_import_installed_folder", { path });
export const epicSetInstallDir = (dir: string | null) =>
  invoke<EpicSettings>("epic_set_install_dir", { path: dir });

/* ---------- Achievements ---------- */

export interface EpicAchievementTier {
  name: string;
  hexColor: string;
}

export interface EpicAchievementRarity {
  percent?: number;
}

export interface EpicAchievementItem {
  name: string;
  display_name: string;
  description: string;
  xp: number;
  unlocked: boolean;
  progress: number;
  unlock_date: string | null;
  icon_id: string;
  icon_link: string;
  /** The grey picture a locked achievement shows; empty when the store ships one. */
  icon_locked?: string;
  /** The coloured picture an earned achievement shows; empty when the store ships one. */
  icon_unlocked?: string;
  tier?: EpicAchievementTier;
  rarity?: EpicAchievementRarity;
  hidden: boolean;
  is_base: boolean;
  /** Developer-created achievement set (Steam Achievement Sets). */
  set_name?: string;
  /** Steam DLC AppID a set is tied to; null/absent for base-game sets. */
  dlc_app_id?: number | null;
  /** RetroAchievements hardcore unlock (no save states or cheats). */
  hardcore?: boolean;
  /**
   * Launcher-only overlay: `unlocked` when the user marked this achievement
   * here, `locked` when the user cleared a store unlock. The store is untouched.
   */
  user_state?: AchievementUserState;
  /** Launcher-only: the store's own answer the edit is folded over. */
  store_unlocked?: boolean;
  store_progress?: number;
  store_unlock_date?: string | null;
}

/** Launcher-only achievement state, never sent to a store. */
export type AchievementUserState = "unlocked" | "locked";

/** Epic player award (a platinum trophy with the day it was earned). */
export interface EpicAchievementAward {
  awardType: string;
  unlockedDateTime: string;
  achievementSetId: string;
}

export interface EpicAchievementsData {
  achievements: EpicAchievementItem[];
  hidden: EpicAchievementItem[];
  user_unlocked: number;
  user_xp: number;
  total_achievements: number;
  total_xp: number;
  is_platinum: boolean;
  /** Xbox Mythic state (BaseGame set complete). Other stores leave it false. */
  is_mythic?: boolean;
  base_achievements?: number;
  base_unlocked?: number;
  base_xp?: number;
  base_user_xp?: number;
  /** Launcher-only: earned achievements the user marked by hand. */
  user_marked?: number;
  /** Launcher-only: store unlocks the user cleared here. */
  user_cleared?: number;
  /** Epic player awards (platinum), each with the day it was earned. */
  user_awards?: EpicAchievementAward[];
  /** Epic's share of players who completed the game. */
  platinum_rarity?: { percent?: number };
  /** Frontend-only: which source filled this page (store, local set, Steam definitions, RA). */
  data_source?: "store" | "local" | "definitions" | "ra";
  /** False when only the definitions are known, not the player's unlock state. */
  progress_known?: boolean;
}

export interface EpicAchievementSummary {
  app_name: string;
  user_unlocked: number;
  total_achievements: number;
  user_xp: number;
  total_xp: number;
  is_platinum: boolean;
  /** Xbox Mythic state; absent on stores that do not have one. */
  is_mythic?: boolean;
  supported: boolean;
  base_achievements?: number;
  base_unlocked?: number;
  /** False when only the list (metadata) is known, not the player's progress. */
  progress_known?: boolean;
}

export const epicGetAchievements = (appName: string, forceRefresh = false) =>
  invoke<EpicAchievementsData>("epic_get_achievements", { appName, forceRefresh });

/**
 * EOS-only titles publish no Epic Games Store achievement set. Their own log
 * still records each unlock; this reads it and merges the launcher's cache.
 */
export interface EpicEosLogUnlocks {
  logPath: string | null;
  unlocks: Record<string, number>;
}

export const epicEosLogUnlocks = (appName: string, title: string) =>
  invoke<EpicEosLogUnlocks>("epic_eos_log_unlocks", { appName, title });

export const epicGetAchievementsSummary = () =>
  invoke<Record<string, EpicAchievementSummary>>("epic_get_achievements_summary");

/* ---------- System requirements ---------- */

export interface SystemDetailItem {
  title: string;
  minimum?: string;
  recommended?: string;
}

export interface SystemRequirement {
  systemType: string;
  details: SystemDetailItem[];
}

export interface GameRequirementsResponse {
  supported: boolean;
  systems: SystemRequirement[];
  languages: string[];
  appName: string;
  description?: string;
  shortDescription?: string;
  tags?: string[];
}

export const epicGetSystemRequirements = (title: string, appName: string, forceRefresh = false) =>
  invoke<GameRequirementsResponse>("epic_get_system_requirements", { title, appName, forceRefresh });

/* ---------- Epic Games Launcher detection ---------- */

export interface EglDetectedGame {
  appName: string;
  title: string;
  installPath: string;
  executable: string;
  version: string;
  installSize: number;
}

export const epicDetectEglGames = () =>
  invoke<EglDetectedGame[]>("epic_detect_egl_games");

export const epicSyncEglInstalled = () =>
  invoke<number>("epic_sync_egl_installed");

/* ---------- Game management & verification ---------- */

export interface GameLocalSettings {
  appName: string;
  title: string;
  launchParameters: string;
  autoUpdate: boolean;
  highPriority: boolean;
  cloudSavesEnabled: boolean;
  lastCloudSync?: string | null;
  installSize: number;
  installPath: string;
  version: string;
  wrapper: string;
  envVars: Record<string, string>;
  savePath?: string | null;
  customSavePath?: string | null;
  detectedSavePath?: string | null;
  /** Local/cloud backups to keep for this game; 0 uses the shared Cloud setting. */
  backupRetention: number;
  /** The automatic exit backup and bulk buttons skip this game. */
  backupExcluded: boolean;
}

export interface VerifyProgressEvent {
  id: string;
  current: number;
  total: number;
  percent: number;
  speed: string;
  detail?: string;
}

export interface VerifyCompleteEvent {
  id: string;
  success: boolean;
  message: string;
}

export const epicGetGameSettings = (appName: string) =>
  invoke<GameLocalSettings>("epic_get_game_settings", { appName });

export const epicSaveGameSettings = (settings: GameLocalSettings) =>
  invoke<void>("epic_save_game_settings", { settings });

export const epicVerifyGame = (appName: string) =>
  invoke<string>("epic_verify_game", { appName });

export const epicSyncSaves = (appName: string) =>
  invoke<string>("epic_sync_saves", { appName });

export const epicCreateDesktopShortcut = (appName: string) =>
  invoke<string>("epic_create_desktop_shortcut", { appName });

/* ---------- Advanced downloads & queue ---------- */

export interface DlProgressEvent {
  id: string;
  progress: number;
  done: boolean;
  speed?: string | null;
  speedBytes?: number | null;
  diskSpeed?: string | null;
  diskBytes?: number | null;
  eta?: string | null;
  etaSeconds?: number | null;
  downloadedBytes?: number | null;
  totalBytes?: number | null;
}

export interface DlQueueStatus {
  active?: string | null;
  isPaused: boolean;
  queue: string[];
}

export const epicPauseDownload = (appName: string) =>
  invoke<string>("epic_pause_download", { appName });

export const epicResumeDownload = (appName: string) =>
  invoke<string>("epic_resume_download", { appName });

export const epicReorderQueue = (
  appName: string,
  action: "up" | "down" | "top" | "now" | "remove",
) => invoke<DlQueueStatus>("epic_reorder_queue", { appName, action });

export const epicGetQueue = () => invoke<DlQueueStatus>("epic_get_queue");

/* ---------- Add-on & DLC management ---------- */

export interface GameDlcItem {
  appId: string;
  title: string;
  installed: boolean;
  size: number;
  image?: string | null;
  downloadable?: boolean;
}

export interface GameDlcResponse {
  appName: string;
  gameTitle: string;
  dlcs: GameDlcItem[];
}

export const epicGetGameDlcs = (appName: string) =>
  invoke<GameDlcResponse>("epic_get_game_dlcs", { appName });

/* ---------- Selective install options ---------- */

export interface InstallOptionTag {
  tag: string;
  label: string;
  size: number;
  downloadSize: number;
  category: string;
  /** Selected when the options modal opens (Epic preselects Fortnite modes). */
  defaultSelected?: boolean;
  /** This row is already on disk; adding content keeps it checked. */
  installed?: boolean;
  /** Raw manifest tags behind this row. Empty for the legacy one-tag rows. */
  tags?: string[];
}

export interface GameInstallOptions {
  appName: string;
  title: string;
  baseSize: number;
  baseDownloadSize: number;
  tags: InstallOptionTag[];
  dlcs: GameDlcItem[];
  hasOptions: boolean;
  /** Raw tags of the installed copy, used to add packs without dropping one. */
  installedTags?: string[];
  /** Some required files are missing or the wrong size; run Repair. */
  needsRepair?: boolean;
}

export const epicGetInstallOptions = (appName: string) =>
  invoke<GameInstallOptions>("epic_get_install_options", { appName });

export const epicInstallWithOptions = (
  appName: string,
  installTags: string[],
  dlcAppIds: string[],
  installDir?: string | null,
) =>
  invoke<string>("epic_install_with_options", {
    appName,
    installTags,
    dlcAppIds,
    installDir: installDir || null,
  });

/* ---------- Update engine ---------- */

export interface GameUpdateInfo {
  appName: string;
  title: string;
  installedVersion: string;
  latestVersion: string;
}

export const epicCheckUpdates = () =>
  invoke<GameUpdateInfo[]>("epic_check_updates");

/* ---------- Playtime & live game status ---------- */

export interface PlaySession {
  /** Unix seconds when the session started. */
  started_at: number;
  seconds: number;
}

export interface PlaytimeRecord {
  total_seconds: number;
  session_count: number;
  last_played_timestamp?: number;
  last_played?: string;
  /** Recent sessions, oldest first. Older records have no list. */
  sessions?: PlaySession[];
}

export interface GameStatusEvent {
  id: string;
  running: boolean;
  /** True for a game that was already open when the process watch started. */
  initial?: boolean;
  sessionSeconds?: number;
  totalSeconds?: number;
  sessionCount?: number;
  lastPlayed?: string;
  lastPlayedTimestamp?: number;
}

export const epicGetPlaytimes = () =>
  invoke<Record<string, PlaytimeRecord>>("epic_get_playtimes");

/** One PC storefront that sells a game. */
export interface UpcomingStore {
  /** steam | epic | gog | xbox | itch | ea | ubisoft | battlenet | … | official */
  id: string;
  label: string;
  url: string;
}

/** One PC release in the upcoming-release calendar. */
export interface UpcomingRelease {
  id: number;
  name: string;
  coverId: string;
  /** Wide key art for the featured banner; empty when IGDB has none. */
  artworkId: string;
  url: string;
  slug: string;
  hypes: number;
  /** IGDB's own label: "Dec 10, 2026", "Dec 2026", "Q2 2027", "2027". */
  human: string;
  /** day | month | quarter | year | unknown */
  precision: string;
  year?: number | null;
  month?: number | null;
  day?: number | null;
  /** ISO date, only when the day is known. */
  date?: string | null;
  /** Unix seconds, only when the day is known. */
  timestamp?: number | null;
  /** Exact PC store links from IGDB; empty when none are known yet. */
  stores: UpcomingStore[];
}

/** Upcoming PC releases from IGDB, cached in the backend for six hours. */
export const epicUpcomingReleases = (refresh = false) =>
  invoke<UpcomingRelease[]>("epic_upcoming_releases", { refresh });

/**
 * Epic's own server-side playtime snapshot (`appName -> seconds`), including
 * hours played outside this launcher. Cached on disk for a few hours.
 */
export const epicSyncEpicPlaytimes = (force = false) =>
  invoke<Record<string, number>>("epic_sync_epic_playtimes", { force });

export const epicSetPlaytime = (
  appName: string,
  totalSeconds: number,
  lastPlayed?: string | null,
) =>
  invoke<PlaytimeRecord>("epic_set_playtime", {
    appName,
    totalSeconds,
    lastPlayed: lastPlayed ?? null,
  });

/* ---------- Download network profile ---------- */

export const epicGetNetworkProfile = () =>
  invoke<string>("epic_get_network_profile");

export const epicSetNetworkProfile = (profile: string) =>
  invoke<void>("epic_set_network_profile", { profile });

/** Caps Epic downloads in Mbit/s; 0 removes the cap. */
export const epicSetDownloadLimit = (mbps: number) =>
  invoke<void>("epic_set_download_limit", { mbps });

/* ---------- Offline mode ---------- */

export const epicGetOfflineMode = () =>
  invoke<boolean>("epic_get_offline_mode");

export const epicSetOfflineMode = (enabled: boolean) =>
  invoke<void>("epic_set_offline_mode", { enabled });

export const epicGetAutoDesktopShortcut = () =>
  invoke<boolean>("epic_get_auto_desktop_shortcut");

export const epicSetAutoDesktopShortcut = (enabled: boolean) =>
  invoke<void>("epic_set_auto_desktop_shortcut", { enabled });

/* ---------- Save backup manager ---------- */

export interface SaveBackupInfo {
  id: string;
  app_name: string;
  timestamp: number;
  formatted_date: string;
  size_bytes: number;
  file_count: number;
  save_path: string;
  /** Recognized root (`Documents`, `LocalAppData`, …) or `Absolute`. */
  save_root?: string;
  /** Path below the root, with forward slashes; empty for `Absolute`. */
  save_rel?: string;
  content_hash?: string | null;
  /** A human title carried by an imported archive. */
  title?: string | null;
  /** Machine that created the archive. */
  device?: string | null;
  /** User label such as "Before the boss". */
  label?: string | null;
  /** Pinned backups are never removed by local retention. */
  pinned?: boolean;
  /** The game key this archive was imported from, when it came from another store. */
  origin_app_name?: string | null;
  /** UNIX seconds when the archive was imported. */
  imported_at?: number | null;
}

export interface BackupPreviewFile {
  path: string;
  size: number;
}

/** A local backup described before it may overwrite the save folder. */
export interface BackupPreview {
  appName: string;
  backupId: string;
  timestamp: number;
  formattedDate: string;
  totalBytes: number;
  fileCount: number;
  files: BackupPreviewFile[];
  truncated: boolean;
  savePath: string;
  /** `logical` when rebuilt from a profile root, `absolute` for a recorded path, `detected` after a fallback scan. */
  pathSource: string;
  currentHash?: string | null;
  backupHash?: string | null;
  /** True when the backup files no longer match the recorded checksum. */
  damaged: boolean;
  sameContent: boolean;
  targetExists: boolean;
  /** Machine that created the archive and the optional user label. */
  device?: string | null;
  label?: string | null;
  /** The game key this archive was imported from, when it came from another store. */
  originAppName?: string | null;
  /** UNIX seconds when the archive was imported. */
  importedAt?: number | null;
}

export const epicBackupSave = (appName: string, savePathOverride?: string) =>
  invoke<SaveBackupInfo>("epic_backup_save", { appName, savePathOverride: savePathOverride ?? null });

export const epicSetCustomSavePath = (appName: string, savePath: string | null) =>
  invoke<void>("epic_set_custom_save_path", { appName, savePath });

export const epicListBackups = (appName: string) =>
  invoke<SaveBackupInfo[]>("epic_list_backups", { appName });

/** Writes one local backup as a portable `.efxsave` file in `folder`. */
export const epicExportBackup = (
  appName: string,
  backupId: string,
  folder: string,
  title: string,
  password?: string,
) =>
  invoke<string>("epic_export_backup", {
    appName,
    backupId,
    folder,
    title,
    password: password ?? null,
  });

/** True when a `.efxsave` file is password-protected. */
export const epicBackupArchiveEncrypted = (path: string) =>
  invoke<boolean>("epic_backup_archive_encrypted", { path });

/** Adds a portable save archive from any store to the current game. */
export const epicImportBackup = (
  appName: string,
  archive: string,
  password?: string,
  title?: string,
) =>
  invoke<SaveBackupInfo>("epic_import_backup", {
    appName,
    archive,
    password: password ?? null,
    title: title ?? null,
  });

/** Creates a backup only when the save tree changed since the newest one. */
export const epicBackupSaveIfChanged = (appName: string) =>
  invoke<SaveBackupInfo | null>("epic_backup_save_if_changed", { appName });

/** Every local backup across every game, newest first. */
export const epicListAllBackups = () =>
  invoke<SaveBackupInfo[]>("epic_list_all_backups");

/** Game keys the automatic and bulk save backups skip. */
export const epicBackupExcluded = () => invoke<string[]>("epic_backup_excluded");

/** Game keys whose Manage > Automatic Updates switch is off. */
export const epicAutoUpdateDisabled = () => invoke<string[]>("epic_auto_update_disabled");

export const epicPreviewBackup = (appName: string, backupId: string) =>
  invoke<BackupPreview>("epic_preview_backup", { appName, backupId });

/**
 * Restores a local backup. `expectedHash` is the save-tree hash the preview
 * showed; the backend refuses the restore when the folder changed since then.
 */
export const epicRestoreBackup = (
  appName: string,
  backupId: string,
  expectedHash?: string,
) =>
  invoke<string>("epic_restore_backup", {
    appName,
    backupId,
    expectedHash: expectedHash ?? null,
  });

export const epicDeleteBackup = (appName: string, backupId: string) =>
  invoke<void>("epic_delete_backup", { appName, backupId });

/** Stores a user label and the local-retention pin on one backup. */
export const epicSetBackupLabel = (
  appName: string,
  backupId: string,
  label: string | null,
  pinned: boolean,
) =>
  invoke<SaveBackupInfo>("epic_set_backup_label", {
    appName,
    backupId,
    label,
    pinned,
  });

export const epicOpenBackupFolder = (appName: string) =>
  invoke<string>("epic_open_backup_folder", { appName });

/** Opens the folder that holds every local save backup. */
export const epicOpenLocalBackupsRoot = () =>
  invoke<string>("epic_open_local_backups_root");

/** Saved local backup folder override and the folder currently in use. */
export interface LocalBackupRoot {
  configured: string;
  effective: string;
}

export const epicGetLocalBackupRoot = () =>
  invoke<LocalBackupRoot>("epic_get_local_backup_root");

export const epicSetLocalBackupDir = (path: string) =>
  invoke<LocalBackupRoot>("epic_set_local_backup_dir", { path });

/* ---------- Collections ---------- */

export const epicGetCollections = () =>
  invoke<GameCollection[]>("epic_get_collections");

export const epicReorderCollections = (ids: string[]) =>
  invoke<GameCollection[]>("epic_reorder_collections", { ids });

export const epicSaveCollection = (
  name: string,
  appNames: string[],
  id?: string | null,
  emoji?: string | null,
  kind?: CollectionKind | null,
  rules?: CollectionRules | null,
  source?: string | null,
) =>
  invoke<GameCollection>("epic_save_collection", {
    id: id ?? null,
    name,
    appNames,
    emoji: emoji ?? null,
    kind: kind ?? null,
    rules: rules ?? null,
    source: source ?? null,
  });

export const epicDeleteCollection = (id: string) =>
  invoke<void>("epic_delete_collection", { id });

export const epicSetGameCollections = (
  appName: string,
  collectionIds: string[],
) =>
  invoke<void>("epic_set_game_collections", {
    appName,
    collectionIds,
  });

export const epicImportEglCollections = () =>
  invoke<GameCollection[]>("epic_import_egl_collections");

/* ---------- HowLongToBeat (HLTB) ---------- */

export interface HltbData {
  app_name: string;
  title: string;
  supported: boolean;
  main_story?: number | null;
  main_extra?: number | null;
  completionist?: number | null;
}

export const epicGetHltb = (
  title: string,
  appName: string,
  forceRefresh = false,
  year: number | null = null,
) => invoke<HltbData>("epic_get_hltb", { title, appName, forceRefresh, year });

/** Every HLTB hit already stored on disk. No network call. */
export const epicCachedHltbTimes = () => invoke<HltbData[]>("epic_cached_hltb_times");

/** One row of the match picker's HowLongToBeat search. */
export interface HltbSearchHit {
  id: number;
  name: string;
  year?: number | null;
  dlc: boolean;
  main_story?: number | null;
  main_extra?: number | null;
  completionist?: number | null;
}

export const epicSearchHltb = (title: string) =>
  invoke<HltbSearchHit[]>("epic_search_hltb", { title });

/** Stores a hand-picked entry and answers with the lengths the page paints. */
export const epicSetHltbMatch = (appName: string, title: string, pick: HltbSearchHit) =>
  invoke<HltbData>("epic_set_hltb_match", { appName, title, pick });

export const epicClearHltbMatch = (appName: string) =>
  invoke<void>("epic_clear_hltb_match", { appName });

/* ---------- Critic scores (OpenCritic / Metacritic) ---------- */

export interface CriticData {
  app_name: string;
  title: string;
  supported: boolean;
  opencritic_score?: number | null;
  opencritic_url?: string | null;
  metacritic_score?: number | null;
  metacritic_url?: string | null;
  igdb_score?: number | null;
  tier?: "Mighty" | "Strong" | "Fair" | "Weak" | null;
}

export const epicGetCritic = (
  title: string,
  appName: string,
  forceRefresh = false,
  year: number | null = null,
) => invoke<CriticData>("epic_get_critic", { title, appName, forceRefresh, year });

/** One row per game whose score is already stored on disk. No network call. */
export interface CachedCriticScore {
  app_name: string;
  title: string;
  score: number;
}

export const epicCachedCriticScores = () =>
  invoke<CachedCriticScore[]>("epic_cached_critic_scores");

/** Wikipedia fallback text; `supported: false` means "checked, nothing found". */
export interface WikiAbout {
  supported: boolean;
  description: string;
}

/** Wikipedia lead in the launcher language (English when that wiki has none). */
export const epicGetWikiAbout = (title: string, appName: string, lang: string, forceRefresh = false) =>
  invoke<WikiAbout>("epic_get_wiki_about", { title, appName, lang, forceRefresh });

/* ---------- SteamGridDB API v2 ---------- */

export interface SteamGridAuthor {
  name?: string | null;
  steam64?: string | null;
  avatar?: string | null;
}

export interface SteamGridImage {
  id: number;
  score: number;
  style?: string | null;
  width?: number | null;
  height?: number | null;
  nsfw?: boolean | null;
  humor?: boolean | null;
  epilepsy?: boolean | null;
  url: string;
  thumb?: string | null;
  author?: SteamGridAuthor | null;
}

export interface SteamGridGame {
  id: number;
  name: string;
  types: string[];
  verified?: boolean | null;
  /** True when this row was resolved from the Steam app id, not the name search. */
  matchedSteam?: boolean;
}

export const epicGetSteamGridKey = () =>
  invoke<string | null>("epic_get_steamgrid_key");

export const epicSetSteamGridKey = (apiKey: string) =>
  invoke<void>("epic_set_steamgrid_key", { apiKey });

export const epicTestSteamGridKey = (apiKey: string) =>
  invoke<boolean>("epic_test_steamgrid_key", { apiKey });

export const epicSearchSteamGrid = (term: string, steamAppId?: string | null) =>
  invoke<SteamGridGame[]>("epic_search_steamgrid", { term, steamAppId: steamAppId ?? null });

export const epicGetSteamGridCovers = (
  gameId: number,
  assetType?: "grids" | "heroes" | "logos",
  styles?: string,
  dimensions?: string,
) =>
  invoke<SteamGridImage[]>("epic_get_steamgrid_covers", {
    gameId,
    assetType: assetType ?? null,
    styles: styles ?? null,
    dimensions: dimensions ?? null,
  });

/* ---------- Player profile & achievements ---------- */

export interface ProfileGameRecord {
  sandbox_id: string;
  app_name: string;
  app_title: string;
  cover: string | null;
  total_unlocked: number;
  total_achievements: number;
  total_xp: number;
  total_product_xp: number;
  is_platinum: boolean;
  unlocked_percent: number;
  last_unlocked_date: string | null;
  /** Backend may still send this. The profile list does not show it. */
  set_label?: string;
  /** False when the row knows the set size but not this player's progress. */
  progress_known?: boolean;
}

export interface EpicPlayerProfile {
  account_id: string;
  display_name: string;
  total_xp: number;
  total_unlocked: number;
  platinum_count: number;
  games_count: number;
  games: ProfileGameRecord[];
  last_updated: number;
}

export const epicGetPlayerProfile = (forceRefresh = false) =>
  invoke<EpicPlayerProfile>("epic_get_player_profile", { forceRefresh });

/* ---------- Screenshots ---------- */

export interface GameScreenshotItem {
  id: string;
  file_path: string;
  file_name: string;
  date_str: string;
  timestamp: number;
  size_bytes: number;
  size_str: string;
  data_url: string;
  /** Retained for the wire format; originals load per file when a viewer asks. */
  full_data_url: string;
  game_title?: string;
  /** A file another client owns (Steam userdata, Ubisoft Connect). */
  read_only?: boolean;
}

export const epicGetGameScreenshots = (appName: string, title: string) =>
  invoke<GameScreenshotItem[]>("epic_get_game_screenshots", { appName, title });

export const epicGetAllScreenshots = (scanId = 0) =>
  invoke<GameScreenshotItem[]>("epic_get_all_screenshots", { scanId });

/** Full-resolution data URL for one screenshot, read only when a viewer asks. */
export const epicGetScreenshotFullData = (filePath: string) =>
  invoke<string>("epic_get_screenshot_full_data", { filePath });

/** Caches a preview the WebView built for a format GDI+ cannot read. */
export const epicSaveScreenshotPreview = (filePath: string, dataUrl: string) =>
  invoke<boolean>("epic_save_screenshot_preview", { filePath, dataUrl });

export const epicDeleteGameScreenshot = (filePath: string) =>
  invoke<boolean>("epic_delete_game_screenshot", { filePath });

/** Writes an edited copy (or replaces the original PNG) and returns the path. */
export const epicSaveEditedScreenshot = (filePath: string, dataUrl: string, replace: boolean) =>
  invoke<string>("epic_save_edited_screenshot", { filePath, dataUrl, replace });

/** Posts a screenshot to the user's own Discord webhook. */
export const screenshotShareDiscord = (input: {
  webhook: string;
  filePath: string | null;
  dataUrl: string | null;
  fileName: string;
  message: string;
}) => invoke<void>("screenshot_share_discord", input);

/** The webhook's own name, and proof that the URL works before it is stored. */
export const screenshotWebhookInfo = (webhook: string) =>
  invoke<string>("screenshot_webhook_info", { webhook });

export interface ProfileClip {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

export interface ProfileScreenshotResult {
  filePath: string;
  fileName: string;
  dataUrl: string;
}

/** Captures a clean screenshot of the profile page via WebView2's CDP interface. */
export const captureProfileScreenshot = (
  clip?: ProfileClip | null,
  targetDir?: string | null,
  saveToFile = true,
  includeDataUrl = false,
) =>
  invoke<ProfileScreenshotResult>("capture_profile_screenshot", {
    clip,
    targetDir: targetDir || null,
    saveToFile,
    includeDataUrl,
  });

export const getProfileScreenshotsDir = (customDir?: string | null) =>
  invoke<string>("get_profile_screenshots_dir", { customDir: customDir || null });

export const openProfileScreenshotsFolder = (customDir?: string | null) =>
  invoke<void>("open_profile_screenshots_folder", { customDir: customDir || null });

/* ---------- Game clips (MJPEG AVI recorder) ---------- */

export interface ClipStatus {
  running: boolean;
  seconds: number;
  frames: number;
  fps: number;
  path: string;
  error: string;
}

export interface ClipItem {
  path: string;
  name: string;
  sizeBytes: number;
  dateStr: string;
  seconds: number;
}

export const clipStatus = () => invoke<ClipStatus>("clip_status");
export const clipStart = () => invoke<void>("clip_start");
export const clipStop = () => invoke<void>("clip_stop");
export const clipSetHotkey = (vkey: number) => invoke<void>("clip_set_hotkey", { vkey });
export const clipSetOptions = (options: { fps?: number; quality?: number; maxSecs?: number; height?: number }) =>
  invoke<void>("clip_set_options", options);
export const clipList = () => invoke<ClipItem[]>("clip_list");
/** The clip's first frame as a JPEG data URL; null when it cannot be read. */
export const clipThumbnail = (path: string) => invoke<string | null>("clip_thumbnail", { path });
/** One frame at a time inside a clip, for the trim strip. */
export const clipFrame = (path: string, seconds: number) =>
  invoke<string | null>("clip_frame", { path, seconds });
/** Cuts a clip to a range, into a new file next to it. */
export const clipTrim = (path: string, startSecs: number, endSecs: number) =>
  invoke<ClipItem>("clip_trim", { path, startSecs, endSecs });
/** Puts clips together, in the order given. */
export const clipJoin = (paths: string[]) => invoke<ClipItem>("clip_join", { paths });
/** Sends a range of a clip to a Discord webhook; resolves with the bytes sent.
 *  `endSecs <= 0` sends the whole file. */
export const clipShareDiscord = (
  webhook: string,
  path: string,
  startSecs: number,
  endSecs: number,
  message: string,
) => invoke<number>("clip_share_discord", { webhook, path, startSecs, endSecs, message });
export const clipDelete = (path: string) => invoke<boolean>("clip_delete", { path });
export const clipFolderPath = () => invoke<string>("clip_folder_path");

export const epicOpenGameScreenshotsFolder = (appName: string, title: string) =>
  invoke<void>("epic_open_game_screenshots_folder", { appName, title });

export const epicSetScreenshotHotkey = (vkey: number) =>
  invoke<void>("epic_set_screenshot_hotkey", { vkey });

/** Games with capture turned off; the F12 listener reads the stored list. */
export const epicSetScreenshotDisabledGames = (games: string[]) =>
  invoke<void>("epic_set_screenshot_disabled_games", { games });

export const epicGetScreenshotDisabledGames = () =>
  invoke<string[]>("epic_get_screenshot_disabled_games");

/** Effective screenshots root (configured folder, or the default Pictures path). */
export const epicGetScreenshotDir = () =>
  invoke<string>("epic_get_screenshot_dir");

/** Every folder the gallery scans, for the settings row that lists them. */
export const epicGetScreenshotScanRoots = () =>
  invoke<string[]>("screenshot_scan_roots");

/** Adds a folder to the gallery's read list and returns the new list. */
export const epicAddScreenshotRoot = (path: string) =>
  invoke<string[]>("epic_add_screenshot_root", { path });

/** Removes a folder from the gallery's read list and returns the new list. */
export const epicRemoveScreenshotRoot = (path: string) =>
  invoke<string[]>("epic_remove_screenshot_root", { path });

/** Whether the gallery also walks the store folders (default on). */
export const epicGetScreenshotScanAll = () =>
  invoke<boolean>("epic_get_screenshot_scan_all");

export const epicSetScreenshotScanAll = (scanAll: boolean) =>
  invoke<void>("epic_set_screenshot_scan_all", { scanAll });

/** Whether the gallery walks nested subfolders (default on). */
export const epicGetScreenshotScanSubfolders = () =>
  invoke<boolean>("epic_get_screenshot_subfolders");

export const epicSetScreenshotScanSubfolders = (enabled: boolean) =>
  invoke<void>("epic_set_screenshot_subfolders", { enabled });

/** Files and bytes currently stored in the screenshots root (move confirmation). */
export interface ScreenshotMoveInfo {
  count: number;
  bytes: number;
  dir: string;
}

/** Outcome of a screenshots root change. */
export interface ScreenshotDirResult {
  dir: string;
  moved: number;
  skipped: number;
}

/** Saves the screenshots root; null restores the default. `moveExisting` moves the old files in. */
export const epicSetScreenshotDir = (path: string | null, moveExisting = false) =>
  invoke<ScreenshotDirResult>("epic_set_screenshot_dir", { path, moveExisting });

/** Stats for the "move existing screenshots?" confirmation. */
export const epicGetScreenshotMoveInfo = () =>
  invoke<ScreenshotMoveInfo>("epic_get_screenshot_move_info");

/** Opens the screenshots root in Explorer, creating it when missing. */
export const epicOpenScreenshotDir = () =>
  invoke<string>("epic_open_screenshot_dir");

export const epicReplaceScreenshotWithCompressed = (
  originalPath: string,
  compressedBase64: string,
  newExt: string
) =>
  invoke<GameScreenshotItem>("epic_replace_screenshot_with_compressed", {
    originalPath,
    compressedBase64,
    newExt,
  });

/* ---------- Move game files ---------- */

export interface SystemDriveInfo {
  letter: string;
  label: string;
  total_bytes: number;
  available_bytes: number;
  is_ssd?: boolean | null;
}

export interface MoveGameProgress {
  id: string;
  stage: "preparing" | "moving" | "verifying" | "cleaning" | "complete" | "failed";
  percent: number;
  copied_bytes: number;
  total_bytes: number;
  speed: string;
  eta: string;
  current_file: string;
  files_copied: number;
  total_files: number;
}

export interface MoveGameResult {
  success: boolean;
  new_path: string;
  message: string;
}

export const epicGetSystemDrives = () =>
  invoke<SystemDriveInfo[]>("epic_get_system_drives");

export const epicSelectFolderDialog = (defaultPath?: string | null, title?: string | null) =>
  invoke<string | null>("epic_select_folder_dialog", { defaultPath: defaultPath ?? null, title: title ?? null });

export const epicMoveGame = (appName: string, targetBasePath: string) =>
  invoke<MoveGameResult>("epic_move_game", { appName, targetBasePath });

export const epicCancelMoveGame = (appName: string) =>
  invoke<boolean>("epic_cancel_move_game", { appName });

/* ---------- Cloud Save Backup (WebDAV & Google Drive) ---------- */

export type CloudBackupProvider = "none" | "folder" | "webdav" | "google_drive" | "rclone";

export interface CloudBackupSettings {
  enabled: boolean;
  provider: CloudBackupProvider;
  autoSyncOnGameExit: boolean;
  /** Queries the provider for a newer archive before a game starts. */
  checkBeforeLaunch?: boolean;
  retentionCount: number;
  localBackupDaily: boolean;
  lastLocalBackup?: number | null;
  profileDailyUpload: boolean;
  lastProfileUpload?: number | null;
  folderPath: string;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  webdavAllowInvalidCert: boolean;
  rcloneRemote: string;
  gdriveClientId?: string | null;
  gdriveClientSecret?: string | null;
  gdriveFolderId?: string | null;
  gdriveUserEmail?: string | null;
  gdriveRefreshToken?: string | null;
  lastSyncTime?: number | null;
  /** When the provider was last tested and whether it passed. */
  lastTestAt?: number | null;
  lastTestOk?: boolean | null;
}

export interface CloudBackupEntry {
  backupId: string;
  appName: string;
  timestamp: number;
  formattedDate: string;
  sizeBytes: number;
  fileCount: number;
  sha256: string;
  provider: string;
  remoteId: string;
}

/** A sync folder already on this machine, offered as a one-click choice. */
export interface CloudFolderSuggestion {
  client: string;
  path: string;
}

export interface ProfileRestoreResult {
  filesRestored: number;
  localStorage: Record<string, string>;
  safetyArchive: string;
}

export const profileExport = (
  folder: string,
  localStorage: Record<string, string>,
  password?: string,
) =>
  invoke<string>("profile_export", { folder, localStorage, password: password ?? null });

export const profileImport = (path: string, password?: string) =>
  invoke<ProfileRestoreResult>("profile_import", { path, password: password ?? null });

/** True when the picked profile is encrypted; the UI asks for a password then. */
export const profileArchiveEncrypted = (path: string) =>
  invoke<boolean>("profile_archive_encrypted", { path });

export const profileCloudUpload = (localStorage: Record<string, string>) =>
  invoke<CloudBackupEntry>("profile_cloud_upload", { localStorage });

export const profileCloudList = () => invoke<CloudBackupEntry[]>("profile_cloud_list");

export const profileCloudRestore = (remoteId: string, backupId: string) =>
  invoke<ProfileRestoreResult>("profile_cloud_restore", { remoteId, backupId });

export const cloudBackupGetSettings = () =>
  invoke<CloudBackupSettings>("cloud_backup_get_settings");

export const cloudBackupSaveSettings = (settings: CloudBackupSettings) =>
  invoke<void>("cloud_backup_save_settings", { settings });

export const cloudBackupOpenFolder = () => invoke<void>("cloud_backup_open_folder");

/** Sync folders (OneDrive, Dropbox, MEGA, ...) already present on this PC. */
export const cloudBackupSuggestFolders = () =>
  invoke<CloudFolderSuggestion[]>("cloud_backup_suggest_folders");

export const cloudBackupRemoteHash = (remoteId: string, backupId: string) =>
  invoke<string | null>("cloud_backup_remote_hash", { remoteId, backupId });

export interface CloudArchiveVerify {
  intact: boolean;
  hashChecked: boolean;
  fileCount: number;
  sizeBytes: number;
  archiveSize: number;
}

/** Downloads one cloud archive and checks its save tree against its checksum. */
export const cloudBackupVerifyArchive = (remoteId: string, backupId: string) =>
  invoke<CloudArchiveVerify>("cloud_backup_verify_archive", { remoteId, backupId });

export const cloudBackupRcloneRemotes = () => invoke<string[]>("cloud_backup_rclone_remotes");

/** One folder with the launcher profile and every game's newest save. */
export interface MigrationExport {
  folder: string;
  games: number;
  profile: string;
}

export interface MigrationImport {
  games: number;
  profileRestored: boolean;
  localStorage: Record<string, string>;
}

export const cloudBackupExportMigration = (
  folder: string,
  localStorage: Record<string, string>,
  password?: string,
  titles?: Record<string, string>,
) =>
  invoke<MigrationExport>("cloud_backup_export_migration", {
    folder,
    localStorage,
    password: password ?? null,
    titles: titles ?? {},
  });

export const cloudBackupImportMigration = (folder: string, password?: string) =>
  invoke<MigrationImport>("cloud_backup_import_migration", {
    folder,
    password: password ?? null,
  });

export const cloudBackupTestConnection = (settings: CloudBackupSettings) =>
  invoke<string>("cloud_backup_test_connection", { settings });

export const cloudBackupStartGdriveAuth = () =>
  invoke<string>("cloud_backup_start_gdrive_auth");

export const cloudBackupDisconnectGdrive = () =>
  invoke<void>("cloud_backup_disconnect_gdrive");

export const cloudBackupUploadGame = (appName: string, backupId?: string) =>
  invoke<CloudBackupEntry>("cloud_backup_upload_game", { appName, backupId: backupId ?? null });

export const cloudBackupListGame = (appName: string) =>
  invoke<CloudBackupEntry[]>("cloud_backup_list_game", { appName });

export const cloudBackupDownloadGame = (appName: string, remoteId: string, backupId: string) =>
  invoke<string>("cloud_backup_download_game", { appName, remoteId, backupId });

export interface RestorePreviewFile {
  path: string;
  size: number;
}

/** A downloaded cloud archive described before it is allowed to overwrite. */
export interface RestorePreview {
  token: string;
  appName: string;
  backupId: string;
  timestamp: number;
  formattedDate: string;
  totalBytes: number;
  fileCount: number;
  files: RestorePreviewFile[];
  truncated: boolean;
  savePath: string;
  currentHash: string;
  expiresAt: number;
  /** Machine that created the archive and the optional user label. */
  device?: string | null;
  label?: string | null;
}

export const cloudBackupPreviewGame = (appName: string, remoteId: string, backupId: string) =>
  invoke<RestorePreview>("cloud_backup_preview_game", { appName, remoteId, backupId });

export const cloudBackupApplyRestore = (token: string) =>
  invoke<string>("cloud_backup_apply_restore", { token });

export const cloudBackupCancelRestore = (token: string) =>
  invoke<void>("cloud_backup_cancel_restore", { token });

export const cloudBackupDeleteRemote = (remoteId: string) =>
  invoke<void>("cloud_backup_delete_remote", { remoteId });
