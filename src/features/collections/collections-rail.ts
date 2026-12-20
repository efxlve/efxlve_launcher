/**
 * Library rail: the single navigation column for library views and lists.
 *
 * Sections: Library (All / Installed / Favorites with counts), Collections
 * (pinned first, manual and smart user lists, "+" creation menu), Progress
 * (built-in smart filters, visually quieter) and Series (top-five preview with
 * "Show all", coverage footer). Wide windows keep the rail sticky and
 * collapsible; narrow windows show the same markup as an off-canvas drawer.
 * Section collapse state persists; the rail search filters rows in place.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { MAX_PINNED_COLLECTIONS, isCollectionPinned } from "../../core/collection-pins";
import { COL_RAIL_COLLAPSED_KEY, COL_RAIL_PINNED_KEY, COL_RAIL_SECTIONS_KEY, saveStrSet } from "../../core/constants";
import { icon, type IconName } from "../../core/icons";
import { seriesCollectionId } from "../../core/series";
import { summaryOf, totalLibraryGamesCount, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { librarySeriesCoverage, librarySeriesGroups } from "../library/library-series";
import { SMART_COLLECTIONS } from "../library/smart-collections";
import { quickViewActive, type QuickView } from "../library/library-toolbar";
import { collectionMemberGames, collectionRulesOf, isSmartStoredCollection } from "./collection-rule-facts";
import { describeCollectionRules } from "./collection-rule-text";

const NARROW_RAIL_QUERY = "(max-width: 1100px)";
/** Series shown before "Show all" is clicked. */
export const SERIES_PREVIEW_COUNT = 5;

export interface RailSmartEntry {
  id: string;
  label: string;
  iconName: IconName;
  count: number;
  percent: number;
}

export interface RailCollectionEntry {
  id: string;
  name: string;
  emoji: string | null;
  count: number;
  installed: number;
  pinned: boolean;
  kind: "manual" | "smart";
  /** One-line rule summaries; empty for manual collections. */
  ruleText: string[];
}

export interface RailSeriesEntry {
  /** Slug key from the series resolver. */
  key: string;
  /** Virtual collection id (`series:<slug>`). */
  id: string;
  name: string;
  count: number;
}

export interface RailLibraryCounts {
  all: number;
  installed: number;
  favorites: number;
}

export interface CollectionRailData {
  library: RailLibraryCounts;
  progress: RailSmartEntry[];
  series: RailSeriesEntry[];
  collections: RailCollectionEntry[];
  totalGames: number;
  coverage: { known: number; total: number };
}

function smartIcon(id: string): IconName {
  switch (id) {
    case "smart:not-played": return "clock";
    case "smart:playing": return "play";
    case "smart:almost": return "star";
    case "smart:completed": return "trophy";
    case "smart:on-hold": return "pause";
    case "smart:forgotten": return "ghost";
    default: return "sparkles";
  }
}

function railCollectionsSignature(): string {
  return S.epicCollections
    .map((c) => `${c.id}\x1f${c.name}\x1f${c.emoji ?? ""}\x1f${c.kind ?? "manual"}\x1f${c.source ?? ""}\x1f${c.rules ? JSON.stringify(c.rules) : ""}\x1f${c.app_names.join(",")}`)
    .join("\x1e");
}

let railDataKey = "";
let railDataCache: CollectionRailData | null = null;

/** Counts for every rail row, recomputed once per library or collection change. */
export function collectionRailData(): CollectionRailData {
  const key = [
    S.libraryDataRev,
    railCollectionsSignature(),
    [...S.pinnedCollections].join(","),
    S.hiddenGames.size,
    S.separateCopies ? 1 : 0,
    S.showSharedLibrary ? 1 : 0,
  ].join("\x1f");
  if (railDataCache && key === railDataKey) return railDataCache;

  const games = uniqueStoreSummaries();
  const totalGames = games.length;
  const allLibraryCount = totalLibraryGamesCount();
  let installedLibrary = 0;
  let favoritesLibrary = 0;
  for (let i = 0; i < games.length; i++) {
    const summary = games[i];
    if (summary.installed) installedLibrary++;
    if (S.epicFav.has(summary.appName)) favoritesLibrary++;
  }

  const counts = new Map<string, number>();
  for (const item of SMART_COLLECTIONS) counts.set(item.id, 0);
  for (let i = 0; i < games.length; i++) {
    const summary = games[i];
    for (const item of SMART_COLLECTIONS) {
      if (item.test(summary)) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    }
  }
  const progress: RailSmartEntry[] = [];
  for (const item of SMART_COLLECTIONS) {
    const count = counts.get(item.id) ?? 0;
    if (count === 0) continue;
    progress.push({
      id: item.id,
      label: item.label(),
      iconName: smartIcon(item.id),
      count,
      percent: totalGames > 0 ? Math.round((count / totalGames) * 100) : 0,
    });
  }

  const series: RailSeriesEntry[] = librarySeriesGroups().map((group) => ({
    key: group.key,
    id: seriesCollectionId(group.key),
    name: group.name,
    count: group.games.length,
  }));

  // Pinned collections first, in pin order; the rest keep their stored order.
  const byId = new Map(S.epicCollections.map((col) => [col.id, col]));
  const ordered = [];
  const seen = new Set<string>();
  for (const id of S.pinnedCollections) {
    const col = byId.get(id);
    if (!col || seen.has(id)) continue;
    ordered.push(col);
    seen.add(id);
    if (ordered.length >= MAX_PINNED_COLLECTIONS) break;
  }
  for (const col of S.epicCollections) {
    if (seen.has(col.id)) continue;
    ordered.push(col);
  }

  const collections: RailCollectionEntry[] = ordered.map((col) => {
    const smart = isSmartStoredCollection(col);
    const rules = smart ? collectionRulesOf(col) : null;
    const apps = collectionMemberGames(col);
    let installed = 0;
    for (const appName of apps) {
      if (summaryOf(appName)?.installed) installed++;
    }
    return {
      id: col.id,
      name: col.name,
      emoji: isCollectionIcon(col.emoji) ? col.emoji : null,
      count: apps.length,
      installed,
      pinned: isCollectionPinned(col.id),
      kind: smart ? "smart" : "manual",
      ruleText: smart ? describeCollectionRules(rules) : [],
    };
  });

  railDataKey = key;
  railDataCache = {
    library: { all: allLibraryCount, installed: installedLibrary, favorites: favoritesLibrary },
    progress,
    series,
    collections,
    totalGames,
    coverage: librarySeriesCoverage(),
  };
  return railDataCache;
}

/** Displayed rail content fingerprint: a patch that leaves it unchanged is safe. */
export function collectionRailSignature(): string {
  return JSON.stringify(collectionRailData());
}

/* ---------- Markup helpers ---------- */

function sectionHeadHtml(key: string, title: string, count: number | null, extraHtml = ""): string {
  const collapsed = S.colRailCollapsedSections.has(key);
  return `
    <div class="col-rail-section-row">
      <button type="button" class="col-rail-section-head" data-act="toggle-rail-section" data-section="${esc(key)}" aria-expanded="${!collapsed}">
        <span class="col-rail-chevron">${icon("chevron-down", 12)}</span>
        <span class="col-rail-heading">${esc(title)}</span>
        ${count !== null ? `<span class="col-rail-section-count tabular-nums">${count}</span>` : ""}
      </button>
      ${extraHtml}
    </div>`;
}

function railSectionHtml(key: string, title: string, count: number | null, bodyHtml: string, extraHtml = "", footHtml = ""): string {
  const collapsed = S.colRailCollapsedSections.has(key);
  return `
    <section class="col-rail-section${collapsed ? " is-collapsed" : ""}" data-rail-section="${esc(key)}">
      ${sectionHeadHtml(key, title, count, extraHtml)}
      <div class="col-rail-section-body">
        ${bodyHtml}
        ${footHtml}
      </div>
    </section>`;
}

function railLibraryRow(view: QuickView, label: string, iconName: IconName, count: number): string {
  const active = quickViewActive(view);
  const act = view === "all"
    ? `data-act="select-col-filter" data-col-id="all"`
    : `data-act="lib-quick-view" data-view="${view}"`;
  return `
    <button type="button" class="col-rail-row col-rail-library-row${active ? " active" : ""}" data-rail-row data-quick-view="${view}" data-search-name="${esc(label.toLowerCase())}" ${act}${active ? ` aria-current="true"` : ""} title="${esc(`${label} · ${t("col.gameCount", { count })}`)}">
      <span class="col-rail-row-icon">${icon(iconName, 15)}</span>
      <span class="col-rail-row-name">${esc(label)}</span>
      <span class="col-rail-row-count">${count}</span>
    </button>`;
}

function railSmartRow(entry: RailSmartEntry): string {
  const active = S.activeCollectionId === entry.id;
  const title = `${entry.label} · %${entry.percent} · ${t("col.gameCount", { count: entry.count })}`;
  return `
    <button type="button" class="col-rail-row${active ? " active" : ""}" data-rail-row data-act="select-col-filter" data-col-id="${esc(entry.id)}" data-search-name="${esc(entry.label.toLowerCase())}"${active ? ` aria-current="true"` : ""} title="${esc(title)}">
      <span class="col-rail-row-icon">${icon(entry.iconName, 15)}</span>
      <span class="col-rail-row-name">${esc(entry.label)}</span>
      <span class="col-rail-row-count">${entry.count}</span>
    </button>`;
}

function railCollectionRow(entry: RailCollectionEntry): string {
  const active = S.activeCollectionId === entry.id;
  const smart = entry.kind === "smart";
  const marker = entry.emoji ? collectionMarker(entry.emoji, 15) : icon(smart ? "sparkles" : "folder", 15);
  const meta = `${t("col.gameCount", { count: entry.count })} · ${entry.installed} ${t("common.installed")}`;
  const ruleSuffix = smart && entry.ruleText.length > 0 ? ` · ${entry.ruleText.join(" · ")}` : "";
  const pinTitle = entry.pinned ? t("col.unpinFromTabs") : t("col.pinToTabs");
  const searchName = `${entry.name} ${entry.ruleText.join(" ")}`.toLowerCase();
  return `
    <div class="col-rail-row-wrap${active ? " active" : ""}${smart ? " col-rail-smart-row" : ""}" data-rail-row data-col-id="${esc(entry.id)}" data-search-name="${esc(searchName)}">
      <button type="button" class="col-rail-row${active ? " active" : ""}" data-act="select-col-filter" data-col-id="${esc(entry.id)}"${active ? ` aria-current="true"` : ""} title="${esc(`${entry.name} · ${meta}${ruleSuffix}`)}">
        <span class="col-rail-row-icon">${marker}</span>
        <span class="col-rail-row-name">${esc(entry.name)}</span>
        <span class="col-rail-row-count">${entry.count}</span>
      </button>
      <span class="col-rail-row-actions">
        <button type="button" class="col-rail-icon-btn${entry.pinned ? " is-pinned" : ""}" data-act="toggle-pinned-collection" data-col-id="${esc(entry.id)}" title="${esc(pinTitle)}" aria-label="${esc(pinTitle)}" aria-pressed="${entry.pinned}">${icon("pin", 13)}</button>
        <button type="button" class="col-rail-icon-btn" data-act="edit-collection" data-col-id="${esc(entry.id)}" title="${esc(t("col.edit"))}" aria-label="${esc(t("col.edit"))}">${icon("settings", 13)}</button>
      </span>
    </div>`;
}

function railSeriesRow(entry: RailSeriesEntry, extraClass = ""): string {
  const active = S.activeCollectionId === entry.id;
  const meta = t("col.gameCount", { count: entry.count });
  const saveTitle = t("col.seriesSave");
  const pinTitle = t("col.seriesPin");
  return `
    <div class="col-rail-row-wrap col-rail-series-row${active ? " active" : ""}${extraClass}" data-rail-row data-col-id="${esc(entry.id)}" data-search-name="${esc(entry.name.toLowerCase())}">
      <button type="button" class="col-rail-row${active ? " active" : ""}" data-act="select-col-filter" data-col-id="${esc(entry.id)}"${active ? ` aria-current="true"` : ""} title="${esc(`${entry.name} · ${meta}`)}">
        <span class="col-rail-row-icon">${icon("clapperboard", 15)}</span>
        <span class="col-rail-row-name">${esc(entry.name)}</span>
        <span class="col-rail-row-count">${entry.count}</span>
      </button>
      <span class="col-rail-row-actions">
        <button type="button" class="col-rail-icon-btn" data-act="series-save" data-series="${esc(entry.key)}" title="${esc(saveTitle)}" aria-label="${esc(saveTitle)}">${icon("plus", 13)}</button>
        <button type="button" class="col-rail-icon-btn" data-act="series-pin" data-series="${esc(entry.key)}" title="${esc(pinTitle)}" aria-label="${esc(pinTitle)}">${icon("pin", 13)}</button>
      </span>
    </div>`;
}

/** Coverage line, IGDB hint or live progress shown under the Series rows. */
function seriesCoverageInnerHtml(): string {
  if (!S.igdbConfigured) {
    return `<p class="col-rail-note">${esc(t("col.seriesIgdbHint"))}</p>`;
  }
  if (S.offlineMode) {
    return `<p class="col-rail-note">${esc(t("col.seriesOffline"))}</p>`;
  }
  if (S.seriesSyncRunning) {
    const progress = S.seriesSyncTotal > 0
      ? t("col.seriesUpdating", { done: S.seriesSyncDone, total: S.seriesSyncTotal })
      : t("col.seriesPreparing");
    return `
      <div class="col-rail-sync" role="status">
        <span class="spinner col-rail-sync-spinner"></span>
        <span class="col-rail-sync-text">${esc(progress)}</span>
        <button type="button" class="col-rail-link-btn" data-act="series-sync-cancel">${esc(t("col.seriesCancel"))}</button>
      </div>`;
  }
  const coverage = librarySeriesCoverage();
  const complete = coverage.known >= coverage.total;
  return `
    <div class="col-rail-series-meta">
      <span class="col-rail-coverage">${esc(t("col.seriesCoverage", { done: coverage.known, total: coverage.total }))}</span>
      ${complete ? "" : `<button type="button" class="col-rail-link-btn" data-act="series-sync" title="${esc(t("col.seriesUpdateHint"))}">${icon("refresh", 12)}<span>${esc(t("col.seriesUpdate"))}</span></button>`}
    </div>`;
}

/** Repaints the series coverage / progress footer without touching the page. */
export function updateSeriesSyncUi(): void {
  const foot = document.getElementById("col-rail-series-foot");
  if (foot) foot.innerHTML = seriesCoverageInnerHtml();
}

function createMenuHtml(): string {
  return `
    <details class="col-rail-create">
      <summary class="col-rail-add-btn" title="${esc(t("col.newCollection"))}" aria-label="${esc(t("col.newCollection"))}">${icon("plus", 14)}</summary>
      <div class="col-rail-create-menu" role="menu">
        <button type="button" class="sort-menu-item-btn lib-more-item" data-act="open-new-collection-modal" role="menuitem">${icon("plus", 14)}<span>${esc(t("col.newCollection"))}</span></button>
        <button type="button" class="sort-menu-item-btn lib-more-item" data-act="open-new-smart-collection" role="menuitem">${icon("sparkles", 14)}<span>${esc(t("col.newSmart"))}</span></button>
      </div>
    </details>`;
}

/** Rail markup (backdrop + aside); the library page wraps it in a host div. */
export function renderCollectionRail(): string {
  const data = collectionRailData();
  const query = S.colRailQuery.trim().toLowerCase();
  const searchActive = query.length > 0;
  const matches = (text: string): boolean => !query || text.toLowerCase().includes(query);

  const libraryBody = [
    railLibraryRow("all", t("library.all"), "layout-grid", data.library.all),
    railLibraryRow("installed", t("library.installed"), "hard-drive", data.library.installed),
    railLibraryRow("fav", t("library.favorites"), "heart", data.library.favorites),
  ].join("");

  const collectionsBody = data.collections.length > 0
    ? data.collections.filter((entry) => matches(`${entry.name} ${entry.ruleText.join(" ")}`)).map(railCollectionRow).join("")
    : `<button type="button" class="col-rail-row col-rail-row-add" data-rail-row data-act="open-new-collection-modal" data-search-name="${esc(t("col.newCollection").toLowerCase())}">
         <span class="col-rail-row-icon">${icon("plus", 15)}</span>
         <span class="col-rail-row-name">${esc(t("col.newCollection"))}</span>
       </button>`;

  const progressBody = data.progress.filter((entry) => matches(entry.label)).map(railSmartRow).join("");

  // Active series stays visible even when it falls outside the top-five preview.
  const orderedSeries = [...data.series];
  if (!S.colRailSeriesExpanded) {
    const activeIndex = orderedSeries.findIndex((entry) => entry.id === S.activeCollectionId);
    if (activeIndex >= SERIES_PREVIEW_COUNT) {
      const [activeEntry] = orderedSeries.splice(activeIndex, 1);
      orderedSeries.splice(SERIES_PREVIEW_COUNT - 1, 0, activeEntry);
    }
  }
  const visibleSeries = orderedSeries.filter((entry) => matches(entry.name));
  const seriesRows = visibleSeries
    .map((entry, index) => railSeriesRow(entry, index >= SERIES_PREVIEW_COUNT ? " col-rail-extra" : ""))
    .join("");
  const seriesMore = data.series.length > SERIES_PREVIEW_COUNT
    ? (S.colRailSeriesExpanded
        ? `<button type="button" class="col-rail-more" data-act="col-rail-series-less">${esc(t("col.seriesShowLess"))}</button>`
        : `<button type="button" class="col-rail-more" data-act="col-rail-series-more">${esc(t("col.seriesShowAll", { count: data.series.length }))}</button>`)
    : "";
  const seriesBody = visibleSeries.length > 0
    ? `<div class="col-rail-series-list${S.colRailSeriesExpanded ? " is-expanded" : ""}">${seriesRows}</div>${seriesMore}`
    : `<p class="col-rail-note">${esc(t("col.railNoMatch"))}</p>`;
  const seriesFoot = `<div class="col-rail-series-foot" id="col-rail-series-foot">${seriesCoverageInnerHtml()}</div>`;

  const activeTab: "lists" | "series" = data.series.length > 0 ? S.colRailTab : "lists";
  const isSeriesLens = Boolean(S.activeCollectionId?.startsWith("series:"));
  const isListLens = Boolean(S.activeCollectionId && !isSeriesLens) || S.epicFilter !== "all";
  const searchOpen = S.colRailSearchOpen || searchActive || activeTab === "series";
  const isPinned = !S.colRailCollapsed;
  const pinLabel = isPinned ? t("col.unpinRail") : t("col.pinRail");

  const sections = [
    railSectionHtml("library", t("col.sectionLibrary"), null, libraryBody),
    railSectionHtml("collections", t("lib.collections"), data.collections.length, collectionsBody, createMenuHtml()),
    data.progress.length > 0 ? railSectionHtml("progress", t("col.sectionProgress"), data.progress.length, progressBody) : "",
    data.series.length > 0 ? railSectionHtml("series", t("col.sectionSeries"), data.series.length, seriesBody, "", seriesFoot) : "",
  ].join("");

  const totalRows = 3 + data.collections.length + data.progress.length + data.series.length;

  const tabsHtml = data.series.length > 0
    ? `<div class="col-rail-tabs" role="tablist" aria-label="${esc(t("col.allCollections"))}">
        <button type="button" class="col-rail-tab${activeTab === "lists" ? " active" : ""}${activeTab !== "lists" && isListLens ? " has-active" : ""}" role="tab" aria-selected="${activeTab === "lists"}" data-act="col-rail-tab" data-tab="lists">
          <span>${esc(t("lib.collections"))}</span>
        </button>
        <button type="button" class="col-rail-tab${activeTab === "series" ? " active" : ""}${activeTab !== "series" && isSeriesLens ? " has-active" : ""}" role="tab" aria-selected="${activeTab === "series"}" data-act="col-rail-tab" data-tab="series">
          <span>${esc(t("col.sectionSeries"))}</span>
          <span class="col-rail-tab-count tabular-nums">${data.series.length}</span>
        </button>
      </div>`
    : `<span class="col-rail-title">${esc(t("lib.collections"))}</span>`;

  return `
    <div class="col-rail-backdrop${S.isColRailOpen ? " open" : ""}" data-act="close-col-rail" aria-hidden="true"></div>
    <aside class="col-rail${searchActive ? " is-searching" : ""}" id="col-rail" data-rail-tab="${activeTab}" aria-label="${esc(t("col.allCollections"))}">
      <header class="col-rail-head">
        ${tabsHtml}
        <div class="col-rail-head-actions">
          <button type="button" class="col-rail-action${searchOpen && activeTab === "lists" ? " is-active" : ""}" data-act="toggle-col-rail-search" aria-pressed="${searchOpen}" title="${esc(t("col.searchRail"))}" aria-label="${esc(t("col.searchRail"))}">${icon("search", 14)}</button>
          <button type="button" class="col-rail-action" data-act="open-col-gallery" title="${esc(t("col.manageCollections"))}" aria-label="${esc(t("col.manageCollections"))}">${icon("layout-grid", 14)}</button>
          <button type="button" class="col-rail-action col-rail-pin-btn${isPinned ? " is-active" : ""}" data-act="toggle-col-rail-pin" aria-pressed="${isPinned}" title="${esc(pinLabel)}" aria-label="${esc(pinLabel)}">${icon("pin", 14)}</button>
          <button type="button" class="col-rail-action col-rail-collapse" data-act="close-col-rail" title="${esc(t("col.collapseRail"))}" aria-label="${esc(t("col.collapseRail"))}">${icon("x", 14)}</button>
        </div>
      </header>
      <div class="col-rail-search-bar${searchOpen ? " is-open" : ""}">
        <div class="col-rail-search">
          <span class="col-rail-search-icon">${icon("search", 13)}</span>
          <input id="col-rail-search" class="col-rail-search-input" type="text" value="${esc(S.colRailQuery)}" placeholder="${esc(t("col.searchRail"))}" autocomplete="off" spellcheck="false" aria-label="${esc(t("col.searchRail"))}" />
          <button type="button" class="col-rail-search-clear" data-act="col-rail-search-clear" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.colRailQuery ? "" : " hidden"}>${icon("x", 12)}</button>
        </div>
      </div>
      <div class="col-rail-scroll">
        ${sections}
        ${totalRows === 0 ? `<p class="col-rail-empty hint">${esc(t("col.noCollectionsLong"))}</p>` : ""}
        <p class="col-rail-empty" data-rail-nomatch${searchActive ? "" : " hidden"}>${esc(t("col.railNoMatch"))}</p>
      </div>
    </aside>`;
}

/** Replaces the rail markup in place (section preview, series expand, pin reorder). */
export function refreshCollectionRailInPlace(): void {
  const host = document.getElementById("col-rail-host");
  if (!host) return;
  const query = S.colRailQuery;
  host.innerHTML = renderCollectionRail();
  if (query.trim()) filterCollectionRailRows(query);
}

/** Filters rows in place while typing; never rebuilds the rail or the grid. */
export function filterCollectionRailRows(query: string): void {
  const rail = document.getElementById("col-rail");
  if (!rail) return;
  const q = query.trim().toLowerCase();
  rail.classList.toggle("is-searching", q.length > 0);
  let anyVisible = false;
  rail.querySelectorAll<HTMLElement>("[data-rail-row]").forEach((row) => {
    const match = !q || (row.dataset.searchName || "").includes(q);
    row.hidden = !match;
    if (match) anyVisible = true;
  });
  rail.querySelectorAll<HTMLElement>("[data-rail-section]").forEach((section) => {
    const rows = [...section.querySelectorAll<HTMLElement>("[data-rail-row]")];
    section.hidden = rows.length > 0 && rows.every((row) => row.hidden);
  });
  const noMatch = rail.querySelector<HTMLElement>("[data-rail-nomatch]");
  if (noMatch) noMatch.hidden = q.length === 0 || anyVisible;
  const clear = rail.querySelector<HTMLElement>(".col-rail-search-clear");
  if (clear) clear.hidden = q.length === 0;
}

export function clearCollectionRailSearch(): void {
  S.colRailQuery = "";
  const input = document.getElementById("col-rail-search") as HTMLInputElement | null;
  if (input) {
    input.value = "";
    input.focus();
  }
  filterCollectionRailRows("");
}

/** Collapses/expands one rail section, persists it and patches the DOM. */
export function toggleRailSection(key: string): void {
  if (!key) return;
  const collapsed = !S.colRailCollapsedSections.has(key);
  if (collapsed) S.colRailCollapsedSections.add(key);
  else S.colRailCollapsedSections.delete(key);
  saveStrSet(COL_RAIL_SECTIONS_KEY, S.colRailCollapsedSections);
  const section = document.querySelector<HTMLElement>(`.col-rail-section[data-rail-section="${CSS.escape(key)}"]`);
  if (!section) return;
  section.classList.toggle("is-collapsed", collapsed);
  section.querySelector<HTMLElement>(".col-rail-section-head")?.setAttribute("aria-expanded", String(!collapsed));
}

/** Switches the Series section between the top-five preview and the full list. */
export function setRailSeriesExpanded(expanded: boolean): void {
  S.colRailSeriesExpanded = expanded;
  refreshCollectionRailInPlace();
}

/** Mirrors the active lens onto the rail rows in place. */
export function syncCollectionRailActive(): void {
  const rail = document.getElementById("col-rail");
  if (rail) {
    rail.querySelectorAll<HTMLElement>("[data-quick-view]").forEach((row) => {
      const view = row.dataset.quickView as QuickView | undefined;
      if (!view) return;
      const active = quickViewActive(view);
      row.classList.toggle("active", active);
      if (active) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    rail.querySelectorAll<HTMLElement>(".col-rail-row[data-col-id]").forEach((row) => {
      const active = Boolean(S.activeCollectionId && row.dataset.colId === S.activeCollectionId);
      row.classList.toggle("active", active);
      if (active) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    rail.querySelectorAll<HTMLElement>(".col-rail-row-wrap[data-col-id]").forEach((wrap) => {
      wrap.classList.toggle("active", Boolean(S.activeCollectionId && wrap.dataset.colId === S.activeCollectionId));
    });
    const isSeriesLens = Boolean(S.activeCollectionId?.startsWith("series:"));
    const isListLens = Boolean(S.activeCollectionId && !isSeriesLens) || S.epicFilter !== "all";
    const activeTab = rail.dataset.railTab || "lists";
    rail.querySelector<HTMLElement>("[data-act='col-rail-tab'][data-tab='lists']")?.classList.toggle("has-active", activeTab !== "lists" && isListLens);
    rail.querySelector<HTMLElement>("[data-act='col-rail-tab'][data-tab='series']")?.classList.toggle("has-active", activeTab !== "series" && isSeriesLens);
  }
  // Picking a row in the slide-over drawer lands the grid and dismisses the drawer.
  if (S.isColRailOpen) closeCollectionRailDrawer();
}

function isNarrowRailViewport(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(NARROW_RAIL_QUERY).matches
    : false;
}

function persistRailPinned(): void {
  try {
    const pinned = !S.colRailCollapsed;
    localStorage.setItem(COL_RAIL_PINNED_KEY, String(pinned));
    localStorage.setItem(COL_RAIL_COLLAPSED_KEY, String(S.colRailCollapsed));
  } catch {
    // Storage quota/errors leave the in-memory state authoritative.
  }
}

function syncRailPinButton(): void {
  const btn = document.querySelector<HTMLElement>(".col-rail-pin-btn");
  if (!btn) return;
  const pinned = !S.colRailCollapsed;
  const label = pinned ? t("col.unpinRail") : t("col.pinRail");
  btn.classList.toggle("is-active", pinned);
  btn.setAttribute("aria-pressed", String(pinned));
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

function focusRail(): void {
  window.requestAnimationFrame(() => {
    const rail = document.getElementById("col-rail");
    if (!rail) return;
    const target = rail.querySelector<HTMLElement>(".col-rail-row.active") ?? rail.querySelector<HTMLElement>(".col-rail-row");
    target?.focus({ preventScroll: true });
  });
}

/** Switches between the Lists and Series tabs inside the rail in place. */
export function setCollectionRailTab(tab: "lists" | "series"): void {
  if (S.colRailTab === tab) return;
  S.colRailTab = tab;
  const rail = document.getElementById("col-rail");
  if (!rail) return;
  rail.dataset.railTab = tab;
  rail.querySelectorAll<HTMLElement>("[data-act='col-rail-tab']").forEach((btn) => {
    const selected = btn.dataset.tab === tab;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-selected", String(selected));
  });
  const isSeriesLens = Boolean(S.activeCollectionId?.startsWith("series:"));
  const isListLens = Boolean(S.activeCollectionId && !isSeriesLens) || S.epicFilter !== "all";
  rail.querySelector<HTMLElement>("[data-act='col-rail-tab'][data-tab='lists']")?.classList.toggle("has-active", tab !== "lists" && isListLens);
  rail.querySelector<HTMLElement>("[data-act='col-rail-tab'][data-tab='series']")?.classList.toggle("has-active", tab !== "series" && isSeriesLens);
  const searchOpen = S.colRailSearchOpen || S.colRailQuery.trim().length > 0 || tab === "series";
  rail.querySelector<HTMLElement>(".col-rail-search-bar")?.classList.toggle("is-open", searchOpen);
  const toggleBtn = rail.querySelector<HTMLElement>("[data-act='toggle-col-rail-search']");
  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", searchOpen && tab === "lists");
    toggleBtn.setAttribute("aria-pressed", String(searchOpen));
  }
  const scroll = rail.querySelector<HTMLElement>(".col-rail-scroll");
  if (scroll) scroll.scrollTop = 0;
}

/** Shows or hides the rail's filter input on the Lists tab, focusing it on open. */
export function toggleCollectionRailSearch(force?: boolean): void {
  const rail = document.getElementById("col-rail");
  if (S.colRailTab === "series") {
    const input = document.getElementById("col-rail-search") as HTMLInputElement | null;
    input?.focus();
    input?.select();
    return;
  }
  const next = typeof force === "boolean" ? force : !S.colRailSearchOpen;
  S.colRailSearchOpen = next;
  if (!next && S.colRailQuery) clearCollectionRailSearch();
  rail?.querySelector<HTMLElement>(".col-rail-search-bar")?.classList.toggle("is-open", next);
  const toggleBtn = rail?.querySelector<HTMLElement>("[data-act='toggle-col-rail-search']");
  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", next);
    toggleBtn.setAttribute("aria-pressed", String(next));
  }
  if (next) {
    window.requestAnimationFrame(() => {
      const input = document.getElementById("col-rail-search") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  }
}

/**
 * Opens the Collections panel as a non-intrusive slide-over drawer when
 * unpinned (preserving full-width grid space) or focuses it when pinned.
 */
export function openCollectionRail(): void {
  const page = document.querySelector<HTMLElement>(".lib-page");
  if (S.colRailCollapsed || S.epicViewMode === "split" || isNarrowRailViewport()) {
    S.isColRailOpen = true;
    page?.classList.add("col-rail-open");
    page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.add("open");
  }
  focusRail();
}

/** Toggles the Collections drawer open/closed (or collapses a pinned rail). */
export function toggleCollectionRail(): void {
  if (S.isColRailOpen) {
    closeCollectionRailDrawer();
    return;
  }
  if (!S.colRailCollapsed && S.epicViewMode !== "split" && !isNarrowRailViewport()) {
    closeCollectionRail();
    return;
  }
  openCollectionRail();
}

/** Pins the Collections rail persistently beside the grid, or unpins it back to full-width mode. */
export function toggleCollectionRailPin(): void {
  if (isNarrowRailViewport()) return;
  const page = document.querySelector<HTMLElement>(".lib-page");
  if (S.colRailCollapsed) {
    S.colRailCollapsed = false;
    S.isColRailOpen = false;
    persistRailPinned();
    page?.classList.remove("col-rail-collapsed", "col-rail-open");
    page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.remove("open");
  } else {
    S.colRailCollapsed = true;
    S.isColRailOpen = false;
    persistRailPinned();
    page?.classList.add("col-rail-collapsed");
    page?.classList.remove("col-rail-open");
    page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.remove("open");
  }
  syncRailPinButton();
}

/** Closes the slide-over drawer, or unpins a docked rail back to full-width mode. */
export function closeCollectionRail(): void {
  if (S.isColRailOpen) {
    closeCollectionRailDrawer();
    return;
  }
  S.colRailCollapsed = true;
  persistRailPinned();
  document.querySelector<HTMLElement>(".lib-page")?.classList.add("col-rail-collapsed");
  syncRailPinButton();
}

export function closeCollectionRailDrawer(): void {
  S.isColRailOpen = false;
  const page = document.querySelector<HTMLElement>(".lib-page");
  page?.classList.remove("col-rail-open");
  page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.remove("open");
}
