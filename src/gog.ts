import { invoke } from "@tauri-apps/api/core";
import { blockedOffline } from "./core/offline";
import type { LibraryItem } from "./core/types";
import type { CollectionImport, EpicAchievementSummary, EpicAchievementsData, GameRequirementsResponse } from "./epic";
import { t } from "./i18n";

export interface GogAuthStatus {
  logged_in: boolean;
  user_id: string | null;
  username: string | null;
}

export interface GogGameSummary {
  game_id: string;
  title: string;
  developer: string | null;
  publisher: string | null;
  is_installed: boolean;
  install_path: string | null;
  install_size: number;
  version: string | null;
  cover_url: string | null;
  hero_url: string | null;
  description: string | null;
  cloud_saves_supported: boolean;
  dlc_count: number;
}

export interface GogCachedLibrary {
  account: string | null;
  account_id: string | null;
  games: GogGameSummary[];
}

export const GOG_LOGIN_URL =
  "https://auth.gog.com/auth?client_id=46899977096215655&redirect_uri=https%3A%2F%2Fembed.gog.com%2Fon_login_success%3Forigin%3Dclient&response_type=code&layout=client2";

export async function gogAuthStatus(): Promise<GogAuthStatus> {
  return invoke<GogAuthStatus>("gog_auth_status");
}

export async function gogAuthCode(code: string): Promise<GogAuthStatus> {
  return invoke<GogAuthStatus>("gog_auth_code", { code });
}

export async function gogLogout(): Promise<void> {
  return invoke<void>("gog_logout");
}

export async function gogCachedLibrary(): Promise<GogCachedLibrary> {
  return invoke<GogCachedLibrary>("gog_cached_library");
}

export async function gogListGames(): Promise<GogGameSummary[]> {
  return invoke<GogGameSummary[]>("gog_list_games");
}

/** Download and installed size of the newest public build, when GOG has one. */
/** An unfinished GOG transfer saved across a launcher restart. */
export interface GogResumableTransfer {
  gameId: string;
  installPath: string;
  language: string | null;
  withDlcs: boolean;
  dlcIds: string[];
  /** True when the record continues an update of an installed game. */
  isUpdate: boolean;
  startedAt: number;
  /** Overall bytes already displayed, carried across resumes. */
  doneBytes: number;
  totalBytes: number;
}

export const gogResumableDownloads = () =>
  invoke<GogResumableTransfer[]>("gog_resumable_downloads");

export const gogResumeInstall = (gameId: string) =>
  invoke<void>("gog_resume_install", { gameId });

export const gogClearResumable = (gameId: string) =>
  invoke<void>("gog_clear_resumable", { gameId });

/** One save location in a game's GOG cloud storage. */
export interface GogCloudLocation {
  name: string;
  path: string | null;
  fileCount: number;
  lastModified: string | null;
}

export interface GogCloudSaves {
  available: boolean;
  locations: GogCloudLocation[];
}

export interface GogCloudRestoreResult {
  restored: number;
  path: string;
}

export const gogCloudSaves = (gameId: string) =>
  invoke<GogCloudSaves>("gog_cloud_saves", {
    gameId: gameId.replace(/^gog::/, ""),
  });

export const gogCloudRestore = (gameId: string, location: string) =>
  invoke<GogCloudRestoreResult>("gog_cloud_restore", {
    gameId: gameId.replace(/^gog::/, ""),
    location,
  });

export const gogCloudUpload = (gameId: string, location: string) =>
  invoke<void>("gog_cloud_upload", {
    gameId: gameId.replace(/^gog::/, ""),
    location,
  });

/** One add-on of a GOG game, as the drawer's Add-ons tab lists it. */
export interface GogDlcInfo {
  gameId: string;
  title: string;
  owned: boolean;
  installable: boolean;
  downloadBytes: number;
  diskBytes: number;
}

export async function gogGetGameDlcs(gameId: string): Promise<GogDlcInfo[]> {
  return invoke<GogDlcInfo[]>("gog_get_game_dlcs", {
    gameId: gameId.replace(/^gog::/, ""),
  });
}

export interface GogInstallSize {
  downloadBytes: number;
  diskBytes: number;
  /** Language codes the build ships, `en-US` first. */
  languages: string[];
}

export async function gogInstallSize(gameId: string, language?: string): Promise<GogInstallSize | null> {
  return invoke<GogInstallSize | null>("gog_install_size", {
    gameId: gameId.replace(/^gog::/, ""),
    language: language ?? null,
  });
}

export async function gogInstallGame(
  gameId: string,
  installPath?: string,
  language?: string,
  options?: { withDlcs?: boolean; dlcIds?: string[] },
): Promise<void> {
  // Downloads need the network; offline mode says no before any UI spins up.
  if (blockedOffline(t("net.whatDownload"))) return;
  return invoke<void>("gog_install_game", {
    gameId,
    installPath: installPath ?? null,
    language: language ?? null,
    withDlcs: options?.withDlcs ?? null,
    dlcIds: options?.dlcIds ?? null,
  });
}

export async function gogCancelDownload(gameId: string): Promise<void> {
  return invoke<void>("gog_cancel_download", { gameId });
}

export async function gogPauseDownload(gameId: string): Promise<string> {
  return invoke<string>("gog_pause_download", { gameId });
}

export async function gogResumeDownload(gameId: string): Promise<string> {
  return invoke<string>("gog_resume_download", { gameId });
}

export async function gogLaunchGame(gameId: string): Promise<string> {
  return invoke<string>("gog_launch_game", { gameId });
}

export async function gogStopGame(gameId: string): Promise<string> {
  return invoke<string>("gog_stop_game", { gameId });
}

export async function gogUninstallGame(gameId: string): Promise<string> {
  return invoke<string>("gog_uninstall_game", { gameId });
}

export async function gogImportGame(gameId: string, installPath: string): Promise<GogGameSummary> {
  return invoke<GogGameSummary>("gog_import_game", { gameId, installPath });
}

export async function gogVerifyGame(gameId: string): Promise<void> {
  return invoke<void>("gog_verify_game", { gameId });
}

/** Moves an installed GOG folder and points the GOG install record at it. */
export const gogMoveGame = (appName: string, targetBasePath: string) =>
  invoke<import("./epic-commands").MoveGameResult>("gog_move_game", {
    appName,
    targetBasePath,
  });

export interface GogGameDetails {
  game_id: string;
  title: string;
  description: string | null;
  developer: string | null;
  publisher: string | null;
  cover_url: string | null;
  hero_url: string | null;
  slug: string | null;
  screenshots: string[];
  requirements?: GameRequirementsResponse | null;
}

export async function gogGetGameDetails(gameId: string): Promise<GogGameDetails> {
  return invoke<GogGameDetails>("gog_get_game_details", { gameId });
}

export async function gogGetAchievements(
  gameId: string,
  forceRefresh = false,
): Promise<EpicAchievementsData> {
  return invoke<EpicAchievementsData>("gog_get_achievements", { gameId, forceRefresh });
}

export async function gogGetAchievementsSummary(): Promise<Record<string, EpicAchievementSummary>> {
  return invoke<Record<string, EpicAchievementSummary>>("gog_get_achievements_summary");
}

export async function gogSyncAchievements(): Promise<Record<string, EpicAchievementSummary>> {
  return invoke<Record<string, EpicAchievementSummary>>("gog_sync_achievements");
}

export async function gogGetSystemRequirements(gameId: string): Promise<GameRequirementsResponse> {
  return invoke<GameRequirementsResponse>("gog_get_system_requirements", { gameId });
}

/** Save folder detected from the GOG catalog title and install path. */
export const gogSavePath = (gameId: string) =>
  invoke<string | null>("gog_save_path", { gameId });

/** Convert a raw GOG summary into the unified LibraryItem format. */
export function gogToLibraryItem(g: GogGameSummary): LibraryItem {
  return {
    key: `gog::${g.game_id}`,
    source: "gog",
    id: g.game_id,
    title: g.title,
    developer: g.developer || g.publisher || "",
    version: g.version || "1.0",
    installedVersion: g.is_installed ? g.version : null,
    installed: g.is_installed,
    installPath: g.install_path,
    installSize: g.install_size,
    coverUrl: g.cover_url || null,
    heroUrl: g.hero_url || g.cover_url || null,
    description: g.description || "",
    updateAvailable: false,
    cloudSavesSupported: g.cloud_saves_supported,
    dlcCount: g.dlc_count,
  };
}

export interface SavedGogAccount {
  user_id: string;
  username: string;
  last_used: number;
  is_active: boolean;
  game_count: number | null;
  avatar_url: string | null;
}

export const gogGetSavedAccounts = () =>
  invoke<SavedGogAccount[]>("gog_get_saved_accounts");

export const gogSwitchAccount = (userId: string) =>
  invoke<SavedGogAccount>("gog_switch_account", { userId });

export const gogRemoveSavedAccount = (userId: string) =>
  invoke<void>("gog_remove_saved_account", { userId });

/** One game entry GOG Galaxy reports as installed (registry scan). */
export interface GalaxyDetectedGame {
  gameId: string;
  title: string;
  installPath: string;
  version: string;
  buildId: string;
  executable: string;
}

export const gogDetectGalaxyGames = () =>
  invoke<GalaxyDetectedGame[]>("gog_detect_galaxy_games");

export const gogSyncGalaxyInstalled = () =>
  invoke<number>("gog_sync_galaxy_installed");

/** Update state for one installed GOG game (installed build vs. latest build). */
export interface GogUpdateInfo {
  gameId: string;
  installedBuildId: string;
  latestBuildId: string;
  latestVersion: string;
  datePublished: string;
}

export const gogCheckUpdates = (force = false) =>
  invoke<GogUpdateInfo[]>("gog_check_updates", { force });

/** One playtime row read from GOG Galaxy's local database. */
export interface GalaxyPlaytimeEntry {
  gameId: string;
  seconds: number;
}

export const gogSyncPlaytime = (userId?: string | null) =>
  invoke<GalaxyPlaytimeEntry[]>("gog_sync_playtime", { userId: userId ?? null });

/** GOG install folder from Settings → Downloads (empty = the default). */
export const gogGetInstallDir = () => invoke<string | null>("gog_get_install_dir");

export const gogSetInstallDir = (path: string | null) =>
  invoke<void>("gog_set_install_dir", { path });

/** Fallback GOG install folder: `%USERPROFILE%\Games\GOG`. */
export const gogDefaultInstallDir = () => invoke<string>("gog_default_install_dir");

/**
 * Imports the user's GOG Galaxy tags as collections (read-only) and returns
 * the merged collection list plus the games Galaxy had hidden.
 */
export const gogImportGalaxyTags = () =>
  invoke<CollectionImport>("gog_import_galaxy_tags");
