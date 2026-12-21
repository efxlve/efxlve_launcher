/**
 * Optional library display preferences: cover captions, grid density and
 * page-by-page browsing.
 *
 * Captions and pagination are opt-in from Settings so the default quiet cover
 * wall stays untouched. Cover density is also available from the library's
 * View menu, where the grid itself is the live preview.
 */

import {
  COVER_SIZE_KEY,
  COVER_SIZE_TARGET,
  COVER_SIZE_VALUES,
  COVER_TITLES_KEY,
  LIB_PAGINATION_KEY,
  LIST_DENSITY_KEY,
  LIST_DENSITY_VALUES,
  type CoverSize,
  type ListDensity,
} from "../../core/constants";
import { viewEl } from "../../core/dom";
import { icon } from "../../core/icons";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

/** Persist the "title under cover" preference. */
export function setCoverTitlesEnabled(on: boolean): void {
  S.showCoverTitles = on;
  localStorage.setItem(COVER_TITLES_KEY, String(on));
}

/** Toggle pagination. The page always restarts at 1 when the mode changes. */
export function setLibraryPaginationEnabled(on: boolean): void {
  S.libPagination = on;
  S.libPage = 1;
  localStorage.setItem(LIB_PAGINATION_KEY, String(on));
}

const COVER_SIZE_LABEL_KEYS: Record<CoverSize, string> = {
  auto: "lib.coverSizeAuto",
  micro: "lib.coverSizeMicro",
  compact: "lib.coverSizeCompact",
  standard: "lib.coverSizeStandard",
  large: "lib.coverSizeLarge",
  xl: "lib.coverSizeXl",
};

/** Localized preset name. */
export function coverSizeLabel(size: CoverSize): string {
  return t(COVER_SIZE_LABEL_KEYS[size]);
}

/** Accepts a stored or select value; anything unknown becomes Auto. */
export function normalizeCoverSize(value: unknown): CoverSize {
  return COVER_SIZE_VALUES.includes(value as CoverSize) ? (value as CoverSize) : "auto";
}

/**
 * Applies a density to the mounted grid without rebuilding the library. CSS
 * chooses the column count from the target width, so the scroll position and
 * the progressive chunk stay where they are.
 */
export function applyCoverSize(): void {
  // Grouped libraries mount one grid per shelf: every grid must follow the
  // chosen density, not only the first one.
  document.querySelectorAll<HTMLElement>("#lib-results .pgrid").forEach((grid) => {
    grid.dataset.coverSize = S.coverSize;
  });
  syncDensityMenu();
}

/** Persist the chosen density and repaint the open menu in place. */
export function setCoverSize(value: unknown): void {
  const size = normalizeCoverSize(value);
  if (size === S.coverSize) {
    syncDensityMenu();
    return;
  }
  S.coverSize = size;
  localStorage.setItem(COVER_SIZE_KEY, size);
  applyCoverSize();
}

const LIST_DENSITY_LABEL_KEYS: Record<ListDensity, string> = {
  compact: "lib.coverSizeCompact",
  standard: "lib.coverSizeStandard",
  large: "lib.coverSizeLarge",
};

/** Localized list density name. The grid presets share the same three names. */
export function listDensityLabel(density: ListDensity): string {
  return t(LIST_DENSITY_LABEL_KEYS[density]);
}

/** Accepts a stored or select value; anything unknown becomes Standard. */
export function normalizeListDensity(value: unknown): ListDensity {
  return LIST_DENSITY_VALUES.includes(value as ListDensity) ? (value as ListDensity) : "standard";
}

/** Applies a list density to the mounted rows without rebuilding the library. */
export function applyListDensity(): void {
  document.querySelectorAll<HTMLElement>("#lib-results .lib-list").forEach((list) => {
    list.dataset.listDensity = S.listDensity;
  });
  syncDensityMenu();
}

/** Persist the chosen list density and repaint the open menu in place. */
export function setListDensity(value: unknown): void {
  const density = normalizeListDensity(value);
  if (density === S.listDensity) {
    syncDensityMenu();
    return;
  }
  S.listDensity = density;
  localStorage.setItem(LIST_DENSITY_KEY, density);
  applyListDensity();
}

function coverGap(grid: HTMLElement | null): number {
  if (!grid) return 16;
  const gap = parseFloat(getComputedStyle(grid).columnGap);
  return Number.isFinite(gap) && gap > 0 ? gap : 16;
}

/**
 * Covers that fit on one row for a preset. Auto mirrors the CSS breakpoints;
 * the manual presets use the same target-width formula as the grid.
 */
function coverSizeColumns(
  size: CoverSize,
  host: HTMLElement | null,
  grid: HTMLElement | null,
): number {
  const width = host?.clientWidth ?? 0;
  if (width <= 0) return 0;
  if (size === "auto") {
    if (width > 1760) return 7;
    if (width > 1120) return 6;
    if (width > 920) return 5;
    if (width > 720) return 4;
    if (width > 520) return 3;
    return 2;
  }
  const gap = coverGap(grid);
  const target = S.showCaseCovers
    ? (size === "micro" ? 165 : Math.max(190, COVER_SIZE_TARGET[size]))
    : COVER_SIZE_TARGET[size];
  return Math.max(1, Math.floor((width + gap) / (target + gap)));
}

/** Fills the per-preset counts and moves the check without re-rendering. */
export function syncCoverSizeMenu(): void {
  const menu = document.getElementById("view-dropdown-menu");
  if (!menu) return;
  const host = document.getElementById("lib-results");
  const grid = document.querySelector<HTMLElement>("#lib-results .pgrid");
  for (const size of COVER_SIZE_VALUES) {
    const count = coverSizeColumns(size, host, grid);
    const countEl = menu.querySelector<HTMLElement>(`[data-cover-count="${size}"]`);
    if (countEl) {
      countEl.textContent = count > 0 ? t("lib.coverSizePerRow", { count }) : "";
    }
    const option = menu.querySelector<HTMLElement>(
      `[data-act="cover-size-set"][data-size="${size}"]`,
    );
    if (!option) continue;
    const selected = size === S.coverSize;
    option.classList.toggle("selected", selected);
    option.setAttribute("aria-checked", String(selected));
    const check = option.querySelector<HTMLElement>(".cover-size-check");
    if (check) check.innerHTML = selected ? icon("check", 13) : "";
  }
}

/** Moves the check in the list-density menu without re-rendering the rows. */
function syncListDensityMenu(): void {
  const menu = document.getElementById("view-dropdown-menu");
  if (!menu) return;
  for (const density of LIST_DENSITY_VALUES) {
    const option = menu.querySelector<HTMLElement>(
      `[data-act="list-density-set"][data-density="${density}"]`,
    );
    if (!option) continue;
    const selected = density === S.listDensity;
    option.classList.toggle("selected", selected);
    option.setAttribute("aria-checked", String(selected));
    const check = option.querySelector<HTMLElement>(".cover-size-check");
    if (check) check.innerHTML = selected ? icon("check", 13) : "";
  }
}

/** The open menu follows the active view: covers in grid, rows in list, hidden in split. */
export function syncDensityMenu(): void {
  if (S.epicViewMode === "list") syncListDensityMenu();
  else if (S.epicViewMode === "grid") syncCoverSizeMenu();
}

/**
 * Rebuilds the active density list inside the View menu after the layout mode
 * switches between grid, list and split, and keeps the View trigger icon in step.
 */
export function syncViewMenu(): void {
  const densityWrap = document.getElementById("lib-view-density-wrap");
  const isSplit = S.epicViewMode === "split";
  if (densityWrap) densityWrap.hidden = isSplit;
  if (!isSplit) {
    const holder = document.getElementById("lib-view-density");
    if (holder) holder.innerHTML = S.epicViewMode === "list" ? listDensityOptionsHtml() : coverSizeOptionsHtml();
    const label = document.getElementById("lib-view-density-label");
    if (label) label.textContent = S.epicViewMode === "list" ? t("lib.listDensity") : t("lib.coverSize");
  }
  document.querySelectorAll<HTMLElement>("#view-dropdown-menu [data-act='lib-view-mode']").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.val === S.epicViewMode);
  });
  const iconHost = document.querySelector<HTMLElement>(".lib-view-btn .lib-sort-icon");
  const modeIcon = S.epicViewMode === "list" ? "list" : S.epicViewMode === "split" ? "panel-left" : "layout-grid";
  if (iconHost) iconHost.innerHTML = icon(modeIcon, 15);
  const viewBtn = document.querySelector<HTMLElement>(".lib-view-btn");
  if (viewBtn) {
    const label = S.epicViewMode === "list"
      ? t("lib.viewList")
      : S.epicViewMode === "split"
        ? t("lib.viewSplit")
        : t("lib.viewGrid");
    const tip = `${t("lib.view")}: ${label}`;
    viewBtn.title = tip;
    viewBtn.setAttribute("aria-label", tip);
  }
  syncDensityMenu();
}

/** Backwards-compatible alias used by the in-place view-mode switch. */
export function syncDensityControl(): void {
  syncViewMenu();
}

/** Tiny density swatch: more, smaller squares mean smaller covers. */
function coverSizeSwatch(size: CoverSize): string {
  const shape: Record<CoverSize, [number, number]> = {
    auto: [2, 2],
    micro: [5, 4],
    compact: [4, 4],
    standard: [3, 3],
    large: [3, 2],
    xl: [2, 2],
  };
  const [cols, rows] = shape[size];
  return `<span class="cover-size-swatch" data-size="${size}" style="--sw:${cols};--sh:${rows}" aria-hidden="true">${"<i></i>".repeat(cols * rows)}</span>`;
}

/** Grid density options for the View menu; live row counts fill in once mounted. */
function coverSizeOptionsHtml(): string {
  const host = document.getElementById("lib-results");
  const grid = document.querySelector<HTMLElement>("#lib-results .pgrid");
  return COVER_SIZE_VALUES.map((size) => {
    const selected = size === S.coverSize;
    const count = coverSizeColumns(size, host, grid);
    const countText = count > 0 ? t("lib.coverSizePerRow", { count }) : "";
    return `<button type="button" class="cover-size-option${selected ? " selected" : ""}" data-act="cover-size-set" data-size="${size}" role="menuitemradio" aria-checked="${selected}">
      ${coverSizeSwatch(size)}
      <span class="cover-size-name">${esc(coverSizeLabel(size))}${size === "auto" ? `<small>${esc(t("lib.coverSizeAutoDesc"))}</small>` : ""}</span>
      <span class="cover-size-count tabular-nums" data-cover-count="${size}">${esc(countText)}</span>
      <span class="cover-size-check" aria-hidden="true">${selected ? icon("check", 13) : ""}</span>
    </button>`;
  }).join("");
}

/** Row-line swatch: more, thinner lines mean tighter rows. */
function listDensitySwatch(density: ListDensity): string {
  const lines = density === "compact" ? 5 : density === "large" ? 3 : 4;
  return `<span class="list-density-swatch" data-density="${density}" aria-hidden="true">${"<i></i>".repeat(lines)}</span>`;
}

/** List density options for the View menu. */
function listDensityOptionsHtml(): string {
  return LIST_DENSITY_VALUES.map((density) => {
    const selected = density === S.listDensity;
    return `<button type="button" class="cover-size-option${selected ? " selected" : ""}" data-act="list-density-set" data-density="${density}" role="menuitemradio" aria-checked="${selected}">
      ${listDensitySwatch(density)}
      <span class="cover-size-name">${esc(listDensityLabel(density))}</span>
      <span class="cover-size-check" aria-hidden="true">${selected ? icon("check", 13) : ""}</span>
    </button>`;
  }).join("");
}

/**
 * The View toolbar popover: grid/list mode plus the density options for the
 * active layout. Mounted by `library-toolbar.ts`; open state lives in
 * `S.libOpenMenu`.
 */
export function viewMenuHtml(): string {
  const isSplit = S.epicViewMode === "split";
  const densityLabel = S.epicViewMode === "list" ? t("lib.listDensity") : t("lib.coverSize");
  const densityHtml = S.epicViewMode === "list" ? listDensityOptionsHtml() : coverSizeOptionsHtml();
  return `<div id="view-dropdown-menu" class="sort-dropdown-menu lib-view-menu${S.libOpenMenu === "view" ? " show" : ""}" role="menu" aria-label="${esc(t("lib.view"))}">
    <div class="sort-menu-section-label">${esc(t("lib.viewMode"))}</div>
    <div class="lib-view-seg-row">
      <div class="seg" role="group" aria-label="${esc(t("lib.viewMode"))}">
        <button type="button" class="lib-tab${S.epicViewMode === "grid" ? " active" : ""}" data-act="lib-view-mode" data-val="grid" title="${esc(t("lib.viewGrid"))}">${icon("layout-grid", 14)}<span>${esc(t("lib.viewGrid"))}</span></button>
        <button type="button" class="lib-tab${S.epicViewMode === "list" ? " active" : ""}" data-act="lib-view-mode" data-val="list" title="${esc(t("lib.viewList"))}">${icon("list", 14)}<span>${esc(t("lib.viewList"))}</span></button>
        <button type="button" class="lib-tab${S.epicViewMode === "split" ? " active" : ""}" data-act="lib-view-mode" data-val="split" title="${esc(t("lib.viewSplit"))}">${icon("panel-left", 14)}<span>${esc(t("lib.viewSplit"))}</span></button>
      </div>
    </div>
    <div id="lib-view-density-wrap"${isSplit ? " hidden" : ""}>
      <div class="sort-menu-divider" role="separator"></div>
      <div class="sort-menu-section-label" id="lib-view-density-label">${esc(densityLabel)}</div>
      <div class="lib-view-density" id="lib-view-density">${densityHtml}</div>
    </div>
  </div>`;
}

/** Settings mirror of the same preference. */
export function coverSizeSelectHtml(): string {
  return `<select class="settings-select" data-act="set-cover-size" aria-label="${esc(t("lib.coverSize"))}">
    ${COVER_SIZE_VALUES.map((size) => `<option value="${size}"${S.coverSize === size ? " selected" : ""}>${esc(coverSizeLabel(size))}</option>`).join("")}
  </select>`;
}

/** Settings mirror of the list density. */
export function listDensitySelectHtml(): string {
  return `<select class="settings-select" data-act="set-list-density" aria-label="${esc(t("lib.listDensity"))}">
    ${LIST_DENSITY_VALUES.map((density) => `<option value="${density}"${S.listDensity === density ? " selected" : ""}>${esc(listDensityLabel(density))}</option>`).join("")}
  </select>`;
}

/**
 * Jump to a page. The target is clamped by the renderer against the current
 * result set, so an out-of-range value can never render an empty page.
 */
export function goToLibraryPage(page: number): void {
  const next = Math.max(1, Math.floor(page));
  if (next === S.libPage) return;
  S.libPage = next;
  viewEl.scrollTop = 0;
  render();
}

/** Move one page forward/backward (rounded by the renderer at the bounds). */
export function stepLibraryPage(delta: number): void {
  goToLibraryPage(S.libPage + delta);
}

/**
 * Click delegation for the new library controls. Returns true when the action
 * was handled so the caller can stop routing it.
 */
export function handleLibraryOptionAction(act: string | undefined, el: HTMLElement): boolean {
  switch (act) {
    case "toggle-cover-titles":
      setCoverTitlesEnabled(!S.showCoverTitles);
      render();
      return true;
    case "toggle-lib-pagination":
      setLibraryPaginationEnabled(!S.libPagination);
      render();
      return true;
    case "cover-size-set":
      setCoverSize(el.dataset.size);
      return true;
    case "list-density-set":
      setListDensity(el.dataset.density);
      return true;
    case "lib-page": {
      const page = Number(el.dataset.page);
      if (page > 0) goToLibraryPage(page);
      return true;
    }
    case "lib-page-prev":
      stepLibraryPage(-1);
      return true;
    case "lib-page-next":
      stepLibraryPage(1);
      return true;
    default:
      return false;
  }
}
