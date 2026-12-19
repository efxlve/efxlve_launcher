/**
 * Library view: quiet Steam / Epic cover wall.
 *
 * Default All is a portrait grid only. Filters are plain text. Cards rest as
 * covers. Hover scales the cover with a light rim. The only badge is Running.
 * Full-page innerHTML of a grown 500-card chunk is treated as a bug.
 */

import { INITIAL_CARD_CHUNK, LIB_PAGE_SIZES, LIBRARY_RESULTS_EVENT, MORE_CARD_CHUNK, PREFETCH_COVERS, isTauri } from "../../core/constants";
import { viewEl } from "../../core/dom";
import { measureFolders, measuredSize } from "../../core/folder-size";
import { formatGenreLabel, genreSearchTokens } from "../../core/genres";
import { achSummaryOf, epicActionButtons, epicArt, epicArtUrl, epicDlProgress, isAppPlatinum, libraryCardBadge, libraryCoverStats, libraryDlBar, libraryInstalledIcon, libraryListDimmed, listAchievementCell, patchLibraryCardElement } from "../../core/game-view";
import { emptyState, icon } from "../../core/icons";
import { collectionGames, collectionMatch, matchCollectionGame, type CollectionMatch } from "../../core/game-collections";
import { isCollectionPinned, pinnedCollectionsForTabs, reorderPinnedCollections } from "../../core/collection-pins";
import { allStoreSummaries, applyCustomTitle, canonicalGameTitle, compareLibraryRecent, displayTitleOf, libraryItemToSummary, libraryPlaytime, rawOf, sourceOfKey, storeKeysForTitle, summaryOf, totalLibraryGamesCount, uniqueStoreSummaries } from "../../core/selectors";
import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { ensureGameRatingsLoaded, gameRatingOf } from "../../core/game-ratings";
import { hltbStoryHoursOf } from "../../core/hltb-times";
import { primeGameScene } from "../../core/game-scene";
import { IMAGE_COVER_WIDTH, primeCachedImages, warmImages } from "../../core/picture-cache";
import { isSmartCollection, smartCollection } from "./smart-collections";
import { storeLogo } from "../store/store-logos";
import { startPanelHtml, startPanelSkipped } from "../onboarding/start-panel";
import { contextHintHtml, tipHintSeen } from "../tips/contextual-hints";
import { STORE_LABELS } from "../store/store-view";
import { S, applyTabSort } from "../../core/state";
import { toast } from "../../core/toast";
import { esc, fmtBytes, fmtPlaytime } from "../../core/utils";

import { epicReorderCollections, type EpicSummary } from "../../epic";
import type { GameSource } from "../../core/types";
import { t } from "../../i18n";
import { sharedSummaries } from "./shared-library";
import { steamAppOsList } from "./steam-library";
import { effectiveEnabledStores, enabledStoreKey, pickShownCopy, primaryPurchaseTitles, repairStoreFilterSelection, singleStoreFilter, storeFilterCounts, storeFilterLabel, storeFilterMenuHtml, storeFilterRowOn, storeFilterButtonContent, storeFilterTooltip, storeShortName } from "./store-filter";
import { coverSizeMenuHtml, listDensityMenuHtml, syncDensityMenu } from "./library-options";
import { closeLibFilterPanel, effectiveInstallSize, genresOf, libFiltersActiveCount, matchesLibFilters, mountLibFilterPanel, primaryGenreOf, renderActiveFilterChips, studioOf, syncLibFilterHeaderBtn } from "./library-filters";
import { registerAlphaJumpHandler, syncLibraryAlphaRail } from "./library-alpha";
import { initLibraryHeadAutoHide } from "./library-head";
import { buildLibraryGroups, effectiveLibGroupBy, getGroupByOptions, planGroupedLibraryMounts, renderGroupedLibraryItems } from "./library-groups";
import { effectiveReleaseYear, getSortOptions, libraryCollator, seriesSortKeys, titleComparator } from "./library-sort";
import { customSortNameOf } from "./sort-name";
import { collectionRailSignature, renderCollectionRail, syncCollectionRailActive } from "../collections/collections-rail";
import { seriesKeyFromCollectionId } from "../../core/series";
import { activeSeriesGroup, seriesHasSummary, seriesMembership } from "./library-series";
import {
  collectionMemberGames,
  collectionRulesOf,
  isSmartStoredCollection,
  seriesUpgradeTarget,
  smartCollectionMembership,
  summaryMatchesSmartMembership,
} from "../collections/collection-rule-facts";
import { describeCollectionRules } from "../collections/collection-rule-text";

/**
 * Parses the search box into plain terms plus `key:value` operators:
 * `dev:<studio>`, `genre:<tag>`, `is:installed|notinstalled|fav|update|<store>`.
 */
function parseQuery(q: string): {
  terms: string[];
  dev: string;
  genre: string;
  installed: boolean;
  notInstalled: boolean;
  fav: boolean;
  update: boolean;
  source: string;
} {
  const out = { terms: [] as string[], dev: "", genre: "", installed: false, notInstalled: false, fav: false, update: false, source: "" };
  for (const tk of q.split(/\s+/)) {
    if (!tk) continue;
    if (tk.startsWith("dev:") || tk.startsWith("studio:")) out.dev = tk.slice(tk.indexOf(":") + 1).toLowerCase();
    else if (tk.startsWith("genre:") || tk.startsWith("tag:")) out.genre = tk.slice(tk.indexOf(":") + 1).toLowerCase();
    else if (tk === "is:installed") out.installed = true;
    else if (tk === "is:notinstalled") out.notInstalled = true;
    else if (tk === "is:fav" || tk === "is:favorite") out.fav = true;
    else if (tk === "is:update" || tk === "is:updates") out.update = true;
    else if (tk === "is:epic") out.source = "epic";
    else if (tk === "is:gog") out.source = "gog";
    else if (tk === "is:steam") out.source = "steam";
    else if (tk === "is:amazon") out.source = "amazon";
    else if (tk === "is:xbox") out.source = "xbox";
    else if (tk === "is:ea") out.source = "ea";
    else if (tk === "is:ubisoft") out.source = "ubisoft";
    else if (tk === "is:battlenet" || tk === "is:bnet") out.source = "battlenet";
    else if (tk === "is:riot") out.source = "riot";
    else if (tk === "is:rockstar") out.source = "rockstar";
    else if (tk === "is:custom") out.source = "custom";
    else out.terms.push(tk);
  }
  return out;
}

/** Higher means more of the achievement set is unlocked. Games without data stay at the bottom. */
function achievementRank(appName: string): number {
  const a = achSummaryOf(appName);
  if (!a?.supported || !a.total_achievements) return 0;
  return a.user_unlocked / a.total_achievements;
}

let visibleCache: EpicSummary[] | null = null;
let visibleCacheSig = "";

function visibleSignature(): string {
  // Only cheap, stable keys belong here. Counters such as fav/update/playtime
  // sizes miss add+remove pairs, so those writers bump `libraryDataRev`.
  return [
    S.query,
    S.epicFilter,
    S.epicSort,
    enabledStoreKey(),
    S.activeCollectionId ?? "",
    String(S.libraryDataRev),
    String(S.libFiltersRev),
    S.appLanguage,
    S.epicRecent.join(","),
    S.separateCopies ? "split" : "merged",
  ].join("\x1f");
}

export function invalidateLibraryVisibleCache(): void {
  visibleCache = null;
  visibleCacheSig = "";
  S.libraryVisibleCount = -1;
}

/** True when the current result set excludes a game the moment it is unfavorited. */
export function libraryFiltersFavorites(): boolean {
  if (S.activeCollectionId === "fav" || S.epicFilter === "fav") return true;
  const query = S.query.trim().toLowerCase();
  return query.split(/\s+/).some((token) => token === "is:fav" || token === "is:favorite");
}

/** Base list after query, tab, collection and store filters; facets excluded. */
export function libraryFilteredList(): EpicSummary[] {
  const q = S.query.trim().toLowerCase();
  const query = parseQuery(q);
  const activeCol =
    S.activeCollectionId && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav" && S.activeCollectionId !== "uncategorized"
      ? S.epicCollections.find((c) => c.id === S.activeCollectionId)
      : null;
  const colMatch: CollectionMatch | null = activeCol && !isSmartStoredCollection(activeCol) ? collectionMatch(activeCol) : null;
  const smartColMatch = activeCol && isSmartStoredCollection(activeCol)
    ? smartCollectionMembership(collectionRulesOf(activeCol))
    : null;
  const seriesKey = seriesKeyFromCollectionId(S.activeCollectionId);
  const seriesMatch = seriesKey ? seriesMembership(seriesKey) : null;
  // Resolve the smart predicate once; a per-card .find() would walk the list
  // 1,000 times on a large library.
  const smartTest = smartCollection(S.activeCollectionId)?.test;

  let uncatMatch: CollectionMatch | null = null;
  if (S.activeCollectionId === "uncategorized") {
    uncatMatch = { keys: new Set<string>(), titles: new Set<string>() };
    for (const c of S.epicCollections) {
      const match = collectionMatch(c);
      for (const key of match.keys) uncatMatch.keys.add(key);
      for (const title of match.titles) uncatMatch.titles.add(title);
    }
  }

  const baseItems = libraryBaseItems(activeCol && !isSmartStoredCollection(activeCol) ? new Set(collectionGames(activeCol)) : undefined);

  const list = baseItems.filter((s) => {
    if (query.source && sourceOfKey(s.appName) !== query.source) return false;

    if (S.hiddenGames.has(s.appName)) return false;
    if (smartTest && !smartTest(s)) return false;
    if (seriesMatch) {
      if (!seriesHasSummary(seriesMatch, s)) return false;
    } else if (smartColMatch) {
      if (!summaryMatchesSmartMembership(smartColMatch, s)) return false;
    } else if (S.activeCollectionId === "fav") {
      if (!S.epicFav.has(s.appName)) return false;
    } else if (uncatMatch) {
      if (matchCollectionGame(uncatMatch, s)) return false;
    } else if (colMatch) {
      if (!matchCollectionGame(colMatch, s)) return false;
    }

    if (S.epicFilter === "installed" && !s.installed) return false;
    if (S.epicFilter === "fav" && !S.epicFav.has(s.appName)) return false;
    if (S.epicFilter === "updates" && !s.updateAvailable && !S.availableUpdates.has(s.appName)) return false;
    if (S.epicFilter === "platinum" && !isAppPlatinum(s.appName)) return false;

    const studio = studioOf(s).toLowerCase();
    if (query.installed && !s.installed) return false;
    if (query.notInstalled && s.installed) return false;
    if (query.fav && !S.epicFav.has(s.appName)) return false;
    if (query.update && !s.updateAvailable && !S.availableUpdates.has(s.appName)) return false;
    if (query.dev && !studio.includes(query.dev)) return false;
    if (query.genre) {
      const matchedGenre = genresOf(s).some((g) => genreSearchTokens(g).includes(query.genre));
      if (!matchedGenre) return false;
    }

    const title = s.title.toLowerCase();
    const visibleTitle = displayTitleOf(s.appName, s.title).toLowerCase();
    const sortName = customSortNameOf(s.appName, s.title).toLowerCase();
    for (const term of query.terms) {
      if (!title.includes(term) && !visibleTitle.includes(term) && !studio.includes(term) && (!sortName || !sortName.includes(term))) return false;
    }
    return true;
  });
  return list;
}

export function epicVisibleSummaries(): EpicSummary[] {
  const sig = visibleSignature();
  if (visibleCache && visibleCacheSig === sig) return visibleCache;

  const list = libraryFilteredList().filter(matchesLibFilters);
  const collator = libraryCollator();
  const byTitle = titleComparator(collator, list);
  const byRelease = (a: EpicSummary, b: EpicSummary, newestFirst: boolean): number => {
    const left = effectiveReleaseYear(a);
    const right = effectiveReleaseYear(b);
    if (left === null && right === null) return byTitle(a, b);
    if (left === null) return 1;
    if (right === null) return -1;
    return (newestFirst ? right - left : left - right) || byTitle(a, b);
  };

  let result: EpicSummary[];
  switch (S.epicSort) {
    case "alpha":
      result = [...list].sort(byTitle);
      break;
    case "alphaDesc":
      result = [...list].sort((a, b) => byTitle(b, a));
      break;
    case "series": {
      const keys = seriesSortKeys(list);
      result = [...list].sort((a, b) => {
        const prefix = collator.compare(keys.get(a.appName) ?? "", keys.get(b.appName) ?? "");
        if (prefix !== 0) return prefix;
        const leftCustom = customSortNameOf(a.appName, a.title);
        const rightCustom = customSortNameOf(b.appName, b.title);
        if (leftCustom && rightCustom) return byTitle(a, b);
        const left = effectiveReleaseYear(a);
        const right = effectiveReleaseYear(b);
        if (left !== null && right !== null && left !== right) return left - right;
        return byTitle(a, b);
      });
      break;
    }
    case "genre": {
      const labels = new Map<string, string>();
      for (const item of list) {
        const g = primaryGenreOf(item);
        labels.set(item.appName, g ? formatGenreLabel(g) : "");
      }
      result = [...list].sort((a, b) => {
        const left = labels.get(a.appName) ?? "";
        const right = labels.get(b.appName) ?? "";
        if (!left && !right) return byTitle(a, b);
        if (!left) return 1;
        if (!right) return -1;
        return collator.compare(left, right) || byTitle(a, b);
      });
      break;
    }
    case "yearNew":
      result = [...list].sort((a, b) => byRelease(a, b, true));
      break;
    case "yearOld":
      result = [...list].sort((a, b) => byRelease(a, b, false));
      break;
    case "rating":
      result = [...list].sort(
        (a, b) =>
          (gameRatingOf(b.appName, b.title) ?? -1) - (gameRatingOf(a.appName, a.title) ?? -1) ||
          byTitle(a, b),
      );
      break;
    case "installed":
      result = [...list].sort((a, b) => Number(b.installed) - Number(a.installed) || byTitle(a, b));
      break;
    case "played":
      result = [...list].sort(
        (a, b) => libraryPlaytime(b).seconds - libraryPlaytime(a).seconds || byTitle(a, b),
      );
      break;
    case "storyShort":
    case "storyLong": {
      // Missing lengths always sit at the bottom, whichever direction is picked.
      const hours = new Map<string, number | null>();
      for (const item of list) hours.set(item.appName, hltbStoryHoursOf(item.appName, item.title));
      const direction = S.epicSort === "storyShort" ? 1 : -1;
      result = [...list].sort((a, b) => {
        const left = hours.get(a.appName) ?? null;
        const right = hours.get(b.appName) ?? null;
        if (left === null && right === null) return byTitle(a, b);
        if (left === null) return 1;
        if (right === null) return -1;
        return direction * (left - right) || byTitle(a, b);
      });
      break;
    }
    case "achievements":
      result = [...list].sort((a, b) => achievementRank(b.appName) - achievementRank(a.appName) || byTitle(a, b));
      break;
    default:
      result = [...list].sort(compareLibraryRecent);
  }

  result = result.map(applyCustomTitle);
  visibleCache = result;
  visibleCacheSig = sig;
  S.libraryVisibleCount = result.length;
  return result;
}

/**
 * One row per title, limited to the storefronts that are checked.
 * A saved store choice supplies the playtime and trophies on that card.
 *
 * A manual collection is a list of games, not of store copies: its counter and
 * editor dedupe by title, so the grid keeps one card per title even when the
 * player split copies in the rest of the library. `prefer` holds that
 * collection's representative key per game, so the copy the player installed
 * wins over an uninstalled one.
 */
function libraryBaseItems(prefer?: ReadonlySet<string>): EpicSummary[] {
  const groups = new Map<string, EpicSummary[]>();
  const copies: EpicSummary[] = [];
  const primaryTitles = primaryPurchaseTitles();
  const perGameCollection = Boolean(
    S.activeCollectionId &&
    S.activeCollectionId !== "all" &&
    S.activeCollectionId !== "fav" &&
    !isSmartCollection(S.activeCollectionId),
  );
  const splitCopies = S.separateCopies && !perGameCollection;
  const withOverride = (s: EpicSummary): EpicSummary => {
    const override = S.epicCopyOverrides.get(s.appName);
    return override ? { ...s, ...override } : s;
  };
  const push = (s: EpicSummary): void => {
    if (S.hiddenGames.has(s.appName)) return;
    // Separate mode lists every store copy as its own card; combined mode keeps
    // one card per canonical title.
    if (splitCopies) {
      copies.push(s);
      return;
    }
    const canon = canonicalGroup(s);
    const list = groups.get(canon);
    if (list) list.push(s);
    else groups.set(canon, [s]);
  };
  const shownStores = effectiveEnabledStores();
  if (shownStores.has("epic")) {
    for (const s of S.epicSummaries) push(withOverride(s));
    for (const s of sharedSummaries()) {
      if (!s.appName.startsWith("gog::")) push(s);
    }
  }
  if (shownStores.has("gog")) {
    for (const g of S.gogSummaries) push(withOverride(libraryItemToSummary(g)));
    for (const s of sharedSummaries()) {
      if (s.appName.startsWith("gog::")) push(s);
    }
  }
  if (shownStores.has("amazon")) {
    for (const g of S.amazonSummaries) push(withOverride(libraryItemToSummary(g)));
  }
  if (shownStores.has("itch")) {
    for (const g of S.itchSummaries) push(withOverride(libraryItemToSummary(g)));
  }
  if (shownStores.has("steam")) {
    for (const g of S.steamSummaries) push(withOverride(libraryItemToSummary(g)));
  }
  if (shownStores.has("custom")) {
    for (const g of S.customSummaries) push(libraryItemToSummary(g));
  }
  for (const g of S.companionSummaries) {
    if (!shownStores.has(g.source)) continue;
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

function canonicalGroup(s: EpicSummary): string {
  return canonicalGameTitle(s.title) || `\0${s.appName}`;
}

/** Uppercase banner titles for physical case headers across all 9 storefronts. */
const CASE_BRAND_LABELS: Record<GameSource, string> = {
  epic: "EPIC GAMES",
  steam: "STEAM",
  gog: "GOG",
  ea: "EA",
  ubisoft: "UBISOFT",
  xbox: "XBOX",
  battlenet: "BATTLE.NET",
  riot: "RIOT GAMES",
  rockstar: "ROCKSTAR GAMES",
  amazon: "AMAZON",
  itch: "ITCH.IO",
  custom: "CUSTOM",
};

type CaseOsKind = "windows" | "linux" | "macos";

/** Detects the host operating system running the launcher (with optional override key). */
function detectHostOs(): CaseOsKind {
  try {
    const override = localStorage.getItem("efxlve-host-os")?.trim().toLowerCase();
    if (override === "linux" || override === "macos" || override === "windows") return override;
  } catch {
    // ignore storage errors
  }
  const ua = `${navigator.userAgent || ""} ${navigator.platform || ""}`.toLowerCase();
  if (ua.includes("linux") && !ua.includes("android")) return "linux";
  if (ua.includes("mac") || ua.includes("darwin")) return "macos";
  return "windows";
}

function matchesTargetOs(value: string, targetOs: "linux" | "macos"): boolean {
  return targetOs === "linux"
    ? /\b(linux|steamos|ubuntu)\b/i.test(value)
    : /\b(mac|macos|os\s*x|osx|darwin|apple)\b/i.test(value);
}

function keySupportsOs(key: string, targetOs: "linux" | "macos"): boolean {
  if (key.startsWith("steam::")) {
    const appId = key.slice(7);
    const oslist = steamAppOsList(appId);
    if (oslist && matchesTargetOs(oslist, targetOs)) return true;
    const details = S.steamDetails.get(key);
    if (details?.platforms?.some((p) => matchesTargetOs(p, targetOs))) return true;
  }

  const req = S.loadedRequirements.get(key);
  if (req?.systems?.some((sys) => matchesTargetOs(sys.systemType || "", targetOs))) {
    return true;
  }

  const raw = rawOf(key);
  if (raw) {
    if (Object.keys(raw.asset_infos || {}).some((k) => matchesTargetOs(k, targetOs))) {
      return true;
    }
    const meta = raw.metadata;
    if (meta) {
      const releaseInfo = Array.isArray(meta.releaseInfo) ? meta.releaseInfo : [];
      for (const rel of releaseInfo) {
        const plat = (rel as { platform?: unknown })?.platform;
        if (Array.isArray(plat) && plat.some((p) => matchesTargetOs(String(p), targetOs))) return true;
        if (typeof plat === "string" && matchesTargetOs(plat, targetOs)) return true;
      }
      const direct = meta.platforms ?? meta.platform ?? meta.supportedPlatforms;
      if (Array.isArray(direct) && direct.some((p) => matchesTargetOs(String(p), targetOs))) return true;
      if (typeof direct === "string" && matchesTargetOs(direct, targetOs)) return true;
    }
  }
  return false;
}

/** True when the game (or any owned store copy of it) natively supports `targetOs`. */
function gameSupportsOs(s: EpicSummary, targetOs: "linux" | "macos"): boolean {
  if (keySupportsOs(s.appName, targetOs)) return true;
  for (const copyKey of storeKeysForTitle(s.title)) {
    if (copyKey !== s.appName && keySupportsOs(copyKey, targetOs)) return true;
  }
  return false;
}

/**
 * Resolves the OS badge shown on a physical game case:
 * - On Linux: shows `Linux` if the game supports Linux, otherwise falls back to `Windows`.
 * - On macOS: shows `macOS` if the game supports macOS, otherwise falls back to `Windows`.
 * - On Windows: shows `Windows`.
 */
function resolveCaseOs(s: EpicSummary): CaseOsKind {
  const hostOs = detectHostOs();
  if (hostOs === "linux" && gameSupportsOs(s, "linux")) return "linux";
  if (hostOs === "macos" && gameSupportsOs(s, "macos")) return "macos";
  return "windows";
}

function caseOsBadgeHtml(os: CaseOsKind): string {
  if (os === "linux") {
    return `<span class="pcard-case-os" data-os="linux"><svg viewBox="0 0 24 24" width="8" height="8" fill="currentColor"><path d="M12 2c-2.5 0-4.2 1.9-4.2 4.6 0 1.3.4 2.4.9 3.2-.9 1.2-2.2 3.1-2.2 5.4 0 2.1 1 3.7 2.3 4.5-.3.6-.8 1.4-.8 1.8 0 .3.3.5.8.5h1.9c.6 0 1-.4 1.2-.9.3.1.7.1 1.1.1s.8 0 1.1-.1c.2.5.6.9 1.2.9h1.9c.5 0 .8-.2.8-.5 0-.4-.5-1.2-.8-1.8 1.3-.8 2.3-2.4 2.3-4.5 0-2.3-1.3-4.2-2.2-5.4.5-.8.9-1.9.9-3.2C16.2 3.9 14.5 2 12 2zm-1.4 4.2c.5 0 .9.5.9 1.1s-.4 1.1-.9 1.1-.9-.5-.9-1.1.4-1.1.9-1.1zm2.8 0c.5 0 .9.5.9 1.1s-.4 1.1-.9 1.1-.9-.5-.9-1.1.4-1.1.9-1.1zM12 9.1c1 0 1.9.4 1.9.9s-.9.9-1.9.9-1.9-.4-1.9-.9.9-.9 1.9-.9zm0 2.6c1.9 0 3.2 1.8 3.2 4 0 2-1.3 3.5-3.2 3.5s-3.2-1.5-3.2-3.5c0-2.2 1.3-4 3.2-4z"/></svg><span>Linux</span></span>`;
  }
  if (os === "macos") {
    return `<span class="pcard-case-os" data-os="macos"><svg viewBox="0 0 24 24" width="8" height="8" fill="currentColor"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83zM15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.79-.96 2.84 1.04.08 2.08-.52 2.72-1.3z"/></svg><span>macOS</span></span>`;
  }
  return `<span class="pcard-case-os" data-os="windows"><svg viewBox="0 0 12 12" width="8" height="8" fill="currentColor"><path d="M0 0h5.4v5.4H0V0zm6.6 0H12v5.4H6.6V0zM0 6.6h5.4V12H0V6.6zm6.6 0H12V12H6.6V6.6z"/></svg><span>Windows</span></span>`;
}

/** Physical retail box header strip (store logo + brand name + OS badge). */
function caseCoverHeader(s: EpicSummary, source: GameSource): string {
  const logoHtml = S.caseShowLogo ? storeLogo(source, 13, "pcard-case-logo") : "";
  const nameHtml = S.caseShowName ? `<span class="pcard-case-name">${esc(CASE_BRAND_LABELS[source] || source.toUpperCase())}</span>` : "";
  const osHtml = S.caseShowOs ? caseOsBadgeHtml(resolveCaseOs(s)) : "";
  if (!S.caseShowHeader || (!logoHtml && !nameHtml && !osHtml)) return "";
  return `<div class="pcard-case-head" aria-hidden="true">
    <span class="pcard-case-slot is-left" aria-hidden="true"></span>
    <span class="pcard-case-brand">${logoHtml}${nameHtml}</span>
    <span class="pcard-case-slot is-right">${osHtml}</span>
  </div>`;
}

/** A small storefront plate: the mark and its short name under a cover. */
function storePlateHtml(source: GameSource): string {
  return `<span class="pcard-store-plate">${storeLogo(source, 11, "pcard-store-logo")}<span class="pcard-store-name">${esc(shortSourceLabel(source))}</span></span>`;
}

/**
 * The card's own storefront as a plate, then up to one other store by name.
 * The full list stays in the tooltip; a third store becomes a quiet +N so two
 * short names fit on a narrow card.
 */
function storePlatesHtml(s: EpicSummary): string {
  if (!S.showStoreBadge || S.enabledStores.size <= 1) return "";
  const sources: GameSource[] = [];
  for (const key of storeKeysForTitle(s.title || s.appName)) {
    const source = sourceOfKey(key);
    if (!sources.includes(source)) sources.push(source);
  }
  const own = sourceOfKey(s.appName);
  const at = sources.indexOf(own);
  if (at > 0) sources.splice(at, 1);
  if (at !== 0) sources.unshift(own);
  const label = sources.map(sourceLabel).join(", ");
  const shown = sources.slice(0, 2);
  const more = sources.length - shown.length;
  const plates = shown
    .map((source, index) =>
      `${index > 0 ? `<span class="pcard-store-sep" aria-hidden="true">·</span>` : ""}${storePlateHtml(source)}`,
    )
    .join("");
  return `<span class="pcard-stores" title="${esc(label)}">${plates}${more > 0 ? `<span class="pcard-store-more">+${more}</span>` : ""}</span>`;
}

/**
 * Grid tile is the portrait only, plus an optional caption under the cover
 * ("Titles under covers" in Settings). Hover lifts the cover and the caption
 * together, so the title never drifts away from its artwork.
 * The caption already shows the name, so the card does not also set a title
 * tooltip (that tooltip is a square system box on the rounded cover).
 */
export function epicCardPortrait(s: EpicSummary): string {
  const title = esc(s.title);
  const storePlates = storePlatesHtml(s);
  const playBtnHtml = libraryInstalledIcon(s.appName, s.installed);
  const titleRow = S.showCoverTitles
    ? `<span class="pcard-title-row"><span class="pcard-title">${title}</span>${playBtnHtml}</span>`
    : "";
  const caption = (S.showCoverTitles || Boolean(storePlates))
    ? `<div class="pcard-caption">
        ${titleRow}
        ${storePlates}
      </div>`
    : "";
  const source = sourceOfKey(s.appName);
  const isCase = S.showCaseCovers;
  // itch.io covers are square-ish; fit the whole title inside the portrait
  // tile with quiet space above and below instead of cropping its sides.
  const artFitClass = source === "itch" && !isCase ? " art-contain" : "";
  const caseStyleAttr = isCase ? ` data-case-style="${S.caseCoverStyle}" data-case-gloss="${S.caseGloss}" data-case-color="${S.caseColorMode}"` : "";
  const caseHead = isCase ? caseCoverHeader(s, source) : "";
  const caseNoHead = isCase && !caseHead ? " case-no-head" : "";
  const caseFx = isCase ? `<span class="pcard-case-fx" aria-hidden="true"></span>` : "";
  // Optional: the storefront mark on the cover (bottom-right, clear of the
  // stats chips on the left and the running badge on the top-right). Omitted
  // when the physical case header already carries the store brand.
  const storeIcon = S.showStoreIcons && !isCase ? `<span class="cover-store">${storeLogo(source, 14, "cover-store-logo")}</span>` : "";
  return `
    <div class="pcard${s.installed ? "" : " not-installed"}${isCase ? " is-case" : ""}${caseNoHead}" role="button" tabindex="0" aria-label="${title}" data-act="epic-detail" data-id="${s.appName}" data-source="${source}"${caseStyleAttr} data-lib-item="${s.appName}">
      <div class="pcard-art${artFitClass}" data-card-art data-badge-host>
        ${caseHead}
        ${epicArt(s)}
        ${caseFx}
        ${storeIcon}
        ${libraryCoverStats(s.appName)}
        ${libraryCardBadge(s)}
        ${libraryDlBar(s.appName, epicDlProgress(s.appName))}
      </div>
      ${caption}
    </div>`;
}

/** Dense list row: thumbnail, title + studio, playtime, size and the primary action. */
function epicListRow(s: EpicSummary): string {
  const title = esc(s.title);
  const secs = libraryPlaytime(s).seconds;
  const sizeBytes = measuredSize(s.appName) ?? effectiveInstallSize(s);
  const source = sourceOfKey(s.appName);
  const studio = esc(studioOf(s));
  const metaText = studio;
  // The storefront column is always on, aligned like the achievements column.
  const storeCell = `<div class="lrow-store">${storeLogo(source, 16, "lrow-store-logo")}<span class="lrow-store-name">${esc(sourceLabel(source))}</span></div>`;
  const artFitClass = source === "itch" ? " art-contain" : "";
  return `
    <div class="lrow${libraryListDimmed(s) ? " not-installed" : ""}" role="button" tabindex="0" aria-label="${title}" data-act="epic-detail" data-id="${s.appName}" data-source="${source}" data-lib-item="${s.appName}">
      <div class="lrow-art${artFitClass}" data-card-art>${epicArt(s)}${libraryDlBar(s.appName, epicDlProgress(s.appName))}</div>
      <div class="lrow-main">
        <div class="lrow-title"><span class="lrow-name">${title}</span></div>
        <div class="lrow-meta">${metaText}</div>
      </div>
      ${storeCell}
      <div class="lrow-col" data-lib-ach="${s.appName}">${listAchievementCell(s.appName)}</div>
      <div class="lrow-col" data-lib-playtime="${s.appName}">${secs > 0 ? fmtPlaytime(secs) : "—"}</div>
      <div class="lrow-col">${s.installed && sizeBytes > 0 ? fmtBytes(sizeBytes) : "—"}</div>
      <div class="lrow-action" data-card-action>${epicActionButtons(s, "small", { primaryOnly: true })}</div>
    </div>`;
}

function renderItem(s: EpicSummary): string {
  return S.epicViewMode === "list" ? epicListRow(s) : epicCardPortrait(s);
}

export function resetCardChunk(): void {
  S.renderedCardCount = INITIAL_CARD_CHUNK;
}

/** Brand label for a library source. Amazon's and Riot's library ids differ
 *  from the store-tab ids, so they are mapped here instead of falling back to
 *  the raw lowercase id. */
function sourceLabel(source: string): string {
  if (source === "amazon") return "Amazon Games";
  if (source === "riot") return "Riot Games";
  if (source === "rockstar") return "Rockstar Games";
  if (source === "custom") return t("customGames.storeLabel");
  return (STORE_LABELS as Record<string, string>)[source] ?? source;
}

/** Short names for the card's store line; the tooltip keeps the full names. */
const SHORT_SOURCE_LABELS: Record<string, string> = {
  epic: "Epic",
  gog: "GOG",
  steam: "Steam",
  battlenet: "BNet",
  ubisoft: "Ubisoft",
  ea: "EA",
  xbox: "Xbox",
  amazon: "Amazon",
  riot: "Riot",
  rockstar: "Rockstar",
};

function shortSourceLabel(source: string): string {
  if (source === "custom") return t("customGames.storeLabel");
  return SHORT_SOURCE_LABELS[source] ?? sourceLabel(source);
}

function renderResults(itemsHtml: string, sentinelHtml: string): string {
  const isHighlight = S.highlightInstalled ?? (S.dimUninstalled || S.contrastTitles);
  const highlightCls = isHighlight ? " dim-uninstalled contrast-titles highlight-installed" : "";
  if (S.epicViewMode === "list") {
    return `
      <div class="lib-list${highlightCls} has-store-col has-ach-progress" data-list-density="${S.listDensity}">
        <div class="lrow-head"><span></span><span>${t("lib.colTitle")}</span><span>${t("lib.colStore")}</span><span>${t("lib.colAchievements")}</span><span>${t("lib.colPlaytime")}</span><span>${t("lib.colSize")}</span><span></span></div>
        ${itemsHtml}${sentinelHtml}
      </div>`;
  }
  const caseClasses = S.showCaseCovers
    ? ` has-case-covers${!S.caseShelfShadow ? " no-shelf-shadow" : ""}${!S.caseGlare ? " no-case-glare" : ""}`
    : "";
  return `<div class="pgrid${S.showCoverTitles || S.showStoreBadge ? " has-captions" : ""}${caseClasses}${highlightCls}" data-cover-size="${S.coverSize}">${itemsHtml}${sentinelHtml}</div>`;
}

/**
 * Result-set fingerprint. Any change to query, filter, sort, collection or page
 * size restarts pagination at page 1; page navigation itself is preserved.
 */
let lastResultKey = "";

/** Page numbers with gap markers, e.g. 1 … 4 5 6 … 29. */
function pageNumbers(page: number, pages: number): (number | "gap")[] {
  const wanted = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2]);
  const ordered = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out: (number | "gap")[] = [];
  let prev = 0;
  for (const n of ordered) {
    if (prev > 0 && n - prev > 1) out.push("gap");
    out.push(n);
    prev = n;
  }
  return out;
}

/** Optional pagination bar: range label, page buttons and a page-size picker. */
function renderLibraryPager(total: number): string {
  if (!S.libPagination) return "";
  const size = S.libPageSize;
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, S.libPage), pages);
  const from = (page - 1) * size + 1;
  const to = Math.min(total, page * size);
  const buttons = pageNumbers(page, pages)
    .map((n) =>
      n === "gap"
        ? `<span class="lib-pager-gap">…</span>`
        : `<button class="btn ${n === page ? "primary" : "ghost"} small lib-pager-num" data-act="lib-page" data-page="${n}" title="${t("lib.pageNumber", { n })}" aria-label="${t("lib.pageNumber", { n })}">${n}</button>`,
    )
    .join("");
  return `
    <div class="lib-pager">
      <span class="lib-pager-range">${t("lib.showingRange", { from, to, total })}</span>
      <div class="lib-pager-pages">
        <button class="btn ghost small icon-only" data-act="lib-page-prev" title="${t("lib.pagePrev")}" aria-label="${t("lib.pagePrev")}" ${page <= 1 ? "disabled" : ""}>${icon("chevron-left", 14)}</button>
        ${buttons}
        <button class="btn ghost small icon-only" data-act="lib-page-next" title="${t("lib.pageNext")}" aria-label="${t("lib.pageNext")}" ${page >= pages ? "disabled" : ""}>${icon("chevron-right", 14)}</button>
      </div>
      <label class="lib-pager-size">
        <span>${t("lib.pageSize")}</span>
        <select class="settings-select" data-act="lib-page-size" aria-label="${t("lib.pageSize")}">
          ${LIB_PAGE_SIZES.map((n) => `<option value="${n}" ${n === size ? "selected" : ""}>${n}</option>`).join("")}
        </select>
      </label>
    </div>`;
}

/** Result-set fingerprint. A change restarts pagination and the card chunk. */
function libraryResultKey(): string {
  return [S.query, S.epicFilter, S.epicSort, S.libGroupBy, S.activeCollectionId ?? "", S.libPageSize, S.libPagination, enabledStoreKey(), String(S.libFiltersRev)].join("\x1f");
}

/**
 * Collections fingerprint (names and row counts). The dropdown counts live in
 * the header, which the in-place patch skips, so a change forces a full repaint
 * instead of leaving stale numbers behind.
 */
let lastCollectionsSig = "";

/** Displayed rail content fingerprint; counts moving needs a full rebuild. */
let lastCollectionRailSig = "";

function collectionsSignature(): string {
  return S.epicCollections
    .map((c) => `${c.id}\x1f${c.name}\x1f${c.kind ?? "manual"}\x1f${c.source ?? ""}\x1f${c.rules ? JSON.stringify(c.rules) : ""}\x1f${c.app_names.join(",")}`)
    .join("\x1e");
}

function libSmartIcon(id: string): string {
  switch (id) {
    case "smart:not-played": return icon("clock", 18);
    case "smart:playing": return icon("play", 18);
    case "smart:almost": return icon("star", 18);
    case "smart:completed": return icon("trophy", 18);
    case "smart:on-hold": return icon("pause", 18);
    case "smart:forgotten": return icon("ghost", 18);
    default: return icon("sparkles", 18);
  }
}

function renderCollectionBanner(inCollection: boolean): string {
  if (!inCollection || !S.activeCollectionId) return "";
  const builtinSmart = isSmartCollection(S.activeCollectionId);
  const seriesKey = seriesKeyFromCollectionId(S.activeCollectionId);
  const activeSeries = seriesKey ? seriesMembership(seriesKey) : null;
  const storedCol = !builtinSmart && !activeSeries ? S.epicCollections.find((c) => c.id === S.activeCollectionId) : null;
  const smartStored = storedCol && isSmartStoredCollection(storedCol) ? storedCol : null;
  const manualCol = storedCol && !smartStored ? storedCol : null;
  const activeSmart = builtinSmart ? smartCollection(S.activeCollectionId) : undefined;
  if (!storedCol && !activeSmart && !activeSeries) return "";

  const title = storedCol
    ? storedCol.name
    : activeSeries
      ? activeSeries.group.name
      : activeSmart
        ? activeSmart.label()
        : "";
  const iconHtml = manualCol
    ? collectionMarker(manualCol.emoji, 20)
    : smartStored
      ? (isCollectionIcon(smartStored.emoji) ? collectionMarker(smartStored.emoji, 20) : icon("sparkles", 20))
      : activeSeries
        ? icon("clapperboard", 20)
        : activeSmart
          ? libSmartIcon(activeSmart.id)
          : icon("layers", 20);

  let totalGames = 0;
  let installedCount = 0;
  let totalSecs = 0;
  const countApps = (apps: readonly string[]): void => {
    totalGames = apps.length;
    for (let i = 0; i < apps.length; i++) {
      const s = summaryOf(apps[i]);
      if (s) {
        if (s.installed) installedCount++;
        totalSecs += libraryPlaytime(s).seconds;
      }
    }
  };

  if (storedCol) {
    countApps(collectionMemberGames(storedCol));
  } else if (activeSeries) {
    countApps(activeSeries.group.games);
  } else if (activeSmart) {
    const list = uniqueStoreSummaries().filter((s) => activeSmart.test(s));
    totalGames = list.length;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.installed) installedCount++;
      totalSecs += libraryPlaytime(s).seconds;
    }
  }

  const pt = totalSecs > 0 ? fmtPlaytime(totalSecs) : "";
  const kindTag = smartStored ? t("col.smartTag") : activeSeries ? t("col.seriesTag") : "";
  const ruleTexts = smartStored ? describeCollectionRules(collectionRulesOf(smartStored)) : [];
  const upgradeGroup = manualCol ? seriesUpgradeTarget(manualCol) : null;
  const pinned = storedCol ? isCollectionPinned(storedCol.id) : false;

  return `
    <div class="lib-collection-banner">
      <div class="lib-col-banner-left">
        <span class="lib-col-banner-icon">${iconHtml}</span>
        <div class="lib-col-banner-text">
          <div class="lib-col-banner-title">${esc(title)}</div>
          <div class="lib-col-banner-meta">
            ${kindTag ? `<span class="lib-col-banner-kind">${esc(kindTag)}</span><span class="dot">·</span>` : ""}
            <span>${t("col.gameCount", { count: totalGames })}</span>
            <span class="dot">·</span>
            <span>${installedCount} ${t("common.installed")}</span>
            ${pt ? `<span class="dot">·</span><span>${esc(pt)}</span>` : ""}
          </div>
          ${ruleTexts.length > 0 ? `<div class="lib-col-banner-rules">${ruleTexts.map((text) => `<span class="lib-col-rule-chip">${esc(text)}</span>`).join("")}</div>` : ""}
        </div>
      </div>
      <div class="lib-col-banner-actions">
        ${storedCol ? `
          <button type="button" class="btn ghost small lib-col-banner-pin${pinned ? " is-pinned" : ""}" data-act="toggle-pinned-collection" data-col-id="${esc(storedCol.id)}" title="${esc(pinned ? t("col.unpinFromTabs") : t("col.pinToTabs"))}" aria-pressed="${pinned}">
            <span class="lib-col-banner-pin-icon">${icon("pin", 13)}</span> <span class="lib-col-banner-pin-text">${esc(pinned ? t("col.unpinFromTabs") : t("col.pinToTabs"))}</span>
          </button>
          <button type="button" class="btn ghost small" data-act="edit-collection" data-col-id="${esc(storedCol.id)}" title="${esc(t("col.edit"))}">
            ${icon(smartStored ? "sparkles" : "settings", 13)} <span>${esc(t("col.edit"))}</span>
          </button>` : ""}
        ${smartStored ? `
          <button type="button" class="btn ghost small" data-act="snapshot-smart-collection" data-col-id="${esc(smartStored.id)}" title="${esc(t("col.snapshotHint"))}">
            ${icon("copy", 13)} <span>${esc(t("col.snapshot"))}</span>
          </button>` : ""}
        ${activeSmart ? `
          <button type="button" class="btn ghost small" data-act="snapshot-smart-collection" data-col-id="${esc(activeSmart.id)}" title="${esc(t("col.snapshotHint"))}">
            ${icon("copy", 13)} <span>${esc(t("col.snapshot"))}</span>
          </button>` : ""}
        ${activeSeries ? `
          <button type="button" class="btn ghost small" data-act="series-save" data-series="${esc(activeSeries.group.key)}" title="${esc(t("col.seriesSaveHint"))}">
            ${icon("plus", 13)} <span>${esc(t("col.seriesSave"))}</span>
          </button>
          <button type="button" class="btn ghost small" data-act="series-pin" data-series="${esc(activeSeries.group.key)}" title="${esc(t("col.seriesPinHint"))}">
            ${icon("pin", 13)} <span>${esc(t("col.seriesPin"))}</span>
          </button>
          <button type="button" class="btn ghost small" data-act="series-snapshot" data-series="${esc(activeSeries.group.key)}" title="${esc(t("col.snapshotHint"))}">
            ${icon("copy", 13)} <span>${esc(t("col.snapshot"))}</span>
          </button>` : ""}
        ${manualCol && upgradeGroup ? `
          <button type="button" class="btn ghost small" data-act="series-upgrade" data-col-id="${esc(manualCol.id)}" title="${esc(t("col.seriesUpgradeHint", { name: upgradeGroup.name }))}">
            ${icon("sparkles", 13)} <span>${esc(t("col.seriesAutoUpdate"))}</span>
          </button>` : ""}
        <button type="button" class="btn ghost small lib-col-banner-close" data-act="select-col-filter" data-col-id="all" title="${esc(t("col.noCollectionFilter"))}">
          ${icon("x", 14)} <span>${esc(t("col.clear"))}</span>
        </button>
      </div>
    </div>`;
}

/**
 * Jumps to a title index in the current order. With pagination the page is
 * selected first; otherwise missing cards up to `target` are appended in place
 * without rebuilding already-mounted covers, then scrolled into view.
 */
export function jumpToLibraryLetter(index: number, instant = false): void {
  if (!Number.isFinite(index)) return;
  const visible = epicVisibleSummaries();
  if (visible.length === 0) return;
  const target = Math.min(Math.max(0, Math.floor(index)), visible.length - 1);

  if (S.libPagination) {
    const nextPage = Math.floor(target / S.libPageSize) + 1;
    if (S.libPage !== nextPage) {
      S.libPage = nextPage;
      if (!refreshLibraryResultsInPlace()) return;
    }
  } else if (S.renderedCardCount <= target) {
    const nextCount = Math.min(visible.length, target + INITIAL_CARD_CHUNK);
    const oldCount = S.renderedCardCount;
    if (effectiveLibGroupBy() !== "none") {
      S.renderedCardCount = nextCount;
      const appended = appendGroupedLibraryCards(visible, oldCount, nextCount);
      if (!appended.ok) {
        if (!refreshLibraryResultsInPlace()) return;
      } else {
        if (!appended.hasMore) {
          document.getElementById("lib-scroll-sentinel")?.remove();
          S.libScrollObserver?.disconnect();
          S.libScrollObserver = null;
        }
        notifyLibraryResultsRendered();
        warmCoverItems(appended.added, true);
      }
    } else {
      const container = document.querySelector<HTMLElement>("#lib-results > .pgrid, #lib-results > .lib-list");
      if (container) {
        const slice = visible.slice(oldCount, nextCount);
        S.renderedCardCount = nextCount;
        const sentinel = document.getElementById("lib-scroll-sentinel");
        const html = slice.map(renderItem).join("");
        if (sentinel && container.contains(sentinel)) {
          sentinel.insertAdjacentHTML("beforebegin", html);
          if (S.renderedCardCount >= visible.length) {
            sentinel.remove();
            S.libScrollObserver?.disconnect();
            S.libScrollObserver = null;
          }
        } else {
          container.insertAdjacentHTML("beforeend", html);
        }
        notifyLibraryResultsRendered();
        warmCoverItems(slice, true);
      } else {
        S.renderedCardCount = nextCount;
        if (!refreshLibraryResultsInPlace()) return;
      }
    }
  }

  const appName = visible[target].appName;
  requestAnimationFrame(() => {
    const card = document.querySelector<HTMLElement>(`[data-lib-item="${CSS.escape(appName)}"]`);
    card?.scrollIntoView({
      behavior: instant || S.reduceEffects ? "auto" : "smooth",
      block: "start",
    });
  });
}

registerAlphaJumpHandler(jumpToLibraryLetter);

/**
 * Renders the library content area. Default All is a cover grid (or list).
 * Collections are a separate filter mode.
 */
export function renderEpicItems(): string {
  const inCollection = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
  // Any change to the result set definition restarts pagination at page 1.
  const resultKey = libraryResultKey();
  if (resultKey !== lastResultKey) {
    lastResultKey = resultKey;
    S.libPage = 1;
    // A new result set starts at the first card chunk. Re-renders for the same
    // set keep the grown chunk, so a scrolled grid is not collapsed to the top.
    resetCardChunk();
  }
  const visible = epicVisibleSummaries();
  syncLibraryAlphaRail(visible, S.epicSort);
  if (visible.length > 0) primeGameScene();
  const bannerHtml = inCollection ? renderCollectionBanner(inCollection) : "";
  const activeChipsHtml = renderActiveFilterChips();

  if (visible.length === 0) {
    if (inCollection) {
      const activeCol = S.epicCollections.find((c) => c.id === S.activeCollectionId);
      const action = activeCol ? `<button class="btn primary" data-act="edit-collection" data-col-id="${esc(activeCol.id)}">${t("col.edit")}</button>` : "";
      return `${bannerHtml}${activeChipsHtml}${emptyState("folder", t("col.noMatch"), "", action)}`;
    }
    if (S.query.trim()) {
      const clearFiltersBtn = libFiltersActiveCount() > 0
        ? ` <button class="btn primary" data-act="lib-filter-clear">${icon("refresh", 14)} ${esc(t("lib.filterClear"))}</button>`
        : "";
      return `${activeChipsHtml}${emptyState("search", t("lib.noResults"), t("lib.noResultsHint"), `<button class="btn" data-act="lib-clear-search">${t("lib.clearSearch")}</button>${clearFiltersBtn}`)}`;
    }
    if (libFiltersActiveCount() > 0) {
      return `${activeChipsHtml}${emptyState(
        "sliders",
        t("lib.noResults"),
        "",
        `<button class="btn primary" data-act="lib-filter-clear">${icon("refresh", 14)} ${esc(t("lib.filterClear"))}</button>`,
      )}`;
    }
    // Favorites empty: send the user back to the whole library, not the store.
    if (S.activeCollectionId === "fav") {
      return emptyState(
        "heart",
        t("lib.favEmptyTitle"),
        t("lib.favEmptyHint"),
        `<button class="btn primary" data-act="quick-tab" data-tab="all">${t("lib.favEmptyCta")}</button>`,
      );
    }
    // The Installed tab is a filter on the library, not an empty store: name
    // the view and offer the way back to the whole library. It also wins over
    // the Epic read message, which says nothing about installed games.
    if (S.epicFilter === "installed") {
      return `${activeChipsHtml}${emptyState(
        "hard-drive",
        t("lib.noInstalledTitle"),
        t("lib.noInstalledHint"),
        `<button class="btn primary" data-act="quick-tab" data-tab="all">${esc(t("lib.favEmptyCta"))}</button>`,
      )}`;
    }
    // The first read after connecting Epic fetches the owned list and a metadata
    // record for every game, which can take minutes on a large account. A plain
    // "No games found" during that pass reads as an empty library. Only a filter
    // that shows Epic waits on that read.
    const onlyStore = singleStoreFilter();
    if (S.epicSyncing && (onlyStore === null || onlyStore === "epic")) {
      // The Epic read is a long first pass. Name Epic only when it is the one
      // store on screen; a mixed view gets the neutral library message.
      const epicOnly = onlyStore === "epic";
      return `${activeChipsHtml}<div class="empty-state">
        <span class="spinner"></span>
        <h3>${esc(epicOnly ? t("lib.epicReading") : t("lib.syncing"))}</h3>
        ${epicOnly ? `<p>${esc(S.epicBusyMsg || t("lib.epicReadingHint"))}</p>` : ""}
      </div>`;
    }
    // Connected, read finished, and the account still reports nothing owned.
    // Naming the account makes a wrong or second Epic account easy to spot.
    // Only an Epic-only filter is described by the Epic account.
    if (onlyStore === "epic" && S.epicAccount && S.epicLibraryRead && !S.epicSyncNote) {
      return `${activeChipsHtml}${emptyState(
        "user",
        esc(t("lib.epicEmptyTitle")),
        t("lib.epicEmptyHint", { name: esc(S.epicAccount) }),
        `<button class="btn primary" data-act="epic-refresh">${icon("refresh", 14)} ${esc(t("lib.refreshTip"))}</button>
         <button class="btn ghost" data-view="accounts">${esc(t("accounts.title"))}</button>`,
      )}`;
    }
    // A single-store filter names that store. Someone looking at Battle.net
    // must not be told that their Epic account has no games. Custom games keep
    // their own add/import actions below.
    if (onlyStore && onlyStore !== "custom") {
      const store = esc(storeShortName(onlyStore));
      return `${activeChipsHtml}${emptyState(
        "store",
        t("lib.storeEmptyTitle", { store }),
        t("lib.storeEmptyHint", { store }),
        `<button class="btn primary" data-act="epic-refresh">${icon("refresh", 14)} ${esc(t("lib.refreshTip"))}</button>
         <button class="btn ghost" data-view="accounts">${esc(t("accounts.title"))}</button>`,
      )}`;
    }
    return emptyState(
      "gamepad-2",
      t("lib.noGames"),
      "",
      `<button class="btn primary" data-act="open-store">${t("nav.store")}</button>
       <button class="btn ghost" data-act="open-add-custom-game-modal">${icon("plus", 14)} ${esc(t("customGames.addBtn"))}</button>
       <button class="btn ghost" data-act="import-custom-games-folder">${icon("folder", 14)} ${esc(t("customGames.importFolderBtn"))}</button>`,
    );
  }

  const prefetchCount = S.reduceEffects ? Math.min(8, PREFETCH_COVERS) : PREFETCH_COVERS;

  if (effectiveLibGroupBy() !== "none") {
    const sourceList = S.libPagination ? renderedSlice(visible) : visible;
    const groups = buildLibraryGroups(sourceList);
    const maxCards = S.libPagination ? sourceList.length : S.renderedCardCount;
    const grouped = renderGroupedLibraryItems(
      groups,
      maxCards,
      renderItem,
      (inner) => renderResults(inner, ""),
    );
    const sentinelHtml = !S.libPagination && grouped.hasMore
      ? `<div id="lib-scroll-sentinel" class="lib-sentinel"></div>`
      : "";
    const mounted = new Set(grouped.mountedItems.map((item) => item.appName));
    const ordered = groups
      .filter((group) => !group.collapsed)
      .flatMap((group) => group.items);
    const ahead = S.libPagination
      ? []
      : ordered.filter((item) => !mounted.has(item.appName)).slice(0, prefetchCount);
    warmCoverItems([...grouped.mountedItems, ...ahead]);
    return `${bannerHtml}${activeChipsHtml}${grouped.html}${sentinelHtml}${renderLibraryPager(visible.length)}`;
  }

  const chunk = renderedSlice(visible);
  const sentinelHtml = !S.libPagination && S.renderedCardCount < visible.length
    ? `<div id="lib-scroll-sentinel" class="lib-sentinel"></div>`
    : "";
  const itemsHtml = chunk.map(renderItem).join("");
  const ahead = S.libPagination ? [] : visible.slice(chunk.length, chunk.length + prefetchCount);
  warmCoverItems([...chunk, ...ahead]);

  return `${bannerHtml}${activeChipsHtml}${renderResults(itemsHtml, sentinelHtml)}${renderLibraryPager(visible.length)}`;
}

/** Unique http cover URLs for a list of summaries. */
function coverUrls(items: EpicSummary[]): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const url = epicArtUrl(item);
    if (!url.startsWith("http") || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

/**
 * Reads the first library screen's covers back from the disk cache. Awaiting
 * this before the first paint keeps a seen cover off the network; misses stay
 * on their store URL.
 */
export async function primeVisibleCovers(): Promise<void> {
  if (!isTauri || S.view !== "library") return;
  const urls = coverUrls(renderedSlice(epicVisibleSummaries()));
  if (urls.length === 0) return;
  await primeCachedImages(urls, IMAGE_COVER_WIDTH);
}

const pendingWarmCoverUrls = new Set<string>();
let warmCoversScheduled = false;

function flushPendingWarmCovers(): void {
  warmCoversScheduled = false;
  if (pendingWarmCoverUrls.size === 0) return;
  const urls = [...pendingWarmCoverUrls];
  pendingWarmCoverUrls.clear();
  // warmImages reads the disk first in both modes and only downloads while
  // online; retries are handled there too.
  warmImages(urls, IMAGE_COVER_WIDTH);
}

function scheduleWarmCovers(): void {
  if (warmCoversScheduled) return;
  warmCoversScheduled = true;
  // One shared idle pass coalesces chunks added during a long scroll instead of
  // firing a separate timeout callback for every chunk.
  const idleHost = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
  };
  if (typeof idleHost.requestIdleCallback === "function") {
    idleHost.requestIdleCallback(flushPendingWarmCovers, { timeout: 2000 });
  } else {
    window.setTimeout(flushPendingWarmCovers, 1500);
  }
}

/**
 * Makes sure every cover the grid is about to paint is stored on disk. Online,
 * the disk cache answers first and misses are downloaded once; offline only the
 * disk cache is read, so covers seen online still paint later.
 */
function warmCoverItems(items: EpicSummary[], immediate = false): void {
  if (S.view !== "library") return;
  const urls = coverUrls(items);
  if (urls.length === 0) return;
  if (immediate) {
    warmImages(urls, IMAGE_COVER_WIDTH);
    return;
  }
  for (const url of urls) {
    if (pendingWarmCoverUrls.size >= 128) break;
    pendingWarmCoverUrls.add(url);
  }
  if (pendingWarmCoverUrls.size > 0) scheduleWarmCovers();
}

/** The summaries the current grid renders, in order (page or chunk). */
function renderedSlice(visible: EpicSummary[]): EpicSummary[] {
  if (S.libPagination) {
    const pages = Math.max(1, Math.ceil(visible.length / S.libPageSize));
    S.libPage = Math.min(Math.max(1, S.libPage), pages);
    const start = (S.libPage - 1) * S.libPageSize;
    return visible.slice(start, start + S.libPageSize);
  }
  return visible.slice(0, S.renderedCardCount);
}

/**
 * Patches the rendered cards when the result set is unchanged, so a data
 * arrival (playtime, achievements, install state) does not rebuild the grid and
 * re-decode every cover. Returns false when the grid needs a full rebuild.
 */
export function patchLibraryGridInPlace(): boolean {
  if (S.view !== "library") return false;
  const resultsEl = document.getElementById("lib-results");
  if (!resultsEl) return false;
  // Collection counts and labels live in the header and the rail; a change
  // needs the full page rebuild, not the card-only patch.
  if (collectionsSignature() !== lastCollectionsSig) return false;
  if (collectionRailSignature() !== lastCollectionRailSig) return false;
  // The sync note sits outside the grid; a changed note needs a full rebuild.
  const noteEl = document.getElementById("lib-sync-note");
  if ((noteEl?.textContent ?? "") !== (S.epicSyncNote || "")) return false;
  let expectedIds: string[];
  if (effectiveLibGroupBy() !== "none") {
    const visible = epicVisibleSummaries();
    const sourceList = S.libPagination ? renderedSlice(visible) : visible;
    const groups = buildLibraryGroups(sourceList);
    const maxCards = S.libPagination ? sourceList.length : S.renderedCardCount;
    const plan = planGroupedLibraryMounts(groups, maxCards);
    expectedIds = plan.mountedItems.map((item) => item.appName);
    // Verify the shelves too: an install/playtime update can move a card to
    // another group without changing the flattened id list.
    const sections = [...resultsEl.querySelectorAll<HTMLElement>(".lib-group")];
    if (sections.length !== groups.length) return false;
    for (let i = 0; i < groups.length; i++) {
      const section = sections[i];
      const group = groups[i];
      if ((section.dataset.libGroup || "") !== group.collapseKey) return false;
      if (section.classList.contains("is-collapsed") !== group.collapsed) return false;
      const countEl = section.querySelector<HTMLElement>(":scope > .lib-group-head .lib-group-count");
      if (!countEl || countEl.textContent !== String(group.items.length)) return false;
    }
  } else {
    // Switching Group by back to None must replace the shelf markup even when
    // the first chunk's card order happens to match.
    if (resultsEl.querySelector(".lib-groups")) return false;
    expectedIds = renderedSlice(epicVisibleSummaries()).map((item) => item.appName);
  }
  const rendered = [...resultsEl.querySelectorAll<HTMLElement>("[data-lib-item]")];
  if (rendered.length === 0 || rendered.length !== expectedIds.length) return false;
  for (let i = 0; i < rendered.length; i++) {
    if ((rendered[i].dataset.libItem || "") !== expectedIds[i]) return false;
  }
  for (const item of rendered) {
    const id = item.dataset.libItem;
    if (id) patchLibraryCardElement(item, id);
  }
  syncLibraryHeadingCount();
  if (S.isFilterPanelOpen) repaintLibFilterPanel();
  return true;
}

/**
 * Appends only the cards newly covered by the grown chunk budget to their
 * existing group shelves. Returns the added summaries so the caller can warm
 * only those covers; a structural mismatch falls back to a full rebuild.
 */
function appendGroupedLibraryCards(
  visible: EpicSummary[],
  oldMax: number,
  newMax: number,
): { ok: boolean; added: EpicSummary[]; hasMore: boolean } {
  const resultsEl = document.getElementById("lib-results");
  if (!resultsEl) return { ok: false, added: [], hasMore: false };
  const groups = buildLibraryGroups(visible);
  const oldPlan = planGroupedLibraryMounts(groups, oldMax);
  const newPlan = planGroupedLibraryMounts(groups, newMax);
  const additions: Array<{ groupKey: string; before: number; total: number; items: EpicSummary[] }> = [];
  for (const group of groups) {
    const before = oldPlan.counts.get(group.collapseKey) ?? 0;
    const after = newPlan.counts.get(group.collapseKey) ?? 0;
    if (after > before) {
      additions.push({
        groupKey: group.collapseKey,
        before,
        total: group.items.length,
        items: group.items.slice(before, after),
      });
    }
  }
  if (additions.length === 0) return { ok: true, added: [], hasMore: newPlan.hasMore };

  const sections = new Map<string, HTMLElement>();
  resultsEl.querySelectorAll<HTMLElement>(".lib-group").forEach((section) => {
    const key = section.dataset.libGroup || "";
    if (key) sections.set(key, section);
  });
  const targets: Array<{
    section: HTMLElement;
    body: HTMLElement | null;
    container: HTMLElement | null;
    items: EpicSummary[];
  }> = [];
  for (const addition of additions) {
    const section = sections.get(addition.groupKey);
    if (!section || section.classList.contains("is-collapsed")) {
      return { ok: false, added: [], hasMore: newPlan.hasMore };
    }
    const countEl = section.querySelector<HTMLElement>(":scope > .lib-group-head .lib-group-count");
    if (!countEl || countEl.textContent !== String(addition.total)) {
      return { ok: false, added: [], hasMore: newPlan.hasMore };
    }
    const body = section.querySelector<HTMLElement>(":scope > .lib-group-body");
    if (!body) {
      if (addition.before !== 0) return { ok: false, added: [], hasMore: newPlan.hasMore };
      targets.push({ section, body: null, container: null, items: addition.items });
      continue;
    }
    const container = body.querySelector<HTMLElement>(":scope > .pgrid, :scope > .lib-list");
    if (!container) return { ok: false, added: [], hasMore: newPlan.hasMore };
    const existing = container.querySelectorAll<HTMLElement>(":scope > [data-lib-item]").length;
    if (existing !== addition.before) return { ok: false, added: [], hasMore: newPlan.hasMore };
    targets.push({ section, body, container, items: addition.items });
  }

  const added: EpicSummary[] = [];
  for (const target of targets) {
    const html = target.items.map(renderItem).join("");
    added.push(...target.items);
    if (!target.body || !target.container) {
      target.section.insertAdjacentHTML("beforeend", `<div class="lib-group-body">${renderResults(html, "")}</div>`);
    } else {
      target.container.insertAdjacentHTML("beforeend", html);
    }
  }
  return { ok: true, added, hasMore: newPlan.hasMore };
}

let cardSettleWired = false;
let activeTiltCard: HTMLElement | null = null;
let tiltRaf = 0;
let lastPointerX = 0;
let lastPointerY = 0;
let hasPointerPosition = false;
let cachedCardRect: DOMRect | null = null;
let lastRectCard: HTMLElement | null = null;
let cardScrollTimer = 0;
let cardScrollActive = false;
const cardSettleTimers = new WeakMap<HTMLElement, number>();
const reducedMotionMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
const TILT_CARD_SELECTOR = ".pgrid > .pcard, .profile-ach-card, .profile-recent-card";

function clearCardVars(card: HTMLElement): void {
  card.style.removeProperty("--rx");
  card.style.removeProperty("--ry");
  card.style.removeProperty("--mx");
  card.style.removeProperty("--my");
  card.style.removeProperty("--nx");
  card.style.removeProperty("--ny");
  card.style.removeProperty("--glare-angle");
}

function clearCardTilt(card: HTMLElement): void {
  card.classList.remove("pcard-tilting", "pcard-hovering");
  card.classList.add("pcard-settling");
  cachedCardRect = null;
  lastRectCard = null;

  const existing = cardSettleTimers.get(card);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    cardSettleTimers.delete(card);
    card.classList.remove("pcard-settling");
    clearCardVars(card);
  }, 260);
  cardSettleTimers.set(card, timer);
}

/** Drops hover/settle motion immediately (no 260 ms teardown) during scroll. */
function resetCardMotion(card: HTMLElement): void {
  card.classList.remove("pcard-tilting", "pcard-hovering", "pcard-settling");
  const existing = cardSettleTimers.get(card);
  if (existing) {
    window.clearTimeout(existing);
    cardSettleTimers.delete(card);
  }
  clearCardVars(card);
}

function markCardHovering(card: HTMLElement): void {
  const existing = cardSettleTimers.get(card);
  if (existing) {
    window.clearTimeout(existing);
    cardSettleTimers.delete(card);
    card.classList.remove("pcard-settling");
  }
  card.classList.add("pcard-hovering");
}

function scheduleCardTilt(card: HTMLElement): void {
  activeTiltCard = card;
  if (tiltRaf) return;
  tiltRaf = window.requestAnimationFrame(() => {
    tiltRaf = 0;
    const current = activeTiltCard;
    if (!current || !current.isConnected) return;
    if (current !== lastRectCard || !cachedCardRect) {
      lastRectCard = current;
      cachedCardRect = current.getBoundingClientRect();
    }
    const rect = cachedCardRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const px = Math.min(1, Math.max(0, (lastPointerX - rect.left) / rect.width));
    const py = Math.min(1, Math.max(0, (lastPointerY - rect.top) / rect.height));
    const nx = (px - 0.5) * 2;
    const ny = (py - 0.5) * 2;
    const isCase = current.classList.contains("is-case");
    // Normal covers get a calmer tilt than the full physical-box physics.
    const maxRx = isCase ? (S.caseTilt ? 9.5 : 0) : 4;
    const maxRy = isCase ? (S.caseTilt ? 11.5 : 0) : 5;
    const rx = -ny * maxRx;
    const ry = nx * maxRy;
    const glareAngle = 122 + nx * 34 - ny * 18;
    current.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
    current.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
    current.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
    current.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    current.style.setProperty("--nx", nx.toFixed(3));
    current.style.setProperty("--ny", ny.toFixed(3));
    current.style.setProperty("--glare-angle", `${glareAngle.toFixed(1)}deg`);
    current.classList.add("pcard-tilting");
  });
}

function finishCardScroll(): void {
  cardScrollActive = false;
  viewEl?.classList.remove("lib-card-scrolling");
  if (!hasPointerPosition) return;
  if (S.view !== "library" && S.view !== "profile") return;
  if (S.reduceEffects || reducedMotionMql?.matches) return;
  const target = document.elementFromPoint(lastPointerX, lastPointerY);
  const card = (target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null;
  if (!card) return;
  markCardHovering(card);
  scheduleCardTilt(card);
}

function clearPointerPresence(): void {
  hasPointerPosition = false;
}

/**
 * Tracks cursor position over a hovered card to drive 3D tilt, the normal
 * cover's cursor-following light, and the physical case's spine/foil
 * reflections, and keeps the card unclipped until its settle animation ends.
 */
function wireCardSettle(): void {
  if (cardSettleWired) return;
  cardSettleWired = true;

  // `#view` is its own scroll container; scroll events do not bubble to window.
  if (viewEl) {
    viewEl.addEventListener("scroll", () => {
      // Only the cover-grid views need hover suppression; scrolling Settings or
      // Downloads must not walk their cards or schedule this timer.
      if (S.view !== "library" && S.view !== "profile") return;
      cachedCardRect = null;
      if (!cardScrollActive) {
        cardScrollActive = true;
        viewEl.classList.add("lib-card-scrolling");
        if (tiltRaf) {
          window.cancelAnimationFrame(tiltRaf);
          tiltRaf = 0;
        }
        if (activeTiltCard) {
          resetCardMotion(activeTiltCard);
          activeTiltCard = null;
        }
        viewEl.querySelectorAll<HTMLElement>(".pcard-hovering, .pcard-tilting, .pcard-settling").forEach(resetCardMotion);
      }
      window.clearTimeout(cardScrollTimer);
      cardScrollTimer = window.setTimeout(finishCardScroll, 140);
    }, { passive: true });
  }
  window.addEventListener("resize", () => {
    cachedCardRect = null;
    if (S.isCoverSizeOpen) syncDensityMenu();
  }, { passive: true });
  document.documentElement?.addEventListener("pointerleave", clearPointerPresence, { passive: true });
  window.addEventListener("blur", clearPointerPresence, { passive: true });

  // The lifted/tilted cover is driven by this class, not :hover. The browser
  // can drop :hover before pointerout runs, which used to start the leave
  // transition with the 65ms tracking duration and snap the cover back.
  document.addEventListener(
    "pointerover",
    (e) => {
      if (e.pointerType !== "touch") {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        hasPointerPosition = true;
      }
      if (cardScrollActive) return;
      if (
        e.pointerType === "touch" ||
        (S.view !== "library" && S.view !== "profile") ||
        S.reduceEffects ||
        Boolean(reducedMotionMql?.matches)
      ) return;
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR);
      if (!card) return;
      markCardHovering(card);
    },
    { passive: true },
  );

  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return;
      // Keep the latest cursor position even while scrolling or off a card so
      // finishCardScroll never revives a stale hover target.
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      hasPointerPosition = true;
      if (cardScrollActive) return;
      // The tilt only exists on the library and profile cover grids. Every other
      // view skips the `closest()` walk on pointer move.
      if (S.view !== "library" && S.view !== "profile") {
        if (activeTiltCard) {
          clearCardTilt(activeTiltCard);
          activeTiltCard = null;
        }
        return;
      }
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null;
      if (activeTiltCard && activeTiltCard !== card) {
        clearCardTilt(activeTiltCard);
        activeTiltCard = null;
      }
      if (!card) return;
      markCardHovering(card);
      scheduleCardTilt(card);
    },
    { passive: true },
  );

  document.addEventListener("pointerout", (e) => {
    if (cardScrollActive) return;
    const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".pcard, .profile-ach-card, .profile-recent-card");
    if (!card) return;
    const next = e.relatedTarget as Node | null;
    if (next && card.contains(next)) return;
    if (activeTiltCard === card) activeTiltCard = null;
    clearCardTilt(card);
  });
}

wireCardSettle();

export function setupLibScrollObserver(): void {
  wireCardSettle();
  initLibraryHeadAutoHide();
  if (S.libScrollObserver) {
    S.libScrollObserver.disconnect();
    S.libScrollObserver = null;
  }

  const sentinel = document.getElementById("lib-scroll-sentinel");
  if (!sentinel) return;

  const stop = (): void => {
    sentinel.remove();
    S.libScrollObserver?.disconnect();
    S.libScrollObserver = null;
  };

  // One chunk per frame. If the new cards add no height, the sentinel never
  // leaves the viewport and this callback would append the whole library in a
  // single turn: the WebView stops pumping, Windows reports "Not Responding",
  // and the grid stays a black row of empty covers.
  let busy = false;
  S.libScrollObserver = new IntersectionObserver((entries) => {
    if (busy || !entries[0]?.isIntersecting) return;
    const visible = epicVisibleSummaries();
    const oldCount = S.renderedCardCount;
    if (oldCount >= visible.length) {
      stop();
      return;
    }
    const nextCount = Math.min(visible.length, oldCount + MORE_CARD_CHUNK);
    if (effectiveLibGroupBy() !== "none") {
      busy = true;
      S.libScrollObserver?.disconnect();
      S.renderedCardCount = nextCount;
      const appended = appendGroupedLibraryCards(visible, oldCount, nextCount);
      if (!appended.ok) {
        refreshLibraryResultsInPlace();
        return;
      }
      // Only the newly appended cards need covers; re-warming the already
      // mounted grid would thrash the bounded memory cache on every chunk.
      warmCoverItems(appended.added);
      notifyLibraryResultsRendered();
      if (!appended.hasMore || S.renderedCardCount >= visible.length) {
        stop();
        return;
      }
      requestAnimationFrame(() => {
        busy = false;
        if (sentinel.isConnected) S.libScrollObserver?.observe(sentinel);
      });
      return;
    }
    const nextSlice = visible.slice(oldCount, nextCount);
    if (nextSlice.length === 0) {
      stop();
      return;
    }
    const before = viewEl.scrollHeight;
    busy = true;
    S.libScrollObserver?.disconnect();
    S.renderedCardCount += nextSlice.length;
    sentinel.insertAdjacentHTML("beforebegin", nextSlice.map(renderItem).join(""));
    // A chunk appended by scrolling painted new covers too; cache them now so
    // going offline later does not turn the older part of the grid blank.
    warmCoverItems(nextSlice);
    notifyLibraryResultsRendered();
    if (viewEl.scrollHeight <= before || S.renderedCardCount >= visible.length) {
      stop();
      return;
    }
    requestAnimationFrame(() => {
      busy = false;
      if (sentinel.isConnected) S.libScrollObserver?.observe(sentinel);
    });
  }, {
    root: viewEl,
    rootMargin: "200px",
  });

  S.libScrollObserver.observe(sentinel);
}

function libraryHeader(tools: string, filters: string): string {
  return `
    <div class="lib-head">
      <div class="tabs lib-filters">${filters}</div>
      <div class="lib-tools">${tools}</div>
    </div>`;
}

export function renderSkeletonLibrary(): string {
  const cards = Array.from({ length: 12 }, () => `<div class="pcard"><div class="pcard-art skeleton"></div></div>`).join("");
  return `${libraryHeader("", "")}<div class="pgrid" data-cover-size="${S.coverSize}">${cards}</div>`;
}

export function syncLibraryHeadingCount(): void {
  const el = document.getElementById("lib-heading-count");
  if (!el) return;
  const total = S.libraryVisibleCount >= 0 ? S.libraryVisibleCount : totalLibraryGamesCount();
  const show = S.view === "library" && !S.currentModalAppName && total > 0;
  el.textContent = t("lib.gameCount", { count: total });
  el.hidden = !show;
}

/** The grid mounted a different card set; the idle passes can look at it now. */
function notifyLibraryResultsRendered(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LIBRARY_RESULTS_EVENT));
  }
}

export function refreshLibraryResultsInPlace(): boolean {
  if (S.view !== "library") return false;
  const resultsEl = document.getElementById("lib-results");
  if (!resultsEl) return false;
  invalidateLibraryVisibleCache();
  resultsEl.innerHTML = renderEpicItems();
  setupLibScrollObserver();
  syncLibraryHeadingCount();
  notifyLibraryResultsRendered();
  return true;
}

/** Store-menu checks and the button label. The menu itself stays open. */
function syncStoreFilterMenu(): void {
  const btn = document.querySelector<HTMLElement>(".lib-store-btn");
  if (btn) {
    btn.innerHTML = storeFilterButtonContent();
    btn.title = storeFilterTooltip();
  }
  document.querySelectorAll<HTMLElement>('#store-dropdown-menu [data-act="source-filter"]').forEach((b) => {
    const on = storeFilterRowOn(b.dataset.val || "");
    b.classList.toggle("is-on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
    const mark = b.querySelector(".store-option-mark");
    if (mark) mark.innerHTML = on ? icon("check", 14) : "";
  });
}

/** Pins the open collections menu under its button. The strip scrolls, so the
 *  menu is fixed and gets its viewport coordinates here. */
export function positionColDropdownMenu(): void {
  const menu = document.getElementById("col-dropdown-menu");
  const btn = document.querySelector<HTMLElement>(".lib-col-dropdown-btn");
  if (!menu || !btn) return;
  const rect = btn.getBoundingClientRect();
  const width = menu.offsetWidth || 248;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(rect.bottom + 6)}px`;
}

/** Repaint the `#lib-filter-root` slide-over panel in place while open. */
export function repaintLibFilterPanel(): void {
  if (!S.isFilterPanelOpen) {
    syncLibFilterHeaderBtn(Math.max(0, S.libraryVisibleCount));
    return;
  }
  const base = libraryFilteredList();
  const visibleCount = S.libraryVisibleCount >= 0 ? S.libraryVisibleCount : epicVisibleSummaries().length;
  mountLibFilterPanel(base, Math.max(0, visibleCount));
}

/** Open the library filter slide-over panel without rebuilding `#view`. */
export function openLibFilterPanel(): void {
  if (S.view !== "library" || S.currentModalAppName) return;
  S.isFilterPanelOpen = true;
  S.isStoreDropdownOpen = false;
  S.isSortDropdownOpen = false;
  S.isColDropdownOpen = false;
  S.isCoverSizeOpen = false;
  document.getElementById("store-dropdown-menu")?.classList.remove("show");
  document.getElementById("sort-dropdown-menu")?.classList.remove("show");
  document.getElementById("col-dropdown-menu")?.classList.remove("show");
  document.getElementById("cover-size-menu")?.classList.remove("show");
  document.querySelector<HTMLElement>('[data-act="toggle-cover-size"]')?.setAttribute("aria-expanded", "false");
  ensureGameRatingsLoaded();
  repaintLibFilterPanel();
  const unmeasured = libraryBaseItems()
    .filter((s) => s.installed && effectiveInstallSize(s) <= 0 && Boolean(s.installPath))
    .map((s) => ({ key: s.appName, path: s.installPath }));
  if (unmeasured.length > 0) {
    void measureFolders(
      unmeasured,
      () => {
        S.libraryDataRev++;
        invalidateLibraryVisibleCache();
        if (S.isFilterPanelOpen) repaintLibFilterPanel();
      },
      () => !S.isFilterPanelOpen,
    );
  }
}

/** Toggle the `#lib-filter-root` slide-over panel from the `#page-header` button. */
export function toggleLibFilterPanel(): void {
  if (S.isFilterPanelOpen) closeLibFilterPanel();
  else openLibFilterPanel();
}

/** Filter-button badge, panel result count and the clear button, in place. */
export function syncLibFilterUi(): void {
  if (S.isFilterPanelOpen) {
    repaintLibFilterPanel();
    return;
  }
  syncLibFilterHeaderBtn(Math.max(0, S.libraryVisibleCount));
}

/**
 * Applies a store-filter change without rebuilding the page. Cards that stay
 * in the slice keep their cover elements, so the WebView does not decode the
 * whole grid again. A full `render()` here was what froze the launcher.
 */
export function refreshLibraryForStoreFilter(): boolean {
  if (S.view !== "library") return false;
  if (effectiveLibGroupBy() !== "none") {
    if (!refreshLibraryResultsInPlace()) return false;
    viewEl.scrollTop = 0;
    syncStoreFilterMenu();
    syncLibFilterUi();
    return true;
  }
  const results = document.getElementById("lib-results");
  if (!results) return false;
  const grid = results.querySelector<HTMLElement>(".pgrid, .lib-list");

  invalidateLibraryVisibleCache();
  resetCardChunk();
  const visible = epicVisibleSummaries();
  if (!grid || visible.length === 0) {
    if (!refreshLibraryResultsInPlace()) return false;
    viewEl.scrollTop = 0;
    syncStoreFilterMenu();
    syncLibFilterUi();
    return true;
  }
  results.querySelector(".lib-active-filters")?.remove();
  const chipsHtml = renderActiveFilterChips();
  if (chipsHtml) {
    grid.insertAdjacentHTML("beforebegin", chipsHtml);
  }
  const heading = document.getElementById("lib-heading-count");
  if (heading) {
    heading.textContent = t("lib.gameCount", { count: visible.length });
    heading.hidden = visible.length === 0;
  }

  lastResultKey = libraryResultKey();
  S.libPage = 1;
  const slice = renderedSlice(visible);
  const head = grid.querySelector<HTMLElement>(":scope > .lrow-head");
  const existing = new Map<string, HTMLElement>();
  grid.querySelectorAll<HTMLElement>(":scope > [data-lib-item]").forEach((el) => {
    const id = el.dataset.libItem || "";
    if (id) existing.set(id, el);
  });

  const frag = document.createDocumentFragment();
  for (const s of slice) {
    const kept = existing.get(s.appName);
    if (kept) {
      existing.delete(s.appName);
      frag.appendChild(kept);
    } else {
      const holder = document.createElement("template");
      holder.innerHTML = renderItem(s);
      const card = holder.content.firstElementChild;
      if (card) frag.appendChild(card);
    }
  }
  for (const stale of existing.values()) stale.remove();
  grid.replaceChildren(frag);
  if (head) grid.prepend(head);
  if (!S.libPagination && S.renderedCardCount < visible.length) {
    const sentinel = document.createElement("div");
    sentinel.id = "lib-scroll-sentinel";
    sentinel.className = "lib-sentinel";
    grid.appendChild(sentinel);
  }
  results.querySelector(".lib-pager")?.remove();
  if (S.libPagination) {
    const holder = document.createElement("template");
    holder.innerHTML = renderLibraryPager(visible.length);
    const pager = holder.content.firstElementChild;
    if (pager) results.appendChild(pager);
  }
  viewEl.scrollTop = 0;
  setupLibScrollObserver();
  syncLibraryHeadingCount();
  syncStoreFilterMenu();
  syncLibFilterUi();
  syncLibraryAlphaRail(visible, S.epicSort);
  return true;
}

function isFilterActive(tab: string | undefined, colId?: string): boolean {
  if (tab === "collection") return !!colId && S.activeCollectionId === colId;
  switch (tab) {
    case "all": return S.activeCollectionId === null && S.epicFilter === "all";
    case "fav": return S.activeCollectionId === "fav";
    case "installed": return S.activeCollectionId === null && S.epicFilter === "installed";
    case "updates": return S.epicFilter === "updates";
    default: return false;
  }
}

function filterTab(tab: string, label: string): string {
  return `<button class="tab lib-filter ${isFilterActive(tab) ? "active" : ""}" data-act="quick-tab" data-tab="${tab}">${label}</button>`;
}

function pinnedCollectionTab(col: { id: string; name: string; emoji?: string | null }): string {
  const active = isFilterActive("collection", col.id);
  const marker = isCollectionIcon(col.emoji) ? `<span class="col-tab-marker">${collectionMarker(col.emoji, 13)}</span> ` : "";
  return `<button class="tab lib-filter lib-pinned-col lib-col-tab${active ? " active" : ""}" data-act="quick-tab" data-tab="collection" data-col-id="${esc(col.id)}" title="${esc(col.name)}">${marker}<span class="lib-pinned-col-name">${esc(col.name)}</span></button>`;
}

function isCompactFilterStrip(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 1100px)").matches
    : false;
}

let filterStripMediaQueryWired = false;
function wireFilterStripMediaQuery(): void {
  if (filterStripMediaQueryWired || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  filterStripMediaQueryWired = true;
  const mql = window.matchMedia("(max-width: 1100px)");
  const onChange = (): void => {
    if (S.view === "library") syncPinnedCollectionTabs();
  };
  if (typeof mql.addEventListener === "function") mql.addEventListener("change", onChange);
  else if (typeof (mql as unknown as { addListener?: (fn: () => void) => void }).addListener === "function") {
    (mql as unknown as { addListener: (fn: () => void) => void }).addListener(onChange);
  }
}

/** Label of the Collections tab. A pinned collection owns its own tab on wide
 *  screens, so the dropdown keeps the generic label; when pinned tabs fold away
 *  on narrow screens, the dropdown represents the active collection. */
function collectionsTabLabel(): string {
  const isColActive = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
  const activeSeries = isColActive ? activeSeriesGroup() : undefined;
  if (activeSeries) return activeSeries.name;
  const activeCol = isColActive && !isSmartCollection(S.activeCollectionId)
    ? S.epicCollections.find((c) => c.id === S.activeCollectionId)
    : null;
  const activeSmart = isSmartCollection(S.activeCollectionId) ? smartCollection(S.activeCollectionId) : undefined;
  if (activeCol) {
    if (isCompactFilterStrip() || !isCollectionPinned(activeCol.id)) return activeCol.name;
    return t("col.allCollections");
  }
  return activeSmart ? activeSmart.label() : t("col.allCollections");
}

/** The library filter strip: fixed tabs, then Collections gallery, then pinned collections. */
function libraryFilterTabsHtml(): string {
  wireFilterStripMediaQuery();
  const isColActive = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
  const pins = pinnedCollectionsForTabs();
  const pinnedActive = !isCompactFilterStrip() && pins.some((col) => col.id === S.activeCollectionId);
  const colDropdown = `
      <button class="tab lib-filter lib-col-dropdown-btn lib-col-tab ${isColActive && !pinnedActive ? "active" : ""}" data-act="open-col-rail" title="${esc(t("col.allCollections"))}">
        <span>${esc(collectionsTabLabel())}</span>
        ${icon("layers", 14)}
      </button>`;
  return [
    filterTab("all", t("library.all")),
    filterTab("installed", t("library.installed")),
    filterTab("fav", t("library.favorites")),
    colDropdown,
    ...pins.map(pinnedCollectionTab),
  ].join("");
}

/** Repaint only the filter strip after a pin toggle; the results did not move. */
export function syncPinnedCollectionTabs(revealId?: string): void {
  if (S.view !== "library") return;
  const strip = document.querySelector<HTMLElement>(".lib-filters");
  if (!strip) return;
  const scroll = strip.scrollLeft;
  strip.innerHTML = libraryFilterTabsHtml();
  strip.scrollLeft = scroll;
  const revealed = revealId
    ? strip.querySelector<HTMLElement>(`.lib-pinned-col[data-col-id="${revealId}"]`)
    : strip.querySelector<HTMLElement>(".lib-filter.active");
  if (revealed) revealed.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
}

export function renderEpic(): string {
  repairStoreFilterSelection();
  // A library entered after boot (from another tab) still gets its cached
  // covers back before the network copies are needed.
  void primeVisibleCovers();
  lastCollectionsSig = collectionsSignature();
  lastCollectionRailSig = collectionRailSignature();
  if (!isTauri) {
    return emptyState("zap", t("lib.epicIntegration"), t("lib.desktopOnly"));
  }
  // Every store counts: a Steam-only player (no Epic/GOG account) must still
  // see the grid instead of the "connect an account" empty state.
  const hasGames =
    S.epicSummaries.length > 0 ||
    S.gogSummaries.length > 0 ||
    S.amazonSummaries.length > 0 ||
    S.itchSummaries.length > 0 ||
    S.steamSummaries.length > 0 ||
    S.companionSummaries.length > 0 ||
    S.customSummaries.length > 0;
  const isAnyConnected =
    (S.epicPhase === "library" && Boolean(S.epicAccount)) ||
    (S.gogPhase === "library" && Boolean(S.gogAccount)) ||
    Boolean(S.amazonAccountId) ||
    Boolean(S.itchStatus?.loggedIn || S.itchAccount);

  if (S.epicPhase === "checking" && S.gogPhase === "checking") {
    return renderSkeletonLibrary();
  }
  if (!isAnyConnected && (S.epicPhase === "setup" || S.epicPhase === "login") && !hasGames) {
    // A brand-new install gets the welcome panel; skipping it restores the
    // plain empty state with the same account and custom-game actions.
    if (!startPanelSkipped()) return startPanelHtml();
    return emptyState(
      "layers",
      t("lib.connectTitle"),
      t("lib.connectDesc"),
      `<button class="btn primary" data-view="accounts">${t("accounts.connectCta")}</button>
       <button class="btn ghost" data-act="open-add-custom-game-modal">${icon("plus", 14)} ${esc(t("customGames.addBtn"))}</button>
       <button class="btn ghost" data-act="import-custom-games-folder">${icon("folder", 14)} ${esc(t("customGames.importFolderBtn"))}</button>`,
    );
  }
  if (S.epicPhase === "error" && !hasGames) {
    return `
      <div class="empty-state">
        ${icon("alert-triangle", 36)}
        <h3>${t("lib.problem")}</h3>
        <p class="lib-error-code">${esc(S.epicError)}</p>
        <div class="page-actions">
          <button class="btn primary" data-act="epic-retry">${t("lib.retry")}</button>
          <button class="btn ghost danger" data-act="epic-logout">${t("lib.logoutEpic")}</button>
        </div>
        <p>${t("lib.logoutHint")}</p>
      </div>`;
  }

  // A full page rebuild keeps the current card chunk: collapsing a scrolled
  // grid back to the first chunk would jump the user to the top. The chunk is
  // reset when the result set itself changes (see renderEpicItems).

  // Installed is a live tab and must survive a rebuild. Updates and the retired
  // collections mode have no tab, so a redraw must not leave the grid stuck there.
  if (S.epicFilter === "updates" || S.epicFilter === "collections") {
    S.epicFilter = "all";
    // The render moved the library to the All tab; follow it with its own sort.
    applyTabSort();
  }
  const sortOpts = getSortOptions();
  const currentSort = sortOpts.find((o) => o.id === S.epicSort) || sortOpts[0];
  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((g) => g.id === S.libGroupBy) || groupOpts[0];
  const sortTriggerLabel = S.libGroupBy !== "none"
    ? `${currentSort.label} · ${currentGroup.label}`
    : currentSort.label;

  // Only stores with visible games get a row in the menu.
  const sourceDropdown = storeFilterMenuHtml(storeFilterCounts());

  const densityLabel = S.epicViewMode === "list" ? t("lib.listDensity") : t("lib.coverSize");
  const tools = `
    ${sourceDropdown}
    <div class="sort-dropdown-container">
      <button class="btn lib-sort-btn lib-sort-trigger${S.libGroupBy !== "none" ? " has-group" : ""}" data-act="toggle-sort-dropdown" title="${t("lib.sortTip", { label: esc(sortTriggerLabel) })}">
        <span class="lib-sort-icon">${icon("arrow-down-a-z", 13)}</span>
        <span class="sort-btn-label">${esc(sortTriggerLabel)}</span>
        ${icon(S.isSortDropdownOpen ? "chevron-up" : "chevron-down", 14)}
      </button>
      <div id="sort-dropdown-menu" class="sort-dropdown-menu ${S.isSortDropdownOpen ? "show" : ""}">
        <div class="sort-menu-section-label">${esc(t("lib.sortByHeader"))}</div>
        ${sortOpts.map((opt) => `
          <button class="sort-menu-item-btn ${S.epicSort === opt.id ? "selected" : ""}" data-act="select-sort" data-sort="${opt.id}">${esc(opt.label)}</button>`).join("")}
        <div class="sort-menu-divider" role="separator"></div>
        <div class="sort-menu-section-label">${esc(t("lib.groupByHeader"))}</div>
        ${groupOpts.map((opt) => `
          <button class="sort-menu-item-btn ${S.libGroupBy === opt.id ? "selected" : ""}" data-act="select-group-by" data-group-by="${opt.id}">${esc(opt.label)}</button>`).join("")}
      </div>
    </div>
    <div class="lib-view-group cover-size-container">
      <div class="seg" role="group" aria-label="${t("lib.viewMode")}">
        <button class="${S.epicViewMode === "grid" ? "active" : ""}" data-act="lib-view-mode" data-val="grid" title="${t("lib.viewGrid")}">${icon("layout-grid", 14)}</button>
        <button class="${S.epicViewMode === "list" ? "active" : ""}" data-act="lib-view-mode" data-val="list" title="${t("lib.viewList")}">${icon("list", 14)}</button>
        <button class="seg-menu-btn lib-cover-size-btn" data-act="toggle-cover-size" title="${esc(densityLabel)}" aria-label="${esc(densityLabel)}" aria-expanded="${S.isCoverSizeOpen}">
          ${icon("chevron-down", 11)}
        </button>
      </div>
      ${S.epicViewMode === "list" ? listDensityMenuHtml() : coverSizeMenuHtml()}
    </div>
    <button class="icon-btn lib-random-btn" data-act="lib-random-game" title="${esc(t("library.random"))}" aria-label="${esc(t("library.random"))}">${icon("shuffle", 16)}</button>
    <button class="icon-btn lib-hide-btn" data-act="open-hide-games" title="${esc(t("lib.hideGamesTip"))}" aria-label="${esc(t("lib.hideGamesTip"))}">${icon("eye-off", 16)}</button>
    <button class="icon-btn lib-refresh-btn ${S.epicSyncing || S.gogSyncing ? "spinning" : ""}" data-act="epic-refresh" title="${t("lib.refreshTip")}">${icon("refresh", 16)}</button>`;

  const filters = libraryFilterTabsHtml();

  if (S.isFilterPanelOpen) {
    requestAnimationFrame(() => repaintLibFilterPanel());
  }
  requestAnimationFrame(() => {
    const activeTab = document.querySelector<HTMLElement>(".lib-filters .lib-filter.active");
    if (activeTab) activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  });

  const showRail = hasGames || S.epicCollections.length > 0;
  const pageClass = `page lib-page${S.colRailCollapsed ? " col-rail-collapsed" : ""}${S.isColRailOpen ? " col-rail-open" : ""}`;
  return `
    <div class="${pageClass}">
      ${libraryHeader(tools, filters)}
      ${S.epicSyncNote ? `<p class="page-sub" id="lib-sync-note">${esc(S.epicSyncNote)}</p>` : ""}
      ${hasGames && !tipHintSeen("library-card-menu") ? contextHintHtml("library-card-menu", t("tips.hint.libraryMenu")) : ""}
      <div class="lib-body${showRail ? "" : " no-rail"}">
        ${showRail ? renderCollectionRail() : ""}
        <div class="lib-content">
          <div id="lib-results">${renderEpicItems()}</div>
        </div>
      </div>
    </div>`;
}

export function updateLibraryFilterInPlace(): boolean {
  if (S.view !== "library") return false;
  const filters = document.querySelector(".lib-filters");
  const resultsEl = document.getElementById("lib-results");
  if (!filters || !resultsEl) return false;

  filters.querySelectorAll<HTMLElement>(".lib-filter[data-act='quick-tab']").forEach((tabEl) => {
    tabEl.classList.toggle("active", isFilterActive(tabEl.dataset.tab, tabEl.dataset.colId));
  });

  const colDropdownBtn = filters.querySelector<HTMLElement>(".lib-col-dropdown-btn");
  if (colDropdownBtn) {
    const isColActive = S.activeCollectionId !== null && S.activeCollectionId !== "all" && S.activeCollectionId !== "fav";
    const pinnedActive = !isCompactFilterStrip() && (S.activeCollectionId ? isCollectionPinned(S.activeCollectionId) : false);
    colDropdownBtn.classList.toggle("active", isColActive && !pinnedActive);
    const labelSpan = colDropdownBtn.querySelector("span");
    if (labelSpan) labelSpan.textContent = collectionsTabLabel();
  }
  const activeTab = filters.querySelector<HTMLElement>(".lib-filter.active");
  if (activeTab) activeTab.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });

  invalidateLibraryVisibleCache();
  resultsEl.innerHTML = renderEpicItems();
  setupLibScrollObserver();
  notifyLibraryResultsRendered();

  // The sort order is per tab, so arriving on a tab can change it without a
  // full render: keep the toolbar label and the menu's check in step. The sort
  // dropdown lives in `.lib-tools`, not in the tab strip.
  const sortOpts = getSortOptions();
  const current = sortOpts.find((o) => o.id === S.epicSort) ?? sortOpts[0];
  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((g) => g.id === S.libGroupBy) ?? groupOpts[0];
  const triggerLabel = S.libGroupBy !== "none" ? `${current.label} · ${currentGroup.label}` : current.label;
  const labelEl = document.querySelector<HTMLElement>(".lib-tools .sort-dropdown-container .sort-btn-label");
  if (labelEl) labelEl.textContent = triggerLabel;
  const sortBtn = document.querySelector<HTMLElement>(".lib-tools .sort-dropdown-container .lib-sort-btn");
  if (sortBtn) {
    sortBtn.title = t("lib.sortTip", { label: triggerLabel });
    sortBtn.classList.toggle("has-group", S.libGroupBy !== "none");
  }
  document.querySelectorAll<HTMLElement>('#sort-dropdown-menu [data-act="select-sort"]').forEach((optEl) => {
    optEl.classList.toggle("selected", optEl.dataset.sort === S.epicSort);
  });
  document.querySelectorAll<HTMLElement>('#sort-dropdown-menu [data-act="select-group-by"]').forEach((optEl) => {
    optEl.classList.toggle("selected", optEl.dataset.groupBy === S.libGroupBy);
  });
  syncLibraryHeadingCount();
  syncLibFilterUi();
  syncCollectionRailActive();
  return true;
}

/** Set while a collection tab is dragged so the following click does not also select it. */
let collectionDragged = false;

export function consumeCollectionDragClick(): boolean {
  if (!collectionDragged) return false;
  collectionDragged = false;
  return true;
}

/** Hold-and-drag reorder for pinned collection tabs, gallery cards, and dropdown items.
 *  A moved pointer must not also select the collection, so the follow-up click is consumed. */
export function initCollectionTabs(): void {
  let draggedEl: HTMLElement | null = null;
  let dragMode: "pinned-tab" | "dropdown-item" | "gallery-card" | null = null;
  let startX = 0;
  let startY = 0;
  let moved = false;

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;

    // Check if pinned tab in filter strip
    const pinnedTab = target.closest<HTMLElement>(".lib-pinned-col");
    if (pinnedTab?.dataset.colId && pinnedTab.closest(".lib-filters")) {
      collectionDragged = false;
      draggedEl = pinnedTab;
      dragMode = "pinned-tab";
      startX = e.clientX;
      startY = e.clientY;
      moved = false;
      return;
    }

    // Check if gallery card in collections modal
    const galleryCard = target.closest<HTMLElement>(".col-gallery-card");
    if (galleryCard?.dataset.colId && galleryCard.closest(".col-gallery-grid")) {
      if (target.closest("button") || target.closest(".col-card-actions")) return;
      collectionDragged = false;
      draggedEl = galleryCard;
      dragMode = "gallery-card";
      startX = e.clientX;
      startY = e.clientY;
      moved = false;
      return;
    }

    // Check legacy dropdown item
    const dropdownTab = target.closest<HTMLElement>(".lib-col-tab");
    if (dropdownTab?.dataset.colId && dropdownTab.closest(".col-dropdown-list")) {
      collectionDragged = false;
      draggedEl = dropdownTab;
      dragMode = "dropdown-item";
      startX = e.clientX;
      startY = e.clientY;
      moved = false;
      return;
    }
  });

  document.addEventListener("mousemove", (e) => {
    if (!draggedEl || !dragMode) return;

    if (!moved) {
      const dist = dragMode === "pinned-tab"
        ? Math.abs(e.clientX - startX)
        : Math.hypot(e.clientX - startX, e.clientY - startY);
      if (dist < 5) return;
      moved = true;
      collectionDragged = true;
      draggedEl.classList.add(dragMode === "gallery-card" ? "col-card-dragging" : "dragging");
    }

    const container = draggedEl.parentElement;
    if (!container) return;

    if (dragMode === "pinned-tab") {
      let before: Element | null = null;
      const pinnedTabs = [...container.querySelectorAll<HTMLElement>(".lib-pinned-col")];
      for (const other of pinnedTabs) {
        if (other === draggedEl) continue;
        const rect = other.getBoundingClientRect();
        if (e.clientX < rect.left + rect.width / 2) {
          before = other;
          break;
        }
      }
      if (!before && pinnedTabs.length > 0) {
        const last = pinnedTabs[pinnedTabs.length - 1];
        if (last !== draggedEl) before = last.nextElementSibling;
      }
      if (draggedEl.nextElementSibling !== before) slidePinnedTabs(container, draggedEl, before);
      return;
    }

    if (dragMode === "gallery-card") {
      const cards = [...container.querySelectorAll<HTMLElement>(".col-gallery-card")];
      for (const other of cards) {
        if (other === draggedEl) continue;
        const rect = other.getBoundingClientRect();
        if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const isAfter = e.clientX > rect.left + rect.width / 2;
          const target = isAfter ? other.nextElementSibling : other;
          if (draggedEl.nextElementSibling !== target && target !== draggedEl) {
            slideGalleryCards(container, draggedEl, target);
          }
          break;
        }
      }
      return;
    }

    if (dragMode === "dropdown-item") {
      let before: Element | null = null;
      for (const other of container.querySelectorAll<HTMLElement>(".lib-col-tab")) {
        if (other === draggedEl) continue;
        const rect = other.getBoundingClientRect();
        if (e.clientY < rect.top + rect.height / 2) {
          before = other;
          break;
        }
      }
      if (draggedEl.nextElementSibling !== before) slideCollectionTabs(container, draggedEl, before);
      return;
    }
  });

  document.addEventListener("mouseup", () => {
    if (!draggedEl || !dragMode) return;
    draggedEl.classList.remove("dragging", "col-card-dragging");
    const mode = dragMode;
    const didMove = moved;
    const container = draggedEl.parentElement;
    draggedEl = null;
    dragMode = null;
    moved = false;

    if (!didMove || !container) return;

    if (mode === "pinned-tab") {
      const ids = [...container.querySelectorAll<HTMLElement>(".lib-pinned-col")]
        .map((el) => el.dataset.colId)
        .filter((id): id is string => Boolean(id));
      reorderPinnedCollections(ids);
      return;
    }

    if (mode === "gallery-card") {
      const ids = [...container.querySelectorAll<HTMLElement>(".col-gallery-card")]
        .map((el) => el.dataset.colId)
        .filter((id): id is string => Boolean(id));
      void persistCollectionOrder(ids);
      return;
    }

    if (mode === "dropdown-item") {
      const ids = [...container.querySelectorAll<HTMLElement>(".lib-col-tab")]
        .map((el) => el.dataset.colId)
        .filter((id): id is string => Boolean(id));
      void persistCollectionOrder(ids);
      return;
    }
  });
}

/** Slide pinned tabs horizontally into their new position. */
function slidePinnedTabs(bar: HTMLElement, dragged: HTMLElement, before: Element | null): void {
  const tabs = [...bar.querySelectorAll<HTMLElement>(".lib-pinned-col")];
  const from = new Map(tabs.map((el) => [el, el.getBoundingClientRect().left]));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  bar.insertBefore(dragged, before);
  if (reduce) return;
  for (const el of tabs) {
    const dx = (from.get(el) ?? 0) - el.getBoundingClientRect().left;
    if (dx === 0) continue;
    el.style.transition = "none";
    el.style.transform = `translateX(${dx}px)`;
    requestAnimationFrame(() => {
      el.style.transition = "transform 140ms ease-out";
      el.style.transform = "";
      el.addEventListener("transitionend", () => {
        el.style.transition = "";
      }, { once: true });
    });
  }
}

/** Slide gallery grid cards into their new order with a 2D FLIP animation. */
function slideGalleryCards(grid: HTMLElement, dragged: HTMLElement, before: Element | null): void {
  const cards = [...grid.querySelectorAll<HTMLElement>(".col-gallery-card")];
  const from = new Map(cards.map((el) => {
    const r = el.getBoundingClientRect();
    return [el, { x: r.left, y: r.top }];
  }));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  grid.insertBefore(dragged, before);
  if (reduce) return;
  for (const el of cards) {
    const prev = from.get(el);
    if (!prev) continue;
    const curr = el.getBoundingClientRect();
    const dx = prev.x - curr.x;
    const dy = prev.y - curr.y;
    if (dx === 0 && dy === 0) continue;
    el.style.transition = "none";
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      el.style.transition = "transform 160ms cubic-bezier(0.2, 0, 0, 1)";
      el.style.transform = "";
      el.addEventListener("transitionend", () => {
        el.style.transition = "";
      }, { once: true });
    });
  }
}

/** Slide list items from their previous y into the new order. One shot, no idle loop. */
function slideCollectionTabs(bar: HTMLElement, dragged: HTMLElement, before: Element | null): void {
  const tabs = [...bar.querySelectorAll<HTMLElement>(".lib-col-tab")];
  const from = new Map(tabs.map((el) => [el, el.getBoundingClientRect().top]));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  bar.insertBefore(dragged, before);
  if (reduce) return;
  for (const el of tabs) {
    const dy = (from.get(el) ?? 0) - el.getBoundingClientRect().top;
    if (dy === 0) continue;
    el.style.transition = "none";
    el.style.transform = `translateY(${dy}px)`;
    requestAnimationFrame(() => {
      el.style.transition = "transform 140ms ease-out";
      el.style.transform = "";
      el.addEventListener("transitionend", () => {
        el.style.transition = "";
      }, { once: true });
    });
  }
}

export async function persistCollectionOrder(ids: string[]): Promise<void> {
  const byId = new Map(S.epicCollections.map((c) => [c.id, c]));
  S.epicCollections = ids.flatMap((id) => {
    const col = byId.get(id);
    return col ? [col] : [];
  });
  reorderPinnedCollections(ids);
  S.libraryDataRev++;
  syncPinnedCollectionTabs();
  try {
    await epicReorderCollections(ids);
  } catch (err) {
    toast(String(err));
  }
}
