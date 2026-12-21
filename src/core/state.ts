/**
 * Central shared mutable application state.
 *
 * All cross-feature state lives here as properties of a single object so that
 * any module can read and write it without importing mutable bindings (which ES
 * modules do not allow). Feature modules import { S } and mutate its fields
 * directly.
 *
 * This file is intentionally free of logic; it only declares state.
 */
import { EPIC_STORE_URL, type CloudBackupSettings, type CloudBackupEntry, type CloudFolderSuggestion } from "../epic";
import type {
  ArchiveDisc,
  ArchiveEstimate,
  ArchivePlan,
  ArchiveProgress,
  ArchiveSummary,
  ArchiveVerifyResult,
  DiscRecorder,
  FoundArchive,
  MediaProfileInfo,
  RemovableDrive,
  RestoreResult,
  XtoolProgress,
} from "../archive";
import type { CollectionRules } from "./collection-rules";
import type { ExophaseData } from "../exophase";
import type { GogCloudSaves, GogDlcInfo } from "../gog";
import { initialLanguage, t } from "../i18n";
import type { MtuProbe } from "../net-diag";
import {
  APP_AUTO_UPDATE_KEY,
  ARCHIVE_XTOOL_KEY,
  CUSTOM_AVATARS_KEY,
  CUSTOM_PROFILE_NAME_KEY,
  CUSTOM_PROFILE_BANNERS_KEY,
  CUSTOM_COVERS_KEY,
  CUSTOM_HEROES_KEY,
  CUSTOM_LOGOS_KEY,
  CUSTOM_LOGO_SIZES_KEY,
  CUSTOM_LOGO_LAYOUTS_KEY,
  CUSTOM_SORT_NAMES_KEY,
  CUSTOM_TITLES_KEY,
  LIB_COLLAPSED_GROUPS_KEY,
  GAME_SCENE_KEY,
  FAV_KEY,
  HIDDEN_ACH_KEY,
  HIDDEN_KEY,
  HIDDEN_STORES_KEY,
  IGNORED_UPDATES_KEY,
  AUTO_BACKUP_KEY,
  AUTO_SHORTCUT_KEY,
  AUTO_UPDATE_KEY,
  AUTO_UPDATE_TIME_KEY,
  INITIAL_CARD_CHUNK,
  MINIMIZE_TRAY_KEY,
  MINIMIZE_ON_GAME_KEY,
  RESTORE_ON_GAME_EXIT_KEY,
  COVER_STATS_KEY,
  SURFACE_KEY,
  APP_ICON_KEY,
  CUSTOM_APP_ICON_KEY,
  PAUSE_ON_PLAY_KEY,
  DOWNLOAD_FINISH_ACTION_KEY,
  normalizeDownloadFinishAction,
  STEAM_EXIT_AFTER_PLAY_KEY,
  DELEGATE_EPIC_KEY,
  DELEGATE_GOG_KEY,
  DELEGATE_AMAZON_KEY,
  PROFILE_CARD_CHUNK,
  PROFILE_SORT_KEY,
  PROFILE_ACTIVITY_RANGE_KEY,
  PROFILE_VIEW_MODE_KEY,
  RECENT_KEY,
  REVEALED_ACH_KEY,
  ACH_COLLAPSED_SETS_KEY,
  SS_COMPRESS_KEY,
  SS_FORMAT_KEY,
  SS_HOTKEY_KEY,
  SS_HOTKEY_NAME_KEY,
  SS_QUALITY_KEY,
  SPEED_BITS_KEY,
  COVER_TITLES_KEY,
  COVER_SIZE_KEY,
  COVER_SIZE_VALUES,
  type CoverSize,
  LIST_DENSITY_KEY,
  LIST_DENSITY_VALUES,
  type ListDensity,
  STORE_BADGE_KEY,
  SHOW_STORE_LAUNCHER_KEY,
  STORE_ICONS_KEY,
  CASE_COVERS_KEY,
  CASE_COVER_STYLE_KEY,
  normalizeCaseCoverStyle,
  type CaseCoverStyle,
  CASE_SHOW_LOGO_KEY,
  CASE_SHOW_NAME_KEY,
  CASE_SHOW_OS_KEY,
  CASE_SHOW_HEADER_KEY,
  CASE_GLARE_KEY,
  CASE_TILT_KEY,
  CASE_SHELF_SHADOW_KEY,
  CASE_GLOSS_KEY,
  normalizeCaseGloss,
  type CaseGloss,
  CASE_COLOR_MODE_KEY,
  CASE_STORE_COLORS_KEY,
  normalizeCaseColorMode,
  type CaseColorMode,
  SEPARATE_COPIES_KEY,
  FULLSCREEN_AUTO_KEY,
  FULLSCREEN_DISABLED_KEY,
  FULLSCREEN_MODE_KEY,
  FULLSCREEN_SWAP_AB_KEY,
  FULLSCREEN_HAPTICS_KEY,
  FULLSCREEN_KEYBOARD_KEY,
  FULLSCREEN_HINTS_KEY,
  isSteamDeckDevice,
  INSTALLED_ICON_KEY,
  HIGHLIGHT_INSTALLED_KEY,
  SHOW_SHARED_LIBRARY_KEY,
  DIM_UNINSTALLED_KEY,
  CONTRAST_TITLES_KEY,
  LIB_PAGE_SIZE_KEY,
  STARTUP_TAB_KEY,
  PINNED_COLLECTIONS_KEY,
  COL_RAIL_PINNED_KEY,
  COL_RAIL_SECTIONS_KEY,
  PREFERRED_VERSION_KEY,
  SOURCE_FILTER_KEY,
  SOURCE_FILTER_INTRODUCED_KEY,
  LIB_PAGINATION_KEY,
  normalizeLibraryPageSize,
  loadStrSet,
  saveStrSet,
  loadFolderSizes,
  loadTabSorts,
  saveTabSort,
  type SortTab,
} from "./constants";
import {
  libraryViewKey,
  loadLibraryViewPrefs,
  normalizeEpicSortValue,
  resolveLibraryViewGroupBy,
  resolveLibraryViewSort,
  saveLibraryViewPref,
  sortTabOfViewKey,
  type LibraryViewPrefsMap,
} from "./library-prefs";
import { initialReduceEffects } from "./effects";
import { loadGameStatus, loadUiScale } from "./game-status";
import { readCustomCss } from "./custom-css";
import { normalizeSurface } from "./themes";
import type { StartupTab, AppNotification, AppUpdateStatus, ControllerKind, CustomLogoLayout, CustomLogoSize, DlMetrics, DownloadFinishAction, DrawerTab, EpicCopyOverride, EpicFilter, EpicPhase, EpicSort, EpicViewMode, GameSource, GogPhase, LibGroupBy, LibraryItem, LogoAnchor, NotifTab, SavedAccount, SettingsSection, View } from "./types";
import type { CriticData, ConnectedController, ControllerSupportStatus, DlQueueStatus, EglDetectedGame, EosOverlayStatus, EpicAchievementSummary, EpicAchievementsData, EpicGame, EpicPlayerProfile, EpicResumableDownload, EpicSettings, EpicSummary, GameCollection, GameDlcResponse, GameInstallOptions, GameLocalSettings, GameRequirementsResponse, GameScreenshotItem, GameUpdateInfo, HltbData, MoveGameProgress, PlaytimeRecord, SaveBackupInfo, SetupStatus, SteamGridGame, SteamGridImage, SystemDriveInfo } from "../epic";


const ALL_STORES: readonly GameSource[] = ["epic", "gog", "amazon", "itch", "steam", "ea", "ubisoft", "xbox", "battlenet", "riot", "rockstar", "custom"];

/**
 * Storefronts that joined the filter after it shipped. A saved selection
 * predates them, so each is turned on once instead of hiding its library; from
 * the next launch on, the player's own selection wins. A new store appends here.
 */
const INTRODUCED_STORES: readonly GameSource[] = ["amazon", "itch", "rockstar", "custom"];

/** Every store is visible, so none needs the one-time introduction later. */
function allStoresOn(): Set<GameSource> {
  saveStrSet(SOURCE_FILTER_INTRODUCED_KEY, INTRODUCED_STORES);
  return new Set(ALL_STORES);
}

/** Stores left on in the library filter. An empty or broken save means all of them. */
function loadEnabledStores(): Set<GameSource> {
  try {
    const raw = localStorage.getItem(SOURCE_FILTER_KEY);
    if (!raw) return allStoresOn();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return allStoresOn();
    const next = new Set<GameSource>();
    for (const item of parsed) {
      if (typeof item === "string" && (ALL_STORES as readonly string[]).includes(item)) {
        next.add(item as GameSource);
      }
    }
    if (next.size === 0) return allStoresOn();
    const introduced = loadStrSet(SOURCE_FILTER_INTRODUCED_KEY);
    const fresh = INTRODUCED_STORES.filter((id) => !introduced.has(id));
    if (fresh.length > 0) {
      for (const id of fresh) {
        next.add(id);
        introduced.add(id);
      }
      saveStrSet(SOURCE_FILTER_INTRODUCED_KEY, introduced);
    }
    return next;
  } catch {
    return allStoresOn();
  }
}

function loadJsonRecord(key: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function normalizeViewMode(raw: string | null): EpicViewMode {
  if (raw === "list" || raw === "split") return raw;
  return "grid";
}

const LOGO_ANCHORS: readonly LogoAnchor[] = [
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "center",
  "top-left",
  "top-center",
  "custom",
];

function loadCustomLogoLayouts(legacySizes: Record<string, CustomLogoSize>): Record<string, CustomLogoLayout> {
  const out: Record<string, CustomLogoLayout> = {};
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_LOGO_LAYOUTS_KEY) ?? "{}") as Record<string, unknown>;
    for (const [appName, val] of Object.entries(raw)) {
      if (!val || typeof val !== "object") continue;
      const obj = val as Record<string, unknown>;
      const anchorRaw = typeof obj.anchor === "string" ? obj.anchor : "bottom-left";
      const anchor: LogoAnchor = (LOGO_ANCHORS as readonly string[]).includes(anchorRaw)
        ? (anchorRaw as LogoAnchor)
        : "bottom-left";
      const x = typeof obj.x === "number" && Number.isFinite(obj.x) ? Math.max(0, Math.min(100, obj.x)) : 3.5;
      const y = typeof obj.y === "number" && Number.isFinite(obj.y) ? Math.max(0, Math.min(100, obj.y)) : 72;
      const rawScale = typeof obj.scale === "number" && Number.isFinite(obj.scale) ? obj.scale : 1;
      const scale = rawScale > 2 ? Math.min(1.8, Math.max(0.4, rawScale / 100)) : Math.min(1.8, Math.max(0.4, rawScale));
      out[appName] = { anchor, x, y, scale };
    }
  } catch {
    // Ignore malformed saved layout entries.
  }
  for (const [appName, size] of Object.entries(legacySizes)) {
    if (out[appName]) continue;
    const scale = size === "small" ? 0.75 : size === "large" ? 1.3 : 1;
    if (scale !== 1) {
      out[appName] = { anchor: "bottom-left", x: 3.5, y: 72, scale };
    }
  }
  return out;
}

/** Key of the combined profile's photo (sidebar chip and Overview header). */
export const GLOBAL_AVATAR_KEY = "global";

/**
 * One-time migration of the legacy avatar store: the old shared photo lived
 * under `default`; it becomes the combined profile's photo. Bare account ids
 * (pre-namespacing) keep working through `avatarFor`'s alias lookup.
 */
function migrateAvatarKeys(store: Record<string, string>): Record<string, string> {
  const legacy = store["default"];
  if (legacy && !store[GLOBAL_AVATAR_KEY]) {
    store[GLOBAL_AVATAR_KEY] = legacy;
    delete store["default"];
    try {
      localStorage.setItem(CUSTOM_AVATARS_KEY, JSON.stringify(store));
    } catch {
      // Storage blocked: the in-memory migration still applies for this session.
    }
  }
  return store;
}

function normalizeEpicSort(raw: string | null): EpicSort {
  return normalizeEpicSortValue(raw) ?? (raw ? "alpha" : "recent");
}

/** Sort orders restored from storage, one per library tab (legacy mirror). */
const savedTabSorts = loadTabSorts(normalizeEpicSort(localStorage.getItem("efxlve-sort")));
/** Per-view sort and grouping choices (tab + collection keys). */
const savedViewPrefs = loadLibraryViewPrefs();

function readStartupTab(): StartupTab {
  const saved = localStorage.getItem(STARTUP_TAB_KEY);
  if (saved && typeof saved === "string") return saved;
  return "all";
}
const initialStartupTab = readStartupTab();
const initialViewMode = normalizeViewMode(localStorage.getItem("efxlve-view-mode"));

function initialLibraryConfig(tab: string, sorts: Record<SortTab, EpicSort>, prefs: LibraryViewPrefsMap): {
  activeCol: string | null;
  filter: EpicFilter;
  sort: EpicSort;
  groupBy: LibGroupBy;
} {
  let activeCol: string | null = null;
  let filter: EpicFilter = "all";
  let forcedSort: EpicSort | null = null;
  if (tab === "installed") {
    filter = "installed";
  } else if (tab === "fav") {
    activeCol = "fav";
  } else if (tab === "recent") {
    forcedSort = "recent";
  } else if (tab === "platinum") {
    filter = "platinum";
  } else if (tab === "uncategorized") {
    activeCol = "uncategorized";
  } else if (tab.startsWith("col:")) {
    activeCol = tab.slice(4);
  }
  const viewKey = libraryViewKey(filter, activeCol);
  const sort = forcedSort ?? resolveLibraryViewSort(viewKey, prefs) ?? sorts[sortTabOfViewKey(viewKey)];
  return { activeCol, filter, sort, groupBy: resolveLibraryViewGroupBy(viewKey, prefs) };
}
// Split view always opens on the whole library (its tree is the navigation).
const initialLibConfig = initialViewMode === "split"
  ? initialLibraryConfig("all", savedTabSorts, savedViewPrefs)
  : initialLibraryConfig(initialStartupTab, savedTabSorts, savedViewPrefs);

/** Library tab whose sort order is in effect right now. */
export function currentSortTab(): SortTab {
  if (S.epicFilter === "installed") return "installed";
  if (S.epicFilter === "platinum") return "platinum";
  if (S.epicFilter === "updates") return "updates";
  if (S.activeCollectionId === "fav") return "fav";
  if (S.activeCollectionId && S.activeCollectionId !== "all") return "collections";
  return "all";
}

/** Storage key of the tab or collection that is open right now. */
export function currentLibraryViewKey(): string {
  return libraryViewKey(S.epicFilter, S.activeCollectionId);
}

function activeCollectionName(): string {
  const id = S.activeCollectionId;
  if (!id || id === "all" || id === "fav") return "";
  return S.epicCollections.find((collection) => collection.id === id)?.name ?? "";
}

/**
 * Apply the sort order and grouping the tab or collection that is now open
 * remembers (or its built-in default when the player never changed them).
 */
export function applyTabSort(): void {
  const viewKey = currentLibraryViewKey();
  S.epicSort = resolveLibraryViewSort(viewKey, S.libraryViewPrefs, activeCollectionName());
  S.libGroupBy = resolveLibraryViewGroupBy(viewKey, S.libraryViewPrefs);
  S.tabSorts[currentSortTab()] = S.epicSort;
}

/**
 * Re-evaluates a collection view after collections finish loading, when the
 * default depends on the collection name (the "Plan to Play" backlog sorts by
 * HowLongToBeat length). Explicit player choices are never overwritten.
 */
export function applyUnsetViewDefaults(): void {
  const viewKey = currentLibraryViewKey();
  if (!viewKey.startsWith("col:")) return;
  const prefs = S.libraryViewPrefs[viewKey];
  if (!prefs?.sort) S.epicSort = resolveLibraryViewSort(viewKey, S.libraryViewPrefs, activeCollectionName());
  if (!prefs?.groupBy) S.libGroupBy = resolveLibraryViewGroupBy(viewKey, S.libraryViewPrefs);
}

/** Remember a sort order for the open tab/collection and make it active. */
export function setTabSort(sort: EpicSort): void {
  const viewKey = currentLibraryViewKey();
  S.libraryViewPrefs = { ...S.libraryViewPrefs, [viewKey]: { ...S.libraryViewPrefs[viewKey], sort } };
  saveLibraryViewPref(viewKey, { sort });
  const tab = currentSortTab();
  S.tabSorts[tab] = sort;
  if (viewKey.startsWith("tab:")) saveTabSort(sortTabOfViewKey(viewKey), sort);
  S.epicSort = sort;
}

/** Remember a grouping mode for the open tab/collection and make it active. */
export function setCurrentViewGroupBy(mode: LibGroupBy): void {
  const viewKey = currentLibraryViewKey();
  S.libraryViewPrefs = { ...S.libraryViewPrefs, [viewKey]: { ...S.libraryViewPrefs[viewKey], groupBy: mode } };
  saveLibraryViewPref(viewKey, { groupBy: mode });
  S.libGroupBy = mode;
}

export const S = {
  view: ("library") as View,
  lastNonStoreView: ("library") as Exclude<View, "store">,
  /** Accounts page: show the sign-in form under an already connected Epic account. */
  accountsAddMode: false,
  storeShown: false,
  activeStore: ("epic") as string,
  /** Store ids hidden from the Stores bar (Settings > Appearance). */
  hiddenStores: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(HIDDEN_STORES_KEY) || "[]") as unknown;
      return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
    } catch {
      return new Set<string>();
    }
  })() as Set<string>,
  /** True while the active storefront webview is still loading its first page. */
  storeLoading: false,
  epicPhase: "checking" as EpicPhase,
  activeDrawerTab: "overview" as DrawerTab,
  epicBooted: false,
  epicAccount: "",
  epicAccountId: (null) as string | null,
  savedAccounts: ([]) as SavedAccount[],
  lastStoreUrl: EPIC_STORE_URL,
  epicSummaries: ([]) as EpicSummary[],
  epicSkippedCount: 0,
  epicError: "",
  epicBusy: "",
  authLoading: false,
  authStage: null as null | "authenticating" | "syncing" | "trophies" | "ready",
  authProgress: 0,
  authStageText: "",
  setupInfo: (null) as SetupStatus | null,
  setupProgress: (null) as number | null,
  setupMessage: "",
  epicBusyMsg: "",
  epicSyncing: false,
  /** A full library read finished in this session, so an empty result is real. */
  epicLibraryRead: false,
  epicSyncNote: "",
  epicGamesRaw: ([]) as EpicGame[],
  epicGamesRawMap: (new Map()) as Map<string, EpicGame>,
  epicSummariesMap: (new Map()) as Map<string, EpicSummary>,
  gogPhase: ("checking") as GogPhase,
  gogBooted: false,
  gogAccount: "",
  gogAccountId: (null) as string | null,
  gogError: "",
  gogBusy: "",
  gogSyncing: false,
  gogSyncNote: "",
  gogSavedAccounts: ([]) as import("../gog").SavedGogAccount[],
  gogAccountsAddMode: false,
  gogDefaultDir: "",
  gogGalaxyDetected: ([]) as import("../gog").GalaxyDetectedGame[],
  gogGalaxySyncing: false,
  gogUpdates: (new Map()) as Map<string, import("../gog").GogUpdateInfo>,
  /** Storefronts included in the library. More than one can be on at once. */
  enabledStores: loadEnabledStores(),
  /** Advanced library filter facets; empty sets mean no constraint. */
  libFilters: {
    status: new Set(),
    playtime: new Set(),
    size: new Set(),
    genres: new Set(),
    years: new Set(),
    ratings: new Set(),
    developers: new Set(),
    achievements: new Set(),
  } as import("./types").LibFilters,
  /** True while the advanced filter slide-over is open. */
  isFilterPanelOpen: false,
  /** Bumped on every facet change so pagination and the card chunk restart. */
  libFiltersRev: 0,
  /** Canonical title → chosen library key, so playtime and trophies stay on that copy. */
  preferredVersions: loadJsonRecord(PREFERRED_VERSION_KEY),
  /** Games in the current library result (filters applied). -1 until the grid is built. */
  libraryVisibleCount: -1,
  gogSummaries: ([]) as LibraryItem[],
  gogSummariesMap: (new Map()) as Map<string, LibraryItem>,
  /** Add-ons of each GOG game, loaded when its Add-ons tab opens. */
  gogDlcCache: (new Map()) as Map<string, GogDlcInfo[]>,
  gogDlcLoading: (new Set()) as Set<string>,
  /** Read-only GOG cloud save summary, loaded by the Manage panel. */
  gogCloudCache: (new Map()) as Map<string, GogCloudSaves>,
  gogCloudLoading: (new Set()) as Set<string>,
  gogCloudRestoring: (null) as string | null,
  gogCloudUploading: (null) as string | null,
  /** Read-only EA cloud save summary, loaded by the Manage panel. */
  eaCloudCache: (new Map()) as Map<string, import("../companion").EaCloudStatus>,
  eaCloudLoading: (new Set()) as Set<string>,
  /** The EA game whose cloud saves are being restored right now. */
  eaCloudRestoring: (null) as string | null,
  /** The EA game whose local saves are being pushed to the cloud. */
  eaCloudUploading: (null) as string | null,
  /** Add-ons the account owns for an EA game, loaded by the Manage panel. */
  eaDlcCache: (new Map()) as Map<string, import("../companion").EaDlc[]>,
  eaDlcLoading: (new Set()) as Set<string>,
  /** Official GOG product screenshots, shown beside local captures. */
  gogStoreShots: (new Map()) as Map<string, string[]>,
  gogStoreShotsLoading: (new Set()) as Set<string>,
  /** Amazon Games (Nile) items, keyed `amazon::<product id>`. */
  amazonSummaries: ([]) as LibraryItem[],
  /** itch.io account and owned library. The daemon keeps the credentials. */
  itchStatus: (null) as import("../itch").ItchStatus | null,
  itchGames: ([]) as import("../itch").ItchGame[],
  itchAccount: "",
  itchAccountId: (null) as number | null,
  itchSavedAccounts: ([]) as import("../itch").SavedItchAccount[],
  itchAccountsAddMode: false,
  itchInstallDir: "",
  itchDefaultDir: "",
  itchBusy: false,
  itchSyncing: false,
  itchError: "",
  itchSignInOpen: false,
  itchSummaries: ([]) as LibraryItem[],
  itchSummariesMap: (new Map()) as Map<string, LibraryItem>,
  /** Live install/update progress keyed `itch::<game id>`. */
  itchProgress: (new Map()) as Map<string, import("../itch").ItchProgressEvent>,
  steamSummaries: ([]) as LibraryItem[],
  steamSummariesMap: (new Map()) as Map<string, LibraryItem>,
  achievementNotificationOptions: {
    enabled: true,
    sound: true,
    overlay: true,
    volume: 100,
    durationMs: 5000,
    position: "top-right",
    size: "normal",
    customSound: false,
    customSoundName: null,
    cardTheme: "rarity",
    animStyle: "minimal",
    disabledStores: [],
    opacity: 100,
    customAccent: "#00f0ff",
    offset: 18,
    hideTag: false,
    hideDesc: false,
    showProgress: false,
    rareCustomSound: false,
    rareCustomSoundName: null,
  } as import("../steam").AchievementNotificationOptions,
  customGames: ([]) as import("../custom-games").CustomGame[],
  customSummaries: ([]) as LibraryItem[],
  customSummariesMap: (new Map()) as Map<string, LibraryItem>,
  isAddCustomGameOpen: false,
  gogGamesRaw: ([]) as unknown[],
  gogGamesRawMap: (new Map()) as Map<string, unknown>,
  allGamesMap: (new Map()) as Map<string, LibraryItem>,
  customCovers: loadJsonRecord(CUSTOM_COVERS_KEY),
  customHeroes: loadJsonRecord(CUSTOM_HEROES_KEY),
  customLogos: loadJsonRecord(CUSTOM_LOGOS_KEY),
  customLogoSizes: loadJsonRecord(CUSTOM_LOGO_SIZES_KEY) as Record<string, CustomLogoSize>,
  customLogoLayouts: loadCustomLogoLayouts(loadJsonRecord(CUSTOM_LOGO_SIZES_KEY) as Record<string, CustomLogoSize>),
  /** True while interactive drag/resize mode is active on `.gp-hero`. */
  isAdjustingLogo: false,
  /** Custom per-game sort titles ("Sort As") keyed by library appName. */
  customSortNames: loadJsonRecord(CUSTOM_SORT_NAMES_KEY),
  /** Custom visible game names keyed by library appName. */
  customTitles: loadJsonRecord(CUSTOM_TITLES_KEY),
  /** App name whose "Edit Sort Name" modal is open, or null. */
  sortNameModalAppName: (null) as string | null,
  /** App name whose "Edit Game Name" modal is open, or null. */
  renameModalAppName: (null) as string | null,
  /** Active library grouping dimension ("none" = flat); the open view's own. */
  libGroupBy: initialLibConfig.groupBy,
  /** Collections rail collapsed on wide screens (default collapsed for full-width grid; pinning persists via COL_RAIL_PINNED_KEY). */
  colRailCollapsed: localStorage.getItem(COL_RAIL_PINNED_KEY) !== "true",
  /** Collapsed sections of the collections rail; every section starts open. */
  colRailCollapsedSections: loadStrSet(COL_RAIL_SECTIONS_KEY),
  /** Whether the rail's collapsible filter input is revealed on the Lists tab. */
  colRailSearchOpen: false,
  /** Whether the Series section lists every series instead of the top-five preview. */
  colRailSeriesExpanded: false,
  /** Collections rail slide-over drawer open (session only). */
  isColRailOpen: false,
  /** Selected game in Steam-style Split view (session only). */
  splitSelectedAppName: (null) as string | null,
  /** Quick installed-only toggle inside the Split view tree. */
  splitInstalledOnly: false,
  /** Local filter text inside the Split view tree. */
  splitSearchQuery: "",
  /** Collapsed collection/category sections inside the Split view tree. */
  splitCollapsedGroups: new Set<string>(),
  /** Expanded visible row limits per large Split view section. */
  splitExpandedLimits: new Map<string, number>(),
  /** Filter text of the collections rail search; survives full library repaints. */
  colRailQuery: "",
  /** The one open library toolbar/header menu (replaces the old per-control flags). */
  libOpenMenu: (null) as "store" | "sort" | "view" | "more" | "add" | null,
  /** Collapsed group keys formatted as `${groupBy}:${groupId}`. */
  collapsedLibGroups: loadStrSet(LIB_COLLAPSED_GROUPS_KEY),
  /** Blurred game art behind the shell instead of the flat theme background. */
  gameScene: localStorage.getItem(GAME_SCENE_KEY) === "true",
  customAvatars: migrateAvatarKeys(loadJsonRecord(CUSTOM_AVATARS_KEY)),
  customProfileName: (localStorage.getItem(CUSTOM_PROFILE_NAME_KEY) || "") as string,
  customProfileBanners: loadJsonRecord(CUSTOM_PROFILE_BANNERS_KEY),
  steamGridApiKey: (null) as string | null,
  /** IGDB: the credentials live sealed in Rust; these are for the settings row. */
  igdbConfigured: false,
  igdbClientId: "" as string,
  /** Which transport is active, and the proxy address in use. */
  igdbMode: "off" as "direct" | "proxy" | "off",
  igdbProxyUrl: "" as string,
  /** null until probed; false means the shared proxy is not deployed. */
  igdbProxyReachable: null as boolean | null,
  /** Rule builder modal draft: open flag, edited collection id, name, marker and rules. */
  ruleEditorOpen: false,
  ruleEditorEditingId: (null) as string | null,
  ruleEditorName: "",
  ruleEditorMarker: "",
  ruleEditorRules: { v: 1, all: [] } as CollectionRules,
  /** Game clip recording, mirrored from the Rust recorder. */
  clipRecording: false,
  clipTitle: "" as string,
  showSettingsIgdbSecret: false,
  /** The cover modal's own IGDB search. */
  igdbCoverQuery: "",
  igdbCoverHits: [] as {
    id: number;
    name: string;
    year: number | null;
    coverId: string;
    artworks: string[];
    screenshots: string[];
  }[],
  igdbCoverLoading: false,
  igdbCoverError: "",
  customCoverActiveTab: ("steamgrid") as "steamgrid" | "igdb" | "url" | "file",
  activeCoverTarget: ("cover") as "cover" | "hero" | "logo",
  sgdbSearchQuery: "",
  sgdbAssetType: ("grids") as "grids" | "heroes" | "logos",
  sgdbActiveStyle: "",
  sgdbIsSearching: false,
  sgdbErrorMsg: "",
  sgdbGamesList: ([]) as SteamGridGame[],
  sgdbSelectedGameId: (null) as number | null,
  sgdbCoversList: ([]) as SteamGridImage[],
  sgdbSelectedCoverUrl: "",
  activeCustomCoverAppName: "",
  showSettingsSgdbKey: false,
  showModalSgdbKey: false,
  showModalSgdbInfo: false,
  loadedHltb: (new Map()) as Map<string, HltbData>,
  /** Stored and live HLTB answers keyed by library key or `meta:<normalizedTitle>`. */
  hltbTimes: (new Map()) as Map<string, HltbData>,
  loadingHltbFor: new Set<string>(),
  loadedCritic: (new Map()) as Map<string, CriticData>,
  /** Best cached review score per library key, loaded from the disk cache. */
  gameRatings: (new Map()) as Map<string, number>,
  /** Cached PC/first release years keyed by library key or `meta:<normalizedTitle>`. */
  cachedReleaseYears: (new Map()) as Map<string, number>,
  /** Cached genre lists keyed by library key or `meta:<normalizedTitle>`. */
  cachedGenres: (new Map()) as Map<string, string[]>,
  /** Cached developer names keyed by library key or `meta:<normalizedTitle>`. */
  cachedDevelopers: (new Map()) as Map<string, string>,
  /** Cached primary franchise/collection name keyed by library key or `meta:<normalizedTitle>`. */
  gameFranchises: (new Map()) as Map<string, string>,
  /** Every IGDB series name per candidate key (collections first, then franchises). */
  gameSeries: (new Map()) as Map<string, string[]>,
  /** Candidate keys whose IGDB entry has been applied, even when it names no series. */
  igdbEnrichedKeys: (new Set()) as Set<string>,
  loadingCriticFor: new Set<string>(),
  loadingAboutFor: new Set<string>(),
  appLanguage: initialLanguage(),
  epicCollections: ([]) as GameCollection[],
  startupTab: initialStartupTab as StartupTab,
  activeCollectionId: initialLibConfig.activeCol as string | null,
  epicFilter: initialLibConfig.filter as EpicFilter,
  /** Sort order remembered per library tab (All, Installed, Favorites, ...). */
  tabSorts: savedTabSorts,
  /** Per-view sort and grouping choices, keyed by `tab:*` / `col:*`. */
  libraryViewPrefs: savedViewPrefs,
  epicSort: initialLibConfig.sort,
  epicViewMode: initialViewMode,
  epicAchSummaries: ({}) as Record<string, EpicAchievementSummary>,
  /** Last per-game answers (EA, EOS/Steam definitions, Xbox) kept across restarts. */
  cachedAchSummaries: ({}) as Record<string, EpicAchievementSummary>,
  loadedAchievements: (new Map()) as Map<string, EpicAchievementsData>,
  loadingAchFor: new Set<string>(),
  screenshotHotkey: (Number(localStorage.getItem(SS_HOTKEY_KEY)) || 0x7B) as number,
  screenshotHotkeyName: (localStorage.getItem(SS_HOTKEY_NAME_KEY) || "F12") as string,
  screenshotCompressionEnabled: (localStorage.getItem(SS_COMPRESS_KEY) !== "false") as boolean,
  screenshotCompressionFormat: ((localStorage.getItem(SS_FORMAT_KEY) as "avif" | "webp" | "jpg") || "avif") as "avif" | "webp" | "jpg",
  screenshotCompressionQuality: (Number(localStorage.getItem(SS_QUALITY_KEY)) || 0.85) as number,
  isRecordingScreenshotHotkey: false,
  PRESET_HOTKEYS: ([
  { code: 0x7B, name: "F12" },
  { code: 0x7A, name: "F11" },
  { code: 0x79, name: "F10" },
  { code: 0x78, name: "F9" },
  { code: 0x77, name: "F8" },
  { code: 0x76, name: "F7" },
  { code: 0x75, name: "F6" },
  { code: 0x74, name: "F5" },
  { code: 0x2C, name: "Print Screen (PrtScn)" },
  { code: 0x91, name: "Scroll Lock" },
  { code: 0x13, name: "Pause / Break" },
  { code: 0x2D, name: "Insert" },
  { code: 0x24, name: "Home" },
]) as { code: number; name: string }[],
  loadedScreenshots: (new Map()) as Map<string, GameScreenshotItem[]>,
  /** Full-resolution data URLs for the galleries a consumer is viewing now. */
  screenshotFullSrc: new Map<string, string>(),
  /** Grid previews the WebView built for files the backend cannot read. */
  screenshotPreviewSrc: new Map<string, string>(),
  loadingScreenshotsFor: new Set<string>(),
  activeLightboxScreenshot: (null) as { appName: string; index: number } | null,
  activeShareScreenshot: (null) as { appName: string; item: GameScreenshotItem } | null,
  activeAchFilter: ("all") as "all" | "unlocked" | "locked" | "hidden" | "near" | "edited",
  achTierFilter: ("all") as "all" | "platinum" | "gold" | "silver" | "bronze",
  achSearchQuery: "",
  achSortOrder: ("default") as "default" | "rarity" | "xp" | "date",
  /** Hidden achievements whose spoiler is open; kept across sessions. */
  revealedAchievements: (loadStrSet(REVEALED_ACH_KEY)) as Set<string>,
  /** Achievement sets the player collapsed, keyed `appName::setKey`. */
  collapsedAchSets: (loadStrSet(ACH_COLLAPSED_SETS_KEY)) as Set<string>,
  /** Steam DLC AppID → store header art used on achievement set headers. */
  steamDlcArt: (new Map()) as Map<string, string>,
  currentModalAppName: (null) as string | null,
  /** Game mounted in the Split view's embedded page pane (not a modal overlay). */
  splitGameAppName: (null) as string | null,
  achSourceModalOpen: (null) as string | null,
  /** Store game whose manual Steam AppID editor is open. */
  achStoreAppIdEditor: (null) as string | null,
  /** Game whose launcher-only achievement state editor is open. */
  achEditPanelOpen: (null) as string | null,
  /** RetroAchievements account; the web API key never reaches the webview. */
  raConfigured: false,
  raUsername: "",
  /** Account-wide recent RA games for the mapping picker. */
  raRecent: ([]) as Array<{ gameId: string; title: string; console: string }>,
  raRecentLoading: false,
  /** Game whose RetroAchievements mapping panel is open. */
  raPanelOpen: (null) as string | null,
  /** Achievement name whose detail view is open in the game page. */
  achDetail: (null) as string | null,
  /** `<appName>:<achievement>` whose detail edit controls are open. */
  achDetailEditOpen: (null) as string | null,
  /** Steam guide/thread answers keyed by `<appName>:<achievement>`. */
  achCommunity: (new Map()) as Map<string, import("../steam").SteamAchievementCommunity>,
  loadingAchCommunity: (new Set()) as Set<string>,
  /** PowerPyx roadmap facts keyed by library app name. */
  powerpyxGuides: (new Map()) as Map<string, import("../guides").PowerPyxGuide>,
  loadingPowerpyx: (new Set()) as Set<string>,
  loadedRequirements: (new Map()) as Map<string, GameRequirementsResponse>,
  loadingReqFor: new Set<string>(),
  activeSystemPlatform: ("Windows") as string,
  /** Which requirements table the sidebar shows: the minimum or the recommended
   *  one. One choice for every game, the way a reader tends to look at one. */
  reqTab: ("min") as "min" | "rec",
  playtimeMap: (new Map()) as Map<string, PlaytimeRecord>,
  runningGames: (new Set()) as Set<string>,
  playerProfileData: (null) as EpicPlayerProfile | null,
  /** Unix ms of the answer in `playerProfileData`; a snapshot sets its save time. */
  profileFetchedAt: 0,
  profileLoading: false,
  profileError: "",
  /**
   * Bulk achievement progress from companion stores that report it with the
   * library (Xbox gamerscore today), keyed by `<store>::<id>`.
   */
  companionAchSummaries: ({}) as Record<string, EpicAchievementSummary>,
  profileFilter: ("all") as "all" | "platinum" | "almost_done" | "in_progress" | "not_started",
  profileSort: (
    ["recent", "xp", "playtime", "alpha"].includes(localStorage.getItem(PROFILE_SORT_KEY) ?? "")
      ? localStorage.getItem(PROFILE_SORT_KEY)
      : "progress"
  ) as "progress" | "recent" | "xp" | "playtime" | "alpha",
  /** Hero chips: which store's achievements and totals the page is showing. */
  profileStore: ("all") as "all" | "epic" | "gog" | "steam" | "amazon" | "itch" | "xbox" | "battlenet" | "ubisoft" | "ea" | "riot" | "rockstar" | "custom",
  /** Play activity chart & top games window on the profile page. */
  profileActivityRange: (localStorage.getItem(PROFILE_ACTIVITY_RANGE_KEY) === "30d" ? "30d" : "7d") as "7d" | "30d",
  profileSearchQuery: "",
  profileViewMode: (localStorage.getItem(PROFILE_VIEW_MODE_KEY) === "list" ? "list" : "grid") as "grid" | "list",
  /** Active page tab: the local profile or the read-only Exophase mirror. */
  profileTab: ("launcher") as "launcher" | "exophase",
  /** A full-page screenshot is reading the profile; park repaints. */
  profileScreenshotActive: false,
  profileScreenshotDeferred: false,
  /** Exophase mirror: public username and the last read of its profile. */
  exophaseConfigured: false,
  exophaseEnabled: true,
  exophaseUsername: "",
  exophaseData: (null) as ExophaseData | null,
  exophaseLoading: false,
  exophaseError: "",
  exophaseService: "all",
  exophaseGameCount: 60,
  exophaseSort: ("recent") as "recent" | "progress" | "trophies" | "playtime" | "alpha",
  exophaseSearchQuery: "",
  offlineMode: false,
  networkProfile: ("balanced") as string,
  /** Epic download cap in Mbit/s; 0 = unlimited. */
  downloadLimitMbps: 0,
  gameBackupsMap: (new Map()) as Map<string, SaveBackupInfo[]>,
  /** Backups page data; null until the first load. */
  backupsPage: (null) as { list: SaveBackupInfo[]; excluded: Set<string> } | null,
  backupsPageLoading: false,
  backupsQuery: "",
  backupsFilter: ("all") as "all" | "backed" | "stale" | "missing",
  isBackingUp: false,
  /** Media archive: one game folder compressed into disc-sized volumes. */
  archiveTab: ("backup") as "backup" | "restore" | "guide",
  archiveProfiles: (null) as MediaProfileInfo[] | null,
  archiveRemovables: (null) as RemovableDrive[] | null,
  archiveSelectedApp: "",
  archiveProfile: "fat32",
  archiveCustomMib: 8_000,
  archiveLevel: ("balanced") as "fast" | "balanced" | "max",
  archiveTarget: "",
  archivePlan: (null) as ArchivePlan | null,
  archivePlanLoading: false,
  archiveEstimate: (null) as ArchiveEstimate | null,
  archiveEstimating: false,
  archiveVerifyAfterBackup: false,
  archiveFullRecovery: false,
  archiveProgress: (null) as ArchiveProgress | null,
  archiveRunning: false,
  /** Backend job id for the running backup/restore, so an early cancel targets it. */
  archiveActiveId: "",
  archiveResult: (null) as ArchiveSummary | null,
  archiveSource: "",
  archiveFound: (null) as FoundArchive[] | null,
  archiveFoundLoading: false,
  archiveSelectedManifest: "",
  archiveExtraDirs: [] as string[],
  archiveRestoreTarget: "",
  archiveOverwrite: false,
  archiveRestoreResult: (null) as RestoreResult | null,
  archiveVerifyResult: (null) as ArchiveVerifyResult | null,
  archiveDiscs: (null) as ArchiveDisc[] | null,
  archiveDiscsManifest: "",
  archiveDiscsLoading: false,
  archiveBurnRecorders: (null) as DiscRecorder[] | null,
  archiveBurnRecorder: "",
  archiveBurning: (null) as number | null,
  archiveBurnDone: (null) as number | null,
  archiveXtoolPath: (localStorage.getItem(ARCHIVE_XTOOL_KEY) || "") as string,
  archiveXtoolInstalling: false,
  archiveXtoolProgress: (null) as XtoolProgress | null,
  archiveErasing: false,
  archiveEraseArmed: false,
  archiveEraseFull: false,
  cloudBackupSettings: (null) as CloudBackupSettings | null,
  cloudBackupTesting: false,
  cloudBackupSyncing: false,
  cloudBackupSyncingApp: (null) as string | null,
  cloudBackupsMap: (new Map()) as Map<string, CloudBackupEntry[]>,
  /** Per-archive integrity verdicts (keyed by remote id) shown in the Manage drawer. */
  cloudVerifyVerdicts: (new Map()) as Map<string, "ok" | "damaged" | "nohash">,
  cloudVerifyingId: (null) as string | null,
  /** Sync roots found on this PC; null until the Folder provider asks once. */
  cloudFolderSuggestions: (null) as CloudFolderSuggestion[] | null,
  /** Remote launcher-profile archives; null until the first check. */
  launcherProfileArchives: (null) as CloudBackupEntry[] | null,
  launcherProfileLoading: false,
  /** Bulk "back up all installed games" progress while it runs. */
  cloudBulkProgress: (null) as { done: number; total: number; failed: number; local?: boolean } | null,
  /** Local backup folder override and the folder in use; null until loaded. */
  localBackupRoot: (null) as { configured: string; effective: string } | null,
  epicFav: (loadStrSet(FAV_KEY)) as Set<string>,
  /** Collection ids pinned to the top of the library rail. */
  pinnedCollections: (loadStrSet(PINNED_COLLECTIONS_KEY)) as Set<string>,
  hiddenGames: (loadStrSet(HIDDEN_KEY)) as Set<string>,
  ignoredUpdates: (loadStrSet(IGNORED_UPDATES_KEY)) as Set<string>,
  hiddenAchievements: (loadStrSet(HIDDEN_ACH_KEY)) as Set<string>,
  profileShowHidden: false,
  epicRecent: ([...loadStrSet(RECENT_KEY)].slice(0, 8)) as string[],
  storeMode: ("store") as "store" | "profile",
  storeResizeTimer: 0,
  storeDestroyTimer: (null) as number | null,
  query: "",
  downloads: new Map<string, { progress: number; done: boolean; title: string }>(),
  /** Unfinished installs read from disk at boot, offered as "Resume". */
  epicResumable: new Map<string, EpicResumableDownload>(),
  installDialogAppName: (null) as string | null,
  installDialogDir: "",
  installDialogFolder: "",
  installDialogDownloadSize: 0,
  installDialogDiskSize: 0,
  installDialogAutoUpdate: true,
  installDialogShortcut: true,
  /** GOG download language and the build's shipped codes. */
  installDialogLanguage: "en-US",
  installDialogLanguages: [] as string[],
  installDialogWithDlcs: true,
  installDialogHasOptions: false,
  installDialogLoading: false,
  installDialogEaOoa: false,
  installDialogEaLegacy: false,
  /** The EA dialog is replacing an existing launcher-managed install. */
  installDialogEaUpdate: false,
  /** Ubisoft Connect is running, so Demux stays blocked until the user closes it or hands off. */
  installDialogUbiClientRunning: false,
  installDialogUbiClosingClient: false,
  selectiveInstallDir: (null) as string | null,
  pendingShortcutApps: (new Set()) as Set<string>,
  libraryPath: "—",
  ctxMenuEl: (null) as HTMLElement | null,
  activeMoveModalAppName: (null) as string | null,
  /** Games in one move run; the first entry is also the modal's subject. */
  moveBatchApps: ([]) as string[],
  moveBatchIndex: 0,
  moveSystemDrives: ([]) as SystemDriveInfo[],
  selectedMoveDriveLetter: ("") as string,
  selectedMoveTargetPath: ("") as string,
  isMovingGame: (false) as boolean,
  activeMoveProgress: (null) as MoveGameProgress | null,
  dlcCache: new Map<string, GameDlcResponse>(),
  dlcSearchQuery: "",
  dlcLoading: false,
  selectiveInstallOptions: (null) as GameInstallOptions | null,
  selectedInstallTags: new Set<string>(),
  selectedDlcAppIds: new Set<string>(),
  /** Re-opened from Manage: add packs to an installed copy, never drop one. */
  selectiveInstalled: false,
  availableUpdates: new Map<string, GameUpdateInfo>(),
  /** Bumped when summaries / updates change so the library filter cache misses. */
  libraryDataRev: 0,
  prevRenderedUpdatesCount: (-1) as number,
  prevRenderedColId: (undefined) as string | null | undefined,
  storeExtensionsState: (null) as Record<string, { id: string; name: string; version: string; installed: boolean; enabled: boolean; sizeBytes: number }> | null,
  storeExtensionDownloading: (null) as string | null,
  verifyingMap: new Map<string, { current: number; total: number; percent: number; speed: string; detail?: string }>(),
  /** Live cloud-sync progress per app while Legendary packs and transfers saves. */
  cloudSyncProgress: new Map<string, { phase: string; uploaded: number; total: number }>(),
  /** Path-MTU problem found after a failed sync; cleared once fixed. */
  mtuIssue: (null) as MtuProbe | null,
  activeManageSettings: (null) as GameLocalSettings | null,
  manageSyncingSaves: false,
  /** Live metrics per launcher-owned transfer (Epic, GOG, Amazon), keyed by id. */
  dlMetrics: (new Map()) as Map<string, DlMetrics>,
  /** Featured transfer shown in the Downloads card; always a live entry of `dlMetrics` or null. */
  activeDlMetrics: (null) as DlMetrics | null,
  peakNetSpeedBytes: 0,
  speedInBits: (localStorage.getItem(SPEED_BITS_KEY) === "true") as boolean,
  pauseOnPlay: (localStorage.getItem(PAUSE_ON_PLAY_KEY) !== "false") as boolean,
  downloadFinishAction: normalizeDownloadFinishAction(localStorage.getItem(DOWNLOAD_FINISH_ACTION_KEY)),
  steamExitAfterPlay: (localStorage.getItem(STEAM_EXIT_AFTER_PLAY_KEY) === "true") as boolean,
  /** Games installed by the official client are handed back to it. */
  delegateEpic: (localStorage.getItem(DELEGATE_EPIC_KEY) === "true") as boolean,
  delegateGog: (localStorage.getItem(DELEGATE_GOG_KEY) === "true") as boolean,
  delegateAmazon: (localStorage.getItem(DELEGATE_AMAZON_KEY) === "true") as boolean,
  autoDesktopShortcut: (localStorage.getItem(AUTO_SHORTCUT_KEY) !== "false") as boolean,
  /** Transfer ids paused automatically while a game is running. */
  autoPausedDl: ([]) as string[],
  speedHistory: (new Array(60).fill(0)) as number[],
  diskHistory: (new Array(60).fill(0)) as number[],
  /** Steam's live transfer: sampled once a second while its card is up. */
  steamSpeedBytes: 0,
  steamPeakSpeedBytes: 0,
  steamSpeedHistory: (new Array(60).fill(0)) as number[],
  /** Shared live chart for the non-Steam/non-Epic hero card. */
  genericSpeedHistory: (new Array(60).fill(0)) as number[],
  genericPeakSpeedBytes: 0,
  genericChartKey: "",
  dlQueueStatus: ({ isPaused: false, queue: [] }) as DlQueueStatus,
  /** True while the active GOG gogdl process is suspended. */
  gogDlPaused: false,
  speedChartTimer: (null) as number | null,
  renderScheduled: false,
  trCollator: new Intl.Collator(initialLanguage(), { sensitivity: "base", numeric: true }),
  renderedCardCount: INITIAL_CARD_CHUNK,
  libScrollObserver: (null) as IntersectionObserver | null,
  epicSettingsCache: (null) as EpicSettings | null,
  presenceEnabled: false,
  /** Windows Discord access relay (downloaded ByeDPI); applies on the next start. */
  discordAccessEnabled: false,
  /** True while the toggle is downloading and verifying the ByeDPI binary. */
  discordAccessBusy: false,
  /** True when this run's WebView2 is wired to the relay (differs from enabled until restart). */
  discordAccessActive: false,
  discordAccessError: "",
  /** Run Comet during GOG sessions so achievements unlock without Galaxy. */
  gogCometEnabled: true,
  /** Amazon Games (Nile) account state and library. */
  amazonStatus: (null) as import("../nile").NileAuthStatus | null,
  amazonGames: ([]) as import("../nile").NileGame[],
  /** Saved Amazon accounts (multi-account switcher). */
  amazonSavedAccounts: ([]) as import("../nile").SavedAmazonAccount[],
  /** Active Amazon account id (`amzn1.account.*`), null when signed out. */
  amazonAccountId: (null) as string | null,
  /** True while the Amazon card is adding another account. */
  amazonAccountsAddMode: false,
  /** PKCE material from `nile_login_begin`, kept until sign-in finishes. */
  amazonLogin: (null) as import("../nile").NileLoginData | null,
  amazonBusy: false,
  /** Live install progress per composite Amazon id. */
  amazonProgress: (new Map()) as Map<string, { percent: number; speed: number }>,
  /** Base folder Amazon Games install into (empty = Nile's default). */
  amazonInstallDir: "",
  /** Shown default when no folder is set (`<home>\Games\Amazon`). */
  amazonDefaultDir: "",
  /** Native Ubisoft ownership scan (Demux) and its install progress. */
  ubiDirect: (null) as import("../companion").UbiDirectProbe | null,
  ubiDirectProgress: ({} as Record<number, import("../companion").UbiDirectProgress>),
  ubiDirectInstalling: (new Set<number>()) as Set<number>,
  /** Library key and title for each active Ubisoft CDN install, keyed by product id. */
  ubiDirectApps: ({} as Record<number, { appName: string; title: string }>),
  /**
   * Xbox package family names whose Store install the launcher is watching.
   * The Store runs the deploy; the launcher only reports when it lands.
   */
  xboxWaiting: (new Set()) as Set<string>,
  /**
   * Library keys of direct companion CDN jobs (Rockstar, Battle.net, Xbox)
   * that are currently downloading or extracting in the launcher.
   */
  companionDirectActive: (new Set()) as Set<string>,
  preferredCdn: "",
  eosOverlay: (null) as EosOverlayStatus | null,
  eosSupportMap: new Map<string, boolean>(),
  /** Install-folder health per game; filled when the drawer opens. */
  copyPathStates: new Map<string, import("../epic").InstallPathState>(),
  notifications: ([]) as AppNotification[],
  notifOpen: false,
  /** Dropdown tab; the bell keeps it for the session, not across restarts. */
  notifTab: ("updates") as NotifTab,
  studioFilter: "",
  settingsSection: ("account") as SettingsSection,
  profileCardCount: PROFILE_CARD_CHUNK as number,
  /** Profile page: the account whose stats are shown (`epic:<id>` / `gog:<id>`). Null = active account. */
  profileAccount: (null) as string | null,
  settingsIntegrationsLoaded: false,
  settingsIntegrationsLoading: false,
  /** Default on: closing the window keeps downloads alive in the tray. */
  minimizeToTray: (localStorage.getItem(MINIMIZE_TRAY_KEY) !== "false") as boolean,
  /** Removes motion, glass blur and hover transitions without hiding features. */
  reduceEffects: initialReduceEffects(),
  /** Personal completion label per app; see core/game-status.ts. */
  gameStatus: loadGameStatus(),
  /** 80..150, applied as a body zoom so every control scales together. */
  uiScale: loadUiScale(),
  /** Mirrors the HKCU Run entry; loaded from the backend in loadSettingsView. */
  startWithWindows: false,
  /** Every folder the screenshot gallery scans; loaded with the settings. */
  screenshotScanRoots: [] as string[],
  /** When off, the gallery reads the chosen screenshot folder only. */
  screenshotScanAll: true,
  /** When on, the chosen and added folders are walked recursively. */
  screenshotScanSubfolders: true,
  /** Bytes the picture cache holds; null until the settings ask for it. */
  pictureCacheBytes: null as number | null,
  /** Default off: only an explicit `"true"` minimizes on game start. */
  minimizeOnGame: (localStorage.getItem(MINIMIZE_ON_GAME_KEY) === "true") as boolean,
  /** Default off: only an explicit `"true"` brings the launcher back on game exit. */
  restoreOnGameExit: (localStorage.getItem(RESTORE_ON_GAME_EXIT_KEY) === "true") as boolean,
  showCoverStats: (localStorage.getItem(COVER_STATS_KEY) !== "false") as boolean,
  showCoverTitles: (localStorage.getItem(COVER_TITLES_KEY) === "true") as boolean,
  /** Library grid density; "auto" keeps the responsive six-column default. */
  coverSize: COVER_SIZE_VALUES.find((size) => size === localStorage.getItem(COVER_SIZE_KEY)) ?? "auto",
  /** Library list row density. */
  listDensity: (() => {
    const stored = localStorage.getItem(LIST_DENSITY_KEY);
    return LIST_DENSITY_VALUES.includes(stored as ListDensity) ? (stored as ListDensity) : "standard";
  })(),
  showStoreBadge: (localStorage.getItem(STORE_BADGE_KEY) === "true") as boolean,
  /** The Stores header button that starts the active store's official client. */
  showStoreLauncher: (localStorage.getItem(SHOW_STORE_LAUNCHER_KEY) !== "false") as boolean,
  /** Optional: storefront mark on grid covers. */
  showStoreIcons: (localStorage.getItem(STORE_ICONS_KEY) === "true") as boolean,
  /** Optional: physical retail box frame around grid covers (store header strip + plastic case). */
  showCaseCovers: (localStorage.getItem(CASE_COVERS_KEY) === "true") as boolean,
  /** Visual design of the physical case cover when showCaseCovers is enabled. */
  caseCoverStyle: normalizeCaseCoverStyle(localStorage.getItem(CASE_COVER_STYLE_KEY)) as CaseCoverStyle,
  caseShowLogo: (localStorage.getItem(CASE_SHOW_LOGO_KEY) !== "false") as boolean,
  caseShowName: (localStorage.getItem(CASE_SHOW_NAME_KEY) !== "false") as boolean,
  caseShowOs: (localStorage.getItem(CASE_SHOW_OS_KEY) !== "false") as boolean,
  caseShowHeader: (localStorage.getItem(CASE_SHOW_HEADER_KEY) !== "false") as boolean,
  caseGlare: (localStorage.getItem(CASE_GLARE_KEY) !== "false") as boolean,
  caseTilt: (localStorage.getItem(CASE_TILT_KEY) !== "false") as boolean,
  caseShelfShadow: (localStorage.getItem(CASE_SHELF_SHADOW_KEY) !== "false") as boolean,
  caseGloss: normalizeCaseGloss(localStorage.getItem(CASE_GLOSS_KEY)) as CaseGloss,
  caseColorMode: normalizeCaseColorMode(localStorage.getItem(CASE_COLOR_MODE_KEY)) as CaseColorMode,
  caseStoreColors: (() => {
    try {
      const raw = localStorage.getItem(CASE_STORE_COLORS_KEY);
      if (raw) return JSON.parse(raw) as Record<string, string>;
    } catch {
      /* ignore */
    }
    return {} as Record<string, string>;
  })(),
  /** Show each store copy of a multi-store game as its own card. Off = combined. */
  separateCopies: (localStorage.getItem(SEPARATE_COPIES_KEY) === "true") as boolean,
  /** Full Screen Mode state and auto-enter preference. */
  isFullscreen: false,
  /** Master switch: off means no controller, shortcut or button enters it. */
  fullscreenModeEnabled: (() => {
    try {
      return localStorage.getItem(FULLSCREEN_DISABLED_KEY) !== "true";
    } catch {
      /* ignore */
    }
    return true;
  })() as boolean,
  fullscreenAutoEnter: (() => {
    try {
      const v = localStorage.getItem(FULLSCREEN_AUTO_KEY);
      if (v === "true") return true;
      if (v === "false") return false;
    } catch {
      /* ignore */
    }
    return isSteamDeckDevice();
  })() as boolean,
  /** Swap the physical A/B pair for players used to a Nintendo layout. */
  fullscreenSwapAB: (localStorage.getItem(FULLSCREEN_SWAP_AB_KEY) === "true") as boolean,
  /** A short rumble on focus moves and presses while the couch shell is open. */
  fullscreenHaptics: (localStorage.getItem(FULLSCREEN_HAPTICS_KEY) !== "false") as boolean,
  /** Open the on-screen keyboard when a controller selects a text field. */
  fullscreenKeyboard: (localStorage.getItem(FULLSCREEN_KEYBOARD_KEY) !== "false") as boolean,
  /** Show the controller hint bar in Full Screen Mode. */
  fullscreenHints: (localStorage.getItem(FULLSCREEN_HINTS_KEY) !== "false") as boolean,
  showInstalledIcon: (localStorage.getItem(INSTALLED_ICON_KEY) === "true") as boolean,
  /** Games from other saved accounts (Steam family-sharing style). Default ON. */
  sharedOwners: new Map<string, import("../epic").SharedGame>(),
  showSharedLibrary: (localStorage.getItem(SHOW_SHARED_LIBRARY_KEY) !== "false") as boolean,
  highlightInstalled: (() => {
    const direct = localStorage.getItem(HIGHLIGHT_INSTALLED_KEY);
    if (direct !== null) return direct !== "false";
    const dim = localStorage.getItem(DIM_UNINSTALLED_KEY);
    const contrast = localStorage.getItem(CONTRAST_TITLES_KEY);
    if (dim === "false" && contrast === "false") return false;
    return true;
  })() as boolean,
  dimUninstalled: (() => {
    const direct = localStorage.getItem(HIGHLIGHT_INSTALLED_KEY);
    if (direct !== null) return direct !== "false";
    return localStorage.getItem(DIM_UNINSTALLED_KEY) !== "false";
  })() as boolean,
  contrastTitles: (() => {
    const direct = localStorage.getItem(HIGHLIGHT_INSTALLED_KEY);
    if (direct !== null) return direct !== "false";
    return localStorage.getItem(CONTRAST_TITLES_KEY) !== "false";
  })() as boolean,
  libPagination: (localStorage.getItem(LIB_PAGINATION_KEY) === "true") as boolean,
  libPageSize: normalizeLibraryPageSize(localStorage.getItem(LIB_PAGE_SIZE_KEY)),
  libPage: 1,
  screenshotDir: "",
  surface: (() => {
    let v: string | null = null;
    try {
      v = localStorage.getItem(SURFACE_KEY);
      // An explicit choice wins, including any theme the registry gained later.
      if (v && normalizeSurface(v) === v) return v;
      // "epic" was the legacy key for "soft".
      if (v === "epic") return normalizeSurface("soft");

      // For existing installations without an explicit SURFACE_KEY, preserve
      // their previous experience (black) so this change does not affect current users.
      let isExistingUser = false;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k !== SURFACE_KEY && k.startsWith("efxlve-")) {
          isExistingUser = true;
          break;
        }
      }

      const picked = normalizeSurface(isExistingUser ? "black" : "soft");
      localStorage.setItem(SURFACE_KEY, picked);
      return picked;
    } catch {
      return normalizeSurface(v);
    }
  })(),
  appIcon: (() => {
    try {
      const v = localStorage.getItem(APP_ICON_KEY);
      if (v === "classic" || v === "custom") return v;
      // Stored "aero" (retired gloss icon) falls through to the classic mark.
      return "classic";
    } catch {
      return "classic";
    }
  })() as "classic" | "custom",
  customAppIcon: (() => {
    try {
      return localStorage.getItem(CUSTOM_APP_ICON_KEY) || "";
    } catch {
      return "";
    }
  })(),
  /** Saved user stylesheet (Settings > Appearance). */
  customCss: readCustomCss(),
  autoBackupOnExit: localStorage.getItem(AUTO_BACKUP_KEY) === "true",
  autoUpdateEnabled: (localStorage.getItem(AUTO_UPDATE_KEY) === "true") as boolean,
  autoUpdateTime: (localStorage.getItem(AUTO_UPDATE_TIME_KEY) || "03:00") as string,
  epicDefaultDir: "",
  gogInstallDir: "",
  eglDetectedList: ([]) as EglDetectedGame[],
  eglSyncing: false,
  /** Safe EGL removal: the plan shown in the confirmation dialog. */
  eglRemovalPlan: (null) as import("../egl-removal").EglRemovalPlan | null,
  /** True when the Epic Games Launcher is installed on this PC. */
  eglLauncherPresent: false,
  /** Real folder sizes measured off the filesystem, shared by the views. */
  measuredSizes: loadFolderSizes(),
  /** True while the elevated removal script runs. */
  eglRemoving: false,
  /** Store client rows for Settings > Launchers. */
  launchers: ([]) as import("../epic").LauncherStatus[],
  launchersLoading: false,
  activeEditingColId: (null) as string | null,
  /** Collection whose "merge into" target list is open in Settings. */
  colMergeSource: (null) as string | null,
  /** Collection whose delete confirmation is open in Settings. */
  colDeleteConfirm: (null) as string | null,
  colModalSelectedApps: (new Set()) as Set<string>,
  colModalCoverApps: [] as string[],
  colModalSearchQuery: ("") as string,
  colModalMarker: ("") as string,
  colModalTabFilter: ("all") as "all" | "selected" | "installed",
  isMarkerPaletteOpen: (false) as boolean,
  gameColModalAppName: (null) as string | null,
  gameColModalSelectedCols: (new Set()) as Set<string>,
  resizeRaf: (null) as number | null,
  gamepadPolling: false,
  lastGamepadActionTime: 0,
  gamepadHudEl: (null) as HTMLElement | null,
  gamepadName: "",
  gamepadKind: ("generic") as ControllerKind,
  /** Battery level 0–1 of the connected pad, when the browser reports one. */
  gamepadBattery: (null) as number | null,
  controllerBridge: (null) as ControllerSupportStatus | null,
  /** Pads the OS reports; the Gamepad API only lists them after a button press. */
  connectedControllers: [] as ConnectedController[],
  steamStatus: (null) as import("../steam").SteamStatus | null,
  steamGames: [] as import("../steam").SteamGame[],
  /** Accounts already present in the client's loginusers.vdf. */
  steamLoginAccounts: [] as import("../steam").SteamLoginAccount[],
  /** Per-app launch choice (SteamID64 + offline), keyed by app id. */
  steamLaunchPrefs: {} as Record<string, import("../steam").SteamLaunchPref>,
  /** Installed and linked-account games from EA, Ubisoft, Xbox and Battle.net. */
  companionSummaries: [] as import("./types").LibraryItem[],
  /** Primary-store keys whose installed files come from a matching EA App copy. */
  epicBackendLaunch: new Map<string, string>(),
  epicCopyOverrides: new Map<string, EpicCopyOverride>(),
  /** Primary-store keys that also have an installed EA App copy, for the notice. */
  epicEaSource: new Map<string, string>(),
  companionStatus: [] as import("../companion").CompanionStoreStatus[],
  /** Windows service state for in-game Xbox achievements (null until read). */
  xboxService: null as import("../companion").XboxServiceStatus | null,
  companionBusy: "",
  /** Per-store "close the client after playing" toggles (Integrations page). */
  companionCloseAfterPlay: {} as Record<string, boolean>,
  /** Experimental Rockstar CDN downloads (Integrations page). Off by default; the normal path delegates to RGL. */
  rockstarDirectEnabled: false,
  /** Experimental Battle.net CDN downloads (Integrations page). Off by default; the normal path delegates to the client. */
  battlenetDirectEnabled: false,
  /** Experimental Xbox package downloads (Integrations page). Off by default; the Store still installs. */
  xboxDirectEnabled: false,
  /** Direct EA CDN installs and launches (Integrations page). On by default; off delegates to the EA app. */
  eaDirectEnabled: true,
  eaDirectLastError: "",
  /** EA base install folder from Settings > Downloads (empty = default). */
  eaInstallDir: "",
  eaDefaultDir: "",
  /** Direct Ubisoft CDN installs (Integrations page). On by default (A2); off delegates to Ubisoft Connect (A1). */
  ubiDirectEnabled: true,
  /** Ubisoft base install folder from Settings > Downloads (empty = default). */
  ubiInstallDir: "",
  ubiDefaultDir: "",
  /** Experimental Rockstar base install folder from Settings > Downloads (empty = default). */
  rockstarInstallDir: "",
  rockstarDefaultDir: "",
  /** Experimental Battle.net base install folder from Settings > Downloads (empty = default). */
  battlenetInstallDir: "",
  battlenetDefaultDir: "",
  /** Experimental Xbox package download folder from Settings > Downloads (empty = default). */
  xboxInstallDir: "",
  xboxDefaultDir: "",
  /** Product resolved by the Ubisoft install dialog for the final install call. */
  ubiInstallProductId: 0,
  ubiInstallName: "",
  /** EA content installs started from this launcher, keyed by library id. */
  eaContentProgress: ({} as Record<string, import("../companion").EaContentProgress>),
  eaContentInstalling: (new Set<string>()) as Set<string>,
  /** Launcher-managed EA installs with a newer live build, keyed by library id. */
  eaContentUpdates: ({} as Record<string, import("../companion").EaContentUpdate>),
  /** Launcher-managed Ubisoft installs with a newer live build, keyed by product id. */
  ubiDirectUpdates: ({} as Record<number, import("../companion").UbiDirectUpdate>),
  /** Steam direct downloads (experimental, off by default). */
  steamDirectStatus: (null) as import("../steam").SteamDirectStatus | null,
  steamDirectEnabled: false,
  steamDirectBusy: false,
  steamDirectLibraries: [] as import("../steam").SteamDirectLibrary[],
  steamDirectPlan: (null) as import("../steam").SteamDirectPlan | null,
  steamDirectLibrary: "",
  steamDirectLanguage: "english",
  steamDirectProgress: ({} as Record<string, import("../steam").SteamDirectProgress>),
  steamDirectInstalling: (new Set<string>()) as Set<string>,
  steamDirectApps: ({} as Record<string, { appName: string; title: string }>),
  steamDirectUpdates: ({} as Record<string, import("../steam").SteamDirectUpdate>),
  steamDirectVerifying: (new Set<string>()) as Set<string>,
  steamDirectMoving: (new Set<string>()) as Set<string>,
  steamDirectNeedsRepair: (new Set<string>()) as Set<string>,
  /** Parameters of the running install/update, kept for pause + resume. */
  steamDirectJobMeta: ({} as Record<string, { appName: string; title: string; library: string | null; language: string | null; plan: import("../steam").SteamDirectPlan | null }>),
  steamDirectPaused: ({} as Record<string, { appId: string; appName: string; title: string; steamId: string; library: string | null; language: string | null; plan: import("../steam").SteamDirectPlan | null; doneBytes: number; totalBytes: number }>),
  steamDirectPauseRequested: (new Set<string>()) as Set<string>,
  /** Active download ids cancelled by the user whose partial files should be cleaned after the job stops. */
  steamDirectCleanupRequested: (new Set<string>()) as Set<string>,
  steamApiKey: (null) as string | null,
  steamDetails: (new Map()) as Map<string, import("../steam").SteamGameDetails>,
  /** Steam account sign-in (ROADMAP §13). `null` until the first status call. */
  steamAuth: (null) as import("../steam").SteamLoginStatus | null,
  /** UI step of the Steam card: idle → credentials → code/confirm → pending → signed_in. */
  steamAuthStep: ("idle") as "idle" | "credentials" | "code" | "confirm" | "pending" | "qr" | "signed_in",
  steamAuthBusy: false,
  /** Account name while a sign-in is in flight (shown in the code step). */
  steamAuthUser: "",
  /** QR sign-in: inline SVG + challenge URL while the phone approves. */
  steamQrSvg: "",
  steamQrUrl: "",
  /** True when the user chose the code input over the mobile-app approval. */
  steamAuthCodeMode: false,
  /** Game page store selector: dropdown list open state. */
  isVersionDropdownOpen: false,
  /** The game page's "…" menu; kept here so a late repaint cannot close it. */
  isGameMoreMenuOpen: false,
  steamOwnedCount: 0,
  /** Keys (`steam::<id>`) of games Steam Families shares with this account. */
  steamSharedIds: new Set<string>(),
  steamLibrarySyncing: false,
  /** Saved Steam accounts in the sealed vault (switcher rows). */
  steamSavedAccounts: ([]) as import("../steam").SteamSavedAccount[],
  appVersion: "1.0.13",
  appUpdateStatus: ("idle") as AppUpdateStatus,
  appUpdateVersion: "",
  appUpdateNotes: "",
  appUpdateProgress: 0,
  appUpdateDownloaded: 0,
  appUpdateTotal: 0,
  appUpdateError: "",
  lastAppUpdateCheck: 0,
  appAutoUpdate: (localStorage.getItem(APP_AUTO_UPDATE_KEY) !== "false") as boolean,
};

/**
 * Resolves the custom avatar for the given key.
 *
 * Keys are namespaced: `global` (the combined profile), `epic:<accountId>`,
 * `gog:<userId>` and `steam:<steamId>`. Legacy raw ids and the retired
 * `default` key still resolve so existing photos survive the migration.
 */
export function avatarFor(key: string): string | null {
  if (!key) return null;
  if (S.customAvatars[key]) return S.customAvatars[key];
  const raw = key.includes(":") ? key.slice(key.indexOf(":") + 1) : key;
  if (raw && S.customAvatars[raw]) return S.customAvatars[raw];
  return null;
}

/** Avatar for one specific account; never falls back to another account's photo. */
export function getCustomAvatar(accountId?: string | null): string | null {
  if (accountId) return avatarFor(accountId);
  if (S.epicAccountId) return avatarFor(`epic:${S.epicAccountId}`);
  if (S.gogAccountId) return avatarFor(`gog:${S.gogAccountId}`);
  return null;
}

/** The combined profile's own photo (sidebar chip and Overview header). */
export function globalAvatar(): string | null {
  return avatarFor(GLOBAL_AVATAR_KEY);
}

/** The active display name for the launcher user (custom name or localized 'User'). */
export function currentProfileName(): string {
  if (S.customProfileName && S.customProfileName.trim()) {
    return S.customProfileName.trim();
  }
  return t("profile.user");
}

