/**
 * O(1) lookups over the shared game state.
 *
 * The library can hold 500+ games, so every render must avoid linear array
 * scans. `setEpicSummaries` / `setEpicGamesRaw` keep synchronized hash maps in
 * `S`, and `summaryOf` / `rawOf` read them in constant time.
 */

import { LIBRARY_DATA_EVENT } from "./constants";
import { amazonQueuedInstalls } from "./amazon-queue";
import { gogQueuedInstalls } from "./gog-queue";
import { itchQueuedInstalls } from "./itch-queue";
import { clearCoverCaches, type EpicGame, type EpicSummary } from "../epic";
import { t } from "../i18n";
import { cachedSteamCover, cachedSteamHero, isFlatSteamArt } from "./steam-art-cache";
import { S } from "./state";
import type { GameSource, LibraryItem } from "./types";

/** Wide-art URL cache (key art lookup was repeated for every card render). */
const wideArtCache = new Map<string, string | null>();

/** Lets the command palette and other live views refresh after a library load. */
function notifyLibraryChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LIBRARY_DATA_EVENT));
}

/** Drops cached wide art so a later resolution (companion catalog, cover
 * resolver) is picked up by the next render. One key, or every key. */
export function clearWideArtCache(appName?: string): void {
  if (appName) wideArtCache.delete(appName);
  else wideArtCache.clear();
}

/** Custom display name set on `appName` (or a merged sibling store copy). */
export function customTitleOf(appName: string, title?: string): string {
  const direct = S.customTitles[appName]?.trim();
  if (direct) return direct;
  if (!S.separateCopies && title) {
    for (const key of storeKeysForTitle(title)) {
      const alias = S.customTitles[key]?.trim();
      if (alias) return alias;
    }
  }
  return "";
}

/** Visible title for a game, falling back to its store title. */
export function displayTitleOf(appName: string, title: string): string {
  return customTitleOf(appName, title) || title;
}

/**
 * Copy of a summary with its player-chosen display name applied. `originalTitle`
 * keeps store-side matching (versions, collections, metadata lookups) on the
 * real title behind the alias.
 */
export function applyCustomTitle(s: EpicSummary): EpicSummary {
  const title = customTitleOf(s.appName, s.title);
  if (!title || title === s.title) return s;
  return { ...s, title, originalTitle: s.originalTitle || s.title };
}

/**
 * Maps the canonical stored "last played" values to translation keys. The stored
 * values are kept as-is for backward compatibility; only the displayed label is
 * translated.
 */
const LAST_PLAYED_MAP: Record<string, string> = {
  "Daha önce oynandı (Epic Games)": "playtime.epicPrevious",
  "Bugün": "playtime.today",
  "Dün": "playtime.yesterday",
  "Bu hafta": "playtime.thisWeek",
  "Bu ay": "playtime.thisMonth",
  "Geçen ay": "playtime.lastMonth",
  "6 ay önce": "playtime.sixMonths",
  "1 yıl önce veya daha eski": "playtime.oneYear",
};

/** Translate a stored "last played" value for display (custom values pass through). */
export function lastPlayedLabel(value: string | null | undefined): string {
  if (!value) return t("playtime.notPlayedYet");
  const key = LAST_PLAYED_MAP[value];
  return key ? t(key) : value;
}

/** Replace the raw game list and rebuild its lookup map. */
export function setEpicGamesRaw(games: EpicGame[]): void {
  S.epicGamesRaw = games;
  S.epicGamesRawMap = new Map(games.map((g) => [g.app_name, g]));
  // Cover/key-art URLs may have changed with the new metadata.
  wideArtCache.clear();
  clearCoverCaches();
}

/** Convert an Epic summary item into the store-agnostic LibraryItem interface. */
export function epicToLibraryItem(s: EpicSummary): LibraryItem {
  const g = rawOf(s.appName);
  const d = g?.metadata?.developer;
  const dev = typeof d === "string" ? d.trim() : "";
  return {
    key: `epic::${s.appName}`,
    source: "epic",
    id: s.appName,
    title: s.title,
    developer: dev,
    version: s.version,
    installedVersion: s.installedVersion,
    installed: s.installed,
    installPath: s.installPath,
    installSize: s.installSize,
    coverUrl: s.cover,
    heroUrl: epicWideArt(s),
    description: s.description,
    updateAvailable: s.updateAvailable,
    cloudSavesSupported: true,
    dlcCount: s.dlcCount,
    genres: s.genres,
    releaseYear: s.releaseYear ?? null,
  };
}

let canonStoresMap = new Map<string, string>();
let canonKeysMap = new Map<string, string[]>();
const EMPTY_CANON_KEYS: readonly string[] = [];

function companionStoreLabel(source: string): string {
  switch (source) {
    case "ea": return "EA App";
    case "ubisoft": return "Ubisoft Connect";
    case "xbox": return "Xbox";
    case "battlenet": return "Battle.net";
    case "riot": return "Riot Games";
    case "rockstar": return "Rockstar Games";
    default: return source;
  }
}

function rememberCanon(
  storeSets: Map<string, Set<string>>,
  keySets: Map<string, string[]>,
  title: string,
  store: string,
  key: string,
): void {
  const add = (canon: string): void => {
    let set = storeSets.get(canon);
    if (!set) {
      set = new Set();
      storeSets.set(canon, set);
    }
    set.add(store);
    let keys = keySets.get(canon);
    if (!keys) {
      keys = [];
      keySets.set(canon, keys);
    }
    keys.push(key);
  };
  const c = canonicalGameTitle(title);
  if (!c) return;
  add(c);
  // A renamed copy still answers sibling lookups under its visible title.
  const custom = S.customTitles[key]?.trim();
  if (custom) {
    const alias = canonicalGameTitle(custom);
    if (alias && alias !== c) add(alias);
  }
}

/** O(1) store copies of a title (`epic appName`, `gog::id`, `steam::id`). */
export function storeKeysForTitle(title: string): readonly string[] {
  const canon = canonicalGameTitle(title);
  if (!canon) return EMPTY_CANON_KEYS;
  return canonKeysMap.get(canon) ?? EMPTY_CANON_KEYS;
}

/**
 * Playtime a library card shows and sorts by. Combined mode sums every store
 * copy of the title, so switching the store filter cannot move the card in
 * the list; separate mode stays with the card's own copy.
 */
export function libraryPlaytime(s: { appName: string; title: string }): { seconds: number; lastPlayed: number } {
  const keys = new Set<string>([s.appName]);
  const backend = S.epicBackendLaunch.get(s.appName);
  if (backend) keys.add(backend);
  if (!S.separateCopies) {
    for (const key of storeKeysForTitle(s.title)) keys.add(key);
  }
  let seconds = 0;
  let lastPlayed = 0;
  for (const key of keys) {
    const pt = S.playtimeMap.get(key);
    if (!pt) continue;
    seconds += pt.total_seconds ?? 0;
    lastPlayed = Math.max(lastPlayed, pt.last_played_timestamp ?? 0);
  }
  return { seconds, lastPlayed };
}

/** Best recent-list position across the copies of a title; -1 when none. */
export function libraryRecentIndex(s: { appName: string; title: string }): number {
  const keys = new Set<string>([s.appName]);
  const backend = S.epicBackendLaunch.get(s.appName);
  if (backend) keys.add(backend);
  if (!S.separateCopies) {
    for (const key of storeKeysForTitle(s.title)) keys.add(key);
  }
  let best = -1;
  for (const key of keys) {
    const idx = S.epicRecent.indexOf(key);
    if (idx >= 0 && (best < 0 || idx < best)) best = idx;
  }
  return best;
}

/**
 * "Recently played" order: the launch list first, then the newest last-played
 * stamp, then total playtime, installed state and title. The library grid and
 * the sidebar both sort with this, so the two lists always agree.
 */
export function compareLibraryRecent(
  a: { appName: string; title: string; installed?: boolean },
  b: { appName: string; title: string; installed?: boolean },
): number {
  const idxA = libraryRecentIndex(a);
  const idxB = libraryRecentIndex(b);
  if (idxA >= 0 && idxB >= 0) return idxA - idxB;
  if (idxA >= 0) return -1;
  if (idxB >= 0) return 1;

  const ptA = libraryPlaytime(a);
  const ptB = libraryPlaytime(b);
  if (ptA.lastPlayed !== ptB.lastPlayed) return ptB.lastPlayed - ptA.lastPlayed;
  if (ptA.seconds !== ptB.seconds) return ptB.seconds - ptA.seconds;
  if (Boolean(a.installed) !== Boolean(b.installed)) {
    return Number(Boolean(b.installed)) - Number(Boolean(a.installed));
  }
  return S.trCollator.compare(a.title, b.title);
}

/** Rebuilds the unified allGamesMap and store mapping from both epicSummaries and gogSummaries in O(N). */
export function rebuildAllGamesMap(): void {
  const map = new Map<string, LibraryItem>();
  const storeSets = new Map<string, Set<string>>();
  const keySets = new Map<string, string[]>();
  // Active keys for the shared-library pass. Calling `activeOwnsKey` there did
  // a linear scan of the Amazon/companion arrays for every shared game.
  const activeKeys = new Set<string>();

  for (const s of S.epicSummaries) {
    const item = epicToLibraryItem(s);
    map.set(item.key, item);
    // Index by plain appName as well for seamless backward compatibility
    map.set(s.appName, item);
    activeKeys.add(s.appName);
    rememberCanon(storeSets, keySets, s.title, "Epic", s.appName);
  }
  for (const g of S.gogSummaries) {
    map.set(g.key, g);
    map.set(g.id, g);
    activeKeys.add(g.key);
    rememberCanon(storeSets, keySets, g.title, "GOG", g.key);
  }
  // Steam games installed on this PC join the unified map under `steam::<id>`.
  for (const g of S.steamSummaries) {
    map.set(g.key, g);
    activeKeys.add(g.key);
    rememberCanon(storeSets, keySets, g.title, "Steam", g.key);
  }
  // Amazon Games items live under `amazon::<product id>`.
  for (const g of S.amazonSummaries) {
    map.set(g.key, g);
    activeKeys.add(g.key);
    rememberCanon(storeSets, keySets, g.title, "Amazon Games", g.key);
  }
  // itch.io items live under `itch::<game id>`.
  for (const g of S.itchSummaries) {
    map.set(g.key, g);
    activeKeys.add(g.key);
    rememberCanon(storeSets, keySets, g.title, "itch.io", g.key);
  }
  for (const g of S.companionSummaries) {
    map.set(g.key, g);
    activeKeys.add(g.key);
    rememberCanon(storeSets, keySets, g.title, companionStoreLabel(g.source), g.key);
  }
  for (const c of S.customSummaries) {
    map.set(c.key, c);
    activeKeys.add(c.key);
    rememberCanon(storeSets, keySets, c.title, "Custom", c.key);
  }

  // Other accounts' games stay searchable/detail-openable through the same map
  // while the shared library is enabled — but only the ones this account does
  // not own, or the shared copy would replace the real, installed one.
  if (S.showSharedLibrary) {
    for (const g of S.sharedOwners.values()) {
      if (activeKeys.has(g.key)) continue;
      const item: LibraryItem = {
        key: g.key,
        source: g.store === "gog" ? "gog" : "epic",
        id: g.key.startsWith("gog::") ? g.key.slice(5) : g.key,
        title: g.title,
        developer: "",
        version: "—",
        installedVersion: null,
        installed: false,
        installPath: null,
        installSize: 0,
        coverUrl: g.cover,
        heroUrl: g.cover,
        description: "",
        updateAvailable: false,
        cloudSavesSupported: false,
        dlcCount: 0,
      };
      if (!map.has(item.key)) map.set(item.key, item);
      rememberCanon(storeSets, keySets, g.title, g.store === "gog" ? "GOG" : "Epic", g.key);
    }
  }
  S.allGamesMap = map;

  const storesMap = new Map<string, string>();
  for (const [canon, set] of storeSets.entries()) {
    storesMap.set(canon, Array.from(set).sort().join(", "));
  }
  canonStoresMap = storesMap;
  canonKeysMap = keySets;
  reconcileEaBackedCopies();
  notifyLibraryChanged();
}

/**
 * EA App is a delegated backend, not a second purchase. Match every primary
 * copy to its installed EA copy: when the primary is uninstalled, borrow the EA
 * install and route Play through `ea::...`; either way keep the EA source so the
 * launch notice can name the client.
 */
function reconcileEaBackedCopies(): void {
  S.epicBackendLaunch.clear();
  S.epicCopyOverrides.clear();
  S.epicEaSource.clear();

  const installedEa = new Map<string, LibraryItem>();
  for (const game of S.companionSummaries) {
    if (game.source !== "ea" || !game.installed || !game.installPath) continue;
    const canon = canonicalGameTitle(game.title);
    if (canon && !installedEa.has(canon)) installedEa.set(canon, game);
  }
  if (installedEa.size === 0) return;

  const primary: { key: string; title: string; installed: boolean }[] = [
    ...S.epicSummaries.map((game) => ({
      key: game.appName,
      title: game.title,
      installed: game.installed,
    })),
    ...S.gogSummaries.map((game) => ({
      key: game.key,
      title: game.title,
      installed: game.installed,
    })),
    ...S.amazonSummaries.map((game) => ({
      key: game.key,
      title: game.title,
      installed: game.installed,
    })),
    ...S.itchSummaries.map((game) => ({
      key: game.key,
      title: game.title,
      installed: game.installed,
    })),
    ...S.steamSummaries.map((game) => ({
      key: game.key,
      title: game.title,
      installed: game.installed,
    })),
  ];

  for (const row of primary) {
    const ea = installedEa.get(canonicalGameTitle(row.title));
    if (!ea) continue;
    S.epicEaSource.set(row.key, ea.key);
    if (row.installed) continue;
    S.epicBackendLaunch.set(row.key, ea.key);
    S.epicCopyOverrides.set(row.key, {
      installed: true,
      installPath: ea.installPath,
      installedVersion: ea.installedVersion || null,
    });
  }
}

/** Replace the parsed summary list and rebuild its lookup map. */
export function setEpicSummaries(sums: EpicSummary[]): void {
  S.epicSummaries = sums;
  S.epicSummariesMap = new Map(sums.map((s) => [s.appName, s]));
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Replace the GOG library item list and rebuild its lookup map. */
export function setGogSummaries(items: LibraryItem[]): void {
  S.gogSummaries = items;
  S.gogSummariesMap = new Map(items.map((item) => [item.id, item]));
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Replace the Amazon Games item list and rebuild the unified map. */
export function setAmazonSummaries(items: LibraryItem[]): void {
  S.amazonSummaries = items;
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Replace the itch.io item list and its lookup map. */
export function setItchSummaries(items: LibraryItem[]): void {
  S.itchSummaries = items;
  S.itchSummariesMap = new Map(items.map((item) => [item.key, item]));
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Replace the Steam library item list (installed games on this PC). */
export function setSteamSummaries(items: LibraryItem[]): void {
  S.steamSummaries = items;
  S.steamSummariesMap = new Map(items.map((item) => [`steam::${item.id}`, item]));
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Replace the custom games item list (manually added games). */
export function setCustomSummaries(items: LibraryItem[]): void {
  S.customSummaries = items;
  S.customSummariesMap = new Map(items.map((item) => [item.key, item]));
  // An edited custom cover replaces the wide art the page cached earlier.
  clearWideArtCache();
  rebuildAllGamesMap();
  S.libraryDataRev++;
}

/** Converts any store's LibraryItem into an EpicSummary structure for legacy views. */
export function libraryItemToSummary(g: LibraryItem): EpicSummary {
  return {
    appName: g.key,
    title: g.title,
    version: g.version,
    cover: g.coverUrl,
    description: g.description,
    dlcCount: g.dlcCount,
    installed: g.installed,
    installPath: g.installPath,
    installSize: g.installSize,
    installedVersion: g.installedVersion,
    updateAvailable: g.updateAvailable,
    downloading: g.downloading ?? false,
    bytesDownloaded: g.bytesDownloaded,
    bytesToDownload: g.bytesToDownload,
    genres: g.genres,
    releaseYear: g.releaseYear ?? null,
  };
}

/** Converts a GOG LibraryItem into an EpicSummary structure for legacy views. */
export function gogToEpicSummary(g: LibraryItem): EpicSummary {
  return libraryItemToSummary(g);
}

/**
 * Installed games with a newer build waiting. One source for the sidebar badge
 * and the bell's Updates tab, so the two counts can never disagree: hidden and
 * muted games are skipped, and a running transfer is not offered twice.
 */
export function pendingGameUpdates(): EpicSummary[] {
  const downloading = (id: string): boolean => {
    // A queued game has no S.downloads entry until its turn starts, but it
    // must not be offered again by the bell or the sidebar badge.
    if (S.dlQueueStatus.active === id || S.dlQueueStatus.queue.includes(id)) return true;
    if (gogQueuedInstalls().some((entry) => entry.appName === id)) return true;
    if (id.startsWith("amazon::") && amazonQueuedInstalls().some((entry) => `amazon::${entry.id}` === id)) return true;
    if (id.startsWith("itch::") && itchQueuedInstalls().some((entry) => `itch::${entry.id}` === id)) return true;
    const entry = S.downloads.get(id);
    if (entry && !entry.done) return true;
    const itch = S.itchProgress.get(id);
    return Boolean(itch && !itch.done);
  };
  const out: EpicSummary[] = [];
  for (const s of S.epicSummaries) {
    if (S.hiddenGames.has(s.appName) || S.ignoredUpdates.has(s.appName)) continue;
    if (downloading(s.appName)) continue;
    // A catalog check can report a newer version before the summary flag flips.
    if (s.installed && (s.updateAvailable || S.availableUpdates.has(s.appName))) out.push(s);
  }
  for (const g of S.gogSummaries) {
    if (S.hiddenGames.has(g.key) || S.ignoredUpdates.has(g.key)) continue;
    if (downloading(g.key)) continue;
    if (g.installed && g.updateAvailable) out.push(libraryItemToSummary(g));
  }
  for (const g of S.amazonSummaries) {
    if (S.hiddenGames.has(g.key) || S.ignoredUpdates.has(g.key)) continue;
    if (downloading(g.key)) continue;
    if (g.installed && g.updateAvailable) out.push(libraryItemToSummary(g));
  }
  for (const g of S.itchSummaries) {
    if (S.hiddenGames.has(g.key) || S.ignoredUpdates.has(g.key)) continue;
    if (downloading(g.key)) continue;
    if (g.installed && g.updateAvailable) out.push(libraryItemToSummary(g));
  }
  // Only launcher-managed EA and Ubisoft installs carry this flag; client-owned
  // copies report updates inside their own client.
  for (const g of S.companionSummaries) {
    if ((g.source !== "ea" && g.source !== "ubisoft") || !g.installed || !g.updateAvailable || g.downloading) continue;
    if (S.hiddenGames.has(g.key) || S.ignoredUpdates.has(g.key)) continue;
    if (g.source === "ea" && S.eaContentInstalling.has(g.id)) continue;
    if (g.source === "ubisoft") {
      const pid = Number(g.id);
      if (pid > 0 && S.ubiDirectInstalling.has(pid)) continue;
      const pathLow = (g.installPath || "").toLowerCase();
      const pending = Object.values(S.ubiDirectUpdates).find(
        (u) =>
          (pathLow && u.installDir.toLowerCase() === pathLow) ||
          String(u.productId) === g.id ||
          (u.uplayId > 0 && String(u.uplayId) === g.id),
      );
      if (pending && S.ubiDirectInstalling.has(pending.productId)) continue;
    }
    out.push(libraryItemToSummary(g));
  }
  for (const g of S.steamSummaries) {
    if (S.hiddenGames.has(g.key) || S.ignoredUpdates.has(g.key)) continue;
    // Direct updates run outside Steam's client; their own transfer owns the row.
    if (S.steamDirectInstalling.has(g.id)) continue;
    // Steam owns the transfer: a downloading game has a job, not a pending update.
    if (g.installed && g.updateAvailable && !g.downloading) out.push(libraryItemToSummary(g));
  }
  return out.map(applyCustomTitle);
}

/** Returns all games across all stores as EpicSummary items. */
export function allStoreSummaries(): EpicSummary[] {
  const items = S.epicSummaries;
  const gog = S.gogSummaries.length > 0 ? S.gogSummaries.map(libraryItemToSummary) : [];
  const amazon = S.amazonSummaries.length > 0 ? S.amazonSummaries.map(libraryItemToSummary) : [];
  const itch = S.itchSummaries.length > 0 ? S.itchSummaries.map(libraryItemToSummary) : [];
  const steam = S.steamSummaries.length > 0 ? S.steamSummaries.map(libraryItemToSummary) : [];
  // Companion launcher games (EA, Ubisoft, Xbox, Battle.net) belong to the same
  // union: the palette, collections and hidden-games search all use this list.
  const companion = S.companionSummaries.length > 0 ? S.companionSummaries.map(libraryItemToSummary) : [];
  const custom = S.customSummaries.length > 0 ? S.customSummaries.map(libraryItemToSummary) : [];
  if (gog.length === 0 && amazon.length === 0 && itch.length === 0 && steam.length === 0 && companion.length === 0 && custom.length === 0) {
    return items.map(applyCustomTitle);
  }
  return [...items, ...gog, ...amazon, ...itch, ...steam, ...companion, ...custom].map(applyCustomTitle);
}

let uniqueStoreSummariesKey = "";
let uniqueStoreSummariesCache: EpicSummary[] = [];

/**
 * One representative summary per title across every store copy (the installed
 * copy wins), with hidden games left out. Collections, series and library
 * totals share the unified base list so counts never disagree across the screen.
 */
export function uniqueStoreSummaries(): readonly EpicSummary[] {
  const cacheKey = `${S.libraryDataRev}:${S.showSharedLibrary ? 1 : 0}`;
  if (uniqueStoreSummariesKey === cacheKey) return uniqueStoreSummariesCache;
  uniqueStoreSummariesCache = libraryBaseSummaries({ splitCopies: false }).map(applyCustomTitle);
  uniqueStoreSummariesKey = cacheKey;
  return uniqueStoreSummariesCache;
}

/** Canonical titles owned on a primary store (Epic, GOG, Amazon, itch, Steam). */
export function primaryPurchaseTitles(): Set<string> {
  const titles = new Set<string>();
  const add = (title: string): void => {
    const canon = canonicalGameTitle(title);
    if (canon) titles.add(canon);
  };
  for (const s of S.epicSummaries) add(s.title);
  for (const g of S.gogSummaries) add(g.title);
  for (const g of S.amazonSummaries) add(g.title);
  for (const g of S.itchSummaries) add(g.title);
  for (const g of S.steamSummaries) add(g.title);
  return titles;
}

/**
 * One card per title. A saved choice wins. Otherwise an installed GOG copy
 * replaces an uninstalled Epic copy; Steam does not replace an Epic row.
 */
export function pickShownCopy(list: EpicSummary[]): EpicSummary {
  const canon = canonicalGameTitle(list[0].title);
  const saved = canon ? S.preferredVersions[canon] : undefined;
  if (saved) {
    const hit = list.find((item) => item.appName === saved);
    if (hit) return hit;
  }
  let chosen = list[0];
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (!chosen.installed && item.installed && !item.appName.startsWith("steam::")) chosen = item;
  }
  return chosen;
}

export interface LibraryBaseOptions {
  /** Storefronts to include; omitted means every store. */
  stores?: ReadonlySet<GameSource>;
  /** Member keys of the active manual collection (preferred representative). */
  prefer?: ReadonlySet<string>;
  /** One row per store copy instead of one row per canonical title. */
  splitCopies?: boolean;
}

/**
 * Base library rows before search, quick views, collections and facet filters.
 * The grid and `totalLibraryGamesCount()` both read this list, so the header
 * total, a narrowed "X of Y" count and Discord presence cannot disagree with
 * the cards on screen.
 */
export function libraryBaseSummaries(options: LibraryBaseOptions = {}): EpicSummary[] {
  const stores = options.stores;
  const shown = (source: GameSource): boolean => !stores || stores.has(source);
  const prefer = options.prefer;
  const splitCopies = options.splitCopies ?? S.separateCopies;
  const groups = new Map<string, EpicSummary[]>();
  const copies: EpicSummary[] = [];
  // Canonical titles owned on a primary store that is actually shown by this
  // filter. A filtered-out primary store (for example Steam while the library
  // is filtered to EA App) must not hide the EA App copy of the same title.
  const primaryTitles = new Set<string>();
  const addPrimaryTitle = (title: string): void => {
    const canon = canonicalGameTitle(title);
    if (canon) primaryTitles.add(canon);
  };
  const withOverride = (s: EpicSummary): EpicSummary => {
    const override = S.epicCopyOverrides.get(s.appName);
    return override ? { ...s, ...override } : s;
  };
  const push = (s: EpicSummary): void => {
    if (S.hiddenGames.has(s.appName)) return;
    if (splitCopies) {
      copies.push(s);
      return;
    }
    const canon = canonicalGameTitle(s.title) || `\0${s.appName}`;
    const list = groups.get(canon);
    if (list) list.push(s);
    else groups.set(canon, [s]);
  };
  const shared = S.showSharedLibrary
    ? Array.from(S.sharedOwners.values())
    : [];
  if (shown("epic")) {
    for (const s of S.epicSummaries) {
      addPrimaryTitle(s.title);
      push(withOverride(s));
    }
    for (const g of shared) {
      if (g.key.startsWith("gog::")) continue;
      // Separate-copies mode lists store copies explicitly; a shared entry
      // owned by this account would otherwise duplicate its own key.
      if (splitCopies && activeOwnsKey(g.key)) continue;
      push(sharedToSummary(g));
    }
  }
  if (shown("gog")) {
    for (const g of S.gogSummaries) {
      addPrimaryTitle(g.title);
      push(withOverride(libraryItemToSummary(g)));
    }
    for (const g of shared) {
      if (!g.key.startsWith("gog::")) continue;
      if (splitCopies && activeOwnsKey(g.key)) continue;
      push(sharedToSummary(g));
    }
  }
  if (shown("amazon")) {
    for (const g of S.amazonSummaries) {
      addPrimaryTitle(g.title);
      push(withOverride(libraryItemToSummary(g)));
    }
  }
  if (shown("itch")) {
    for (const g of S.itchSummaries) {
      addPrimaryTitle(g.title);
      push(withOverride(libraryItemToSummary(g)));
    }
  }
  if (shown("steam")) {
    for (const g of S.steamSummaries) {
      addPrimaryTitle(g.title);
      push(withOverride(libraryItemToSummary(g)));
    }
  }
  if (shown("custom")) {
    for (const g of S.customSummaries) push(libraryItemToSummary(g));
  }
  for (const g of S.companionSummaries) {
    if (!shown(g.source)) continue;
    // EA App and Rockstar Games Launcher are installed backends for a purchase
    // on a primary store; showing the same title twice makes the linked
    // entitlement look like a second purchase. Separate-copies mode lists every
    // store copy explicitly.
    if (
      !splitCopies &&
      (g.source === "ea" || g.source === "rockstar") &&
      primaryTitles.has(canonicalGameTitle(g.title))
    ) {
      continue;
    }
    push(libraryItemToSummary(g));
  }
  if (splitCopies) return copies;
  const out: EpicSummary[] = [];
  for (const list of groups.values()) {
    if (prefer) {
      const chosen = list.find((item) => prefer.has(item.appName));
      if (chosen) {
        out.push(chosen);
        continue;
      }
    }
    out.push(pickShownCopy(list));
  }
  return out;
}

/** Apply the EA-backed installed facts to a primary-store copy. */
function withCopyOverride(appName: string, summary: EpicSummary | undefined): EpicSummary | undefined {
  if (!summary) return undefined;
  const override = S.epicCopyOverrides.get(appName);
  return override ? { ...summary, ...override } : summary;
}

function summaryWithTitle(summary: EpicSummary | undefined): EpicSummary | undefined {
  return summary ? applyCustomTitle(summary) : undefined;
}

/** O(1) summary lookup by app name (Epic or GOG or Steam). */
export function summaryOf(appName: string): EpicSummary | undefined {
  if (appName.startsWith("gog::")) {
    const cleanId = appName.slice(5);
    const g = S.gogSummariesMap.get(cleanId) || S.gogSummariesMap.get(appName);
    if (g) return summaryWithTitle(withCopyOverride(appName, gogToEpicSummary(g)));
  }
  if (appName.startsWith("steam::")) {
    const item = S.steamSummariesMap.get(appName);
    if (item) return summaryWithTitle(withCopyOverride(appName, libraryItemToSummary(item)));
  }
  if (appName.startsWith("custom::")) {
    const item = S.customSummariesMap.get(appName);
    if (item) return summaryWithTitle(libraryItemToSummary(item));
  }
  const own = S.epicSummariesMap.get(appName);
  if (own) return summaryWithTitle(withCopyOverride(appName, own));
  // Companion launcher games (EA, Ubisoft, Xbox, Battle.net) and Amazon Games
  // live in the unified map under `<store>::<id>`.
  const unified = S.allGamesMap.get(appName);
  if (unified && (isCompanionKey(unified.key) || unified.source === "amazon" || unified.source === "itch")) {
    return summaryWithTitle(withCopyOverride(appName, libraryItemToSummary(unified)));
  }
  // Games that only another saved account owns resolve to a shared entry so the
  // detail page can show the owner and offer the account switch.
  const shared = sharedOwnerOf(appName);
  if (shared) return summaryWithTitle(sharedToSummary(shared));
  return undefined;
}

/**
 * True when the active account's own libraries carry this key. Two accounts can
 * own the same game: the shared library then only exists for the games this
 * account does not have, and the page belongs to the active copy.
 */
export function activeOwnsKey(key: string): boolean {
  if (S.epicSummariesMap.has(key)) return true;
  if (key.startsWith("gog::")) {
    return S.gogSummariesMap.has(key.slice(5)) || S.gogSummariesMap.has(key);
  }
  if (key.startsWith("steam::")) return S.steamSummariesMap.has(key);
  if (key.startsWith("custom::")) return S.customSummariesMap.has(key);
  if (keySetOf(S.amazonSummaries).has(key)) return true;
  if (S.itchSummariesMap.has(key)) return true;
  return keySetOf(S.companionSummaries).has(key);
}

/**
 * Key sets for the two stores that still live in plain arrays. The arrays are
 * replaced on refresh, never edited in place, so the WeakMap follows the exact
 * list that a lookup saw and the index is rebuilt on the next refresh.
 */
const summaryKeySets = new WeakMap<readonly { key: string }[], Set<string>>();
function keySetOf(items: readonly { key: string }[]): Set<string> {
  let keys = summaryKeySets.get(items);
  if (!keys) {
    keys = new Set(items.map((item) => item.key));
    summaryKeySets.set(items, keys);
  }
  return keys;
}

/** Owner of a game that belongs to another saved account (shared library). */
export function sharedOwnerOf(key: string): import("../epic").SharedGame | undefined {
  const owner = S.sharedOwners.get(key);
  if (!owner) return undefined;
  return activeOwnsKey(key) ? undefined : owner;
}

/** Store of a library key: `epic` (no prefix), or `<store>::<id>`. */
export function sourceOfKey(key: string): import("./types").GameSource {
  if (key.startsWith("custom::")) return "custom";
  if (key.startsWith("gog::")) return "gog";
  if (key.startsWith("steam::")) return "steam";
  if (key.startsWith("ea::")) return "ea";
  if (key.startsWith("ubisoft::")) return "ubisoft";
  if (key.startsWith("xbox::")) return "xbox";
  if (key.startsWith("battlenet::")) return "battlenet";
  if (key.startsWith("riot::")) return "riot";
  if (key.startsWith("rockstar::")) return "rockstar";
  if (key.startsWith("amazon::")) return "amazon";
  if (key.startsWith("itch::")) return "itch";
  return "epic";
}

/** True for a store owned and launched by its own client. */
export function isCompanionSource(source: string): boolean {
  // Amazon Games is launcher-managed (Nile installs and launches it), so it is
  // not routed through the companion client commands.
  return source !== "epic" && source !== "gog" && source !== "steam" && source !== "amazon" && source !== "itch" && source !== "custom";
}

/** True for games owned and launched by another client (EA, Ubisoft, Xbox, Battle.net, Riot, Rockstar). */
export function isCompanionKey(appName: string): boolean {
  return isCompanionSource(sourceOfKey(appName));
}

/** Minimal summary for a shared (other-account) game. */
export function sharedToSummary(g: import("../epic").SharedGame): EpicSummary {
  return {
    appName: g.key,
    title: g.title,
    version: "—",
    cover: g.cover,
    description: "",
    dlcCount: 0,
    installed: false,
    installPath: null,
    installSize: 0,
    installedVersion: null,
    updateAvailable: false,
  };
}

function itemWithCustomTitle(item: LibraryItem | undefined): LibraryItem | undefined {
  if (!item) return undefined;
  const title = customTitleOf(item.key, item.title);
  return title && title !== item.title ? { ...item, title } : item;
}

/** O(1) unified lookup of any library item by composite key (`source::id`) or plain id. */
export function libraryItemOf(keyOrId: string, source?: GameSource): LibraryItem | undefined {
  if (keyOrId.includes("::")) {
    return itemWithCustomTitle(S.allGamesMap.get(keyOrId));
  }
  if (source) {
    return itemWithCustomTitle(S.allGamesMap.get(`${source}::${keyOrId}`));
  }
  return itemWithCustomTitle(
    S.allGamesMap.get(keyOrId) ||
    S.allGamesMap.get(`epic::${keyOrId}`) ||
    S.allGamesMap.get(`gog::${keyOrId}`) ||
    S.allGamesMap.get(`steam::${keyOrId}`)
  );
}

/** O(1) raw metadata lookup by app name. */
export function rawOf(appName: string): EpicGame | undefined {
  return S.epicGamesRawMap.get(appName);
}

/** Stores shown in the game page version selector. */
export type GameVersionSource = GameSource;

export interface GameVersion {
  source: GameVersionSource;
  /** Library key for managed stores. */
  appName: string;
  title: string;
  installed: boolean;
  version: string | null;
  installPath: string | null;
}

/** Strips edition labels and punctuation to produce a canonical comparison key. */
export function canonicalGameTitle(title: string): string {
  if (!title) return "";
  let s = title.toLowerCase();
  // "Enhanced Edition" is a SKU of the same game (Dying Light). Standalone
  // "Enhanced" is a different product (GTA V Enhanced vs Legacy) and stays.
  s = s.replace(/\benhanced edition\b/gi, "");
  // "Remastered" is a separate product with its own app id (The Wolf Among Us
  // vs The Wolf Among Us Remastered), so it must not collapse into the base
  // title; the same title on two stores still matches.
  s = s.replace(/[:\-–—]\s*(standard|deluxe|gold|premium|definitive|ultimate|special|complete|anniversary|director'?s cut|goty|game of the year).*/i, "");
  s = s.replace(/\b(standard|deluxe|gold|premium|definitive|ultimate|special|complete|anniversary|goty|game of the year)\s*(edition|surum|sürüm)?\b/gi, "");
  s = s.replace(/\b(director'?s cut|base game|ana oyun|temel oyun|edition|sürüm|surum)\b/gi, "");
  return s.replace(/[^a-z0-9]+/g, " ").trim();
}

/** Product family token so Enhanced / Legacy SKUs are not merged. */
function productFamily(title: string): "enhanced" | "legacy" | "base" {
  const s = title.toLowerCase();
  if (/\benhanced\b/.test(s) && !/\benhanced edition\b/.test(s)) return "enhanced";
  if (/\blegacy\b/.test(s) && !/\blegacy of\b/.test(s)) return "legacy";
  return "base";
}

function pickStoreMatch<T>(
  items: T[],
  titleOf: (item: T) => string,
  installedOf: (item: T) => boolean,
  currentTitle: string,
): T | undefined {
  const canon = canonicalGameTitle(currentTitle);
  if (!canon) return undefined;
  const family = productFamily(currentTitle);
  const matches = items.filter((item) => canonicalGameTitle(titleOf(item)) === canon);
  if (matches.length === 0) return undefined;
  let best = matches[0];
  let bestScore = -1;
  for (const item of matches) {
    const title = titleOf(item);
    let score = 0;
    if (productFamily(title) === family) score += 10;
    if (title.toLowerCase() === currentTitle.toLowerCase()) score += 5;
    if (installedOf(item)) score += 1;
    if (score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}

/** The fields a store-version row needs; `LibraryItem` satisfies it. */
export type StoreCopy = Pick<LibraryItem, "key" | "source" | "title" | "installed" | "version" | "installPath">;

/**
 * Every linked-client copy of one title, the open copy first. One title can be
 * owned twice (Battle.net and Xbox cross-buy), and the game page has to offer
 * both instead of collapsing them into the best match.
 */
export function companionCopiesOf(copies: StoreCopy[], currentTitle: string, currentKey: string): StoreCopy[] {
  const canon = canonicalGameTitle(currentTitle);
  if (!canon) return [];
  const family = productFamily(currentTitle);
  const sameFamily = copies.filter(
    (copy) => canonicalGameTitle(copy.title) === canon && productFamily(copy.title) === family,
  );
  const pool = sameFamily.length > 0 ? sameFamily : copies.filter((copy) => canonicalGameTitle(copy.title) === canon);
  const seen = new Set<string>();
  const rows: StoreCopy[] = [];
  const ordered = [...pool].sort(
    (a, b) => Number(b.key === currentKey) - Number(a.key === currentKey),
  );
  for (const copy of ordered) {
    // One row per store: a second copy from the same client is the same
    // purchase (or an edition label the launcher should not repeat).
    if (seen.has(copy.source)) continue;
    seen.add(copy.source);
    rows.push(copy);
  }
  return rows;
}

/** Finds all available store versions (e.g. Epic and GOG) of a given game. */
export function gameVersionsOf(appNameOrTitle: string): GameVersion[] {
  const current = summaryOf(appNameOrTitle);
  // Store copies still match on the real title, not a player-chosen display name.
  const title = current?.originalTitle || current?.title || appNameOrTitle;
  const canon = canonicalGameTitle(title);
  if (!canon) return [];

  const versions: GameVersion[] = [];

  const epicMatch = pickStoreMatch(S.epicSummaries, (s) => s.title, (s) => s.installed, title);
  if (epicMatch) {
    versions.push({
      source: "epic",
      appName: epicMatch.appName,
      title: epicMatch.title,
      installed: epicMatch.installed,
      version: epicMatch.version,
      installPath: epicMatch.installPath || null,
    });
  }

  const gogMatch = pickStoreMatch(S.gogSummaries, (g) => g.title, (g) => g.installed, title);
  if (gogMatch) {
    versions.push({
      source: "gog",
      appName: gogMatch.key,
      title: gogMatch.title,
      installed: gogMatch.installed,
      version: gogMatch.version,
      installPath: gogMatch.installPath || null,
    });
  }

  const steamMatch = pickStoreMatch(S.steamSummaries, (g) => g.title, (g) => g.installed, title);
  if (steamMatch) {
    versions.push({
      source: "steam",
      appName: steamMatch.key,
      title: steamMatch.title,
      installed: steamMatch.installed,
      version: steamMatch.version,
      installPath: steamMatch.installPath || null,
    });
  }

  // Games the linked clients own (EA, Ubisoft, Xbox, Battle.net) are copies of
  // the same title too; the selector can switch to them. EA App and Rockstar
  // Games Launcher are delegated backends: when a primary store owns the title,
  // their copy is the installed backend for that purchase, not a second
  // purchase. Ubisoft, Xbox, Battle.net and Riot copies stay selectable because
  // the player can own and install the same title there independently.
  const primaryOwned = versions.length > 0;
  for (const copy of companionCopiesOf(S.companionSummaries, title, appNameOrTitle)) {
    const delegated =
      (copy.source === "ea" || copy.source === "rockstar") && primaryOwned && !isCompanionKey(appNameOrTitle);
    if (delegated) continue;
    versions.push({
      source: copy.source,
      appName: copy.key,
      title: copy.title,
      installed: copy.installed,
      version: copy.version,
      installPath: copy.installPath || null,
    });
  }

  return versions;
}

/** True when the active library store filter shows this key's storefront. */
function storeEnabledForLibrary(key: string): boolean {
  return S.enabledStores.size === 0 || S.enabledStores.has(sourceOfKey(key));
}

/**
 * The primary-store page that represents an EA App copy in the combined
 * library, or null when the EA App copy should open as its own page: separate
 * copies mode shows every copy explicitly, and a filter that hides the primary
 * storefront leaves the EA App copy as the only visible entry.
 */
export function delegatedPrimaryCopy(eaKey: string): string | null {
  if (!eaKey.startsWith("ea::") || S.separateCopies) return null;
  const primary = gameVersionsOf(eaKey).find(
    (version) => !isCompanionKey(version.appName) && storeEnabledForLibrary(version.appName),
  );
  return primary && primary.appName !== eaKey ? primary.appName : null;
}

/** Returns the formatted store label(s) for a game (e.g. "Epic", "GOG", "Epic, GOG") in O(1). */
export function gameStoresLabel(appNameOrTitle: string): string {
  const canon = canonicalGameTitle(appNameOrTitle);
  const found = canonStoresMap.get(canon);
  if (found) return found;
  if (appNameOrTitle.startsWith("steam::") || S.steamSummariesMap.has(appNameOrTitle)) return "Steam";
  if (appNameOrTitle.startsWith("gog::") || S.gogSummariesMap.has(appNameOrTitle)) return "GOG";
  if (appNameOrTitle.startsWith("ea::")) return "EA App";
  if (appNameOrTitle.startsWith("ubisoft::")) return "Ubisoft Connect";
  if (appNameOrTitle.startsWith("xbox::")) return "Xbox";
  if (appNameOrTitle.startsWith("battlenet::")) return "Battle.net";
  if (appNameOrTitle.startsWith("riot::")) return "Riot Games";
  if (appNameOrTitle.startsWith("rockstar::")) return "Rockstar Games";
  return "Epic";
}

/**
 * Deduplicated library size, excluding hidden games.
 * Copies of one title on Epic, GOG and Steam count once, matching the grid.
 */
let totalCountKey = "";
let totalCountValue = 0;

export function totalLibraryGamesCount(): number {
  // The header, search placeholder and rail All row share this exact total.
  const cacheKey = `${S.libraryDataRev}:${S.showSharedLibrary ? 1 : 0}:${S.separateCopies ? 1 : 0}`;
  if (totalCountKey === cacheKey) return totalCountValue;
  // Count the same unfiltered rows the grid renders so the All header,
  // "X of Y" and Discord presence can never drift by a card.
  totalCountValue = libraryBaseSummaries().length;
  totalCountKey = cacheKey;
  return totalCountValue;
}

/**
 * True when a library lens narrows the grid: a collection/series/progress
 * view, the Favorites or Installed filter, a search query, or advanced filter
 * facets. Store toggles are reflected by the visible count itself.
 */
export function libraryLensActive(): boolean {
  if (S.activeCollectionId !== null && S.activeCollectionId !== "all") return true;
  if (S.epicFilter !== "all") return true;
  if (S.query.trim() !== "") return true;
  const f = S.libFilters;
  return (
    f.status.size +
    f.achievements.size +
    f.playtime.size +
    f.size.size +
    f.genres.size +
    f.years.size +
    f.ratings.size +
    f.developers.size
  ) > 0;
}

/**
 * Header count for the library: the visible count when unfiltered (or narrowed
 * only by store toggles), "X of Y games" while a lens, query or advanced filter
 * is active.
 */
export function libraryHeadingLabel(): string {
  const total = totalLibraryGamesCount();
  const visible = S.libraryVisibleCount >= 0 ? S.libraryVisibleCount : total;
  if (libraryLensActive()) return t("lib.gameCountOf", { visible, total });
  return t("lib.gameCount", { count: visible });
}

/**
 * Resolve the wide landscape artwork used by hero banners and the detail
 * drawer. Priority: custom user hero -> Epic key art -> portrait cover.
 */
export function epicWideArt(s: EpicSummary): string | null {
  const customHero = S.customHeroes[s.appName];
  if (customHero) return customHero;
  const cached = wideArtCache.get(s.appName);
  if (cached !== undefined) return cached;

  // Custom games keep the store's hero/header beside the portrait cover.
  if (s.appName.startsWith("custom::")) {
    const game = S.customGames.find((item) => item.id === s.appName);
    if (game?.heroUrl || game?.headerUrl) {
      return game.heroUrl || game.headerUrl || null;
    }
  }

  if (s.appName.startsWith("steam::")) {
    // The flat CDN hero 404s for newer titles. Only the resolved store art is
    // worth remembering; guessing the flat path would hide it for the session.
    const appId = s.appName.slice("steam::".length);
    const resolved = cachedSteamHero(appId);
    if (resolved && !isFlatSteamArt(resolved)) {
      wideArtCache.set(s.appName, resolved);
      return resolved;
    }
    const hero = S.steamSummariesMap.get(s.appName)?.heroUrl;
    // Older titles still answer on the flat path, so it is not discarded when
    // it is all we have.
    if (hero && !isFlatSteamArt(hero)) return hero;
    // A store without a wide picture still has its portrait capsule, which the
    // hero renders contained instead of stretching a thumbnail.
    const resolvedCover = cachedSteamCover(appId);
    if (resolvedCover && !isFlatSteamArt(resolvedCover)) return resolvedCover;
    if (hero) return hero;
  }

  if (s.appName.startsWith("gog::")) {
    const rawId = s.appName.slice(5);
    const item = S.gogSummariesMap.get(rawId) || S.allGamesMap.get(s.appName);
    if (item?.heroUrl && !item.heroUrl.includes("_glx_vertical_cover")) {
      wideArtCache.set(s.appName, item.heroUrl);
      return item.heroUrl;
    }
    if (item?.coverUrl) {
      const hero = item.coverUrl
        .replace("_glx_vertical_cover.jpg", "_glx_bg_top_padding_7.jpg")
        .replace("_product_card_v2_mobile_slider_639.jpg", "_glx_bg_top_padding_7.jpg");
      wideArtCache.set(s.appName, hero);
      return hero;
    }
  }

  // Amazon Games: the library keeps the wide key art beside the portrait cover.
  if (s.appName.startsWith("amazon::")) {
    const item = S.allGamesMap.get(s.appName);
    if (item?.heroUrl) {
      wideArtCache.set(s.appName, item.heroUrl);
      return item.heroUrl;
    }
  }

  // Companion games (EA, Ubisoft, Xbox, Battle.net, Riot): the client catalog
  // ships a wide background. The portrait cover must never be stretched into
  // the banner.
  if (isCompanionKey(s.appName)) {
    const item = S.allGamesMap.get(s.appName);
    if (item?.heroUrl) {
      wideArtCache.set(s.appName, item.heroUrl);
      return item.heroUrl;
    }
  }

  let url: string | null = s.cover;
  const imgs = rawOf(s.appName)?.metadata?.keyImages;
  if (Array.isArray(imgs)) {
    for (const t of [
      "DieselStoreFrontWide",
      "OfferImageWide",
      "DieselGameBoxWide",
      "Horizontal",
      "featuredMedia",
      "TakeoverArt",
      "DieselGameBox",
      "DieselGameBoxTall",
      "OfferImageTall",
    ]) {
      const found = imgs.find((i) => i?.type === t && typeof i?.url === "string");
      if (found) {
        url = found.url;
        break;
      }
    }
  }
  wideArtCache.set(s.appName, url);
  return url;
}
