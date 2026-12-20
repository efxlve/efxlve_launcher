/**
 * Collections (categories) management UI.
 *
 * Renders the collection editor modal and the per-game collection picker, and
 * persists changes through the Epic collections commands. State lives in S;
 * re-renders go through the render bus.
 */

import { COLLECTION_ICONS, collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { isCollectionPinned, forgetCollectionPin } from "../../core/collection-pins";
import { isTauri } from "../../core/constants";
import { collectionRoot } from "../../core/dom";
import { cachedImage, warmImages, IMAGE_COVER_WIDTH } from "../../core/picture-cache";
import { icon, type IconName } from "../../core/icons";
import { scheduleRender } from "../../core/render";
import { collectionGameCount, collectionGames, collectionHasGame, gameStoreKeys } from "../../core/game-collections";
import { allStoreSummaries, canonicalGameTitle, gameStoresLabel, sourceOfKey, summaryOf, totalLibraryGamesCount } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

import { epicDeleteCollection, epicGetCollections, epicImportEglCollections, epicSaveCollection, epicSetGameCollections, type EpicSummary, type GameCollection } from "../../epic";
import { renderCollectionTags } from "../drawer/drawer-view";
import { SMART_COLLECTIONS } from "../library/smart-collections";
import { librarySeriesGroups } from "../library/library-series";
import { storeLogo } from "../store/store-logos";
import { collectionMemberGames, isSmartStoredCollection } from "./collection-rule-facts";

/** The picker renders in pages so a 1,000-game library does not build every row before the first paint. */
const COL_PAGE_SIZE = 120;
/** Series rows shown in the overview gallery before the "Show all" disclosure. */
export const GALLERY_SERIES_PREVIEW = 12;
let colVisible = COL_PAGE_SIZE;
let colSearchTimer: number | null = null;

/** Stable identity for one game across its store copies. */
function gameIdentity(appName: string): string {
  const title = summaryOf(appName)?.title;
  return title ? canonicalGameTitle(title) || `key:${appName.toLowerCase()}` : `key:${appName.toLowerCase()}`;
}

/** True when any store copy of this game is selected in the editor. */
function collectionSelectionHasGame(appName: string): boolean {
  return gameStoreKeys(appName).some((key) => S.colModalSelectedApps.has(key));
}

/** True when any store copy of this game is pinned as a cover. */
function collectionSelectionIsCover(appName: string): boolean {
  const keys = new Set(gameStoreKeys(appName));
  return S.colModalCoverApps.some((key) => keys.has(key));
}

/** Unique games selected in the editor, not store memberships. */
function selectedGameCount(): number {
  const seen = new Set<string>();
  for (const key of S.colModalSelectedApps) seen.add(gameIdentity(key));
  return seen.size;
}

/** Fills the three cover slots with one copy per game. */
function fillCoverSlots(): void {
  if (S.colModalCoverApps.length >= 3) return;
  const covered = new Set(S.colModalCoverApps.map(gameIdentity));
  for (const key of S.colModalSelectedApps) {
    if (S.colModalCoverApps.length >= 3) break;
    const id = gameIdentity(key);
    if (covered.has(id)) continue;
    S.colModalCoverApps.push(key);
    covered.add(id);
  }
}

function filteredColSummaries() {
  const q = S.colModalSearchQuery.toLowerCase();
  // Collections are per game: one row per title, not one row per store copy.
  // The installed copy is the better representative when several exist.
  const byGame = new Map<string, EpicSummary>();
  const order: string[] = [];
  for (const s of allStoreSummaries()) {
    if (S.hiddenGames.has(s.appName)) continue;
    const id = gameIdentity(s.appName);
    const current = byGame.get(id);
    if (!current) {
      byGame.set(id, s);
      order.push(id);
    } else if (!current.installed && s.installed) {
      byGame.set(id, s);
    }
  }

  const out: EpicSummary[] = [];
  for (const id of order) {
    const s = byGame.get(id);
    if (!s) continue;
    if (q && !`${s.title} ${s.originalTitle || ""}`.toLowerCase().includes(q)) continue;
    if (S.colModalTabFilter === "selected" && !collectionSelectionHasGame(s.appName)) continue;
    if (S.colModalTabFilter === "installed" && !s.installed) continue;
    out.push(s);
  }
  return out;
}

function colGameRowsHtml(filtered: ReturnType<typeof filteredColSummaries>): string {
  if (filtered.length === 0) return `<div class="col-empty-msg">${t("col.noMatch")}</div>`;
  const rows = filtered.slice(0, colVisible).map((s) => colGameRow(s)).join("");
  const remaining = filtered.length - colVisible;
  const more = remaining > 0
    ? `<button type="button" class="col-load-more" data-act="col-load-more">${t("profile.showMore")} (${remaining})</button>`
    : "";
  return rows + more;
}

export function openCollectionModal(colId?: string | null): void {
  S.ruleEditorOpen = false;
  S.ruleEditorEditingId = null;
  S.activeEditingColId = colId ?? null;
  S.colModalSearchQuery = "";
  S.colModalTabFilter = "all";
  S.isMarkerPaletteOpen = false;
  colVisible = COL_PAGE_SIZE;
  if (colId) {
    const col = S.epicCollections.find((c) => c.id === colId);
    // Expand the saved membership to every store copy of each game so the
    // editor and the picker agree whichever version the player is viewing.
    const selected = new Set<string>();
    const covers: string[] = [];
    const coverIds = new Set<string>();
    for (const name of col?.app_names || []) {
      for (const key of gameStoreKeys(name)) selected.add(key);
      const id = gameIdentity(name);
      if (coverIds.has(id) || covers.length >= 3) continue;
      coverIds.add(id);
      covers.push(name);
    }
    S.colModalSelectedApps = selected;
    S.colModalCoverApps = covers;
    S.colModalMarker = isCollectionIcon(col?.emoji) ? (col!.emoji as string) : "";
  } else {
    S.colModalSelectedApps = new Set();
    S.colModalCoverApps = [];
    S.colModalMarker = "";
  }
  renderCollectionModal();
}

export function closeCollectionModal(): void {
  if (collectionRoot) collectionRoot.innerHTML = "";
  S.activeEditingColId = null;
  S.gameColModalAppName = null;
  S.isMarkerPaletteOpen = false;
  // The rule builder shares this modal slot; clear its draft when closed.
  S.ruleEditorOpen = false;
  S.ruleEditorEditingId = null;
  S.ruleEditorName = "";
  S.ruleEditorMarker = "";
  S.ruleEditorRules = { v: 1, all: [] };
}

/** Refresh the marker avatar/palette in place (avoids a full modal re-render). */
export function updateMarkerUi(): void {
  const display = document.getElementById("col-marker-display");
  const avatarBtn = document.querySelector(".col-marker-avatar-btn");
  const headerAvatar = document.getElementById("col-header-avatar");
  if (display) {
    display.innerHTML = collectionMarker(S.colModalMarker, 20);
  }
  if (avatarBtn) {
    avatarBtn.classList.toggle("has-marker", Boolean(S.colModalMarker));
  }
  if (headerAvatar) {
    headerAvatar.innerHTML = collectionMarker(S.colModalMarker, 18);
  }
  const pal = document.getElementById("col-marker-palette");
  if (pal) {
    pal.classList.toggle("open", S.isMarkerPaletteOpen);
    pal.querySelectorAll(".col-marker-item").forEach((btn) => {
      btn.classList.toggle("active", (btn as HTMLElement).dataset.icon === S.colModalMarker);
    });
  }
  const deckMarker = document.querySelector(".ced-deck-marker");
  if (deckMarker) {
    deckMarker.innerHTML = collectionMarker(S.colModalMarker, 16);
  }
}

export function toggleCollectionGame(appName: string, itemEl?: HTMLElement | null): void {
  const keys = gameStoreKeys(appName);
  const isSelected = keys.some((key) => S.colModalSelectedApps.has(key));
  if (isSelected) {
    for (const key of keys) S.colModalSelectedApps.delete(key);
    const keySet = new Set(keys);
    S.colModalCoverApps = S.colModalCoverApps.filter((a) => !keySet.has(a));
    fillCoverSlots();
  } else {
    for (const key of keys) S.colModalSelectedApps.add(key);
    if (S.colModalCoverApps.length < 3 && !collectionSelectionIsCover(appName)) {
      S.colModalCoverApps.push(appName);
    }
  }

  const nowChecked = !isSelected;
  const isCover = collectionSelectionIsCover(appName);
  if (itemEl) {
    itemEl.classList.toggle("selected", nowChecked);
    const customCb = itemEl.querySelector(".col-custom-cb");
    if (customCb) customCb.classList.toggle("checked", nowChecked);
    let pin = itemEl.querySelector(".col-cover-pin-btn") as HTMLElement | null;
    if (nowChecked && !pin) {
      const pinBtn = document.createElement("button");
      pinBtn.type = "button";
      pinBtn.className = `col-cover-pin-btn ${isCover ? "is-cover" : ""}`;
      pinBtn.dataset.act = "col-toggle-cover";
      pinBtn.dataset.app = appName;
      pinBtn.title = isCover ? t("col.coverRemove") : t("col.coverAdd");
      pinBtn.innerHTML = icon("star", 13);
      itemEl.appendChild(pinBtn);
    } else if (!nowChecked && pin) {
      pin.remove();
    } else if (pin) {
      pin.classList.toggle("is-cover", isCover);
      pin.title = isCover ? t("col.coverRemove") : t("col.coverAdd");
    }
  }

  const cntEl = document.getElementById("col-tab-selected-cnt") || document.getElementById("col-selected-count");
  if (cntEl) cntEl.textContent = String(selectedGameCount());

  const headerBadge = document.getElementById("col-header-selected-badge");
  if (headerBadge) headerBadge.textContent = t("col.selectedCount", { count: selectedGameCount() });

  updateCedHeroDeckInPlace();

  if (S.colModalTabFilter === "selected") {
    updateColGamesListInPlace();
  }
}

export function toggleCoverGame(appName: string): void {
  const keys = gameStoreKeys(appName);
  if (!keys.some((key) => S.colModalSelectedApps.has(key))) {
    for (const key of keys) S.colModalSelectedApps.add(key);
  }
  const idx = S.colModalCoverApps.findIndex((key) => keys.includes(key));
  if (idx !== -1) {
    S.colModalCoverApps.splice(idx, 1);
  } else if (S.colModalCoverApps.length >= 3) {
    S.colModalCoverApps[2] = appName;
  } else {
    S.colModalCoverApps.push(appName);
  }

  document.querySelectorAll<HTMLElement>(".col-cover-pin-btn").forEach((btn) => {
    const app = btn.dataset.app;
    const isCover = Boolean(app && gameStoreKeys(app).some((key) => S.colModalCoverApps.includes(key)));
    btn.classList.toggle("is-cover", isCover);
    btn.title = isCover ? t("col.coverRemove") : t("col.coverAdd");
  });

  updateCedHeroDeckInPlace();
}

export function renderCedHeroDeckHtml(): string {
  const coverEntries: { appName: string; cover: string }[] = [];
  const seen = new Set<string>();
  const addCover = (appName: string): void => {
    if (coverEntries.length >= 3 || !collectionSelectionHasGame(appName)) return;
    const id = gameIdentity(appName);
    if (seen.has(id)) return;
    const cover = summaryOf(appName)?.cover;
    if (!cover) return;
    seen.add(id);
    coverEntries.push({ appName, cover });
  };
  for (const appName of S.colModalCoverApps) addCover(appName);
  if (coverEntries.length < 3) {
    for (const appName of S.colModalSelectedApps) addCover(appName);
  }

  const count = selectedGameCount();
  const nameInput = document.getElementById("col-name-input") as HTMLInputElement | null;
  const colName = nameInput ? nameInput.value.trim() : (S.activeEditingColId ? (S.epicCollections.find((c) => c.id === S.activeEditingColId)?.name || "") : "");

  if (count === 0) {
    return `
      <div class="ced-deck-card empty">
        <div class="ced-deck-ghost-fan">
          <div class="ced-ghost-card c1">${icon("gamepad-2", 16)}</div>
          <div class="ced-ghost-card c2">${icon("sparkles", 16)}</div>
          <div class="ced-ghost-card c3">${icon("layers", 16)}</div>
        </div>
        <div class="ced-deck-info">
          <div>
            <div class="ced-deck-empty-title">${t("col.emptySelectionHint")}</div>
            <div class="ced-deck-empty-sub">${t("col.emptySelectionSub")}</div>
          </div>
        </div>
      </div>
    `;
  }

  const stackHtml = coverEntries.map((item, idx) => {
    return `<div class="ced-deck-card-poster pos-${idx}" style="background-image: url('${esc(item.cover)}')"></div>`;
  }).join("");

  return `
    <div class="ced-deck-card active">
      <div class="ced-deck-fan-wrap">
        ${coverEntries[0] ? `<div class="ced-deck-glow" style="background-image: url('${esc(coverEntries[0].cover)}')"></div>` : ""}
        <div class="ced-deck-fan cards-${coverEntries.length}">
          ${stackHtml}
        </div>
      </div>
      <div class="ced-deck-info">
        <div class="ced-deck-name-row">
          <span class="ced-deck-marker">${collectionMarker(S.colModalMarker, 16)}</span>
          <span class="ced-deck-name" id="ced-deck-name">${esc(colName || t("col.defaultName"))}</span>
        </div>
        <div class="ced-deck-right">
          <div class="ced-cover-slots-indicator" title="${t("col.coverGames")}">
            ${icon("star", 12)}
            <span>${t("col.coverGames")}:</span>
            <span class="ced-cover-slots-cnt">${coverEntries.length}/3</span>
          </div>
          <div class="ced-deck-count-pill">${icon("check-circle", 12)} <span id="ced-deck-count">${t("col.selectedCount", { count })}</span></div>
        </div>
      </div>
    </div>
  `;
}

export function updateCedHeroDeckInPlace(): void {
  const deck = document.getElementById("ced-hero-deck");
  if (deck) {
    deck.innerHTML = renderCedHeroDeckHtml();
  }
}

function colGameRow(s: { appName: string; title: string; cover?: string | null; installed: boolean }): string {
  const checked = collectionSelectionHasGame(s.appName);
  const isCover = collectionSelectionIsCover(s.appName);
  const store = gameStoresLabel(s.appName);
  const source = sourceOfKey(s.appName);
  const thumb = s.cover
    ? `<img class="col-game-thumb" src="${esc(s.cover)}" alt="" loading="lazy" />`
    : `<div class="col-game-thumb placeholder">${icon("gamepad-2", 14)}</div>`;

  const showInstalled = s.installed && S.colModalTabFilter !== "installed";

  return `
    <div class="col-game-item ${checked ? "selected" : ""}" data-app="${esc(s.appName)}">
      <button type="button" class="col-game-check-btn" data-act="col-toggle-game" data-app="${esc(s.appName)}">
        <span class="col-custom-cb ${checked ? "checked" : ""}">${icon("check", 12)}</span>
        ${thumb}
        <div class="col-game-info">
          <span class="col-game-title">${esc(s.title)}</span>
          <div class="col-game-sub">
            <span class="col-store-tag">${storeLogo(source, 13, "col-store-logo-img")}<span>${esc(store)}</span></span>
            ${showInstalled ? `<span class="col-inst-badge">${icon("check-circle", 11)} ${t("common.installed")}</span>` : ""}
          </div>
        </div>
      </button>
      ${checked ? `
        <button type="button" class="col-cover-pin-btn ${isCover ? "is-cover" : ""}" data-act="col-toggle-cover" data-app="${esc(s.appName)}" title="${isCover ? t("col.coverRemove") : t("col.coverAdd")}">
          ${icon("star", 13)}
        </button>
      ` : ""}
    </div>`;
}

export function renderCollectionModal(): void {
  if (!collectionRoot) return;
  const col = S.activeEditingColId ? S.epicCollections.find((c) => c.id === S.activeEditingColId) : null;
  const colName = col ? col.name : "";
  const isEditing = Boolean(S.activeEditingColId);

  const filtered = filteredColSummaries();
  colVisible = COL_PAGE_SIZE;

  const selectedCount = selectedGameCount();

  collectionRoot.innerHTML = `
    <div class="col-modal-backdrop" data-act="col-modal-backdrop">
      <div class="col-modal-card ced" role="dialog" aria-modal="true">
        <div class="col-modal-header">
          <h2>${isEditing ? t("col.editTitle") : t("col.newTitle")}</h2>
          <button class="col-modal-close" data-act="close-col-modal" title="${t("common.close")}">${icon("x", 16)}</button>
        </div>

        <div class="col-modal-body">
          <div class="ced-hero-deck" id="ced-hero-deck">
            ${renderCedHeroDeckHtml()}
          </div>

          <div class="col-name-row">
            <div class="col-marker-picker-container">
              <button type="button" class="col-marker-avatar-btn ${S.colModalMarker ? "has-marker" : ""}" data-act="toggle-col-marker-palette" title="${t("col.pickIcon")}">
                <span id="col-marker-display">${collectionMarker(S.colModalMarker, 18)}</span>
              </button>
              <div id="col-marker-palette" class="col-marker-palette ${S.isMarkerPaletteOpen ? "open" : ""}">
                <div class="col-marker-grid">
                  ${COLLECTION_ICONS.map((name) => `
                    <button type="button" class="col-marker-item ${S.colModalMarker === name ? "active" : ""}" data-act="pick-col-marker" data-icon="${name}" title="${name}">${icon(name, 16)}</button>
                  `).join("")}
                  ${S.colModalMarker ? `<button type="button" class="col-marker-item" data-act="clear-col-marker" title="${t("col.remove")}">${icon("x", 14)}</button>` : ""}
                </div>
              </div>
            </div>
            <input id="col-name-input" class="text-input col-name-input" placeholder="${t("col.namePlaceholder")}" value="${esc(colName)}" autocomplete="off" spellcheck="false" />
          </div>

          <div class="col-toolbar">
            <div class="col-search-wrap">
              <span>${icon("search", 14)}</span>
              <input id="col-search-input" class="text-input" placeholder="${t("lib.searchPlaceholder")}" value="${esc(S.colModalSearchQuery)}" autocomplete="off" />
              ${S.colModalSearchQuery ? `<button type="button" class="col-search-clear" data-act="col-search-clear" title="${t("col.clear")}">${icon("x", 12)}</button>` : ""}
            </div>
            <div class="col-toolbar-row">
              <div class="col-filter-tabs">
                <button type="button" class="col-filter-tab ${S.colModalTabFilter === "all" ? "active" : ""}" data-act="col-tab-filter" data-filter="all">${t("library.all")}</button>
                <button type="button" class="col-filter-tab ${S.colModalTabFilter === "selected" ? "active" : ""}" data-act="col-tab-filter" data-filter="selected">${t("col.filterSelected")} <span class="col-tab-cnt" id="col-tab-selected-cnt">${selectedCount}</span></button>
                <button type="button" class="col-filter-tab ${S.colModalTabFilter === "installed" ? "active" : ""}" data-act="col-tab-filter" data-filter="installed">${t("library.installed")}</button>
              </div>
              <button type="button" class="col-text-btn" data-act="col-select-all">${t("col.selectAll")}</button>
              <button type="button" class="col-text-btn" data-act="col-deselect-all">${t("col.clear")}</button>
            </div>
          </div>

          <div class="col-games-list">
            ${colGameRowsHtml(filtered)}
          </div>
        </div>

        <div class="col-modal-footer">
          <div id="col-delete-confirm" class="col-delete-bar" hidden>
            <span>${t("col.deleteHint")}</span>
            <button class="btn ghost" data-act="col-delete-cancel">${t("common.cancelShort")}</button>
            <button class="btn danger" data-act="col-delete-confirm" data-col-id="${isEditing ? esc(col!.id) : ""}">${t("col.delete")}</button>
          </div>
          <div class="col-footer-actions">
            <div class="col-footer-left">
              ${isEditing ? `<button class="btn ghost danger" data-act="col-delete-ask">${icon("trash", 14)} ${t("col.delete")}</button>` : ""}
            </div>
            <span class="col-footer-spacer"></span>
            <div class="col-footer-right">
              <button class="btn ghost" data-act="close-col-modal">${t("common.cancelShort")}</button>
              <button class="btn primary" data-act="col-save-btn">${isEditing ? t("col.saveChanges") : t("col.create")}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const nameInput = document.getElementById("col-name-input") as HTMLInputElement | null;
  if (nameInput) {
    if (!isEditing) nameInput.focus();
    nameInput.addEventListener("input", () => {
      const previewName = document.getElementById("ced-deck-name");
      if (previewName) {
        previewName.textContent = nameInput.value.trim() || t("col.defaultName");
      }
    });
  }

  const searchInput = document.getElementById("col-search-input") as HTMLInputElement | null;
  if (searchInput) {
    searchInput.addEventListener("input", (e) => {
      S.colModalSearchQuery = (e.target as HTMLInputElement).value;
      colVisible = COL_PAGE_SIZE;
      if (colSearchTimer !== null) window.clearTimeout(colSearchTimer);
      // Typing rebuilds a list of every store; wait for a short pause instead
      // of doing that on each keystroke.
      colSearchTimer = window.setTimeout(() => {
        colSearchTimer = null;
        updateColGamesListInPlace();
      }, 120);
    });
  }
}

export function updateColGamesListInPlace(preserveScroll = false): void {
  const container = document.querySelector(".col-games-list");
  if (!container) return;
  const filtered = filteredColSummaries();
  const previousScroll = preserveScroll ? container.scrollTop : 0;

  container.innerHTML = colGameRowsHtml(filtered);
  if (preserveScroll) container.scrollTop = previousScroll;

  const selCountEl = document.getElementById("col-tab-selected-cnt");
  if (selCountEl) selCountEl.textContent = String(selectedGameCount());

  const headerBadge = document.getElementById("col-header-selected-badge");
  if (headerBadge) headerBadge.textContent = t("col.selectedCount", { count: selectedGameCount() });

  updateCedHeroDeckInPlace();
}

/** Resets the picker to its first page after a search or filter change. */
export function resetCollectionPickerLimit(): void {
  colVisible = COL_PAGE_SIZE;
}

/** Reveals the next page while keeping the scroll position. */
export function showMoreCollectionGames(): void {
  colVisible += COL_PAGE_SIZE;
  updateColGamesListInPlace(true);
}

export async function saveCollectionFromModal(): Promise<boolean> {
  const nameInput = document.getElementById("col-name-input") as HTMLInputElement | null;
  const name = nameInput?.value.trim() || "";
  if (!name) {
    toast(t("col.needName"), "err");
    return false;
  }
  try {
    const coverSet = new Set(S.colModalCoverApps.filter((a) => S.colModalSelectedApps.has(a)));
    const remaining = Array.from(S.colModalSelectedApps).filter((a) => !coverSet.has(a));
    const orderedAppNames = [...Array.from(coverSet), ...remaining];

    const saved = await epicSaveCollection(
      name,
      orderedAppNames,
      S.activeEditingColId,
      S.colModalMarker || null,
    );
    toast(t("col.saved", { name: saved.name }), "ok");
    closeCollectionModal();
    await loadEpicCollections();
    return true;
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
    return false;
  }
}

export async function deleteCollectionFromModal(colId: string): Promise<boolean> {
  const col = S.epicCollections.find((c) => c.id === colId);
  const name = col ? col.name : t("col.defaultName");
  try {
    await epicDeleteCollection(colId);
    forgetCollectionPin(colId);
    if (S.activeCollectionId === colId) S.activeCollectionId = null;
    toast(t("col.deleted", { name }), "ok");
    closeCollectionModal();
    await loadEpicCollections();
    return true;
  } catch (e) {
    toast(t("col.deleteFailed", { msg: String(e) }), "err");
    return false;
  }
}

/* ---------- Per-game collection picker (opened from the detail drawer) ---------- */




export function openGameCollectionsModal(appName: string): void {
  if (!collectionRoot) return;
  S.ruleEditorOpen = false;
  S.ruleEditorEditingId = null;
  S.gameColModalAppName = appName;
  const sum = summaryOf(appName);
  const title = sum?.title || appName;
  // Smart collections have no stored membership to toggle.
  const manualCols = S.epicCollections.filter((c) => !isSmartStoredCollection(c));
  S.gameColModalSelectedCols = new Set(
    manualCols
      .filter((c) => collectionHasGame(c, appName, sum?.title))
      .map((c) => c.id),
  );

  collectionRoot.innerHTML = `
    <div class="col-modal-backdrop" data-act="col-modal-backdrop">
      <div class="col-modal-card" role="dialog" aria-modal="true">
        <div class="col-modal-header">
          <div class="col-modal-title">
            <div class="col-modal-header-avatar">
              ${icon("folder", 20)}
            </div>
            <div>
              <h2>${t("lib.collections")}</h2>
              <div class="col-modal-subtitle">${t("col.chooseCategories", { name: esc(title) })}</div>
            </div>
          </div>
          <button class="col-modal-close" data-act="close-col-modal" title="${t("common.close")}">
            ${icon("x", 16)}
          </button>
        </div>
        <div class="col-modal-body">
          <div class="col-game-checkboxes">
            ${manualCols.length > 0 ? manualCols.map((c, idx) => {
              const checked = S.gameColModalSelectedCols.has(c.id);
              return `
                <div class="col-game-item ${checked ? "selected" : ""}" role="button" tabindex="0" data-act="toggle-game-collection" data-col-id="${esc(c.id)}" aria-pressed="${checked}"${idx === 0 ? " data-gp-default" : ""}>
                  <div class="col-custom-cb ${checked ? "checked" : ""}">
                    ${icon("check", 12)}
                  </div>
                  <div class="col-game-info">
                    <div class="col-game-title">
                      ${isCollectionIcon(c.emoji) ? `<span class="col-item-marker">${collectionMarker(c.emoji, 14)}</span> ` : ""}${esc(c.name)}
                    </div>
                    <div class="col-game-sub">${t("col.gameCount", { count: collectionGameCount(c) })}</div>
                  </div>
                </div>
              `;
            }).join("") : `
              <div class="col-empty-msg">
                ${t("col.noCollectionsLong")}<br/>
                <button class="btn ghost small" data-act="open-new-collection-modal" style="margin-top:8px">${t("col.newCollectionBtn")}</button>
              </div>
            `}
          </div>
        </div>
        <div class="col-modal-footer">
          <button class="btn ghost small" data-act="open-new-collection-modal">${t("lib.newCollection")}</button>
          <div style="display:flex;gap:10px">
            <button class="btn ghost small" data-act="close-col-modal">${t("common.cancelShort")}</button>
            <button class="btn primary small" data-act="save-game-col-btn">${t("common.save")}</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

export async function saveGameCollectionsFromModal(): Promise<void> {
  if (!S.gameColModalAppName) return;
  const appName = S.gameColModalAppName;
  const keys = gameStoreKeys(appName);
  const colIds = Array.from(S.gameColModalSelectedCols);
  try {
    // Collections are per game: update every store copy so switching the
    // version on the game page cannot leave a stale membership behind.
    for (const key of keys) await epicSetGameCollections(key, colIds);
    toast(t("col.updated"), "ok");
    closeCollectionModal();
    await loadEpicCollections();
    if (S.currentModalAppName && keys.includes(S.currentModalAppName)) {
      updateDrawerCollectionsBoxInPlace(S.currentModalAppName);
    }
  } catch (e) {
    toast(t("col.updateFailed", { msg: String(e) }), "err");
  }
}

export function updateDrawerCollectionsBoxInPlace(appName: string): void {
  const container = document.getElementById("drawer-col-chips-container");
  if (container) {
    const html = renderCollectionTags(appName);
    container.innerHTML = html;
    container.style.display = html ? "" : "none";
  }
}

/** Load the user's collections from Epic and refresh the library if visible. */
export async function loadEpicCollections(): Promise<void> {
  if (!isTauri) return;
  try {
    // `?? []`: a null from the backend (older binary, shape change) must not
    // reach the state — every collection view calls `.map`/`.find` on it.
    S.epicCollections = (await epicGetCollections()) ?? [];
    S.libraryDataRev++;
    if (S.view === "library") scheduleRender();
  } catch (e) {
    console.warn("Collections could not be fetched:", e);
  }
  syncEglCollectionsOnce();
}

let eglSynced = false;

function collectionSig(cols: GameCollection[]): string {
  return cols
    .map((c) => `${c.id}\t${c.name}\t${c.app_names.join(",")}`)
    .sort()
    .join("\n");
}

/**
 * Pull Epic Games Launcher categories once per session.
 * The manual import button stays; this is the same merge, run at startup so a
 * reboot does not leave the library without those categories.
 */
function syncEglCollectionsOnce(): void {
  if (!isTauri || eglSynced) return;
  eglSynced = true;
  void epicImportEglCollections()
    .then((cols) => {
      if (!cols.length) return;
      if (collectionSig(S.epicCollections) === collectionSig(cols)) return;
      S.epicCollections = cols;
      S.libraryDataRev++;
      if (S.view === "library" || S.view === "settings") scheduleRender();
    })
    .catch(() => {
      eglSynced = false;
    });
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

/** Decorative gallery shown by the library's Collections tab. */
export function openCollectionGallery(): void {
  if (!collectionRoot) return;
  const summaries = allStoreSummaries();

  // One pass over summaries to count matches across all smart collections simultaneously
  const smartCounts = new Map<string, number>();
  for (const item of SMART_COLLECTIONS) smartCounts.set(item.id, 0);
  for (let i = 0; i < summaries.length; i++) {
    const s = summaries[i];
    for (const item of SMART_COLLECTIONS) {
      if (item.test(s)) {
        smartCounts.set(item.id, (smartCounts.get(item.id) ?? 0) + 1);
      }
    }
  }

  const smart = SMART_COLLECTIONS
    .map((item) => ({ item, count: smartCounts.get(item.id) ?? 0 }))
    .filter((entry) => entry.count > 0);

  const total = S.epicCollections.length;
  const warmUrls: string[] = [];
  const seriesGroups = librarySeriesGroups();

  const seriesRow = (group: (typeof seriesGroups)[number]): string => `
    <div class="col-gallery-series-item">
      <button type="button" class="col-gallery-series-main" data-act="select-col-filter" data-col-id="series:${esc(group.key)}" title="${esc(group.name)}">
        <span class="col-gallery-series-name">${esc(group.name)}</span>
        <span class="col-gallery-series-count tabular-nums">${group.games.length}</span>
      </button>
      <button type="button" class="col-gallery-series-pin" data-act="series-pin" data-series="${esc(group.key)}" title="${esc(t("col.seriesPin"))}" aria-label="${esc(t("col.seriesPin"))}">
        ${icon("pin", 13)}
      </button>
    </div>`;
  const seriesPreview = seriesGroups.slice(0, GALLERY_SERIES_PREVIEW);
  const seriesRest = seriesGroups.slice(GALLERY_SERIES_PREVIEW);

  const smartCards = smart.map(({ item, count }, idx) => {
    const iconName = smartIcon(item.id);
    const pct = summaries.length > 0 ? Math.round((count / summaries.length) * 100) : 0;
    return `
      <button type="button" class="col-smart-card${S.activeCollectionId === item.id ? " active" : ""}" data-act="select-col-filter" data-col-id="${esc(item.id)}" title="${esc(item.label())}"${idx === 0 ? " data-gp-default" : ""}>
        <span class="col-smart-card-icon">${icon(iconName, 15)}</span>
        <div class="col-smart-card-info">
          <span class="col-smart-card-name">${esc(item.label())}</span>
          <span class="col-smart-card-pct">%${pct}</span>
        </div>
        <span class="col-smart-card-count">${count}</span>
      </button>`;
  }).join("");

  const manualCards = S.epicCollections.map((col, idx) => {
    const appNames = collectionMemberGames(col);
    const smartCol = isSmartStoredCollection(col);
    const totalGames = appNames.length;
    let installed = 0;
    const foundCovers: string[] = [];

    for (let i = 0; i < appNames.length; i++) {
      const s = summaryOf(appNames[i]);
      if (s) {
        if (s.installed) installed++;
        if (s.cover && foundCovers.length < 3) foundCovers.push(s.cover);
      }
    }

    if (foundCovers.length > 0) warmUrls.push(...foundCovers);

    const percentInstalled = totalGames > 0 ? Math.min(100, Math.round((installed / totalGames) * 100)) : 0;

    let artHtml = "";
    if (foundCovers.length === 0) {
      artHtml = `
        <div class="col-poster-fan empty">
          ${icon("folder", 26)}
        </div>`;
    } else if (foundCovers.length === 1) {
      artHtml = `
        <div class="col-poster-fan">
          <div class="col-poster-ambient" style="--ambient: url('${esc(cachedImage(foundCovers[0], IMAGE_COVER_WIDTH))}')"></div>
          <div class="col-poster-item col-poster-single">
            <img src="${esc(cachedImage(foundCovers[0], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[0])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
        </div>`;
    } else if (foundCovers.length === 2) {
      artHtml = `
        <div class="col-poster-fan">
          <div class="col-poster-ambient" style="--ambient: url('${esc(cachedImage(foundCovers[0], IMAGE_COVER_WIDTH))}')"></div>
          <div class="col-poster-item col-poster-pair-1">
            <img src="${esc(cachedImage(foundCovers[0], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[0])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
          <div class="col-poster-item col-poster-pair-2">
            <img src="${esc(cachedImage(foundCovers[1], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[1])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
        </div>`;
    } else {
      artHtml = `
        <div class="col-poster-fan">
          <div class="col-poster-ambient" style="--ambient: url('${esc(cachedImage(foundCovers[1], IMAGE_COVER_WIDTH))}')"></div>
          <div class="col-poster-item col-poster-fan-1">
            <img src="${esc(cachedImage(foundCovers[0], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[0])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
          <div class="col-poster-item col-poster-fan-2">
            <img src="${esc(cachedImage(foundCovers[1], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[1])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
          <div class="col-poster-item col-poster-fan-3">
            <img src="${esc(cachedImage(foundCovers[2], IMAGE_COVER_WIDTH))}" data-img-url="${esc(foundCovers[2])}" data-img-width="${IMAGE_COVER_WIDTH}" alt="" loading="lazy" decoding="async" />
          </div>
        </div>`;
    }

    const markerHtml = smartCol && !isCollectionIcon(col.emoji) ? icon("sparkles", 15) : collectionMarker(col.emoji, 15);
    const pinned = isCollectionPinned(col.id);

    return `
      <div class="col-gallery-card${S.activeCollectionId === col.id ? " active" : ""}" role="button" tabindex="0" data-act="select-col-filter" data-col-id="${esc(col.id)}" data-col-name="${esc(col.name)}"${smart.length === 0 && idx === 0 ? " data-gp-default" : ""}>
        ${artHtml}
        <div class="col-card-body">
          <div class="col-card-header">
            <div class="col-card-title-group">
              <span class="col-card-marker">${markerHtml}</span>
              <span class="col-card-title" title="${esc(col.name)}">${esc(col.name)}</span>
              ${smartCol ? `<span class="col-card-kind">${esc(t("col.smartTag"))}</span>` : ""}
            </div>
            <span class="col-card-pill">${totalGames}</span>
          </div>
          <div class="col-card-sub">
            <span>${installed} / ${totalGames} ${t("common.installed")}</span>
          </div>
        </div>
        <div class="col-card-actions">
          <button type="button" class="col-card-action-btn${pinned ? " is-pinned" : ""}" data-act="toggle-pinned-collection" data-col-id="${esc(col.id)}" title="${esc(pinned ? t("col.unpinFromTabs") : t("col.pinToTabs"))}" aria-pressed="${pinned}">
            ${icon("pin", 13)}
          </button>
          <button type="button" class="col-card-action-btn" data-act="col-play-random" data-col-id="${esc(col.id)}" title="${esc(t("library.random"))}" aria-label="${esc(t("library.random"))}">
            ${icon("shuffle", 13)}
          </button>
          <button type="button" class="col-card-action-btn" data-act="edit-collection" data-col-id="${esc(col.id)}" title="${esc(t("col.edit"))}" aria-label="${esc(t("col.edit"))}">
            ${icon("settings", 13)}
          </button>
        </div>
      </div>`;
  }).join("");

  const addCards = `
    <button type="button" class="col-gallery-add-card" data-act="open-new-collection-modal" title="${esc(t("col.newTitle"))}">
      <span class="col-add-card-icon">${icon("plus", 18)}</span>
      <span class="col-add-card-label">${esc(t("col.newTitle"))}</span>
    </button>
    <button type="button" class="col-gallery-add-card col-gallery-add-smart" data-act="open-new-smart-collection" title="${esc(t("col.newSmart"))}">
      <span class="col-add-card-icon">${icon("sparkles", 18)}</span>
      <span class="col-add-card-label">${esc(t("col.newSmart"))}</span>
    </button>`;

  const collectionsBody = total > 0
    ? `${manualCards}${addCards}`
    : `
      <div class="col-gallery-empty">
        <div class="col-gallery-empty-icon">${icon("layers", 28)}</div>
        <div class="col-gallery-empty-title">${esc(t("col.noCollectionsLong"))}</div>
        <div class="col-gallery-empty-actions">
          <button type="button" class="btn primary small" data-act="open-new-collection-modal"${smart.length === 0 ? " data-gp-default" : ""}>${icon("plus", 14)} ${esc(t("col.newTitle"))}</button>
          <button type="button" class="btn ghost small" data-act="open-new-smart-collection">${icon("sparkles", 14)} ${esc(t("col.newSmart"))}</button>
        </div>
      </div>`;

  collectionRoot.innerHTML = `
    <div class="col-gallery-backdrop" data-act="close-col-gallery">
      <section class="col-gallery" role="dialog" aria-modal="true" aria-label="${esc(t("col.manageCollections"))}" data-gallery-panel data-act="col-gallery-panel">
        <header class="col-gallery-head">
          <div class="col-gallery-title-wrap">
            <span class="col-gallery-head-icon">${icon("layers", 18)}</span>
            <div class="col-gallery-title-text">
              <h2>${esc(t("col.manageCollections"))}</h2>
              <p class="col-gallery-sub tabular-nums">${esc(t("col.settingsSummary", { count: total, games: totalLibraryGamesCount() }))}</p>
            </div>
          </div>
          <div class="col-gallery-actions">
            ${S.activeCollectionId ? `
              <button type="button" class="btn ghost small col-gallery-clear" data-act="select-col-filter" data-col-id="all">
                ${icon("x", 13)} <span>${esc(t("col.noCollectionFilter"))}</span>
              </button>` : ""}
            <button type="button" class="col-gallery-close" data-act="close-col-gallery" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">
              ${icon("x", 16)}
            </button>
          </div>
        </header>

        <div class="col-gallery-body">
          <section class="col-gallery-section">
            <div class="col-gallery-section-head">
              <h3>${icon("folder", 13)} <span>${esc(t("col.allCollections"))}</span></h3>
              <span class="col-gallery-section-count tabular-nums">${total}</span>
            </div>
            <div class="col-gallery-grid">${collectionsBody}</div>
          </section>

          ${smartCards ? `
            <section class="col-gallery-section">
              <div class="col-gallery-section-head">
                <h3>${icon("sparkles", 13)} <span>${esc(t("smart.title"))}</span></h3>
              </div>
              <div class="col-smart-grid">${smartCards}</div>
            </section>` : ""}

          ${seriesGroups.length > 0 ? `
            <section class="col-gallery-section col-gallery-series-section">
              <div class="col-gallery-section-head">
                <h3>${icon("clapperboard", 13)} <span>${esc(t("col.sectionSeries"))}</span></h3>
                <span class="col-gallery-section-count tabular-nums">${seriesGroups.length}</span>
              </div>
              <div class="col-gallery-series-grid">${seriesPreview.map(seriesRow).join("")}</div>
              ${seriesRest.length > 0 ? `
                <details class="col-gallery-series-all">
                  <summary class="col-gallery-series-toggle">
                    ${icon("chevron-down", 12)}
                    <span class="col-gallery-series-toggle-closed">${esc(t("col.seriesShowAll", { count: seriesGroups.length }))}</span>
                    <span class="col-gallery-series-toggle-open">${esc(t("col.seriesShowLess"))}</span>
                  </summary>
                  <div class="col-gallery-series-grid col-gallery-series-rest">${seriesRest.map(seriesRow).join("")}</div>
                </details>` : ""}
            </section>` : ""}
        </div>
      </section>
    </div>`;

  // The gallery opens with visible covers; ask the Rust disk cache for them
  // once so the next open paints from local data instead of the CDN. The ask
  // waits for the open to settle: its answer decodes every picture in the
  // WebView, and doing that while the panel animates in was a visible hitch.
  window.setTimeout(() => warmImages(warmUrls, IMAGE_COVER_WIDTH), 900);
  collectionRoot.querySelectorAll<HTMLImageElement>(".col-poster-item img").forEach((img) => {
    img.addEventListener("error", () => {
      img.closest<HTMLElement>(".col-poster-item")?.remove();
    }, { once: true });
  });
}

export function closeCollectionGallery(): void {
  if (collectionRoot) collectionRoot.innerHTML = "";
}

/** Repaint one gallery card's pin button; the cover fan stays mounted. */
export function updateCollectionPinUi(colId: string): void {
  const pinned = isCollectionPinned(colId);
  document.querySelectorAll<HTMLElement>('[data-act="toggle-pinned-collection"]').forEach((btn) => {
    if (btn.dataset.colId !== colId) return;
    btn.classList.toggle("is-pinned", pinned);
    btn.setAttribute("aria-pressed", String(pinned));
    btn.title = pinned ? t("col.unpinFromTabs") : t("col.pinToTabs");
    const span = btn.querySelector<HTMLElement>(".lib-col-banner-pin-text") || btn.querySelector<HTMLElement>("span:not(.lib-col-banner-pin-icon)");
    if (span) span.textContent = pinned ? t("col.unpinFromTabs") : t("col.pinToTabs");
  });
}
