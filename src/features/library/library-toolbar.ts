/**
 * Library navigation strip and sticky utility toolbar.
 *
 * Tier 1 (`.lib-nav-strip`): borderless text tabs (`All`, `Installed`,
 * `Favorites`, plus up to three user-pinned collections) on the left and the
 * `Collections` drawer trigger on the right. Shown whenever the Collections
 * rail is not pinned beside the grid; scrolls away naturally with the page.
 *
 * Tier 2 (`.lib-head.lib-toolbar`): single sticky 40 px utility bar holding
 * the scoped search on the left and quiet Store, Sort, Group, Filters, View
 * and overflow controls on the right. Only one menu is open at a time through
 * `S.libOpenMenu`; toggling a menu patches the DOM in place, no re-render.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { MAX_PINNED_COLLECTIONS } from "../../core/collection-pins";
import { totalLibraryGamesCount, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { isSmartStoredCollection } from "../collections/collection-rule-facts";
import { getGroupByOptions } from "./library-groups";
import { getSortOptions } from "./library-sort";
import { libFiltersActiveCount } from "./library-filters";
import { syncDensityMenu, viewMenuHtml } from "./library-options";
import {
  storeFilterCounts,
  storeFilterLabel,
  storeFilterMenuHtml,
  storeFilterRowOn,
  storeFilterTooltip,
  storeFilterButtonContent,
} from "./store-filter";

export type LibraryMenu = "store" | "sort" | "group" | "view" | "more" | "add";
export type QuickView = "all" | "installed" | "fav";

const MENU_IDS: Record<LibraryMenu, string> = {
  store: "store-dropdown-menu",
  sort: "sort-dropdown-menu",
  group: "group-dropdown-menu",
  view: "view-dropdown-menu",
  more: "more-dropdown-menu",
  add: "lib-add-menu",
};

/** Opens exactly one toolbar/header menu, or closes all with null. */
export function setLibraryMenu(next: LibraryMenu | null): void {
  S.libOpenMenu = next;
  for (const [key, id] of Object.entries(MENU_IDS)) {
    document.getElementById(id)?.classList.toggle("show", key === next);
  }
  document.querySelectorAll<HTMLElement>("[data-act='toggle-lib-menu']").forEach((btn) => {
    btn.setAttribute("aria-expanded", String(btn.dataset.menu === next));
  });
}

export function toggleLibraryMenu(menu: LibraryMenu): void {
  setLibraryMenu(S.libOpenMenu === menu ? null : menu);
}

export function closeLibraryMenus(): void {
  if (S.libOpenMenu !== null || document.querySelector(".sort-dropdown-menu.show, #lib-add-menu.show")) {
    setLibraryMenu(null);
  }
}

/** True for the radio-style quick views: All, Installed, Favorites. */
export function quickViewActive(view: QuickView): boolean {
  if (view === "all") return S.activeCollectionId === null && S.epicFilter === "all";
  if (view === "installed") return S.activeCollectionId === null && S.epicFilter === "installed";
  return S.activeCollectionId === "fav";
}

function quickViewCounts(): { installed: number; fav: number } {
  const games = uniqueStoreSummaries();
  let installed = 0;
  let fav = 0;
  for (let i = 0; i < games.length; i++) {
    const g = games[i];
    if (g.installed) installed++;
    if (S.epicFav.has(g.appName)) fav++;
  }
  return { installed, fav };
}

function quickViewButton(view: QuickView, label: string, count = 0): string {
  const active = quickViewActive(view);
  const countHtml = count > 0 ? `<span class="lib-tab-count tabular-nums" data-tab-count="${view}">${count}</span>` : "";
  return `<button type="button" class="lib-tab${active ? " active" : ""}" data-act="lib-quick-view" data-view="${view}" aria-pressed="${active}"><span>${esc(label)}</span>${countHtml}</button>`;
}

/** True when the active lens lives in the Collections drawer (not a top-level quick view or pinned tab). */
function hasDrawerLensActive(): boolean {
  if (!S.activeCollectionId || S.activeCollectionId === "all" || S.activeCollectionId === "fav") return false;
  return !S.pinnedCollections.has(S.activeCollectionId);
}

/** Borderless navigation tabs for user-pinned collections (max 3) shown in the nav strip. */
export function renderPinnedToolbarChips(): string {
  if (S.pinnedCollections.size === 0 || S.epicCollections.length === 0) return "";
  const byId = new Map(S.epicCollections.map((c) => [c.id, c]));
  const tabs: string[] = [];
  for (const id of S.pinnedCollections) {
    const col = byId.get(id);
    if (!col) continue;
    const active = S.activeCollectionId === col.id;
    const smart = isSmartStoredCollection(col);
    const marker = isCollectionIcon(col.emoji) ? collectionMarker(col.emoji, 13) : icon(smart ? "sparkles" : "folder", 13);
    tabs.push(
      `<button type="button" class="lib-tab lib-pinned-chip${active ? " active" : ""}" data-act="select-col-filter" data-col-id="${esc(col.id)}" aria-pressed="${active}" title="${esc(col.name)}"><span class="lib-pinned-chip-icon">${marker}</span><span class="lib-pinned-chip-name">${esc(col.name)}</span></button>`,
    );
    if (tabs.length >= MAX_PINNED_COLLECTIONS) break;
  }
  if (tabs.length === 0) return "";
  return `<div class="lib-pinned-chips" id="lib-pinned-chips" role="group" aria-label="${esc(t("lib.collections"))}"><span class="lib-nav-sep" aria-hidden="true"></span>${tabs.join("")}</div>`;
}

function groupButtonLabel(currentLabel: string): string {
  return S.libGroupBy === "none" ? t("lib.groupByHeader") : currentLabel;
}

/** Tier 1 borderless navigation strip (`All`, `Installed`, `Favorites`, pinned collections, `Collections`). */
export function renderLibraryNavStrip(): string {
  const counts = quickViewCounts();
  const colCount = S.epicCollections.length;
  const drawerLens = hasDrawerLensActive();
  return `
    <nav class="lib-nav-strip" aria-label="${esc(t("lib.quickViews"))}">
      <div class="lib-nav-left">
        <div class="lib-quick-tabs" role="group" aria-label="${esc(t("lib.quickViews"))}">
          ${quickViewButton("all", t("library.all"))}
          ${quickViewButton("installed", t("library.installed"), counts.installed)}
          ${quickViewButton("fav", t("library.favorites"), counts.fav)}
        </div>
        ${renderPinnedToolbarChips()}
      </div>
      <div class="lib-nav-right">
        <button type="button" class="lib-col-toggle${drawerLens ? " is-active" : ""}" data-act="open-col-rail" title="${esc(`${t("col.allCollections")} (Ctrl+B)`)}" aria-label="${esc(t("col.allCollections"))}">
          ${icon("layers", 14)}
          <span class="lib-col-toggle-label">${esc(t("col.allCollections"))}</span>
          ${colCount > 0 ? `<span class="lib-tab-count tabular-nums">${colCount}</span>` : ""}
        </button>
      </div>
    </nav>`;
}

/** Tier 2 utility bar (Search, Stores, Sort, Group, Filters, View, More). Mounted in `#page-header`. */
export function renderLibraryUtilityBar(): string {
  const sortOpts = getSortOptions();
  const currentSort = sortOpts.find((option) => option.id === S.epicSort) ?? sortOpts[0];
  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((option) => option.id === S.libGroupBy) ?? groupOpts[0];
  const filterCount = libFiltersActiveCount();
  const total = totalLibraryGamesCount();
  const viewIcon = S.epicViewMode === "list" ? "list" : S.epicViewMode === "split" ? "panel-left" : "layout-grid";
  const viewTitle = S.epicViewMode === "list" ? t("lib.viewList") : S.epicViewMode === "split" ? t("lib.viewSplit") : t("lib.viewGrid");
  const menu = S.libOpenMenu;
  return `
    <div class="lib-head lib-toolbar" role="toolbar" aria-label="${esc(t("nav.library"))}">
      <div class="lib-toolbar-left">
        <div class="lib-search-wrap">
          <span class="lib-search-icon">${icon("search", 14)}</span>
          <input id="lib-search-input" class="lib-search-input" type="text" value="${esc(S.query)}" placeholder="${esc(t("lib.searchLibraryCount", { count: total }))}" autocomplete="off" spellcheck="false" aria-label="${esc(t("lib.searchLibrary"))}" />
          <button type="button" class="lib-search-clear" data-act="lib-clear-search" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.query ? "" : " hidden"}>${icon("x", 12)}</button>
          <span class="lib-search-kbd kbd" aria-hidden="true">/</span>
        </div>
      </div>
      <div class="lib-tools lib-toolbar-right">
        ${storeFilterMenuHtml(storeFilterCounts())}
        <div class="sort-dropdown-container" data-lib-menu-root="sort">
          <button type="button" class="btn lib-sort-btn lib-sort-trigger" data-act="toggle-lib-menu" data-menu="sort" aria-haspopup="menu" aria-expanded="${menu === "sort"}" title="${esc(t("lib.sortTip", { label: currentSort.label }))}" aria-label="${esc(t("lib.sortTip", { label: currentSort.label }))}">
            <span class="lib-sort-icon">${icon("arrow-down-a-z", 13)}</span>
            <span class="sort-btn-label btn-label">${esc(currentSort.label)}</span>
            ${icon("chevron-down", 13)}
          </button>
          <div id="sort-dropdown-menu" class="sort-dropdown-menu${menu === "sort" ? " show" : ""}" role="menu" aria-label="${esc(t("lib.sortByHeader"))}">
            <div class="sort-menu-section-label">${esc(t("lib.sortByHeader"))}</div>
            ${sortOpts.map((opt) => `
              <button type="button" class="sort-menu-item-btn${S.epicSort === opt.id ? " selected" : ""}" data-act="select-sort" data-sort="${opt.id}" role="menuitemradio" aria-checked="${S.epicSort === opt.id}">${esc(opt.label)}</button>`).join("")}
          </div>
        </div>
        <div class="sort-dropdown-container" data-lib-menu-root="group">
          <button type="button" class="btn lib-sort-btn lib-group-btn${S.libGroupBy !== "none" ? " is-active" : ""}" data-act="toggle-lib-menu" data-menu="group" aria-haspopup="menu" aria-expanded="${menu === "group"}" title="${esc(t("lib.groupTip", { label: currentGroup.label }))}" aria-label="${esc(t("lib.groupTip", { label: currentGroup.label }))}">
            <span class="lib-sort-icon">${icon("rows", 13)}</span>
            <span class="sort-btn-label btn-label">${esc(groupButtonLabel(currentGroup.label))}</span>
            ${icon("chevron-down", 13)}
          </button>
          <div id="group-dropdown-menu" class="sort-dropdown-menu group-dropdown-menu${menu === "group" ? " show" : ""}" role="menu" aria-label="${esc(t("lib.groupByHeader"))}">
            <div class="sort-menu-section-label">${esc(t("lib.groupByHeader"))}</div>
            ${groupOpts.map((opt) => `
              <button type="button" class="sort-menu-item-btn${S.libGroupBy === opt.id ? " selected" : ""}" data-act="select-group-by" data-group-by="${opt.id}" role="menuitemradio" aria-checked="${S.libGroupBy === opt.id}">${esc(opt.label)}</button>`).join("")}
          </div>
        </div>
        <button type="button" id="lib-toolbar-filters-btn" class="btn ghost small lib-filter-btn${filterCount > 0 ? " active" : ""}${S.isFilterPanelOpen ? " is-open" : ""}" data-act="toggle-lib-filters" title="${esc(t("lib.filters"))}" aria-label="${esc(t("lib.filters"))}" aria-expanded="${S.isFilterPanelOpen}">
          ${icon("sliders", 14)}<span class="btn-label">${esc(t("lib.filters"))}</span>
          <span id="lib-toolbar-filter-badge" class="lib-filter-badge tabular-nums"${filterCount > 0 ? "" : " hidden"}>${filterCount > 0 ? filterCount : ""}</span>
        </button>
        <div class="sort-dropdown-container" data-lib-menu-root="view">
          <button type="button" class="btn lib-sort-btn lib-view-btn" data-act="toggle-lib-menu" data-menu="view" aria-haspopup="menu" aria-expanded="${menu === "view"}" title="${esc(viewTitle)}" aria-label="${esc(t("lib.view"))}">
            <span class="lib-sort-icon">${icon(viewIcon, 13)}</span>
            <span class="sort-btn-label btn-label">${esc(t("lib.view"))}</span>
            ${icon("chevron-down", 13)}
          </button>
          ${viewMenuHtml()}
        </div>
        <div class="sort-dropdown-container" data-lib-menu-root="more">
          <button type="button" class="btn ghost icon-only lib-more-btn" data-act="toggle-lib-menu" data-menu="more" aria-haspopup="menu" aria-expanded="${menu === "more"}" title="${esc(t("lib.more"))}" aria-label="${esc(t("lib.more"))}">
            ${icon("dots", 16)}
          </button>
          <div id="more-dropdown-menu" class="sort-dropdown-menu lib-more-menu${menu === "more" ? " show" : ""}" role="menu" aria-label="${esc(t("lib.more"))}">
            <button type="button" class="sort-menu-item-btn lib-more-item" data-act="lib-random-game" role="menuitem">${icon("shuffle", 14)}<span>${esc(t("library.random"))}</span></button>
            <button type="button" class="sort-menu-item-btn lib-more-item" data-act="open-hide-games" role="menuitem">${icon("eye-off", 14)}<span>${esc(t("lib.hideGamesTip"))}</span></button>
            <div class="sort-menu-divider" role="separator"></div>
            <button type="button" class="sort-menu-item-btn lib-more-item lib-refresh-item${S.epicSyncing || S.gogSyncing ? " is-syncing" : ""}" data-act="epic-refresh" role="menuitem">${icon("refresh", 14)}<span>${esc(t("lib.refreshTip"))}</span></button>
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * Mounts or updates the Library utility bar inside `#page-header`'s
 * `#lib-header-toolbar` slot. Returns true when the header slot exists in the
 * DOM; callers fall back to inline rendering when absent (e.g. unit tests).
 */
export function mountLibraryHeaderToolbar(show: boolean): boolean {
  const host = document.getElementById("lib-header-toolbar");
  if (!host) return false;
  if (!show || S.view !== "library") {
    host.hidden = true;
    host.innerHTML = "";
    return true;
  }
  const keepInPlace =
    Boolean(host.firstElementChild) &&
    (document.activeElement?.id === "lib-search-input" || S.libOpenMenu !== null);
  if (keepInPlace) {
    syncLibraryToolbar();
    syncStoreMenuInToolbar();
  } else {
    host.innerHTML = renderLibraryUtilityBar();
  }
  host.hidden = Boolean(S.currentModalAppName);
  return true;
}

/** Combined navigation strip + utility bar (used in tests and when no header slot exists). */
export function renderLibraryToolbar(): string {
  return `${renderLibraryNavStrip()}${renderLibraryUtilityBar()}`;
}

/**
 * Patches the nav strip, toolbar labels, filter badge and search field after an
 * in-place library filter/sort/group change.
 */
export function syncLibraryToolbar(): void {
  const counts = quickViewCounts();
  document.querySelectorAll<HTMLElement>(".lib-quick-tabs [data-act='lib-quick-view']").forEach((btn) => {
    const view = btn.dataset.view as QuickView | undefined;
    if (!view) return;
    const active = quickViewActive(view);
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
    if (view === "installed" || view === "fav") {
      const next = view === "installed" ? counts.installed : counts.fav;
      const existing = btn.querySelector<HTMLElement>(".lib-tab-count");
      if (next > 0) {
        if (existing) existing.textContent = String(next);
        else btn.insertAdjacentHTML("beforeend", `<span class="lib-tab-count tabular-nums" data-tab-count="${view}">${next}</span>`);
      } else {
        existing?.remove();
      }
    }
  });

  const colToggle = document.querySelector<HTMLElement>(".lib-col-toggle");
  if (colToggle) colToggle.classList.toggle("is-active", hasDrawerLensActive());

  const sortOpts = getSortOptions();
  const currentSort = sortOpts.find((option) => option.id === S.epicSort) ?? sortOpts[0];
  const sortLabel = document.querySelector<HTMLElement>(".lib-toolbar .lib-sort-trigger .sort-btn-label");
  if (sortLabel) sortLabel.textContent = currentSort.label;
  const sortBtn = document.querySelector<HTMLElement>(".lib-toolbar .lib-sort-trigger");
  if (sortBtn) {
    const sortTip = t("lib.sortTip", { label: currentSort.label });
    sortBtn.title = sortTip;
    sortBtn.setAttribute("aria-label", sortTip);
  }

  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((option) => option.id === S.libGroupBy) ?? groupOpts[0];
  const groupLabel = document.querySelector<HTMLElement>(".lib-toolbar .lib-group-btn .sort-btn-label");
  if (groupLabel) groupLabel.textContent = groupButtonLabel(currentGroup.label);
  const groupBtn = document.querySelector<HTMLElement>(".lib-toolbar .lib-group-btn");
  if (groupBtn) {
    const groupTip = t("lib.groupTip", { label: currentGroup.label });
    groupBtn.classList.toggle("is-active", S.libGroupBy !== "none");
    groupBtn.title = groupTip;
    groupBtn.setAttribute("aria-label", groupTip);
  }
  syncPinnedToolbarChips();

  document.querySelectorAll<HTMLElement>("#sort-dropdown-menu [data-act='select-sort']").forEach((el) => {
    const selected = el.dataset.sort === S.epicSort;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-checked", String(selected));
  });
  document.querySelectorAll<HTMLElement>("#group-dropdown-menu [data-act='select-group-by']").forEach((el) => {
    const selected = el.dataset.groupBy === S.libGroupBy;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-checked", String(selected));
  });

  const search = document.getElementById("lib-search-input") as HTMLInputElement | null;
  if (search) {
    if (document.activeElement !== search && search.value !== S.query) search.value = S.query;
    search.placeholder = t("lib.searchLibraryCount", { count: totalLibraryGamesCount() });
  }
  const clear = document.querySelector<HTMLElement>(".lib-search-clear");
  if (clear) clear.hidden = S.query.length === 0;

  const filterCount = libFiltersActiveCount();
  const badge = document.getElementById("lib-toolbar-filter-badge");
  if (badge) {
    badge.hidden = filterCount === 0;
    badge.textContent = filterCount > 0 ? String(filterCount) : "";
  }
  const filterBtn = document.getElementById("lib-toolbar-filters-btn");
  if (filterBtn) {
    filterBtn.classList.toggle("active", filterCount > 0);
    filterBtn.classList.toggle("is-open", S.isFilterPanelOpen);
    filterBtn.setAttribute("aria-expanded", String(S.isFilterPanelOpen));
  }
  const viewIcon = document.querySelector<HTMLElement>(".lib-view-btn .lib-sort-icon");
  const modeIcon = S.epicViewMode === "list" ? "list" : S.epicViewMode === "split" ? "panel-left" : "layout-grid";
  if (viewIcon) viewIcon.innerHTML = icon(modeIcon, 13);
  const refreshItem = document.querySelector<HTMLElement>(".lib-refresh-item");
  if (refreshItem) refreshItem.classList.toggle("is-syncing", S.epicSyncing || S.gogSyncing);
  syncDensityMenu();
}

/** Rebuilds or syncs the pinned collection tabs in the nav strip in place. */
export function syncPinnedToolbarChips(): void {
  const left = document.querySelector<HTMLElement>(".lib-nav-left");
  if (!left) return;
  const existing = document.getElementById("lib-pinned-chips");
  const nextHtml = renderPinnedToolbarChips();
  if (!nextHtml) {
    existing?.remove();
    return;
  }
  if (existing) {
    if (existing.outerHTML !== nextHtml) existing.outerHTML = nextHtml;
    return;
  }
  const quickTabs = left.querySelector<HTMLElement>(".lib-quick-tabs");
  if (quickTabs) quickTabs.insertAdjacentHTML("afterend", nextHtml);
}

/** Refresh store trigger label + menu checks in place (store filter changes). */
export function syncStoreMenuInToolbar(): void {
  const btn = document.querySelector<HTMLElement>(".lib-toolbar .lib-store-btn");
  if (btn) {
    btn.innerHTML = storeFilterButtonContent();
    btn.title = storeFilterTooltip();
    btn.setAttribute("aria-label", storeFilterLabel());
  }
  document.querySelectorAll<HTMLElement>('#store-dropdown-menu [data-act="source-filter"]').forEach((row) => {
    const on = storeFilterRowOn(row.dataset.val || "");
    row.classList.toggle("is-on", on);
    row.setAttribute("aria-checked", on ? "true" : "false");
    const mark = row.querySelector(".store-option-mark");
    if (mark) mark.innerHTML = on ? icon("check", 14) : "";
  });
}
