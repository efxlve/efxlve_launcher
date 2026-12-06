/**
 * Storage manager: installed games from every store grouped by drive with a
 * usage breakdown.
 *
 * Rows start from each store's metadata size and are replaced by the real
 * folder size as the background measurement lands (store metadata under-reports
 * some installs). Move is offered where the launcher supports it (Epic, Amazon
 * and GOG); uninstall routes to the owning store's own flow.
 */

import { storageRoot } from "../../core/dom";
import { measureFolders, measuredSize } from "../../core/folder-size";
import { icon, type IconName } from "../../core/icons";
import { IS_WINDOWS } from "../../core/platform";
import { displayTitleOf, rawOf, sourceOfKey } from "../../core/selectors";
import { S } from "../../core/state";
import { esc, fmtBytes } from "../../core/utils";
import type { GameSource } from "../../core/types";
import { t } from "../../i18n";
import { epicGetSystemDrives, getThirdPartyLauncher, requiresThirdPartyLauncher, type SystemDriveInfo } from "../../epic";
import { coverOf, steamArtAttrs, storeName } from "../profile/profile-view";
import { storeLogo } from "../store/store-logos";
import { openMoveGamesModal } from "../move-game/move-game-actions";

export interface StorageGame {
  key: string;
  title: string;
  cover: string;
  path: string | null;
  /** Size from the store's metadata; replaced by the measured size when available. */
  meta: number;
  source: GameSource;
}

/** Bumped when the modal closes so a running measurement loop stops. */
let measureToken = 0;

/** Games ticked for a batch move; cleared when the manager closes. */
const selectedGames = new Set<string>();

interface StorageState {
  activeDrive: string;
  searchQuery: string;
  storeFilter: string;
  sortMode: "size-desc" | "size-asc" | "title-asc";
  /** Which toolbar combobox is open; any outside click closes both. */
  openMenu: "" | "store" | "sort";
}

const S_STORAGE: StorageState = {
  activeDrive: "",
  searchQuery: "",
  storeFilter: "all",
  sortMode: "size-desc",
  openMenu: "",
};

export function closeStorageManager(): void {
  measureToken++;
  selectedGames.clear();
  if (storageRoot) storageRoot.innerHTML = "";
}

/** Drive letter (uppercase) of an install path, or "" when unknown. */
function driveOf(path: string | null | undefined): string {
  if (!path || path.length < 2 || path[1] !== ":") return "";
  return path[0].toUpperCase();
}

function driveKindText(drive: SystemDriveInfo | undefined): string {
  if (drive?.is_ssd === true) return "SSD";
  if (drive?.is_ssd === false) return "HDD";
  return "";
}

function shownSize(g: StorageGame): number {
  return measuredSize(g.key) ?? g.meta;
}

/** Every installed game the launcher knows about, across all stores. */
function collectInstalled(): StorageGame[] {
  const out: StorageGame[] = [];
  const push = (key: string, title: string, path: string | null, size: number): void => {
    out.push({ key, title: displayTitleOf(key, title), cover: coverOf(key), path, meta: size || 0, source: sourceOfKey(key) });
  };
  for (const s of S.epicSummaries) if (s.installed) push(s.appName, s.title, s.installPath, s.installSize);
  for (const g of S.gogSummaries) if (g.installed) push(g.key, g.title, g.installPath, g.installSize);
  for (const g of S.amazonSummaries) if (g.installed) push(g.key, g.title, g.installPath, g.installSize);
  for (const g of S.itchSummaries) if (g.installed) push(g.key, g.title, g.installPath, g.installSize);
  for (const g of S.steamSummaries) if (g.installed) push(g.key, g.title, g.installPath, g.installSize);
  for (const g of S.companionSummaries) if (g.installed) push(g.key, g.title, g.installPath, g.installSize);
  return out;
}

export function setStorageDrive(drive: string): void {
  S_STORAGE.activeDrive = drive.toUpperCase();
  S_STORAGE.searchQuery = "";
  S_STORAGE.storeFilter = "all";
  renderStorageManager();
}

export function setStorageStoreFilter(store: string): void {
  S_STORAGE.storeFilter = store;
  S_STORAGE.openMenu = "";
  renderStorageManager();
}

export function setStorageSortMode(mode: StorageState["sortMode"]): void {
  S_STORAGE.sortMode = mode;
  S_STORAGE.openMenu = "";
  renderStorageManager();
}

/** Opens one toolbar combobox, or closes it when it is already open. */
export function toggleStorageMenu(menu: "store" | "sort"): void {
  S_STORAGE.openMenu = S_STORAGE.openMenu === menu ? "" : menu;
  paintStorageMenus();
}

/** Closes the open combobox when a click lands outside both of them. */
export function closeStorageMenus(target: HTMLElement | null): void {
  if (!S_STORAGE.openMenu || target?.closest(".storage-combo")) return;
  S_STORAGE.openMenu = "";
  paintStorageMenus();
}

function paintStorageMenus(): void {
  if (!storageRoot) return;
  for (const name of ["store", "sort"] as const) {
    const open = S_STORAGE.openMenu === name;
    storageRoot.querySelector<HTMLElement>(`#storage-${name}-menu`)?.classList.toggle("show", open);
    storageRoot
      .querySelector<HTMLElement>(`[data-act="storage-${name}-menu-toggle"]`)
      ?.setAttribute("aria-expanded", String(open));
  }
}

export function clearStorageSearch(): void {
  S_STORAGE.searchQuery = "";
  S_STORAGE.storeFilter = "all";
  renderStorageManager();
}

export function setStorageSearch(val: string): void {
  S_STORAGE.searchQuery = val.trim().toLowerCase();
  renderStorageGamesList();
}

function moveButton(g: StorageGame): string {
  // Moving builds a drive-letter target (`X:\Games`), which has no Unix
  // equivalent; the action is hidden there.
  if (!IS_WINDOWS) return "";
  if (g.source !== "epic" && g.source !== "amazon" && g.source !== "gog") return "";
  if (g.source === "epic") {
    const partner = getThirdPartyLauncher(rawOf(g.key));
    if (requiresThirdPartyLauncher(partner)) {
      return `<button type="button" class="icon-btn disabled-hint" data-act="blocked-move-tp" data-id="${esc(g.key)}" data-partner="${esc(partner?.name || "Third-Party")}" title="${esc(t("manage.moveThirdPartyTip", { name: partner?.name || "Third-Party" }))}">${icon("hard-drive", 15)}</button>`;
    }
  }
  return `<button type="button" class="icon-btn" data-act="storage-move-game" data-id="${esc(g.key)}" title="${t("manage.move")}">${icon("hard-drive", 15)}</button>`;
}

/** True when this row can join a batch move. */
function movableGame(g: StorageGame): boolean {
  if (!IS_WINDOWS) return false;
  if (g.source !== "epic" && g.source !== "amazon" && g.source !== "gog") return false;
  if (g.source === "epic") {
    const partner = getThirdPartyLauncher(rawOf(g.key));
    if (requiresThirdPartyLauncher(partner)) return false;
  }
  return true;
}

function selectBox(g: StorageGame): string {
  if (!movableGame(g)) return `<span class="storage-select-spacer" aria-hidden="true"></span>`;
  const selected = selectedGames.has(g.key);
  return `<button type="button" class="storage-select-box${selected ? " is-on" : ""}" data-act="storage-select-game" data-id="${esc(g.key)}" role="checkbox" aria-checked="${selected}" title="${esc(t("storage.selectGame"))}">${selected ? icon("check", 12) : ""}</button>`;
}

function folderButton(g: StorageGame): string {
  if (!g.path) {
    return `<button type="button" class="icon-btn disabled-hint" disabled title="${esc(t("common.installPathUnknown"))}">${icon("folder", 15)}</button>`;
  }
  return `<button type="button" class="icon-btn" data-act="storage-open-folder" data-path="${esc(g.path)}" data-id="${esc(g.key)}" title="${esc(t("ctx.openFolder"))}">${icon("folder", 15)}</button>`;
}

function uninstallButton(g: StorageGame): string {
  return `<button type="button" class="icon-btn danger" data-act="storage-uninstall" data-id="${esc(g.key)}" title="${t("common.uninstall")}">${icon("trash", 15)}</button>`;
}

function gameRow(g: StorageGame): string {
  const partner = g.source === "epic" ? getThirdPartyLauncher(rawOf(g.key)) : null;
  const tp = g.source === "epic" && requiresThirdPartyLauncher(partner);
  const size = shownSize(g);
  const store = `<span class="storage-game-store">${storeLogo(g.source, 13, "storage-store-logo")}<span>${esc(storeName(g.source))}</span></span>`;
  const cleanPath = g.path ? g.path.replace(/\//g, "\\") : "";
  const selected = selectedGames.has(g.key);
  return `
    <div class="storage-game-row${selected ? " is-selected" : ""}" data-storage-row="${esc(g.key)}">
      ${selectBox(g)}
      <div class="storage-game-cover-wrap">
        ${g.cover ? `<img class="storage-game-thumb"${steamArtAttrs(g.key)} src="${esc(g.cover)}" alt="" loading="lazy" />` : `<div class="storage-game-thumb storage-thumb-fallback">${icon("gamepad-2", 18)}</div>`}
      </div>
      <div class="storage-game-info">
        <div class="storage-game-title" title="${esc(g.title)}">${esc(g.title)}</div>
        <div class="storage-game-meta">
          ${store}
          ${tp && partner ? `<span class="storage-meta-dot" aria-hidden="true">•</span><span class="storage-tp-badge" title="${esc(t("manage.moveThirdPartyWarning", { name: partner.name }))}">${esc(partner.name)}</span>` : ""}
          ${cleanPath ? `<span class="storage-meta-dot" aria-hidden="true">•</span><span class="storage-game-path" title="${esc(cleanPath)}">${esc(cleanPath)}</span>` : ""}
        </div>
      </div>
      <div class="storage-game-size" data-storage-size="${esc(g.key)}">${fmtBytes(size)}</div>
      <div class="storage-game-actions">
        <div class="storage-action-slot">${moveButton(g)}</div>
        <div class="storage-action-slot">${folderButton(g)}</div>
        <div class="storage-action-slot">${uninstallButton(g)}</div>
      </div>
    </div>`;
}

/** Ticks or unticks one row for a batch move and repaints only that row. */
export function toggleStorageSelection(id: string): void {
  if (!id) return;
  if (selectedGames.has(id)) selectedGames.delete(id);
  else selectedGames.add(id);
  paintStorageSelection();
}

/** Drops the batch selection without closing the manager. */
export function clearStorageSelection(): void {
  if (selectedGames.size === 0) return;
  selectedGames.clear();
  paintStorageSelection();
}

/** Opens the move modal once for every ticked row. */
export function moveStorageSelection(): void {
  if (selectedGames.size === 0) return;
  const installed = collectInstalled();
  const movable = [...selectedGames].filter((key) => {
    const game = installed.find((entry) => entry.key === key);
    return Boolean(game && movableGame(game));
  });
  if (movable.length === 0) return;
  selectedGames.clear();
  closeStorageManager();
  void openMoveGamesModal(movable);
}

function paintStorageSelection(): void {
  const bar = document.getElementById("storage-selection-bar");
  if (bar) {
    const count = selectedGames.size;
    bar.innerHTML = count === 0
      ? ""
      : `<div class="storage-selection-bar">
          <span class="storage-selection-count">${esc(t("storage.selectedCount", { count }))}</span>
          <div class="storage-selection-actions">
            <button type="button" class="btn ghost small" data-act="storage-clear-selection">${esc(t("common.clear"))}</button>
            <button type="button" class="btn primary small" data-act="storage-move-selected">${icon("hard-drive", 13)} ${esc(t("storage.moveSelected"))}</button>
          </div>
        </div>`;
  }
  document.querySelectorAll<HTMLElement>("[data-storage-row]").forEach((row) => {
    const key = row.dataset.storageRow;
    if (!key) return;
    const selected = selectedGames.has(key);
    row.classList.toggle("is-selected", selected);
    const box = row.querySelector<HTMLElement>(".storage-select-box");
    if (!box) return;
    box.classList.toggle("is-on", selected);
    box.setAttribute("aria-checked", String(selected));
    box.innerHTML = selected ? icon("check", 12) : "";
  });
}

function renderStorageGamesList(): void {
  const container = document.getElementById("storage-games-container");
  if (!container) return;

  const installed = collectInstalled();
  const currentDrive = S_STORAGE.activeDrive;
  const gamesOnDrive = installed.filter((g) => (driveOf(g.path) || "?") === currentDrive);

  let filtered = gamesOnDrive;
  if (S_STORAGE.storeFilter !== "all") {
    filtered = filtered.filter((g) => g.source === S_STORAGE.storeFilter);
  }
  if (S_STORAGE.searchQuery) {
    const q = S_STORAGE.searchQuery;
    filtered = filtered.filter((g) => g.title.toLowerCase().includes(q));
  }

  // Sort
  filtered.sort((a, b) => {
    if (S_STORAGE.sortMode === "size-desc") return shownSize(b) - shownSize(a);
    if (S_STORAGE.sortMode === "size-asc") return shownSize(a) - shownSize(b);
    return a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="storage-empty-state">
        <div class="storage-empty-icon">${icon("search", 28)}</div>
        <div class="storage-empty-title">${t("lib.noGames")}</div>
        ${S_STORAGE.searchQuery || S_STORAGE.storeFilter !== "all" ? `<button type="button" class="storage-empty-btn" data-act="storage-clear-search">${t("lib.filterClear")}</button>` : ""}
      </div>`;
    return;
  }

  container.innerHTML = filtered.map((g) => gameRow(g)).join("");
}

export function renderStorageManager(): void {
  if (!storageRoot) return;
  const installed = collectInstalled();
  const gamesTotal = installed.reduce((acc, g) => acc + shownSize(g), 0);

  const gamesByDrive = new Map<string, StorageGame[]>();
  for (const g of installed) {
    const d = driveOf(g.path) || "?";
    const arr = gamesByDrive.get(d) ?? [];
    arr.push(g);
    gamesByDrive.set(d, arr);
  }

  // Determine available drives from S.moveSystemDrives or installed games
  const systemDrives = [...S.moveSystemDrives];
  const driveLetters = new Set<string>();
  for (const d of systemDrives) driveLetters.add(d.letter.toUpperCase());
  for (const d of gamesByDrive.keys()) if (d !== "?") driveLetters.add(d);

  const sortedLetters = [...driveLetters].sort();
  if (!S_STORAGE.activeDrive || !driveLetters.has(S_STORAGE.activeDrive)) {
    S_STORAGE.activeDrive = sortedLetters[0] || "C";
  }

  const activeLetter = S_STORAGE.activeDrive;
  const activeSysDrive = systemDrives.find((d) => d.letter.toUpperCase() === activeLetter);
  const activeKind = driveKindText(activeSysDrive);
  const gamesOnDrive = gamesByDrive.get(activeLetter) ?? [];
  const gamesSize = gamesOnDrive.reduce((acc, g) => acc + shownSize(g), 0);

  const total = activeSysDrive?.total_bytes || Math.max(gamesSize * 1.5, 1);
  const free = activeSysDrive?.available_bytes || 0;
  const otherUsed = Math.max(0, total - free - gamesSize);
  const pct = (v: number) => (total > 0 ? Math.min(100, Math.max(0, (v / total) * 100)) : 0);
  const pctGames = pct(gamesSize);
  const pctOther = pct(otherUsed);
  const pctFree = Math.max(0, 100 - pctGames - pctOther);

  // Store counts for filter chips on this drive
  const storeCounts = new Map<string, number>();
  for (const g of gamesOnDrive) {
    storeCounts.set(g.source, (storeCounts.get(g.source) ?? 0) + 1);
  }

  // Drive tabs
  const driveTabs = sortedLetters.map((ltr) => {
    const sys = systemDrives.find((d) => d.letter.toUpperCase() === ltr);
    const kind = driveKindText(sys);
    const freeText = sys?.available_bytes ? fmtBytes(sys.available_bytes) : "";
    const active = ltr === activeLetter;
    return `
      <button type="button" class="storage-drive-tab ${active ? "active" : ""}" data-act="storage-select-drive" data-drive="${ltr}">
        <span class="storage-drive-tab-icon">${icon("hard-drive", 15)}</span>
        <span>${ltr}:${sys?.label ? ` ${esc(sys.label)}` : ""}${kind ? ` · ${kind}` : ""}</span>
        <span class="storage-drive-tab-badge">${freeText ? `${freeText} ${t("storage.free")}` : "—"}</span>
      </button>`;
  }).join("");

  // Store filter combobox: "all" plus one row per store present on this drive.
  const storeOptions: { value: string; label: string; count: number; source: GameSource | null }[] = [
    { value: "all", label: t("source.all"), count: gamesOnDrive.length, source: null },
  ];
  for (const [src, cnt] of storeCounts.entries()) {
    storeOptions.push({ value: src, label: storeName(src as GameSource), count: cnt, source: src as GameSource });
  }
  const activeStore = storeOptions.find((o) => o.value === S_STORAGE.storeFilter) ?? storeOptions[0];

  // Sort combobox: the current mode drives the trigger icon and label.
  const sortOptions: { mode: StorageState["sortMode"]; label: string; iconName: IconName }[] = [
    { mode: "size-desc", label: t("storage.sortSizeDesc"), iconName: "hard-drive" },
    { mode: "size-asc", label: t("storage.sortSizeAsc"), iconName: "hard-drive" },
    { mode: "title-asc", label: t("lib.sortAlpha"), iconName: "arrow-down-a-z" },
  ];
  const activeSort = sortOptions.find((o) => o.mode === S_STORAGE.sortMode) ?? sortOptions[0];

  storageRoot.innerHTML = `
    <div class="storage-overlay" data-act="storage-overlay-close">
      <div class="storage-dialog" data-act="prevent-modal-close">
        <div class="storage-head">
          <div class="storage-head-icon">${icon("hard-drive", 18)}</div>
          <div class="storage-head-text">
            <div class="storage-head-title">${t("storage.title")}</div>
            <div class="storage-head-sub">${t("storage.subtitle", { count: installed.length, size: fmtBytes(gamesTotal) })}</div>
          </div>
          <button class="manage-head-close" data-act="close-storage-manager" title="${t("common.close")}">${icon("x", 16)}</button>
        </div>
        <div class="storage-body">
          ${sortedLetters.length > 1 ? `<div class="storage-drives-strip">${driveTabs}</div>` : ""}

          <div class="storage-overview-card">
            <div class="storage-overview-top">
              <div class="storage-overview-drive-name">
                ${icon("hard-drive", 16)}
                <span>${activeLetter}:${activeSysDrive?.label ? ` ${esc(activeSysDrive.label)}` : ""}${activeKind ? ` · ${activeKind}` : ""}</span>
              </div>
              <div class="storage-overview-free-text">
                ${t("storage.free")}: <strong>${fmtBytes(free)}</strong> / ${fmtBytes(total)}
              </div>
            </div>

            <div class="storage-meter-track" aria-hidden="true">
              <div class="storage-meter-seg seg-games" style="width: ${pctGames}%" title="${t("storage.games")}: ${fmtBytes(gamesSize)}"></div>
              <div class="storage-meter-seg seg-other" style="width: ${pctOther}%" title="${t("storage.other")}: ${fmtBytes(otherUsed)}"></div>
              <div class="storage-meter-seg seg-free" style="width: ${pctFree}%" title="${t("storage.free")}: ${fmtBytes(free)}"></div>
            </div>

            <div class="storage-stats-grid">
              <div class="storage-stat-pill stat-games">
                <span class="storage-stat-dot dot-games"></span>
                <div class="storage-stat-info">
                  <div class="storage-stat-label">${t("storage.games")}</div>
                  <div class="storage-stat-val">${fmtBytes(gamesSize)} <span class="storage-stat-meta">(${gamesOnDrive.length} • %${pctGames.toFixed(1)})</span></div>
                </div>
              </div>
              <div class="storage-stat-pill stat-other">
                <span class="storage-stat-dot dot-other"></span>
                <div class="storage-stat-info">
                  <div class="storage-stat-label">${t("storage.other")}</div>
                  <div class="storage-stat-val">${fmtBytes(otherUsed)} <span class="storage-stat-meta">(%${pctOther.toFixed(1)})</span></div>
                </div>
              </div>
              <div class="storage-stat-pill stat-free">
                <span class="storage-stat-dot dot-free"></span>
                <div class="storage-stat-info">
                  <div class="storage-stat-label">${t("storage.free")}</div>
                  <div class="storage-stat-val">${fmtBytes(free)} <span class="storage-stat-meta">(%${pctFree.toFixed(1)})</span></div>
                </div>
              </div>
            </div>
          </div>

          <div class="storage-toolbar">
            <div class="storage-search-wrap">
              ${icon("search", 13)}
              <input type="text" id="storage-search-input" class="storage-search-input" placeholder="${t("common.search")}..." value="${esc(S_STORAGE.searchQuery)}" />
              ${S_STORAGE.searchQuery ? `<button type="button" class="storage-search-clear" data-act="storage-clear-search">${icon("x", 12)}</button>` : ""}
            </div>

            <div class="storage-combo">
              <button type="button" class="storage-combo-trigger" data-act="storage-store-menu-toggle" aria-haspopup="listbox" aria-expanded="${S_STORAGE.openMenu === "store"}" title="${t("filter.source")}">
                ${activeStore.source ? storeLogo(activeStore.source, 14, "storage-combo-logo") : `<span class="storage-combo-logo storage-combo-all">${icon("layout-grid", 13)}</span>`}
                <span class="storage-combo-label">${esc(activeStore.label)} (${activeStore.count})</span>
                ${icon("chevron-down", 13)}
              </button>
              <div id="storage-store-menu" class="sort-dropdown-menu store-dropdown-menu storage-store-menu ${S_STORAGE.openMenu === "store" ? "show" : ""}" role="listbox">
                ${storeOptions.map((o) => `
                  <button type="button" class="sort-menu-item-btn store-menu-item ${o.value === S_STORAGE.storeFilter ? "selected" : ""}" role="option" aria-selected="${o.value === S_STORAGE.storeFilter}" data-act="storage-filter-store" data-store="${o.value}">
                    <span class="store-option-mark">${o.value === S_STORAGE.storeFilter ? icon("check", 14) : ""}</span>
                    <span class="store-option-logo">${o.source ? storeLogo(o.source, 16) : ""}</span>
                    <span class="store-option-label">${esc(o.label)}</span>
                    <span class="store-option-count tabular-nums">${o.count}</span>
                  </button>`).join("")}
              </div>
            </div>

            <div class="storage-combo storage-sort-combo">
              <button type="button" class="storage-combo-trigger" data-act="storage-sort-menu-toggle" aria-haspopup="listbox" aria-expanded="${S_STORAGE.openMenu === "sort"}" title="${t("lib.sortBy")}">
                ${icon(activeSort.iconName, 13)}
                <span class="storage-combo-label">${esc(activeSort.label)}</span>
                ${icon("chevron-down", 13)}
              </button>
              <div id="storage-sort-menu" class="sort-dropdown-menu storage-sort-menu ${S_STORAGE.openMenu === "sort" ? "show" : ""}" role="listbox">
                ${sortOptions.map((o) => `
                  <button type="button" class="sort-menu-item-btn storage-sort-option ${o.mode === S_STORAGE.sortMode ? "selected" : ""}" role="option" aria-selected="${o.mode === S_STORAGE.sortMode}" data-act="storage-sort-option" data-mode="${o.mode}">
                    ${icon(o.iconName, 14)}
                    <span class="store-option-label">${esc(o.label)}</span>
                    <span class="storage-sort-check">${o.mode === S_STORAGE.sortMode ? icon("check", 14) : ""}</span>
                  </button>`).join("")}
              </div>
            </div>
          </div>

          <div id="storage-selection-bar"></div>
          <div id="storage-games-container" class="storage-games-container"></div>
        </div>
      </div>
    </div>`;

  renderStorageGamesList();
  paintStorageSelection();

  if (storageRoot && !storageRoot.dataset.boundStorage) {
    storageRoot.dataset.boundStorage = "1";
    storageRoot.addEventListener("input", (e) => {
      const input = (e.target as HTMLElement)?.closest<HTMLInputElement>("#storage-search-input");
      if (input) setStorageSearch(input.value);
    });
  }
}

/**
 * Measures folder sizes in the background, one game at a time, and patches the
 * row in place. A final repaint refreshes the drive totals and bars.
 */
function measureSizes(games: StorageGame[]): void {
  const token = ++measureToken;
  void measureFolders(
    games,
    (key, bytes) => {
      const el = document.querySelector<HTMLElement>(`[data-storage-size="${CSS.escape(key)}"]`);
      if (el) el.textContent = fmtBytes(bytes);
    },
    () => token !== measureToken,
  ).then((changed) => {
    if (changed && token === measureToken) renderStorageManager();
  });
}

/** Opens the modal instantly from cached data, then refreshes the drive list. */
export async function openStorageManager(): Promise<void> {
  if (!storageRoot) return;
  S_STORAGE.searchQuery = "";
  S_STORAGE.storeFilter = "all";
  S_STORAGE.sortMode = "size-desc";
  renderStorageManager();
  try {
    S.moveSystemDrives = (await epicGetSystemDrives()) ?? [];
  } catch {
    S.moveSystemDrives = [];
  }
  renderStorageManager();
  measureSizes(collectInstalled());
}
