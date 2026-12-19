/**
 * Collections rail inside the library.
 *
 * The rail lists the built-in smart collections and the player's manual
 * collections beside the grid, so picking one filters the library in place
 * instead of opening the full-screen gallery. Wide windows keep it in flow
 * (collapsible, persisted); narrow windows show the same markup as an
 * off-canvas drawer opened from the Collections control and the Full Screen
 * menu. The gallery overlay stays as the "manage collections" overview.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { isCollectionPinned } from "../../core/collection-pins";
import { COL_RAIL_COLLAPSED_KEY } from "../../core/constants";
import { icon, type IconName } from "../../core/icons";
import { seriesCollectionId } from "../../core/series";
import { summaryOf, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { librarySeriesCoverage, librarySeriesGroups } from "../library/library-series";
import { SMART_COLLECTIONS } from "../library/smart-collections";
import { collectionMemberGames, collectionRulesOf, isSmartStoredCollection } from "./collection-rule-facts";
import { describeCollectionRules } from "./collection-rule-text";

const NARROW_RAIL_QUERY = "(max-width: 1100px)";

export interface RailSmartEntry {
  id: string;
  label: string;
  iconName: IconName;
  count: number;
  percent: number;
}

export interface RailManualEntry {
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

export interface CollectionRailData {
  smart: RailSmartEntry[];
  /** Player-defined smart collections stored in collections.json. */
  smartStored: RailManualEntry[];
  series: RailSeriesEntry[];
  manual: RailManualEntry[];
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
  ].join("\x1f");
  if (railDataCache && key === railDataKey) return railDataCache;

  const games = uniqueStoreSummaries();
  const totalGames = games.length;
  const counts = new Map<string, number>();
  for (const item of SMART_COLLECTIONS) counts.set(item.id, 0);
  for (let i = 0; i < games.length; i++) {
    const summary = games[i];
    for (const item of SMART_COLLECTIONS) {
      if (item.test(summary)) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    }
  }
  const smart: RailSmartEntry[] = [];
  for (const item of SMART_COLLECTIONS) {
    const count = counts.get(item.id) ?? 0;
    if (count === 0) continue;
    smart.push({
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

  const smartStored: RailManualEntry[] = [];
  const manual: RailManualEntry[] = [];
  for (const col of S.epicCollections) {
    const smart = isSmartStoredCollection(col);
    const rules = smart ? collectionRulesOf(col) : null;
    const apps = collectionMemberGames(col);
    let installed = 0;
    for (const appName of apps) {
      if (summaryOf(appName)?.installed) installed++;
    }
    const entry: RailManualEntry = {
      id: col.id,
      name: col.name,
      emoji: isCollectionIcon(col.emoji) ? col.emoji : null,
      count: apps.length,
      installed,
      pinned: isCollectionPinned(col.id),
      kind: smart ? "smart" : "manual",
      ruleText: smart ? describeCollectionRules(rules) : [],
    };
    if (smart) smartStored.push(entry);
    else manual.push(entry);
  }

  railDataKey = key;
  railDataCache = { smart, smartStored, series, manual, totalGames, coverage: librarySeriesCoverage() };
  return railDataCache;
}

/** Displayed rail content fingerprint: a patch that leaves it unchanged is safe. */
export function collectionRailSignature(): string {
  const data = collectionRailData();
  return JSON.stringify(data);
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

function railManualRow(entry: RailManualEntry): string {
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

function railSeriesRow(entry: RailSeriesEntry): string {
  const active = S.activeCollectionId === entry.id;
  const meta = t("col.gameCount", { count: entry.count });
  const saveTitle = t("col.seriesSave");
  const pinTitle = t("col.seriesPin");
  return `
    <div class="col-rail-row-wrap col-rail-series-row${active ? " active" : ""}" data-rail-row data-col-id="${esc(entry.id)}" data-search-name="${esc(entry.name.toLowerCase())}">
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

function railSection(key: string, title: string, rowsHtml: string, extraHtml = ""): string {
  return `
    <section class="col-rail-section" data-rail-section="${esc(key)}">
      <h3 class="col-rail-heading">${esc(title)}</h3>
      ${rowsHtml}
      ${extraHtml}
    </section>`;
}

/** Rail markup; the library page places it beside the result grid. */
export function renderCollectionRail(): string {
  const data = collectionRailData();
  const query = S.colRailQuery.trim().toLowerCase();
  const matches = (name: string): boolean => !query || name.toLowerCase().includes(query);
  const matchesRow = (entry: RailManualEntry): boolean => !query || `${entry.name} ${entry.ruleText.join(" ")}`.toLowerCase().includes(query);
  const smart = data.smart.filter((entry) => matches(entry.label));
  const smartStored = data.smartStored.filter(matchesRow);
  const series = data.series.filter((entry) => matches(entry.name));
  const manual = data.manual.filter((entry) => matches(entry.name));
  const smartRows = [...smart.map(railSmartRow), ...smartStored.map(railManualRow)].join("");
  const rowCount = data.smart.length + data.smartStored.length + data.series.length + data.manual.length;
  const showSearch = rowCount > 6 || S.colRailQuery.length > 0;
  const hasRows = rowCount > 0;
  const anyVisible = smart.length + smartStored.length + series.length + manual.length > 0;

  const sections = [
    smartRows ? railSection("smart", t("smart.title"), smartRows) : "",
    series.length > 0
      ? railSection(
          "series",
          t("col.sectionSeries"),
          series.map(railSeriesRow).join(""),
          `<div class="col-rail-series-foot" id="col-rail-series-foot">${seriesCoverageInnerHtml()}</div>`,
        )
      : "",
    manual.length > 0 ? railSection("manual", t("lib.collections"), manual.map(railManualRow).join("")) : "",
  ].join("");

  return `
    <div class="col-rail-backdrop${S.isColRailOpen ? " open" : ""}" data-act="close-col-rail" aria-hidden="true"></div>
    <aside class="col-rail" id="col-rail" aria-label="${esc(t("col.allCollections"))}">
      <header class="col-rail-head">
        <span class="col-rail-title">${icon("layers", 15)}<span>${esc(t("col.allCollections"))}</span></span>
        <span class="col-rail-head-actions">
          <button type="button" class="col-rail-action" data-act="open-col-gallery" title="${esc(t("col.manageCollections"))}" aria-label="${esc(t("col.manageCollections"))}">${icon("layout-grid", 15)}</button>
          <button type="button" class="col-rail-action col-rail-collapse" data-act="close-col-rail" title="${esc(t("col.collapseRail"))}" aria-label="${esc(t("col.collapseRail"))}">${icon("chevron-left", 15)}</button>
        </span>
      </header>
      ${showSearch ? `
        <div class="col-rail-search">
          <span class="col-rail-search-icon">${icon("search", 13)}</span>
          <input id="col-rail-search" class="col-rail-search-input" type="text" value="${esc(S.colRailQuery)}" placeholder="${esc(t("col.searchRail"))}" autocomplete="off" spellcheck="false" />
          <button type="button" class="col-rail-search-clear" data-act="col-rail-search-clear" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.colRailQuery ? "" : " hidden"}>${icon("x", 12)}</button>
        </div>` : ""}
      <div class="col-rail-scroll">
        ${sections}
        ${!hasRows ? `<p class="col-rail-empty hint">${esc(t("col.noCollectionsLong"))}</p>` : ""}
        ${hasRows ? `<p class="col-rail-empty"${query && !anyVisible ? "" : " hidden"}>${esc(t("col.railNoMatch"))}</p>` : ""}
      </div>
      <footer class="col-rail-foot">
        <button type="button" class="col-rail-new" data-act="open-new-collection-modal">${icon("plus", 14)}<span>${esc(t("col.newCollection"))}</span></button>
        <button type="button" class="col-rail-new col-rail-new-smart" data-act="open-new-smart-collection">${icon("sparkles", 14)}<span>${esc(t("col.newSmart"))}</span></button>
      </footer>
    </aside>`;
}

/** Filters rows in place while typing; never rebuilds the rail or the grid. */
export function filterCollectionRailRows(query: string): void {
  const rail = document.getElementById("col-rail");
  if (!rail) return;
  const q = query.trim().toLowerCase();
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
  const isEmpty = rail.querySelectorAll<HTMLElement>("[data-rail-row]").length === 0;
  rail.querySelectorAll<HTMLElement>(".col-rail-empty:not(.hint)").forEach((el) => {
    el.hidden = isEmpty || !q || anyVisible;
  });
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

/** Mirrors the active collection onto the rail rows in place. */
export function syncCollectionRailActive(): void {
  const rail = document.getElementById("col-rail");
  if (rail) {
    rail.querySelectorAll<HTMLElement>(".col-rail-row[data-col-id]").forEach((row) => {
      const active = Boolean(S.activeCollectionId && row.dataset.colId === S.activeCollectionId);
      row.classList.toggle("active", active);
      if (active) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    });
    rail.querySelectorAll<HTMLElement>(".col-rail-row-wrap[data-col-id]").forEach((wrap) => {
      wrap.classList.toggle("active", Boolean(S.activeCollectionId && wrap.dataset.colId === S.activeCollectionId));
    });
  }
  // Picking a row in the narrow drawer lands the grid; the drawer gets out of the way.
  if (S.isColRailOpen) closeCollectionRailDrawer();
}

function isNarrowRailViewport(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(NARROW_RAIL_QUERY).matches
    : false;
}

function persistRailCollapsed(): void {
  try {
    localStorage.setItem(COL_RAIL_COLLAPSED_KEY, String(S.colRailCollapsed));
  } catch {
    // Storage quota/errors leave the in-memory state authoritative.
  }
}

function focusRail(): void {
  window.requestAnimationFrame(() => {
    const rail = document.getElementById("col-rail");
    if (!rail) return;
    const target = rail.querySelector<HTMLElement>(".col-rail-row.active") ?? rail.querySelector<HTMLElement>(".col-rail-row");
    target?.focus({ preventScroll: true });
  });
}

/**
 * The Collections control: expands the collapsed rail on wide windows, opens
 * the drawer on narrow ones, and moves focus to the active or first row.
 */
export function openCollectionRail(): void {
  const page = document.querySelector<HTMLElement>(".lib-page");
  if (isNarrowRailViewport()) {
    S.isColRailOpen = true;
    page?.classList.add("col-rail-open");
    page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.add("open");
  } else if (S.colRailCollapsed) {
    S.colRailCollapsed = false;
    persistRailCollapsed();
    page?.classList.remove("col-rail-collapsed");
  }
  focusRail();
}

/** Header chevron and backdrop: collapses the in-flow rail or closes the drawer. */
export function closeCollectionRail(): void {
  if (isNarrowRailViewport() && S.isColRailOpen) {
    closeCollectionRailDrawer();
    return;
  }
  S.colRailCollapsed = true;
  persistRailCollapsed();
  document.querySelector<HTMLElement>(".lib-page")?.classList.add("col-rail-collapsed");
}

export function closeCollectionRailDrawer(): void {
  S.isColRailOpen = false;
  const page = document.querySelector<HTMLElement>(".lib-page");
  page?.classList.remove("col-rail-open");
  page?.querySelector<HTMLElement>(".col-rail-backdrop")?.classList.remove("open");
}
