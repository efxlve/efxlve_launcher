/**
 * Library navigation strip and header utility bar.
 *
 * Header slots (`#lib-header-toolbar` + `#lib-header-search` inside `#page-header`):
 *   - Filter & order cluster: `All Stores`, unified `Sort & Group` 2-column popover,
 *     and `Filters`.
 *   - Hairline divider + quiet icon cluster: `View` (Grid / List / Split + density),
 *     `+` add menu, and `⋯` overflow.
 *   - Far right: `"Search games"` (`#lib-search-input`), matching the global search
 *     position on every other page.
 *
 * Navigation strip (`.lib-nav-strip`, inside `.lib-content`):
 *   Borderless text tabs (`All`, `Installed`, `Favorites`, plus up to six
 *   user-pinned collections) on the left and the `Collections` drawer trigger
 *   on the right. Hides automatically when the Collections rail is pinned.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { isGameOverlayOpen } from "../../core/dom";
import { MAX_PINNED_COLLECTIONS, reorderPinnedCollections } from "../../core/collection-pins";
import { S } from "../../core/state";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { refreshCollectionRailInPlace } from "../collections/collections-rail";
import { isSmartStoredCollection } from "../collections/collection-rule-facts";
import { getGroupByOptions } from "./library-groups";
import { getSortOptions } from "./library-sort";
import { libFiltersActiveCount } from "./library-filters";
import { syncDensityMenu, viewMenuHtml } from "./library-options";
import { animateFlip, cancelFlip } from "./library-flip";
import {
  storeFilterCounts,
  storeFilterLabel,
  storeFilterMenuHtml,
  storeFilterRowOn,
  storeFilterTooltip,
  storeFilterButtonContent,
} from "./store-filter";

export type LibraryMenu = "store" | "sort" | "view" | "more" | "add";
export type QuickView = "all" | "installed" | "fav";

const MENU_IDS: Record<LibraryMenu, string> = {
  store: "store-dropdown-menu",
  sort: "sort-dropdown-menu",
  view: "view-dropdown-menu",
  more: "more-dropdown-menu",
  add: "lib-add-menu",
};

let pinnedChipDragWired = false;
/** Set by a moved chip drag until the following click is consumed. */
let pinnedChipDragged = false;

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

function quickViewButton(view: QuickView, label: string): string {
  const active = quickViewActive(view);
  return `<button type="button" class="lib-tab${active ? " active" : ""}" data-act="lib-quick-view" data-quick-view="${view}" aria-pressed="${active}"><span>${esc(label)}</span></button>`;
}

/** True when the active lens lives in the Collections drawer (not a top-level quick view or pinned tab). */
function hasDrawerLensActive(): boolean {
  if (!S.activeCollectionId || S.activeCollectionId === "all" || S.activeCollectionId === "fav") return false;
  return !S.pinnedCollections.has(S.activeCollectionId);
}

/** Borderless navigation tabs for user-pinned collections (capped by MAX_PINNED_COLLECTIONS). */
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

function sortGroupTooltip(sortLabel: string, groupLabel: string): string {
  const base = t("lib.sortTip", { label: sortLabel });
  return S.libGroupBy === "none" ? base : `${base} · ${t("lib.groupTip", { label: groupLabel })}`;
}

/** Borderless navigation strip (`All`, `Installed`, `Favorites`, pinned collections, `Collections`). */
export function renderLibraryNavStrip(): string {
  const drawerLens = hasDrawerLensActive();
  return `
    <nav class="lib-nav-strip" aria-label="${esc(t("lib.quickViews"))}">
      <div class="lib-nav-left">
        <div class="lib-quick-tabs" role="group" aria-label="${esc(t("lib.quickViews"))}">
          ${quickViewButton("all", t("library.all"))}
          ${quickViewButton("installed", t("library.installed"))}
          ${quickViewButton("fav", t("library.favorites"))}
        </div>
        ${renderPinnedToolbarChips()}
      </div>
      <div class="lib-nav-right">
        <button type="button" class="lib-col-toggle${drawerLens ? " is-active" : ""}" data-act="open-col-rail" title="${esc(`${t("col.allCollections")} (Ctrl+B)`)}" aria-label="${esc(t("col.allCollections"))}">
          ${icon("layers", 14)}
          <span class="lib-col-toggle-label">${esc(t("col.allCollections"))}</span>
        </button>
      </div>
    </nav>`;
}

/** Library search box (`Search games`) mounted at the far right of `#page-header`. */
export function renderLibrarySearchBox(): string {
  const label = t("backups.searchPlaceholder");
  return `
    <div class="lib-search-wrap">
      <span class="lib-search-icon">${icon("search", 14)}</span>
      <input id="lib-search-input" class="lib-search-input" type="text" value="${esc(S.query)}" placeholder="${esc(label)}" autocomplete="off" spellcheck="false" aria-label="${esc(label)}" />
      <button type="button" class="lib-search-clear" data-act="lib-clear-search" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.query ? "" : " hidden"}>${icon("x", 12)}</button>
      <span class="lib-search-kbd kbd" aria-hidden="true">/</span>
    </div>`;
}

/** Utility tools cluster (Stores, Sort & Group, Filters | View, Add, More) mounted in `#page-header`. */
export function renderLibraryUtilityBar(): string {
  const sortOpts = getSortOptions();
  const currentSort = sortOpts.find((option) => option.id === S.epicSort) ?? sortOpts[0];
  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((option) => option.id === S.libGroupBy) ?? groupOpts[0];
  const sortTip = sortGroupTooltip(currentSort.label, currentGroup.label);
  const filterCount = libFiltersActiveCount();
  const viewIcon = S.epicViewMode === "list" ? "list" : S.epicViewMode === "split" ? "panel-left" : "layout-grid";
  const viewTitle = `${t("lib.view")}: ${S.epicViewMode === "list" ? t("lib.viewList") : S.epicViewMode === "split" ? t("lib.viewSplit") : t("lib.viewGrid")}`;
  const menu = S.libOpenMenu;
  return `
    <div class="lib-head lib-toolbar" role="toolbar" aria-label="${esc(t("nav.library"))}">
      <div class="lib-tools lib-toolbar-right">
        ${storeFilterMenuHtml(storeFilterCounts())}
        <div class="sort-dropdown-container" data-lib-menu-root="sort">
          <button type="button" class="btn lib-sort-btn lib-sort-trigger" data-act="toggle-lib-menu" data-menu="sort" aria-haspopup="menu" aria-expanded="${menu === "sort"}" title="${esc(sortTip)}" aria-label="${esc(sortTip)}">
            <span class="lib-sort-icon">${icon("arrow-down-a-z", 13)}</span>
            <span class="sort-btn-label btn-label">${esc(currentSort.label)}</span>
            ${icon("chevron-down", 13)}
          </button>
          <div id="sort-dropdown-menu" class="sort-dropdown-menu sort-group-menu${menu === "sort" ? " show" : ""}" role="menu" aria-label="${esc(t("lib.sortByHeader"))}">
            <div class="sort-group-col">
              <div class="sort-menu-section-label">${esc(t("lib.sortByHeader"))}</div>
              ${sortOpts.map((opt) => `
                <button type="button" class="sort-menu-item-btn${S.epicSort === opt.id ? " selected" : ""}" data-act="select-sort" data-sort="${opt.id}" role="menuitemradio" aria-checked="${S.epicSort === opt.id}">${esc(opt.label)}</button>`).join("")}
            </div>
            <div class="sort-group-col">
              <div class="sort-menu-section-label">${esc(t("lib.groupByHeader"))}</div>
              ${groupOpts.map((opt) => `
                <button type="button" class="sort-menu-item-btn${S.libGroupBy === opt.id ? " selected" : ""}" data-act="select-group-by" data-group-by="${opt.id}" role="menuitemradio" aria-checked="${S.libGroupBy === opt.id}">${esc(opt.label)}</button>`).join("")}
            </div>
          </div>
        </div>
        <button type="button" id="lib-toolbar-filters-btn" class="btn ghost small lib-filter-btn${filterCount > 0 ? " active" : ""}${S.isFilterPanelOpen ? " is-open" : ""}" data-act="toggle-lib-filters" title="${esc(t("lib.filters"))}" aria-label="${esc(t("lib.filters"))}" aria-expanded="${S.isFilterPanelOpen}">
          ${icon("sliders", 14)}<span class="btn-label">${esc(t("lib.filters"))}</span>
          <span id="lib-toolbar-filter-badge" class="lib-filter-badge tabular-nums"${filterCount > 0 ? "" : " hidden"}>${filterCount > 0 ? filterCount : ""}</span>
        </button>
        <span class="lib-tools-sep" aria-hidden="true"></span>
        <div class="sort-dropdown-container" data-lib-menu-root="view">
          <button type="button" class="btn ghost icon-only lib-view-btn" data-act="toggle-lib-menu" data-menu="view" aria-haspopup="menu" aria-expanded="${menu === "view"}" title="${esc(viewTitle)}" aria-label="${esc(viewTitle)}">
            <span class="lib-sort-icon">${icon(viewIcon, 15)}</span>
          </button>
          ${viewMenuHtml()}
        </div>
        <div class="header-add-wrap" data-lib-menu-root="add">
          <button type="button" id="lib-header-add-btn" class="btn ghost icon-only page-icon-btn lib-add-btn" data-act="toggle-lib-menu" data-menu="add" aria-haspopup="menu" aria-expanded="${menu === "add"}" title="${esc(t("customGames.addTitle"))}" aria-label="${esc(t("customGames.addTitle"))}">
            ${icon("plus", 16)}
          </button>
          <div id="lib-add-menu" class="sort-dropdown-menu header-add-menu${menu === "add" ? " show" : ""}" role="menu" aria-label="${esc(t("customGames.addTitle"))}">
            <button type="button" class="sort-menu-item-btn lib-more-item" data-act="open-add-custom-game-modal" role="menuitem">${icon("plus", 14)}<span>${esc(t("customGames.addBtn"))}</span></button>
            <button type="button" class="sort-menu-item-btn lib-more-item" data-act="import-custom-games-folder" role="menuitem">${icon("folder", 14)}<span>${esc(t("customGames.importFolderBtn"))}</span></button>
          </div>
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
 * Mounts or updates the Library tools (`#lib-header-toolbar`) and far-right
 * search box (`#lib-header-search`) inside `#page-header`. Returns true when
 * the header slots exist; callers fall back to inline rendering otherwise.
 */
export function mountLibraryHeaderToolbar(show: boolean): boolean {
  const host = document.getElementById("lib-header-toolbar");
  if (!host) return false;
  const searchHost = document.getElementById("lib-header-search");
  if (!show || S.view !== "library") {
    host.hidden = true;
    host.innerHTML = "";
    if (searchHost) {
      searchHost.hidden = true;
      searchHost.innerHTML = "";
    }
    return true;
  }
  const keepTools = Boolean(host.firstElementChild) && S.libOpenMenu !== null;
  if (keepTools) {
    syncLibraryToolbar();
    syncStoreMenuInToolbar();
  } else {
    host.innerHTML = renderLibraryUtilityBar();
  }
  if (searchHost) {
    const typingSearch = Boolean(searchHost.firstElementChild) && document.activeElement?.id === "lib-search-input";
    if (!typingSearch) {
      searchHost.innerHTML = renderLibrarySearchBox();
    } else {
      const clear = searchHost.querySelector<HTMLElement>(".lib-search-clear");
      if (clear) clear.hidden = S.query.length === 0;
    }
    searchHost.hidden = isGameOverlayOpen();
  }
  host.hidden = isGameOverlayOpen();
  return true;
}

/** Combined navigation strip + utility bar + search (used in tests and when no header slot exists). */
export function renderLibraryToolbar(): string {
  return `${renderLibraryNavStrip()}${renderLibraryUtilityBar()}${renderLibrarySearchBox()}`;
}

/**
 * Patches the nav strip, header labels, filter badge and search field after an
 * in-place library filter/sort/group change.
 */
export function syncLibraryToolbar(): void {
  document.querySelectorAll<HTMLElement>(".lib-quick-tabs [data-act='lib-quick-view']").forEach((btn) => {
    const view = btn.dataset.quickView as QuickView | undefined;
    if (!view) return;
    const active = quickViewActive(view);
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const colToggle = document.querySelector<HTMLElement>(".lib-col-toggle");
  if (colToggle) colToggle.classList.toggle("is-active", hasDrawerLensActive());

  const sortOpts = getSortOptions();
  const currentSort = sortOpts.find((option) => option.id === S.epicSort) ?? sortOpts[0];
  const groupOpts = getGroupByOptions();
  const currentGroup = groupOpts.find((option) => option.id === S.libGroupBy) ?? groupOpts[0];
  const sortLabel = document.querySelector<HTMLElement>(".lib-toolbar .lib-sort-trigger .sort-btn-label");
  if (sortLabel) sortLabel.textContent = currentSort.label;
  const sortBtn = document.querySelector<HTMLElement>(".lib-toolbar .lib-sort-trigger");
  if (sortBtn) {
    const sortTip = sortGroupTooltip(currentSort.label, currentGroup.label);
    sortBtn.title = sortTip;
    sortBtn.setAttribute("aria-label", sortTip);
  }
  syncPinnedToolbarChips();

  document.querySelectorAll<HTMLElement>("#sort-dropdown-menu [data-act='select-sort']").forEach((el) => {
    const selected = el.dataset.sort === S.epicSort;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-checked", String(selected));
  });
  document.querySelectorAll<HTMLElement>("#sort-dropdown-menu [data-act='select-group-by']").forEach((el) => {
    const selected = el.dataset.groupBy === S.libGroupBy;
    el.classList.toggle("selected", selected);
    el.setAttribute("aria-checked", String(selected));
  });

  const search = document.getElementById("lib-search-input") as HTMLInputElement | null;
  if (search) {
    if (document.activeElement !== search && search.value !== S.query) search.value = S.query;
    search.placeholder = t("backups.searchPlaceholder");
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
  const viewBtn = document.querySelector<HTMLElement>(".lib-view-btn");
  const viewIcon = viewBtn?.querySelector<HTMLElement>(".lib-sort-icon");
  const modeIcon = S.epicViewMode === "list" ? "list" : S.epicViewMode === "split" ? "panel-left" : "layout-grid";
  if (viewIcon) viewIcon.innerHTML = icon(modeIcon, 15);
  if (viewBtn) {
    const viewTitle = `${t("lib.view")}: ${S.epicViewMode === "list" ? t("lib.viewList") : S.epicViewMode === "split" ? t("lib.viewSplit") : t("lib.viewGrid")}`;
    viewBtn.title = viewTitle;
    viewBtn.setAttribute("aria-label", viewTitle);
  }
  const refreshItem = document.querySelector<HTMLElement>(".lib-refresh-item");
  if (refreshItem) refreshItem.classList.toggle("is-syncing", S.epicSyncing || S.gogSyncing);
  syncDensityMenu();
}

function clearPinnedChipDragMarks(): void {
  document.querySelectorAll<HTMLElement>("#lib-pinned-chips .lib-pinned-chip").forEach((chip) => {
    chip.classList.remove("is-dragging");
    cancelFlip(chip);
  });
}

/** Slide the chips into their new order with a horizontal FLIP animation. */
function slidePinnedChips(
  host: HTMLElement,
  dragged: HTMLElement,
  before: Element | null,
): Map<HTMLElement, number> {
  const chips = [...host.querySelectorAll<HTMLElement>(".lib-pinned-chip")];
  // Drop any in-flight FLIP transform before measuring so a fast second swap
  // starts from true layout positions instead of an animated offset.
  for (const el of chips) cancelFlip(el);
  const from = new Map(chips.map((el) => [el, el.getBoundingClientRect().left]));
  host.insertBefore(dragged, before);
  const centers = new Map<HTMLElement, number>();
  const reduce = typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const el of chips) {
    const now = el.getBoundingClientRect();
    centers.set(el, now.left + now.width / 2);
    if (reduce) continue;
    const prev = from.get(el);
    if (prev === undefined) continue;
    const dx = prev - now.left;
    if (dx === 0) continue;
    animateFlip(el, dx, 0, 150);
  }
  return centers;
}

/** True once after a chip drag moved, so the trailing click does not select it. */
export function consumePinnedChipDragClick(): boolean {
  if (!pinnedChipDragged) return false;
  pinnedChipDragged = false;
  return true;
}

/**
 * Hold-and-drag reorder for the pinned collection chips in the nav strip.
 * Uses mouse events rather than HTML5 drag-and-drop because Tauri's native
 * drag handler swallows HTML5 drags on Windows. Chips reorder live under the
 * pointer; the final order is saved through the shared pin order, so the rail
 * and the stored pin set follow immediately.
 */
export function initPinnedChipDrag(): void {
  if (pinnedChipDragWired) return;
  pinnedChipDragWired = true;

  let dragged: HTMLElement | null = null;
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let rtl = false;
  let hostRect: DOMRect | null = null;
  let chipCenters = new Map<HTMLElement, number>();
  let clickResetTimer = 0;
  let activePointerId: number | null = null;
  let captureEl: HTMLElement | null = null;

  const chipOf = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const chip = target.closest<HTMLElement>(".lib-pinned-chip[data-col-id]");
    return chip?.closest("#lib-pinned-chips") ? chip : null;
  };

  const measure = (host: HTMLElement): HTMLElement[] => {
    const chips = [...host.querySelectorAll<HTMLElement>(".lib-pinned-chip")];
    hostRect = host.getBoundingClientRect();
    chipCenters = new Map(
      chips.map((chip) => {
        const rect = chip.getBoundingClientRect();
        return [chip, rect.left + rect.width / 2];
      }),
    );
    return chips;
  };

  document.addEventListener("pointerdown", (event) => {
    // A second finger during an active drag must not steal the drag.
    if (dragging) return;
    if (clickResetTimer) {
      window.clearTimeout(clickResetTimer);
      clickResetTimer = 0;
    }
    pinnedChipDragged = false;
    if (event.button !== 0) return;
    const chip = chipOf(event.target);
    if (!chip?.dataset.colId) return;
    const host = chip.parentElement;
    if (!host) return;
    const chips = [...host.querySelectorAll<HTMLElement>(".lib-pinned-chip")];
    // A single pinned chip cannot be reordered: leaving it out of drag mode
    // keeps its click and keyboard activation working.
    if (chips.length < 2) return;
    dragged = chip;
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    activePointerId = event.pointerId;
    rtl = getComputedStyle(host).direction === "rtl";
    measure(host);
  });

  document.addEventListener("pointermove", (event) => {
    if (!dragged || !dragging) return;
    if (activePointerId === null || event.pointerId !== activePointerId) return;
    const host = dragged.parentElement;
    if (!host) return;
    const chips = [...host.querySelectorAll<HTMLElement>(".lib-pinned-chip")];
    if (chips.length < 2) return;
    if (!moved) {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) < 5) return;
      moved = true;
      pinnedChipDragged = true;
      dragged.classList.add("is-dragging");
      // Capture only once the drag threshold passes so a plain press/release
      // with tiny drift still reaches the chip as a normal click.
      captureEl = dragged;
      if (typeof dragged.setPointerCapture === "function") {
        try {
          dragged.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events in tests have no active pointer to capture.
        }
      }
    }
    event.preventDefault();
    if (!hostRect) measure(host);
    if (event.clientY < hostRect!.top - 24 || event.clientY > hostRect!.bottom + 40) return;
    let before: Element | null = null;
    for (const chip of chips) {
      if (chip === dragged) continue;
      const center = chipCenters.get(chip);
      if (center === undefined) continue;
      if (rtl ? event.clientX > center : event.clientX < center) {
        before = chip;
        break;
      }
    }
    if (dragged.nextElementSibling === before && before !== null) return;
    if (before === null && dragged === chips[chips.length - 1]) return;
    const centers = slidePinnedChips(host, dragged, before);
    // Layout moved: refresh only the cached centers used by the next move.
    chipCenters = centers;
  });

  const releaseCapture = (): void => {
    const pointerId = activePointerId;
    const capture = captureEl;
    activePointerId = null;
    captureEl = null;
    if (pointerId === null || !capture) return;
    if (typeof capture.releasePointerCapture === "function") {
      try {
        capture.releasePointerCapture(pointerId);
      } catch {
        // Capture may already have been released implicitly on pointerup.
      }
    }
  };

  const finish = (): void => {
    releaseCapture();
    if (!dragged || !dragging) return;
    const el = dragged;
    const didMove = moved;
    dragged = null;
    dragging = false;
    moved = false;
    hostRect = null;
    chipCenters = new Map();
    el.classList.remove("is-dragging");
    if (didMove) {
      const host = el.closest("#lib-pinned-chips");
      if (host) {
        const ids = [...host.querySelectorAll<HTMLElement>(".lib-pinned-chip[data-col-id]")]
          .map((chip) => chip.dataset.colId)
          .filter((id): id is string => Boolean(id));
        reorderPinnedCollections(ids);
        syncPinnedToolbarChips();
        clearPinnedChipDragMarks();
        refreshCollectionRailInPlace();
      }
      // The trailing click (when the pointer ended on the chip) fires before
      // this task; a stale flag must not swallow a later keyboard activation.
      if (clickResetTimer) window.clearTimeout(clickResetTimer);
      clickResetTimer = window.setTimeout(() => {
        clickResetTimer = 0;
        if (!dragging) pinnedChipDragged = false;
      }, 0);
    }
  };

  const finishFor = (event: PointerEvent): void => {
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    finish();
  };

  document.addEventListener("pointerup", finishFor);
  document.addEventListener("pointercancel", finishFor);
  window.addEventListener("blur", finish);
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
