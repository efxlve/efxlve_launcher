/**
 * DRM launchers other than Steam: EA App, Ubisoft Connect, Xbox and Battle.net.
 *
 * Linking an account imports the catalog that client already cached, the same
 * way GOG Galaxy's plugins do. Play hands the game back to that client.
 */

import { invoke } from "@tauri-apps/api/core";
import type { GameSource, LibraryItem } from "./core/types";

export type CompanionStore = "ea" | "ubisoft" | "xbox" | "battlenet" | "riot" | "rockstar";

/** Product name of one companion client, for status text and toasts. */
export function companionBrand(store: CompanionStore): string {
  if (store === "ea") return "EA App";
  if (store === "ubisoft") return "Ubisoft Connect";
  if (store === "xbox") return "Xbox";
  if (store === "riot") return "Riot Client";
  if (store === "rockstar") return "Rockstar Games";
  return "Battle.net";
}

export interface CompanionGame {
  store: CompanionStore;
  id: string;
  name: string;
  installPath: string;
  installed: boolean;
  coverUrl: string;
  heroUrl: string;
  storeId: string;
  /** Store description from the owned catalog; empty when the client has none. */
  description: string;
  /** Studio from the store page or the client's own catalog. */
  developer: string;
  /** True while the client is still downloading this game. */
  downloading: boolean;
  /** A launcher-managed EA install whose live build is newer than the files. */
  updateAvailable?: boolean;
  /** Bytes the client has written under its download folder. */
  downloadBytes: number;
  /** Total transfer size, or 0 when the client does not expose it. */
  downloadTotal: number;
  /** Bulk achievement progress from the account's own service (Xbox). */
  achievementsUnlocked: number;
  achievementsTotal: number;
  achievementsXp: number;
  achievementsTotalXp: number;
  /** True when Xbox reports the account's Mythic state for this title. */
  isMythic: boolean;
  /** Store page id of an Xbox title, empty when the store answers none. */
  productId: string;
  /** True while the public Game Pass catalog lists this Xbox title. */
  gamePass: boolean;
  /** False when the cached catalog was missing or stale and needs a refresh. */
  gamePassChecked: boolean;
  /** What the signed-in Store account can do with this title right now. */
  access: CompanionAccess;
}

/**
 * Store-side access to one companion title. `unknown` keeps the normal install
 * button: a cache that failed to answer is not proof of no purchase.
 */
export type CompanionAccess = "owned" | "gamePass" | "none" | "unknown";

export interface CompanionAccount {
  store: CompanionStore;
  name: string;
}

export interface CompanionStoreStatus {
  store: CompanionStore;
  clientInstalled: boolean;
  accountName: string;
  linked: boolean;
  needsLogin: boolean;
  gameCount: number;
}

export interface CompanionSyncReport {
  updated: boolean;
  count: number;
  needsLogin: boolean;
}

export interface CompanionPlaytimeRow {
  id: string;
  totalSeconds: number;
}

export interface CompanionCoverHit {
  store: CompanionStore;
  id: string;
  coverUrl: string;
  heroUrl: string;
  /** Studio resolved by the same match; empty when nothing matched. */
  developer: string;
}

export const companionLibrary = () => invoke<CompanionGame[]>("companion_library");

export const companionStoreStatus = () => invoke<CompanionStoreStatus[]>("companion_store_status");

/** Refresh a linked account from its own service (Ubisoft has a session). */
export const companionSync = (store: CompanionStore) =>
  invoke<CompanionSyncReport>("companion_sync", { store });

/**
 * True when Battle.net has to revisit its account page before the shop is
 * useful: that page is the only place its owned list can be read from.
 */
export const companionBnetNeedsImport = () => invoke<boolean>("companion_bnet_needs_import");

/** One owned base game read straight from Ubisoft's Demux service. */
export interface UbiDirectGame {
  productId: number;
  uplayId: number;
  name: string;
  installable: boolean;
  manifest: string;
}

export interface UbiDirectProbe {
  account: string;
  total: number;
  installable: number;
  games: UbiDirectGame[];
}

/** The manifest summary shown before a direct install starts. */
export interface UbiDirectPlan {
  productId: number;
  name: string;
  manifest: string;
  installDir: string;
  files: number;
  slices: number;
  bytes: number;
  downloadBytes: number;
  clientOnly: boolean;
  compression: string;
  sliceLayout: string;
}

export interface UbiDirectProgress {
  productId: number;
  doneBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  etaSeconds: number;
  filesDone: number;
  totalFiles: number;
  file: string;
}

export interface UbiDirectSummary {
  productId: number;
  name: string;
  installDir: string;
  files: number;
  bytes: number;
  skippedFiles: number;
}

export interface UbiDirectStatus {
  enabled: boolean;
}

/** Whether new Ubisoft installs use the launcher's direct CDN path. */
export const ubiDirectStatus = () => invoke<UbiDirectStatus>("ubi_direct_status");

/** A transient Ubisoft socket reset, not an error worth showing the user. */
export function isTransientUbisoftError(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("closed service connection") ||
    text.includes("ubisoft closed the connection") ||
    text.includes("peer closed connection") ||
    text.includes("unexpectedeof") ||
    text.includes("unexpected end of file") ||
    text.includes("connection reset") ||
    text.includes("broken pipe") ||
    text.includes("early eof") ||
    text.includes("timed out waiting for a demux response")
  );
}

export const ubiDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("ubi_direct_set_enabled", { enabled });

/** Saved Ubisoft base folder, or null when the default is used. */
export const ubiInstallDir = () => invoke<string | null>("ubi_install_dir");

/** `<home>/Games/Ubisoft`, the default Ubisoft base folder. */
export const ubiDefaultInstallDir = () => invoke<string>("ubi_default_install_dir");

export const ubiSetInstallDir = (path: string) =>
  invoke<void>("ubi_set_install_dir", { path });

/** Owned games and their manifest ids, with no Ubisoft Connect process. */
export const ubiDirectProbe = () => invoke<UbiDirectProbe>("ubi_direct_probe");

/** Reads the manifest and reports size/layout without writing files. */
export const ubiDirectPlan = (productId: number, path?: string) =>
  invoke<UbiDirectPlan>("ubi_direct_plan", { productId, path });

/** Starts the direct CDN install; progress arrives as `ubi-direct-progress`. */
export const ubiDirectInstall = (productId: number, path?: string) =>
  invoke<void>("ubi_direct_install", { productId, path });

/** Starts a game the launcher installed, without Ubisoft Connect. */
export const ubiDirectLaunch = (productId: number) =>
  invoke<void>("ubi_direct_launch", { productId });

/** Removes a direct install; `deleteFiles` also removes the game folder. */
export const ubiDirectUninstall = (productId: number, deleteFiles = true) =>
  invoke<void>("ubi_direct_uninstall", { productId, deleteFiles });

/** Stops a running direct install; the partial file is kept for resume. */
export const ubiDirectCancel = (productId: number) =>
  invoke<void>("ubi_direct_cancel", { productId });

export interface UbiDirectVerifyReport {
  files: number;
  checked: number;
  missing: number;
  corrupt: number;
  repaired: number;
  badFiles: string[];
}

/** Checks a direct install against its manifest; repair re-downloads failures. */
export const ubiDirectVerify = (installPath: string, repair = true) =>
  invoke<UbiDirectVerifyReport>("ubi_direct_verify", { installPath, repair });

/** Whether this direct install launches through Ubisoft Connect; null when the
 * folder is client-managed rather than a direct install. */
export const ubiDirectLaunchMode = (installPath: string) =>
  invoke<boolean | null>("ubi_direct_launch_mode", { installPath });

/** Force one direct install through Ubisoft Connect instead of starting it directly. */
export const ubiDirectSetClientLaunch = (installPath: string, enabled: boolean) =>
  invoke<void>("ubi_direct_set_client_launch", { installPath, enabled });

/** Where a Ubisoft title keeps its saves; null when nothing exists yet. */
export const ubiSavePath = (productId: number, installPath?: string, title?: string) =>
  invoke<string | null>("ubi_save_path", {
    productId,
    installPath: installPath || null,
    title: title || null,
  });

/** Installed build against the current CDN manifest. */
export interface UbiUpdateCheck {
  installed: string;
  latest: string;
  update: boolean;
  unknown: boolean;
}

/** Compares the recorded manifest id with the current Ubisoft CDN build. */
export const ubiDirectUpdateCheck = (installPath: string) =>
  invoke<UbiUpdateCheck>("ubi_direct_update_check", { installPath });

/** One launcher-managed Ubisoft install behind the live CDN build. */
export interface UbiDirectUpdate {
  productId: number;
  uplayId: number;
  name: string;
  installDir: string;
  installedManifest: string;
  latestManifest: string;
}

/** Checks every launcher-managed Ubisoft install against the live CDN manifest.
 * Returns null when the check was skipped (Connect running, transfer active or CDN installs off). */
export const ubiDirectCheckUpdates = () =>
  invoke<UbiDirectUpdate[] | null>("ubi_direct_check_updates");

/** One install the launcher adopted from Ubisoft Connect. */
export interface UbiAdoptedInstall {
  productId: number;
  name: string;
  installDir: string;
  exe: string;
}

/** Record an existing Connect install as a direct install; files stay put. */
export const ubiDirectAdopt = (productId: number, installPath: string, title?: string) =>
  invoke<UbiAdoptedInstall>("ubi_direct_adopt", { productId, installPath, title: title || null });

/** Restore the official loaders and stop managing an adopted install. */
export const ubiDirectRelease = (productId: number) =>
  invoke<number>("ubi_direct_release", { productId });

/** Copy classic Connect save slots into a launcher-managed install. */
export const ubiDirectImportSaves = (installPath: string) =>
  invoke<number>("ubi_direct_import_saves", { installPath });

/** Download Ubisoft's own cloud save slots into the game's save folder. */
export const ubiDirectCloudSaves = (installPath: string) =>
  invoke<number>("ubi_direct_cloud_saves", { installPath });

/** One install after a move. */
export interface UbiMovedInstall {
  productId: number;
  installDir: string;
}

/** Move a direct install into another parent folder; the folder name is kept. */
export const ubiDirectMove = (installPath: string, destination: string) =>
  invoke<UbiMovedInstall>("ubi_direct_move", { installPath, destination });

/** One download the Ubisoft client is writing under its games folder. */
export interface UbiClientDownload {
  name: string;
  bytes: number;
}

/** Live byte counts for every Ubisoft client download. */
export const ubiClientDownloads = () =>
  invoke<UbiClientDownload[]>("ubi_client_downloads");

/** Opens the resolved Ubisoft save folder in the file manager. */
export const ubiOpenSaves = (productId: number, installPath?: string, title?: string) =>
  invoke<void>("ubi_open_saves", {
    productId,
    installPath: installPath || null,
    title: title || null,
  });

/**
 * Runs install, uninstall or launch through the client. The answer is true only
 * when this launcher removed the files itself (a direct Ubisoft uninstall);
 * false means the client owns the rest of the flow.
 */
export const companionGameAction = (store: CompanionStore, id: string, action: "install" | "uninstall" | "launch") =>
  invoke<boolean>("companion_game_action", { store, id, action });

/** Playtime the store's own service reports for a linked account. */
export const companionPlaytimes = (store: CompanionStore) =>
  invoke<CompanionPlaytimeRow[]>("companion_playtimes", { store });

/**
 * Achievements the local Ubisoft Connect client cached for one game. The id is
 * the library card id; uninstalled owned games use their catalog space id and
 * the title matcher bridges it to the client's cache.
 */
export const companionAchievements = (
  store: CompanionStore,
  id: string,
  title: string,
  language: string,
  forceRefresh = false,
) =>
  invoke<import("./epic").EpicAchievementsData>("companion_achievements", {
    store,
    id,
    title,
    language,
    forceRefresh,
  });

/**
 * Bulk summaries for stores that keep achievements on disk (Ubisoft reads the
 * client's local cache). Xbox and EA answer per game, so they are absent here.
 */
export const companionAchievementsSummary = (store: CompanionStore, language: string) =>
  invoke<Record<string, import("./epic").EpicAchievementSummary>>("companion_achievements_summary", { store, language });

export const companionLink = (store: CompanionStore) =>
  invoke<CompanionAccount>("companion_link", { store });

export const companionUnlink = (store: CompanionStore) =>
  invoke<void>("companion_unlink", { store });

export const companionOpenClient = (store: CompanionStore) =>
  invoke<void>("companion_open_client", { store });

/** Store clients running right now. */
export const companionRunningClients = () =>
  invoke<string[]>("companion_running_clients");

/** Close Ubisoft Connect before a CDN download so Demux cannot log it out. */
export const ubiCloseClient = () => invoke<void>("ubi_close_client");

export const companionShowLogin = (x: number, y: number, width: number, height: number) =>
  invoke<void>("companion_show_login", { x, y, width, height });

/**
 * Opens Ubisoft's own in-page sign-in on the store tab. The store saves its
 * session in that flow; the library import follows the session hand-off.
 */
export const ubiStoreSignin = () => invoke<void>("ubi_store_signin");

/** Opens the EA sign-in window (PKCE + hardware signature). */
export const eaLoginOpen = () => invoke<void>("ea_login_open");

/** Closes the EA sign-in window without importing. */
export const eaLoginHide = () => invoke<void>("ea_login_hide");

/** Opens the Microsoft sign-in window for the Xbox account. */
export const xboxLoginOpen = () => invoke<void>("xbox_login_open");

/** Closes the Xbox sign-in window without importing. */
export const xboxLoginHide = () => invoke<void>("xbox_login_hide");

/** Opens the Rockstar Games sign-in page over the main window. */
export const rockstarLoginOpen = () => invoke<void>("rockstar_login_open");

/** Closes the Rockstar sign-in page without importing. */
export const rockstarLoginHide = () => invoke<void>("rockstar_login_hide");

/** Experimental Rockstar CDN downloads are opt-in and off by default. */
export interface RockstarDirectStatus {
  enabled: boolean;
}

export interface RockstarDirectPlan {
  id: string;
  name: string;
  buildId: string;
  version: string;
  files: number;
  bytes: number;
  preload: boolean;
  installDir: string;
}

export const rockstarDirectStatus = () => invoke<RockstarDirectStatus>("rockstar_direct_status");

export const rockstarDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("rockstar_direct_set_enabled", { enabled });

/** Saved Rockstar base folder, or null when the default is used. */
export const rockstarDirectInstallDir = () =>
  invoke<string | null>("rockstar_direct_install_dir");

/** `<home>/Games/Rockstar`, the default Rockstar base folder. */
export const rockstarDirectDefaultInstallDir = () =>
  invoke<string>("rockstar_direct_default_install_dir");

export const rockstarDirectSetInstallDir = (path?: string | null) =>
  invoke<void>("rockstar_direct_set_install_dir", { path: path || null });

/** Starts the experimental CDN download; progress arrives as `rockstar-direct-*` events. */
export const rockstarDirectInstall = (id: string, path?: string | null) =>
  invoke<void>("rockstar_direct_install", { id, path: path || null });

export const rockstarDirectCancel = (id: string) => invoke<void>("rockstar_direct_cancel", { id });

export const rockstarDirectUninstall = (id: string) =>
  invoke<void>("rockstar_direct_uninstall", { id });

/** Experimental Battle.net CDN downloads are opt-in and off by default. */
export interface BnetDirectStatus {
  enabled: boolean;
}

export interface BnetDirectPlan {
  id: string;
  name: string;
  productCode: string;
  version: string;
  buildId: string;
  installDir: string;
  archives: number;
  files: number;
  bytes: number;
  flavor: string;
  executable: string;
}

export interface BnetDirectProgress {
  id: string;
  name: string;
  phase: "preparing" | "downloading" | "extracting" | "done" | string;
  doneBytes: number;
  totalBytes: number;
  files: number;
}

export const battlenetDirectStatus = () => invoke<BnetDirectStatus>("battlenet_direct_status");

export const battlenetDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("battlenet_direct_set_enabled", { enabled });

export const battlenetDirectDefaultInstallDir = () =>
  invoke<string>("battlenet_direct_default_install_dir");

export const battlenetDirectInstallDir = () => invoke<string | null>("battlenet_direct_install_dir");

export const battlenetDirectSetInstallDir = (path?: string | null) =>
  invoke<void>("battlenet_direct_set_install_dir", { path: path || null });

/** Reads the live Battle.net build without downloading any files. */
export const battlenetDirectPlan = (id: string, path?: string | null) =>
  invoke<BnetDirectPlan>("battlenet_direct_plan", { id, path: path || null });

/** Starts the experimental CDN install; progress arrives as `battlenet-direct-*` events. */
export const battlenetDirectInstall = (id: string, path?: string | null) =>
  invoke<void>("battlenet_direct_install", { id, path: path || null });

export const battlenetDirectCancel = (id: string) =>
  invoke<void>("battlenet_direct_cancel", { id });

export const battlenetDirectUninstall = (id: string) =>
  invoke<void>("battlenet_direct_uninstall", { id });

/** Experimental Xbox package downloads from Microsoft's CDN are opt-in. */
export interface XboxDirectStatus {
  enabled: boolean;
}

export interface XboxDirectPlan {
  id: string;
  name: string;
  productId: string;
  contentId: string;
  packageFamilyName: string;
  version: string;
  versionId: string;
  fileName: string;
  size: number;
  downloadDir: string;
  /** The MSIXVC package is encrypted; installing still needs the Store licence. */
  licenseRequired: boolean;
}

export interface XboxDirectProgress {
  id: string;
  name: string;
  doneBytes: number;
  totalBytes: number;
}

export interface XboxDownloadRecord {
  id: string;
  name: string;
  productId: string;
  contentId: string;
  fileName: string;
  filePath: string;
  size: number;
  version: string;
  downloadedAt: number;
}

export const xboxDirectStatus = () => invoke<XboxDirectStatus>("xbox_direct_status");

export const xboxDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("xbox_direct_set_enabled", { enabled });

export const xboxDirectDefaultInstallDir = () =>
  invoke<string>("xbox_direct_default_install_dir");

export const xboxDirectInstallDir = () => invoke<string | null>("xbox_direct_install_dir");

export const xboxDirectSetInstallDir = (path?: string | null) =>
  invoke<void>("xbox_direct_set_install_dir", { path: path || null });

/** Resolves the owned Xbox title's package and CDN URL without downloading it. */
export const xboxDirectPlan = (id: string, path?: string | null) =>
  invoke<XboxDirectPlan>("xbox_direct_plan", { id, path: path || null });

/** Downloads the full MSIXVC package; progress arrives as `xbox-direct-*` events. */
export const xboxDirectDownload = (id: string, path?: string | null) =>
  invoke<void>("xbox_direct_download", { id, path: path || null });

export const xboxDirectCancel = (id: string) => invoke<void>("xbox_direct_cancel", { id });

export const xboxDirectDownloaded = () => invoke<XboxDownloadRecord[]>("xbox_direct_downloaded");

export const companionLaunch = (store: CompanionStore, id: string) =>
  invoke<void>("companion_launch", { store, id });

/** One step of a Store install the launcher started. */
export interface XboxInstallEvent {
  /** Package family name, the library id of an Xbox row. */
  id: string;
  state: "waiting" | "done" | "cancelled" | "timeout";
}

/**
 * Hands one Xbox install to the Microsoft Store and watches the package
 * registration. The id is the family name, not the composite library key.
 */
export const xboxInstall = (id: string) => invoke<void>("xbox_install", { id });

/** Stops watching. The Store keeps downloading. */
export const xboxInstallCancel = (id: string) => invoke<void>("xbox_install_cancel", { id });

/** Removes an installed Xbox title through the deployment service. */
export const xboxUninstall = (id: string) => invoke<void>("xbox_uninstall", { id });

/** One title from the public Game Pass PC catalog. */
export interface GamePassTitle {
  productId: string;
  title: string;
  publisher: string;
  developer: string;
  poster: string;
  hero: string;
  /** Empty when the title ships through another client (EA Play, mostly). */
  pfn: string;
}

/**
 * The Game Pass PC catalog. Public store metadata, so it answers before an
 * Xbox account is linked; the backend caches it for six hours. No page reads
 * it today: the feed is kept as the data layer for a cross-store surface.
 */
export const xboxGamePassCatalog = () => invoke<GamePassTitle[]>("xbox_gamepass_catalog");

/** One full Game Pass game page. */
export interface GamePassDetail {
  productId: string;
  title: string;
  publisher: string;
  developer: string;
  description: string;
  /** `YYYY-MM-DD`, empty when the store does not publish one. */
  releaseDate: string;
  age: number;
  /** "PEGI 16", "ESRB M"; empty when the market has no rating. */
  rating: string;
  genres: string[];
  poster: string;
  hero: string;
  /** Transparent wordmark drawn over the hero art. */
  logo: string;
  screenshots: string[];
  pfn: string;
}

/** The full record behind one catalog card. */
export const xboxGamePassDetail = (productId: string) =>
  invoke<GamePassDetail | null>("xbox_gamepass_detail", { productId });

/** Opens the Store page for a catalog title the launcher cannot install. */
export const xboxOpenStore = (productId: string) => invoke<void>("xbox_open_store", { productId });

/** Opens the PC Game Pass plan for a title whose subscription has ended. */
export const xboxOpenGamePass = () => invoke<void>("xbox_open_game_pass");

/**
 * Windows service state behind in-game Xbox achievements. The service is only
 * read; the launcher never starts or reconfigures it.
 */
export interface XboxServiceStatus {
  supported: boolean;
  present: boolean;
  /** Disabled or not running: Xbox games cannot award achievements. */
  needsAttention: boolean;
  /** The name Services shows, already localized by Windows. */
  displayName: string;
}

export const xboxServiceStatus = () => invoke<XboxServiceStatus>("xbox_service_status");

/** Opens the Services console at the player's request. */
export const xboxOpenServices = () => invoke<void>("xbox_open_services");

/** Per-client behavior toggles (Integrations → After playing). */
export interface CompanionClientSettings {
  closeAfterPlay: Record<string, boolean>;
}

/** Companion clients plus the managed stores that carry only this behavior. */
export type CloseAfterPlayStore = CompanionStore | "epic" | "gog" | "amazon";

export const companionGetClientSettings = () =>
  invoke<CompanionClientSettings>("companion_get_client_settings");

export const companionSetCloseAfterPlay = (store: CloseAfterPlayStore, enabled: boolean) =>
  invoke<void>("companion_set_close_after_play", { store, enabled });

/** Opt-in direct EA launch: no EA app, our LSX server answers the game. */
export interface EaDirectStatus {
  enabled: boolean;
  lastError: string;
}

/** What the game page needs to say about the EA App for one title. */
export interface EaDirectProbe {
  ok: boolean;
  reason: string;
  exe: string;
  workDir: string;
  contentId: string;
  eaac: boolean;
  ooa: boolean;
  mode: "direct" | "eaac" | "ooa" | "legacy" | "legacy-direct" | "unavailable";
  args: string[];
  env: string[];
}

export const eaDirectStatus = () => invoke<EaDirectStatus>("ea_direct_status");

/** Reads the installed game's launch facts without writing anything. */
export const eaDirectProbe = (store: CompanionStore, id: string) =>
  invoke<EaDirectProbe>("ea_direct_probe", { store, id });

export const eaDirectSetEnabled = (enabled: boolean) =>
  invoke<void>("ea_direct_set_enabled", { enabled });

/** `<home>/Games/EA`, the default base folder. */
export const eaDefaultInstallDir = () => invoke<string>("ea_default_install_dir");

/** The saved EA base folder, or null when the default is used. */
export const eaInstallDir = () => invoke<string | null>("ea_install_dir");

export const eaSetInstallDir = (path: string) =>
  invoke<void>("ea_set_install_dir", { path });

/** The live EA package and the local folder, resolved without downloading. */
export interface EaContentPlan {
  id: string;
  offerId: string;
  name: string;
  buildId: string;
  version: string;
  installedVersion: string;
  installed: boolean;
  updateAvailable: boolean;
  eaac: boolean;
  ooa: boolean;
  /** This plan installs an add-on into its base game's folder. */
  dlc: boolean;
  legacy: boolean;
  legacyInstallable: boolean;
  root: string;
  downloadBytes: number;
  installBytes: number;
  files: number;
}

/** One tick of an EA install/update/repair started from the launcher. */
export interface EaContentProgress {
  id: string;
  offerId: string;
  name: string;
  phase: "planning" | "downloading" | "touchup" | "done" | string;
  files: number;
  bytes: number;
  skipped: number;
  skippedBytes: number;
  doneBytes: number;
  totalFiles: number;
  totalBytes: number;
}

/** Reads the live build for an EA game without downloading it. */
export const eaContentPlan = (id: string, path?: string | null) =>
  invoke<EaContentPlan>("ea_content_plan", { id, path: path || null });

/** Starts an EA install, update or repair in the background. */
export const eaContentInstall = (id: string, path: string | null, locale: string) =>
  invoke<void>("ea_content_install", { id, path, locale });

/** Stops an EA install; completed files remain for the next run. */
export const eaContentCancel = (id: string) => invoke<void>("ea_content_cancel", { id });

/** One launcher-managed EA install whose live package is newer. */
export interface EaContentUpdate {
  id: string;
  name: string;
  version: string;
  installedVersion: string;
  downloadBytes: number;
  installBytes: number;
}

/** Reads every launcher-managed EA install against its live build. No download. */
export const eaContentCheckUpdates = () =>
  invoke<EaContentUpdate[]>("ea_content_check_updates");

/** A size+CRC check of the local folder against the live package. */
export interface EaVerifyReport {
  checked: number;
  ok: number;
  missing: number;
  mismatched: number;
  bytesChecked: number;
  eaac: boolean;
}

export const eaContentVerify = (id: string, path?: string | null) =>
  invoke<EaVerifyReport>("ea_content_verify", { id, path: path || null });

/** Removes an EA install through its own uninstaller or launcher-owned folder. */
export const eaContentUninstall = (id: string) =>
  invoke<void>("ea_content_uninstall", { id });

/** One save EA keeps in the cloud for this account and title. */
export interface EaCloudSave {
  /** The path inside the game's save folder. */
  localName: string;
  size: number;
  md5: string;
  /** The service's own timestamp, empty when it carries none. */
  modified: string;
}

/**
 * What the account has in EA's cloud for one title. `supported` is false when
 * the offer publishes no cloud save configuration; `reason` says why, or why a
 * read failed.
 */
export interface EaCloudStatus {
  supported: boolean;
  reason: string;
  files: EaCloudSave[];
  bytes: number;
  /** The lock was taken and handed back; false means it will expire instead. */
  released: boolean;
  /** Remote saves whose copy on disk matches by size and hash. */
  matched: number;
  /** Remote saves that exist on this PC but differ. */
  differing: number;
  /** Remote saves with no copy on this PC. */
  missing: number;
}

/** Lists the account's remote EA cloud saves. Never downloads or uploads one. */
export const eaCloudStatus = (id: string) =>
  invoke<EaCloudStatus>("ea_cloud_status", { id });

/** What a cloud restore did. */
export interface EaRestoreReport {
  restored: number;
  bytes: number;
  /** Left alone: already in sync, refused by the launcher, or failed. */
  skipped: number;
  /** Entries that could not be restored; also counted in skipped. */
  failed: number;
  /** Folder the replaced files were copied into first; empty when none. */
  snapshot: string;
  released: boolean;
}

/** Replaces the differing local saves with the cloud copies. */
export const eaCloudRestore = (id: string) =>
  invoke<EaRestoreReport>("ea_cloud_restore", { id });

/** What a cloud upload did. */
export interface EaUploadReport {
  uploaded: number;
  bytes: number;
  /** Local saves the cloud already had, by hash and size. */
  skipped: number;
  /** Local saves whose upload failed; they stay out of the manifest. */
  failed: number;
  /** A new manifest was written; false leaves the cloud untouched. */
  manifestWritten: boolean;
  released: boolean;
}

/** Pushes the local saves the cloud does not have. */
export const eaCloudUpload = (id: string) =>
  invoke<EaUploadReport>("ea_cloud_upload", { id });

/** One add-on the account owns for an EA game. */
export interface EaDlc {
  /** Origin offer id; `eaContentPlan` and `eaContentInstall` take it. */
  id: string;
  name: string;
  /** The launcher installed it into the game's folder. */
  installed: boolean;
}

/** Lists the add-ons the account owns for one game. Read only. */
export const eaDlcList = (id: string) => invoke<EaDlc[]>("ea_dlc_list", { id });

export const companionResolveCovers = (
  queries: { store: string; id: string; name: string; storeId: string; cover?: string }[],
) => invoke<CompanionCoverHit[]>("companion_resolve_covers", { queries });

export function companionToItem(g: CompanionGame): LibraryItem {
  const source = g.store as GameSource;
  return {
    key: `${g.store}::${g.id}`,
    source,
    id: g.id,
    title: g.name,
    developer: g.developer || "",
    version: "—",
    installedVersion: null,
    installed: g.installed !== false,
    installPath: g.installPath || null,
    installSize: 0,
    coverUrl: g.coverUrl || null,
    heroUrl: g.heroUrl || null,
    description: g.description || "",
    downloading: g.downloading === true,
    bytesDownloaded: g.downloadBytes || 0,
    bytesToDownload: g.downloadTotal || 0,
    updateAvailable: g.updateAvailable === true,
    cloudSavesSupported: false,
    dlcCount: 0,
    access: g.store === "xbox"
      ? {
          ownership: g.access || "unknown",
          productId: g.productId || "",
          gamePass: g.gamePass === true,
        }
      : undefined,
  };
}
