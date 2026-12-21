/**
 * Library view: quiet Steam / Epic cover wall.
 *
 * Default All is a portrait grid only. Filters are plain text. Cards rest as
 * covers. Hover scales the cover with a light rim. The only badge is Running.
 * Full-page innerHTML of a grown 500-card chunk is treated as a bug.
 */

import { INITIAL_CARD_CHUNK, LIB_PAGE_SIZES, LIBRARY_RESULTS_EVENT, MORE_CARD_CHUNK, PREFETCH_COVERS, isTauri } from "../../core/constants";
import { isGameOverlayOpen, viewEl } from "../../core/dom";
import { measureFolders, measuredSize } from "../../core/folder-size";
import { formatGenreLabel, genreSearchTokens } from "../../core/genres";
import { achSummaryOf, epicActionButtons, epicArt, epicArtUrl, epicDlProgress, isAppPlatinum, libraryDlBar, libraryListDimmed, listAchievementCell, patchLibraryCardElement } from "../../core/game-view";
import { emptyState, icon } from "../../core/icons";
import { collectionGames, collectionMatch, matchCollectionGame, type CollectionMatch } from "../../core/game-collections";
import { allStoreSummaries, applyCustomTitle, compareLibraryRecent, displayTitleOf, libraryBaseSummaries, libraryHeadingLabel, libraryPlaytime, sourceOfKey, summaryOf, totalLibraryGamesCount, uniqueStoreSummaries } from "../../core/selectors";
import { ensureGameRatingsLoaded, gameRatingOf } from "../../core/game-ratings";
import { hltbStoryHoursOf } from "../../core/hltb-times";
import { primeGameScene } from "../../core/game-scene";
import { perfMarkMs } from "../../core/perf";
import { IMAGE_COVER_WIDTH, flushPaintedSwaps, imageWarmBusy, primeCachedImages, setImageSwapHold, warmImages } from "../../core/picture-cache";
import { isSmartCollection, smartCollection } from "./smart-collections";
import { storeLogo } from "../store/store-logos";
import { startPanelHtml, startPanelSkipped } from "../onboarding/start-panel";
import { contextHintHtml, tipHintSeen } from "../tips/contextual-hints";
import { rememberViewHtml, render } from "../../core/render";
import { S, applyTabSort } from "../../core/state";
import { esc, fmtBytes, fmtPlaytime } from "../../core/utils";

import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import { effectiveEnabledStores, enabledStoreKey, repairStoreFilterSelection, singleStoreFilter, storeShortName } from "./store-filter";
import { clearLibFilters, closeLibFilterPanel, effectiveInstallSize, genresOf, libFiltersActiveCount, matchesLibFilters, mountLibFilterPanel, primaryGenreOf, studioOf, syncLibFilterHeaderBtn } from "./library-filters";
import { registerAlphaJumpHandler, syncLibraryAlphaRail } from "./library-alpha";
import { effectiveLibGroupBy, libraryGroupsFor, planGroupedLibraryMounts, renderGroupedLibraryItems } from "./library-groups";
import { hydrateSplitGamePage, refreshSplitTreeInPlace, renderSplitLibrary } from "./library-split-loader";
import { effectiveReleaseYear, libraryCollator, seriesSortKeys, titleComparator } from "./library-sort";
import { customSortNameOf } from "./sort-name";
import { collectionRailSignature, refreshCollectionRailInPlace, renderCollectionRail, syncCollectionRailActive } from "../collections/collections-rail";
import { seriesKeyFromCollectionId } from "../../core/series";
import { seriesHasSummary, seriesMembership } from "./library-series";
import { epicCardPortrait, sourceLabel } from "./library-cases";
import { wireCardSettle } from "./library-card-tilt";
export { epicCardPortrait };
import {
  collectionRulesOf,
  isSmartStoredCollection,
  smartCollectionMembership,
  summaryMatchesSmartMembership,
} from "../collections/collection-rule-facts";
import { renderLibraryContext } from "./library-context";
import { closeLibraryMenus, mountLibraryHeaderToolbar, renderLibraryNavStrip, renderLibraryToolbar, syncLibraryToolbar, syncStoreMenuInToolbar } from "./library-toolbar";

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
  let uncatSmart: ReturnType<typeof smartCollectionMembership>[] = [];
  if (S.activeCollectionId === "uncategorized") {
    uncatMatch = { keys: new Set<string>(), titles: new Set<string>() };
    for (const c of S.epicCollections) {
      if (isSmartStoredCollection(c)) {
        // Split's Uncategorized group excludes smart collections too.
        uncatSmart.push(smartCollectionMembership(collectionRulesOf(c)));
        continue;
      }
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
      if (uncatSmart.some((membership) => summaryMatchesSmartMembership(membership, s))) return false;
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
export function libraryBaseItems(prefer?: ReadonlySet<string>): EpicSummary[] {
  const perGameCollection = Boolean(
    S.activeCollectionId &&
    S.activeCollectionId !== "all" &&
    S.activeCollectionId !== "fav" &&
    !isSmartCollection(S.activeCollectionId),
  );
  return libraryBaseSummaries({
    stores: effectiveEnabledStores(),
    prefer,
    splitCopies: S.separateCopies && !perGameCollection,
  });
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
  // Micro density fits ~2x more covers per row than standard Auto, so start
  // with a slightly deeper initial chunk to fill tall displays cleanly.
  S.renderedCardCount = S.coverSize === "micro" ? Math.max(INITIAL_CARD_CHUNK, 96) : INITIAL_CARD_CHUNK;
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
 * Collections fingerprint (names and membership). Collection counts live in the
 * rail and context strip, which the card patch does not rebuild, so a change
 * forces a full repaint instead of leaving stale numbers behind.
 */
let lastCollectionsSig = "";

/** Displayed rail content fingerprint; counts moving needs a full rebuild. */
let lastCollectionRailSig = "";

function collectionsSignature(): string {
  return S.epicCollections
    .map((c) => `${c.id}\x1f${c.name}\x1f${c.kind ?? "manual"}\x1f${c.source ?? ""}\x1f${c.rules ? JSON.stringify(c.rules) : ""}\x1f${c.app_names.join(",")}`)
    .join("\x1e");
}

/** Generation guard so rapid alpha-rail scrubbing cancels superseded jumps. */
let jumpMountGeneration = 0;
/** Cards appended per frame while a letter jump fills far-away shelves. */
const JUMP_MOUNT_STEP = 96;

function pauseScrollObserverForJump(): void {
  if (S.libScrollObserver) {
    S.libScrollObserver.disconnect();
    S.libScrollObserver = null;
  }
}

/** Restores the scroll observer after a jump mounted its cards. */
function finishJumpMount(sentinel: Element | null, hasMore: boolean): void {
  if (!hasMore) {
    document.getElementById("lib-scroll-sentinel")?.remove();
    S.libScrollObserver?.disconnect();
    S.libScrollObserver = null;
  } else if (sentinel && sentinel.isConnected) {
    setupLibScrollObserver();
  }
}

/**
 * Mounts grouped cards up to `targetCount` in bounded per-frame batches. A
 * letter jump used to append every card between the top and the target shelf
 * in one synchronous insert, freezing the renderer for hundreds of cards.
 */
function mountGroupedUpTo(
  visible: EpicSummary[],
  targetCount: number,
  generation: number,
  done: () => void,
): void {
  if (generation !== jumpMountGeneration) return;
  const oldCount = S.renderedCardCount;
  if (oldCount >= targetCount) {
    done();
    return;
  }
  const nextCount = Math.min(targetCount, oldCount + JUMP_MOUNT_STEP);
  S.renderedCardCount = nextCount;
  const stepStarted = performance.now();
  const appended = appendGroupedLibraryCards(visible, oldCount, nextCount);
  if (appended.ok) perfMarkMs("library:jump-step", performance.now() - stepStarted);
  if (!appended.ok) {
    if (generation !== jumpMountGeneration) return;
    if (!refreshLibraryResultsInPlace()) return;
    done();
    return;
  }
  // Only the cards mounted for the destination need covers, and only the final
  // turn announces the new result set: cards mounted on the way past skipped
  // shelves are off screen and would otherwise fill the bounded pending queue
  // and drop the target letter's own covers.
  if (nextCount >= targetCount) {
    warmCoverItems(appended.added);
    notifyLibraryResultsRendered();
  }
  if (nextCount < targetCount) {
    requestAnimationFrame(() => mountGroupedUpTo(visible, targetCount, generation, done));
    return;
  }
  finishJumpMount(document.getElementById("lib-scroll-sentinel"), appended.hasMore);
  done();
}

/** Flat-grid counterpart of `mountGroupedUpTo`. */
function mountFlatUpTo(
  visible: EpicSummary[],
  targetCount: number,
  generation: number,
  done: () => void,
): void {
  if (generation !== jumpMountGeneration) return;
  const oldCount = S.renderedCardCount;
  if (oldCount >= targetCount) {
    done();
    return;
  }
  const container = document.querySelector<HTMLElement>("#lib-results > .pgrid, #lib-results > .lib-list");
  const sentinel = document.getElementById("lib-scroll-sentinel");
  if (!container) {
    S.renderedCardCount = targetCount;
    if (!refreshLibraryResultsInPlace()) return;
    done();
    return;
  }
  const nextCount = Math.min(targetCount, oldCount + JUMP_MOUNT_STEP);
  const slice = visible.slice(oldCount, nextCount);
  S.renderedCardCount = nextCount;
  const stepStarted = performance.now();
  const html = slice.map(renderItem).join("");
  if (sentinel && container.contains(sentinel)) sentinel.insertAdjacentHTML("beforebegin", html);
  else container.insertAdjacentHTML("beforeend", html);
  perfMarkMs("library:jump-step", performance.now() - stepStarted);
  if (nextCount >= targetCount) {
    warmCoverItems(slice);
    notifyLibraryResultsRendered();
  }
  if (nextCount < targetCount) {
    requestAnimationFrame(() => mountFlatUpTo(visible, targetCount, generation, done));
    return;
  }
  finishJumpMount(sentinel, S.renderedCardCount < visible.length);
  done();
}

/**
 * Jumps to a title index in the current order. With pagination the page is
 * selected first; otherwise missing cards up to `target` are appended in
 * bounded per-frame batches (never one huge blocking insert), then scrolled
 * into view.
 */
export function jumpToLibraryLetter(index: number, instant = false, letter?: string): void {
  if (!Number.isFinite(index)) return;
  const visible = epicVisibleSummaries();
  if (visible.length === 0) return;
  const target = Math.min(Math.max(0, Math.floor(index)), visible.length - 1);
  const generation = ++jumpMountGeneration;
  const behavior: ScrollBehavior = instant || S.reduceEffects ? "auto" : "smooth";

  if (letter && effectiveLibGroupBy() === "letter" && !S.libPagination) {
    const collapseKey = `letter:${letter}`;
    const groups = libraryGroupsFor(visible);
    const groupIdx = groups.findIndex((g) => g.collapseKey === collapseKey);
    if (groupIdx >= 0) {
      let cardsBefore = 0;
      for (let i = 0; i < groupIdx; i++) {
        if (!groups[i].collapsed) cardsBefore += groups[i].items.length;
      }
      const needCount = Math.min(visible.length, cardsBefore + INITIAL_CARD_CHUNK);
      const reveal = () => {
        if (generation !== jumpMountGeneration) return;
        requestAnimationFrame(() => {
          if (generation !== jumpMountGeneration) return;
          const section = document.querySelector<HTMLElement>(`.lib-group[data-lib-group="${CSS.escape(collapseKey)}"]`);
          section?.scrollIntoView({ behavior, block: "start" });
        });
      };
      if (S.renderedCardCount < needCount) {
        // Mount the cards above the target shelf in bounded animation-frame
        // batches, then scroll once. Scrolling to the empty header first and
        // shifting it down every frame made the grid jump under the pointer.
        pauseScrollObserverForJump();
        mountGroupedUpTo(visible, needCount, generation, reveal);
        return;
      }
      reveal();
      return;
    }
  }

  const revealTarget = () => {
    if (generation !== jumpMountGeneration) return;
    const appName = visible[target].appName;
    requestAnimationFrame(() => {
      if (generation !== jumpMountGeneration) return;
      const card = document.querySelector<HTMLElement>(`[data-lib-item="${CSS.escape(appName)}"]`);
      card?.scrollIntoView({ behavior, block: "start" });
    });
  };

  if (S.libPagination) {
    const nextPage = Math.floor(target / S.libPageSize) + 1;
    if (S.libPage !== nextPage) {
      S.libPage = nextPage;
      if (!refreshLibraryResultsInPlace()) return;
    }
    revealTarget();
    return;
  }
  if (S.renderedCardCount <= target) {
    const nextCount = Math.min(visible.length, target + INITIAL_CARD_CHUNK);
    pauseScrollObserverForJump();
    if (document.querySelector("#lib-results .lib-groups")) {
      // A non-letter grouped jump can only reveal the card once it is mounted.
      mountGroupedUpTo(visible, nextCount, generation, revealTarget);
    } else {
      mountFlatUpTo(visible, nextCount, generation, revealTarget);
    }
    return;
  }
  revealTarget();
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
  const contextHtml = renderLibraryContext();

  if (visible.length === 0) {
    if (inCollection) {
      const activeCol = S.epicCollections.find((c) => c.id === S.activeCollectionId);
      const action = activeCol ? `<button class="btn primary" data-act="edit-collection" data-col-id="${esc(activeCol.id)}">${t("col.edit")}</button>` : "";
      return `${contextHtml}${emptyState("folder", t("col.noMatch"), "", action)}`;
    }
    if (S.query.trim()) {
      const clearFiltersBtn = libFiltersActiveCount() > 0
        ? ` <button class="btn primary" data-act="lib-filter-clear">${icon("refresh", 14)} ${esc(t("lib.filterClear"))}</button>`
        : "";
      return `${contextHtml}${emptyState("search", t("lib.noResults"), t("lib.noResultsHint"), `<button class="btn" data-act="lib-clear-search">${t("lib.clearSearch")}</button>${clearFiltersBtn}`)}`;
    }
    if (libFiltersActiveCount() > 0) {
      return `${contextHtml}${emptyState(
        "sliders",
        t("lib.noResults"),
        "",
        `<button class="btn primary" data-act="lib-filter-clear">${icon("refresh", 14)} ${esc(t("lib.filterClear"))}</button>`,
      )}`;
    }
    // Favorites empty: send the user back to the whole library, not the store.
    if (S.activeCollectionId === "fav") {
      return `${contextHtml}${emptyState(
        "heart",
        t("lib.favEmptyTitle"),
        t("lib.favEmptyHint"),
        `<button class="btn primary" data-act="lib-quick-view" data-quick-view="all">${t("lib.favEmptyCta")}</button>`,
      )}`;
    }
    // The Installed view is a filter on the library, not an empty store: name
    // the view and offer the way back to the whole library. It also wins over
    // the Epic read message, which says nothing about installed games.
    if (S.epicFilter === "installed") {
      return `${contextHtml}${emptyState(
        "hard-drive",
        t("lib.noInstalledTitle"),
        t("lib.noInstalledHint"),
        `<button class="btn primary" data-act="lib-quick-view" data-quick-view="all">${esc(t("lib.favEmptyCta"))}</button>`,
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
      return `${contextHtml}<div class="empty-state">
        <span class="spinner"></span>
        <h3>${esc(epicOnly ? t("lib.epicReading") : t("lib.syncing"))}</h3>
        ${epicOnly ? `<p>${esc(S.epicBusyMsg || t("lib.epicReadingHint"))}</p>` : ""}
      </div>`;
    }
    // Connected, read finished, and the account still reports nothing owned.
    // Naming the account makes a wrong or second Epic account easy to spot.
    // Only an Epic-only filter is described by the Epic account.
    if (onlyStore === "epic" && S.epicAccount && S.epicLibraryRead && !S.epicSyncNote) {
      return `${contextHtml}${emptyState(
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
      return `${contextHtml}${emptyState(
        "store",
        t("lib.storeEmptyTitle", { store }),
        t("lib.storeEmptyHint", { store }),
        `<button class="btn primary" data-act="epic-refresh">${icon("refresh", 14)} ${esc(t("lib.refreshTip"))}</button>
         <button class="btn ghost" data-view="accounts">${esc(t("accounts.title"))}</button>`,
      )}`;
    }
    return `${contextHtml}${emptyState(
      "gamepad-2",
      t("lib.noGames"),
      "",
      `<button class="btn primary" data-act="open-store">${t("nav.store")}</button>
       <button class="btn ghost" data-act="open-add-custom-game-modal">${icon("plus", 14)} ${esc(t("customGames.addBtn"))}</button>
       <button class="btn ghost" data-act="import-custom-games-folder">${icon("folder", 14)} ${esc(t("customGames.importFolderBtn"))}</button>`,
    )}`;
  }

  if (S.epicViewMode === "split") {
    warmCoverItems(visible.slice(0, 24));
    syncLibraryCoverPreload([], 0, "");
    return renderSplitLibrary(visible, contextHtml);
  }

  const sourceList = S.libPagination ? renderedSlice(visible) : visible;
  const groups = libraryGroupsFor(sourceList);
  const preloadSig = coverPreloadSignature();
  if (groups.length > 0) {
    const maxCards = S.libPagination ? sourceList.length : S.renderedCardCount;
    const plan = planGroupedLibraryMounts(groups, maxCards);
    const sentinelHtml = !S.libPagination && plan.hasMore
      ? `<div id="lib-scroll-sentinel" class="lib-sentinel"></div>`
      : "";
    const grouped = renderGroupedLibraryItems(
      groups,
      maxCards,
      renderItem,
      (inner) => renderResults(inner, ""),
      sentinelHtml,
    );
    const ordered = groups
      .filter((group) => !group.collapsed)
      .flatMap((group) => group.items);
    warmCoverItems(grouped.mountedItems);
    syncLibraryCoverPreload(ordered, grouped.mountedCount, preloadSig);
    return `${contextHtml}${grouped.html}${renderLibraryPager(visible.length)}`;
  }

  const chunk = renderedSlice(visible);
  const sentinelHtml = !S.libPagination && S.renderedCardCount < visible.length
    ? `<div id="lib-scroll-sentinel" class="lib-sentinel"></div>`
    : "";
  const itemsHtml = chunk.map(renderItem).join("");
  warmCoverItems(chunk);
  syncLibraryCoverPreload(visible, chunk.length, preloadSig);

  return `${contextHtml}${renderResults(itemsHtml, sentinelHtml)}${renderLibraryPager(visible.length)}`;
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

/**
 * Idle cover warming and look-ahead preloading.
 *
 * Cover work used to start in bursts while the player was scrolling: each
 * appended chunk queued its covers immediately and the added DOM, decodes and
 * IPC traffic landed in the same frames as the scroll. One background pump now
 * paces that work instead:
 *
 *   - it never starts a batch while the grid is scrolling (the scroll-settle
 *     class clears ~140 ms after the last scroll event);
 *   - it sends at most one 16-URL batch at a time and waits for Rust to answer;
 *   - covers of mounted cards go first, then the next PREFETCH_COVERS covers in
 *     display order stay warm ahead of the mounted frontier, so scrolling into
 *     the next chunk paints from the disk/memory cache instead of the network.
 */
const WARM_BATCH = 16;
const pendingWarmCoverUrls = new Set<string>();
let warmTimer = 0;
/** Remote cover URL per item in display order ("" for local/missing covers). */
let preloadOrder: string[] = [];
let preloadCursor = 0;
let preloadSig = "";
let warmVisibilityWired = false;

function libraryScrolling(): boolean {
  return Boolean(viewEl?.classList.contains("lib-card-scrolling"));
}

function scheduleWarmCovers(delay = 120): void {
  if (warmTimer) return;
  warmTimer = window.setTimeout(pumpCoverWarm, delay);
}

function pumpCoverWarm(): void {
  warmTimer = 0;
  if (S.view !== "library") return;
  // Keep heavy image work out of active scrolling; resume once it settles.
  if (libraryScrolling()) {
    scheduleWarmCovers(180);
    return;
  }
  if (document.visibilityState === "hidden") return;
  // A batch that finished just before or during the scroll may still be
  // waiting to swap its `<img>` sources; apply it now that scrolling stopped.
  flushPaintedSwaps();
  if (!isTauri) {
    pendingWarmCoverUrls.clear();
    return;
  }
  if (imageWarmBusy()) {
    scheduleWarmCovers(140);
    return;
  }
  const batch: string[] = [];
  const takePending = (limit: number): void => {
    for (const url of pendingWarmCoverUrls) {
      if (batch.length >= limit) break;
      batch.push(url);
      pendingWarmCoverUrls.delete(url);
    }
  };
  // 1) Cards already on screen (initial chunk and scrolled-in chunks): half the
  //    batch, so their disk cache fills without starving the look-ahead.
  takePending(WARM_BATCH / 2);
  // 2) Then keep the covers just past the mounted frontier warm.
  const lookahead = S.reduceEffects ? Math.min(24, PREFETCH_COVERS) : PREFETCH_COVERS;
  const frontier = Math.min(preloadOrder.length, S.renderedCardCount);
  const target = Math.min(preloadOrder.length, frontier + lookahead);
  while (batch.length < WARM_BATCH && preloadCursor < target) {
    const url = preloadOrder[preloadCursor++];
    if (url) batch.push(url);
  }
  // Any slots the look-ahead did not use go back to on-screen covers.
  if (batch.length < WARM_BATCH) takePending(WARM_BATCH);
  if (batch.length > 0) {
    // warmImages reads the disk first in both modes and only downloads while
    // online; duplicates/cached URLs are skipped there and retries are handled.
    warmImages(batch, IMAGE_COVER_WIDTH);
    scheduleWarmCovers(90);
    return;
  }
  if (pendingWarmCoverUrls.size > 0) scheduleWarmCovers(240);
}

/**
 * Keeps the look-ahead window in step with the rendered library. The cursor is
 * reset only when the result set or grouping changes, never on every render,
 * so unrelated repaints do not restart the preload from the top.
 */
function syncLibraryCoverPreload(ordered: EpicSummary[], mountedCount: number, sig: string): void {
  if (S.libPagination || S.epicViewMode === "split" || S.view !== "library") {
    preloadOrder = [];
    preloadCursor = 0;
    preloadSig = "";
    pendingWarmCoverUrls.clear();
    return;
  }
  if (!warmVisibilityWired && typeof document !== "undefined") {
    warmVisibilityWired = true;
    // Hold DOM cover swaps while the grid scrolls; memory cache updates still
    // land immediately so newly mounted cards paint their local copy directly.
    setImageSwapHold(libraryScrolling);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && S.view === "library") scheduleWarmCovers();
    });
  }
  if (sig !== preloadSig) {
    preloadSig = sig;
    preloadOrder = ordered.map((item) => {
      const url = epicArtUrl(item);
      return url.startsWith("http") ? url : "";
    });
    preloadCursor = Math.min(preloadOrder.length, Math.max(0, mountedCount));
  } else if (preloadCursor < mountedCount) {
    // A jump mounted past the cursor: skip the cards already on screen and
    // keep the look-ahead ahead of the new frontier.
    preloadCursor = Math.min(preloadOrder.length, mountedCount);
  }
  scheduleWarmCovers();
}

/** Fingerprint of the inputs that change the preload order. */
function coverPreloadSignature(): string {
  return [
    S.query,
    S.epicFilter,
    S.epicSort,
    S.libGroupBy,
    enabledStoreKey(),
    S.activeCollectionId ?? "",
    String(S.libraryDataRev),
    String(S.libFiltersRev),
    S.appLanguage,
    [...S.collapsedLibGroups].sort().join(","),
    S.separateCopies ? "split" : "merged",
  ].join("\x1f");
}

/**
 * Makes sure every cover the grid is about to paint is stored on disk. Online,
 * the disk cache answers first and misses are downloaded once; offline only the
 * disk cache is read, so covers seen online still paint later. Non-immediate
 * calls only queue the URLs; the idle pump starts the transfer after scrolling
 * settles so it can never compete with the scroll frames.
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
    if (pendingWarmCoverUrls.size >= 160) break;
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
  // Collection counts and labels live in the rail; membership changes still
  // need a full rebuild, while a count-only change is patched in place below.
  if (collectionsSignature() !== lastCollectionsSig) return false;
  const railSig = collectionRailSignature();
  const railChanged = railSig !== lastCollectionRailSig;
  // The sync note sits outside the grid; a changed note needs a full rebuild.
  const noteEl = document.getElementById("lib-sync-note");
  if ((noteEl?.textContent ?? "") !== (S.epicSyncNote || "")) return false;
  if (S.epicViewMode === "split") {
    const detail = resultsEl.querySelector<HTMLElement>("#lib-split-detail[data-lib-item]");
    const id = detail?.dataset.libItem;
    if (!detail || !id) return false;
    // The right pane hosts the live Game Page, which patches its own actions
    // and tabs; only a missing mount needs a full rebuild. The tree still has
    // to follow install state, favorites and running/downloading dots in place.
    if (S.currentModalAppName !== id || !detail.querySelector(".game-hub")) return false;
    if (railChanged) {
      refreshCollectionRailInPlace();
      lastCollectionRailSig = railSig;
      syncLibraryToolbar();
    }
    refreshSplitTreeInPlace(epicVisibleSummaries());
    syncLibraryContextInPlace();
    syncLibraryHeadingCount();
    rememberViewHtml(null);
    if (S.isFilterPanelOpen) repaintLibFilterPanel();
    return true;
  }
  const visible = epicVisibleSummaries();
  const sourceList = S.libPagination ? renderedSlice(visible) : visible;
  const groups = libraryGroupsFor(sourceList);
  let expectedIds: string[];
  if (groups.length > 0) {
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
    // Switching Group by back to None (or to a single group) must replace the
    // shelf markup even when the first chunk's card order happens to match.
    if (resultsEl.querySelector(".lib-groups")) return false;
    expectedIds = renderedSlice(visible).map((item) => item.appName);
  }
  const rendered = [...resultsEl.querySelectorAll<HTMLElement>("[data-lib-item]")];
  if (rendered.length === 0 || rendered.length !== expectedIds.length) return false;
  for (let i = 0; i < rendered.length; i++) {
    if ((rendered[i].dataset.libItem || "") !== expectedIds[i]) return false;
  }
  if (railChanged) {
    refreshCollectionRailInPlace();
    lastCollectionRailSig = railSig;
    syncLibraryToolbar();
  }
  for (const item of rendered) {
    const id = item.dataset.libItem;
    if (id) patchLibraryCardElement(item, id);
  }
  syncLibraryContextInPlace();
  syncLibraryHeadingCount();
  // The cards were patched outside the full render; a later full render must
  // not skip writing because its HTML matches the now-stale remembered page.
  rememberViewHtml(null);
  if (S.isFilterPanelOpen) repaintLibFilterPanel();
  return true;
}

/**
 * Replaces or removes the context strip above the grid (or at the top of the
 * Split detail pane) so its counts, rule chips and actions follow a data
 * arrival without rebuilding the cards.
 */
export function syncLibraryContextInPlace(): void {
  const resultsEl = document.getElementById("lib-results");
  if (!resultsEl) return;
  const existing = document.getElementById("lib-context");
  const html = renderLibraryContext();
  if (!html) {
    existing?.remove();
    return;
  }
  if (!existing) {
    const splitPane = document.getElementById("lib-split-pane");
    (splitPane ?? resultsEl).insertAdjacentHTML("afterbegin", html);
    return;
  }
  if (existing.outerHTML !== html) existing.outerHTML = html;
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
  const groups = libraryGroupsFor(visible);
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
  placeGroupedSentinel(resultsEl);
  return { ok: true, added, hasMore: newPlan.hasMore };
}

/**
 * Keeps the scroll sentinel right after the last shelf that has mounted cards.
 * Empty shelves below it stay as headers, but the sentinel never sits behind
 * them where the observer's root margin could not reach it.
 */
function placeGroupedSentinel(resultsEl: HTMLElement): void {
  const sentinel = document.getElementById("lib-scroll-sentinel");
  if (!sentinel) return;
  const groupsEl = resultsEl.querySelector<HTMLElement>(".lib-groups");
  if (!groupsEl) return;
  const sections = [...groupsEl.querySelectorAll<HTMLElement>(":scope > .lib-group")];
  let frontier: HTMLElement | null = null;
  for (const section of sections) {
    if (section.querySelector(":scope > .lib-group-body [data-lib-item]")) frontier = section;
  }
  if (frontier) frontier.after(sentinel);
  else groupsEl.append(sentinel);
}

export function setupLibScrollObserver(): void {
  wireCardSettle();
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
    if (document.querySelector("#lib-results .lib-groups")) {
      busy = true;
      S.libScrollObserver?.disconnect();
      S.renderedCardCount = nextCount;
      const appendStarted = performance.now();
      const appended = appendGroupedLibraryCards(visible, oldCount, nextCount);
      if (appended.ok) perfMarkMs("library:chunk-append", performance.now() - appendStarted);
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
    const appendStarted = performance.now();
    sentinel.insertAdjacentHTML("beforebegin", nextSlice.map(renderItem).join(""));
    perfMarkMs("library:chunk-append", performance.now() - appendStarted);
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
    // Mount the next chunk well before it enters the viewport so a normal or
    // fast scroll never reaches empty space at the bottom of the grid.
    root: viewEl,
    rootMargin: "600px 0px",
  });

  S.libScrollObserver.observe(sentinel);
}

export function renderSkeletonLibrary(): string {
  const mountedInHeader = mountLibraryHeaderToolbar(true);
  const cards = Array.from({ length: 12 }, () => `<div class="pcard"><div class="pcard-art skeleton"></div></div>`).join("");
  return `<div class="page lib-page no-rail">
    <div class="lib-body no-rail">
      <div class="lib-content">
        ${mountedInHeader ? renderLibraryNavStrip() : renderLibraryToolbar()}
        <div id="lib-results"><div class="pgrid" data-cover-size="${S.coverSize}">${cards}</div></div>
      </div>
    </div>
  </div>`;
}

export function syncLibraryHeadingCount(): void {
  const el = document.getElementById("lib-heading-count");
  if (!el) return;
  const total = totalLibraryGamesCount();
  // Keep "0 of 200 games" on screen while a lens or search matches nothing;
  // only hide the count for an empty library.
  const show = S.view === "library" && !isGameOverlayOpen() && total > 0;
  el.textContent = libraryHeadingLabel();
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
  hydrateSplitGamePage();
  setupLibScrollObserver();
  syncLibraryHeadingCount();
  rememberViewHtml(null);
  notifyLibraryResultsRendered();
  return true;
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
  if (S.view !== "library" || isGameOverlayOpen()) return;
  S.isFilterPanelOpen = true;
  closeLibraryMenus();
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

/** Toggle the `#lib-filter-root` slide-over panel from the toolbar Filters button. */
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
  const results = document.getElementById("lib-results");
  if (!results) return false;

  invalidateLibraryVisibleCache();
  resetCardChunk();
  const visible = epicVisibleSummaries();
  const sourceList = S.libPagination ? renderedSlice(visible) : visible;
  const groupedNow = Boolean(results.querySelector(".lib-groups"));
  // Shelf layouts (or a change to/from shelves) rebuild the result markup; a
  // flat grid keeps its cover elements and only patches the card set.
  if (libraryGroupsFor(sourceList).length > 0 || groupedNow) {
    if (!refreshLibraryResultsInPlace()) return false;
    viewEl.scrollTop = 0;
    syncStoreMenuInToolbar();
    syncLibFilterUi();
    rememberViewHtml(null);
    return true;
  }
  const grid = results.querySelector<HTMLElement>(".pgrid, .lib-list");
  if (!grid || visible.length === 0) {
    if (!refreshLibraryResultsInPlace()) return false;
    viewEl.scrollTop = 0;
    syncStoreMenuInToolbar();
    syncLibFilterUi();
    rememberViewHtml(null);
    return true;
  }
  syncLibraryContextInPlace();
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
  syncStoreMenuInToolbar();
  syncLibFilterUi();
  syncLibraryAlphaRail(visible, S.epicSort);
  rememberViewHtml(null);
  return true;
}

let librarySearchTimer = 0;

function syncLibrarySearchClearButton(value: string): void {
  const clear = document.querySelector<HTMLElement>(".lib-search-clear");
  if (clear) clear.hidden = value.length === 0;
}

/** Debounces toolbar search typing: 120 ms batches keystrokes into one repaint. */
export function queueLibrarySearch(value: string): void {
  syncLibrarySearchClearButton(value);
  if (librarySearchTimer) window.clearTimeout(librarySearchTimer);
  librarySearchTimer = window.setTimeout(() => {
    librarySearchTimer = 0;
    applyLibrarySearch(value);
  }, 120);
}

/** Applies the toolbar library search text and repaints results in place. */
export function applyLibrarySearch(value: string): void {
  if (librarySearchTimer) {
    window.clearTimeout(librarySearchTimer);
    librarySearchTimer = 0;
  }
  S.query = value;
  const input = document.getElementById("lib-search-input") as HTMLInputElement | null;
  if (input && input.value !== value) input.value = value;
  syncLibrarySearchClearButton(value);
  if (S.view !== "library") return;
  if (!refreshLibraryResultsInPlace()) render();
  syncLibFilterUi();
}

/**
 * Split view browses the whole library through its own tree, so entering it
 * drops any carried-over lens, quick view, library search or facet filter and
 * returns to the All tab's sort instead of opening pre-filtered.
 */
export function resetLibraryForSplit(): void {
  if (librarySearchTimer) {
    window.clearTimeout(librarySearchTimer);
    librarySearchTimer = 0;
  }
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.query = "";
  if (libFiltersActiveCount() > 0) clearLibFilters();
  S.splitSearchQuery = "";
  S.splitInstalledOnly = false;
  applyTabSort();
}

export function renderEpic(): string {
  repairStoreFilterSelection();
  // A library entered after boot (from another tab) still gets its cached
  // covers back before the network copies are needed.
  void primeVisibleCovers();
  lastCollectionsSig = collectionsSignature();
  lastCollectionRailSig = collectionRailSignature();
  if (!isTauri) {
    mountLibraryHeaderToolbar(false);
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
    mountLibraryHeaderToolbar(false);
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
    mountLibraryHeaderToolbar(false);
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
  if (S.epicFilter === "updates" || S.epicFilter === "collections") {
    S.epicFilter = "all";
    applyTabSort();
  }
  if (S.isFilterPanelOpen) {
    requestAnimationFrame(() => repaintLibFilterPanel());
  }
  const mountedInHeader = mountLibraryHeaderToolbar(true);
  const showRail = hasGames || S.epicCollections.length > 0;
  const pageClass = `page lib-page${S.colRailCollapsed ? " col-rail-collapsed" : ""}${S.isColRailOpen ? " col-rail-open" : ""}${S.epicViewMode === "split" ? " is-split" : ""}${showRail ? "" : " no-rail"}`;
  return `
    <div class="${pageClass}">
      ${S.epicSyncNote ? `<p class="page-sub" id="lib-sync-note">${esc(S.epicSyncNote)}</p>` : ""}
      ${hasGames && !tipHintSeen("library-card-menu") ? contextHintHtml("library-card-menu", t("tips.hint.libraryMenu")) : ""}
      <div class="lib-body${showRail ? "" : " no-rail"}">
        <div class="lib-content">
          ${mountedInHeader ? renderLibraryNavStrip() : renderLibraryToolbar()}
          <div id="lib-results">${renderEpicItems()}</div>
        </div>
        ${showRail ? `<div class="col-rail-host" id="col-rail-host">${renderCollectionRail()}</div>` : ""}
      </div>
    </div>`;
}

export function updateLibraryFilterInPlace(): boolean {
  if (S.view !== "library") return false;
  const resultsEl = document.getElementById("lib-results");
  if (!resultsEl) return false;

  invalidateLibraryVisibleCache();
  resultsEl.innerHTML = renderEpicItems();
  hydrateSplitGamePage();
  setupLibScrollObserver();
  notifyLibraryResultsRendered();
  syncLibraryToolbar();
  syncLibraryHeadingCount();
  syncLibFilterUi();
  syncCollectionRailActive();
  // Results, toolbar tabs and the context strip changed outside the full
  // render; without this the All tab's full render was skipped because its
  // generated HTML still matched the remembered pre-collection page, leaving
  // the collection on screen.
  rememberViewHtml(null);
  return true;
}
