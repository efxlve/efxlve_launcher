/**
 * Split (master-detail) library view: collapsible collections-and-games tree
 * on the left paired with the real Game Page embedded in the right pane.
 *
 * Designed as an optional third view mode (`S.epicViewMode === "split"`) next
 * to Grid and List. Selecting a game mounts the same `.game-hub` page the
 * full-page overlay uses (`openEpicModal` renders into `#lib-split-detail`
 * while Split view is active), so hero art, actions, tabs and live patches
 * are shared rather than duplicated.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { MAX_PINNED_COLLECTIONS } from "../../core/collection-pins";
import { closeModal } from "../../core/dom";
import { collectionMatch, matchCollectionGame } from "../../core/game-collections";
import {
  coverThumb,
  installPathIssue,
  isAppDownloading,
} from "../../core/game-view";
import { emptyState, icon } from "../../core/icons";
import { openSplitGamePage } from "../../core/render";
import { summaryOf } from "../../core/selectors";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import {
  collectionRulesOf,
  isSmartStoredCollection,
  smartCollectionMembership,
  summaryMatchesSmartMembership,
} from "../collections/collection-rule-facts";
import { studioOf } from "./library-filters";

/** Default maximum rows mounted per expanded tree group before "Show More". */
export const SPLIT_GROUP_CHUNK = 60;

export interface SplitTreeGroup {
  id: string;
  label: string;
  iconHtml: string;
  items: EpicSummary[];
  collapsed: boolean;
  /** Single unnested list for the active lens; rendered without a group header. */
  flat?: boolean;
}

/** Snapshot of the latest library results rendered by Split view. */
let lastVisible: EpicSummary[] = [];
let lastVisibleById = new Map<string, EpicSummary>();

function cleanPlainDescription(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Strip basic HTML tags (e.g. Steam shortDescription snippets) cleanly.
  return trimmed
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function quickPlayAttrs(s: EpicSummary): { act: string; id: string; extra?: string } | null {
  if (!s.installed || S.runningGames.has(s.appName) || isAppDownloading(s.appName) || installPathIssue(s)) {
    return null;
  }
  if (s.appName.startsWith("steam::")) {
    return { act: "steam-action", id: s.appName.slice(7), extra: ` data-mode="launch"` };
  }
  if (s.appName.startsWith("itch::")) {
    return { act: "itch-play", id: s.appName.slice(6) };
  }
  if (s.appName.startsWith("amazon::")) {
    return { act: "amazon-play", id: s.appName.slice(8) };
  }
  if (s.appName.startsWith("custom::")) {
    const custom = S.customGames.find((g) => g.id === s.appName);
    if (!custom?.exePath?.trim()) return null;
  }
  return { act: "epic-play", id: s.appName };
}

function filterTreeItems(visible: EpicSummary[]): EpicSummary[] {
  const q = S.splitSearchQuery.trim().toLowerCase();
  if (!S.splitInstalledOnly && !q) return visible;
  return visible.filter((s) => {
    if (S.splitInstalledOnly && !s.installed) return false;
    if (q) {
      const title = s.title.toLowerCase();
      const studio = studioOf(s).toLowerCase();
      if (!title.includes(q) && !studio.includes(q)) return false;
    }
    return true;
  });
}

/**
 * Organizes the visible games into Steam-style collapsible tree groups:
 * Favorites, User Collections (pinned first), and Uncategorized / All Games.
 * When a specific collection or series lens is already active, shows one
 * unnested list for that lens.
 */
export function buildSplitTreeGroups(visible: EpicSummary[]): SplitTreeGroup[] {
  const filtered = filterTreeItems(visible);
  if (filtered.length === 0) return [];

  const searching = S.splitSearchQuery.trim().length > 0;
  const activeLens =
    S.activeCollectionId !== null &&
    S.activeCollectionId !== "all" &&
    S.activeCollectionId !== "fav";

  if (activeLens) {
    return [
      {
        id: `lens:${S.activeCollectionId}`,
        label: "",
        iconHtml: "",
        items: filtered,
        collapsed: false,
        flat: true,
      },
    ];
  }

  const groups: SplitTreeGroup[] = [];

  // 1. Favorites
  const favItems = filtered.filter((s) => S.epicFav.has(s.appName));
  if (favItems.length > 0) {
    const id = "favorites";
    groups.push({
      id,
      label: t("library.favorites"),
      iconHtml: icon("heart", 13),
      items: favItems,
      collapsed: !searching && S.splitCollapsedGroups.has(id),
    });
  }

  // 2. User collections (pinned first, then stored order)
  const categorized = new Set<string>();
  const byId = new Map(S.epicCollections.map((c) => [c.id, c]));
  const orderedCols = [];
  const seenCols = new Set<string>();
  for (const colId of S.pinnedCollections) {
    const col = byId.get(colId);
    if (!col || seenCols.has(colId)) continue;
    orderedCols.push(col);
    seenCols.add(colId);
    if (orderedCols.length >= MAX_PINNED_COLLECTIONS) break;
  }
  for (const col of S.epicCollections) {
    if (!seenCols.has(col.id)) orderedCols.push(col);
  }

  for (const col of orderedCols) {
    const smart = isSmartStoredCollection(col);
    let members: EpicSummary[];
    if (smart) {
      const smartMatch = smartCollectionMembership(collectionRulesOf(col));
      members = filtered.filter((s) => summaryMatchesSmartMembership(smartMatch, s));
    } else {
      const match = collectionMatch(col);
      members = filtered.filter((s) => matchCollectionGame(match, s));
    }
    if (members.length === 0) continue;
    for (const m of members) categorized.add(m.appName);
    const id = `col:${col.id}`;
    const iconHtml = isCollectionIcon(col.emoji)
      ? collectionMarker(col.emoji, 13)
      : icon(smart ? "sparkles" : "folder", 13);
    groups.push({
      id,
      label: col.name,
      iconHtml,
      items: members,
      collapsed: !searching && S.splitCollapsedGroups.has(id),
    });
  }

  // 3. Uncategorized (or All Games if the user has no collections matching)
  const uncategorized =
    orderedCols.length > 0
      ? filtered.filter((s) => !categorized.has(s.appName))
      : filtered;
  if (uncategorized.length > 0) {
    const id = orderedCols.length > 0 ? "uncategorized" : "all";
    groups.push({
      id,
      label: orderedCols.length > 0 ? t("lib.groupUncategorized") : t("library.all"),
      iconHtml: icon(orderedCols.length > 0 ? "layers" : "gamepad-2", 13),
      items: uncategorized,
      collapsed: !searching && S.splitCollapsedGroups.has(id),
    });
  }

  return groups;
}

function resolveSelectedGame(visible: EpicSummary[]): EpicSummary | null {
  if (visible.length === 0) {
    S.splitSelectedAppName = null;
    return null;
  }
  if (S.splitSelectedAppName) {
    const found = lastVisibleById.get(S.splitSelectedAppName);
    if (found) return found;
  }
  const preferred = visible.find((s) => s.installed) ?? visible[0];
  S.splitSelectedAppName = preferred.appName;
  return preferred;
}

function renderSplitRow(s: EpicSummary, activeApp: string | null): string {
  const active = s.appName === activeApp;
  const running = S.runningGames.has(s.appName);
  const downloading = isAppDownloading(s.appName);
  const quick = quickPlayAttrs(s);
  const statusDot = running
    ? `<span class="lib-split-dot is-running" title="${esc(t("lib.running"))}"></span>`
    : downloading
      ? `<span class="lib-split-dot is-downloading" title="${esc(t("common.downloadingNow"))}"></span>`
      : s.installed
        ? `<span class="lib-split-dot is-installed" aria-hidden="true"></span>`
        : "";
  const quickBtn = quick
    ? `<button type="button" class="lib-split-quick-play" data-act="${quick.act}" data-id="${esc(quick.id)}"${quick.extra ?? ""} title="${esc(t("palette.play"))}" aria-label="${esc(t("palette.play"))}">${icon("play", 10)}</button>`
    : "";
  return `
    <div class="lib-split-row-wrap${active ? " is-active" : ""}${s.installed ? " is-installed" : " not-installed"}" data-split-row="${esc(s.appName)}">
      <button type="button" class="lib-split-row${active ? " is-active" : ""}" data-act="split-select-game" data-id="${esc(s.appName)}" role="treeitem" aria-selected="${active}" title="${esc(s.title)}">
        <span class="lib-split-thumb-wrap">${coverThumb(s, "lib-split-thumb")}</span>
        <span class="lib-split-row-name">${esc(s.title)}</span>
        ${statusDot}
      </button>
      ${quickBtn}
    </div>`;
}

function renderSplitTreeBody(visible: EpicSummary[], activeApp: string | null): string {
  const groups = buildSplitTreeGroups(visible);
  if (groups.length === 0) {
    return `<div class="lib-split-tree-empty">
      ${icon("search", 20)}
      <span>${esc(t("lib.noResults"))}</span>
    </div>`;
  }
  const searching = S.splitSearchQuery.trim().length > 0;
  return groups
    .map((group) => {
      const limit = searching
        ? group.items.length
        : (S.splitExpandedLimits.get(group.id) ?? SPLIT_GROUP_CHUNK);
      const shown = group.collapsed ? [] : group.items.slice(0, limit);
      const remaining = group.collapsed ? 0 : Math.max(0, group.items.length - shown.length);
      const rowsHtml = group.collapsed
        ? ""
        : `<div class="lib-split-group-body${group.flat ? " lib-split-lens-list" : ""}" role="group">
            ${shown.map((item) => renderSplitRow(item, activeApp)).join("")}
            ${
              remaining > 0
                ? `<button type="button" class="lib-split-more-btn" data-act="split-group-more" data-group="${esc(group.id)}">${esc(t("profile.showMore"))} <span class="tabular-nums">(+${remaining})</span></button>`
                : ""
            }
          </div>`;
      if (group.flat) return rowsHtml;
      return `
        <section class="lib-split-group${group.collapsed ? " is-collapsed" : ""}" data-split-group="${esc(group.id)}">
          <button type="button" class="lib-split-group-head" data-act="split-toggle-group" data-group="${esc(group.id)}" aria-expanded="${!group.collapsed}">
            <span class="lib-split-chevron">${icon("chevron-down", 12)}</span>
            <span class="lib-split-group-icon">${group.iconHtml}</span>
            <span class="lib-split-group-label">${esc(group.label)}</span>
            <span class="lib-split-group-count tabular-nums">${group.items.length}</span>
          </button>
          ${rowsHtml}
        </section>`;
    })
    .join("");
}

/** Highlights one game row in the Split tree and remembers it as the selection. */
export function markSplitSelection(appName: string): void {
  S.splitSelectedAppName = appName;
  const tree = document.getElementById("lib-split-tree");
  if (!tree) return;
  tree.querySelectorAll<HTMLElement>(".lib-split-row-wrap.is-active").forEach((wrap) => {
    wrap.classList.remove("is-active");
    const btn = wrap.querySelector<HTMLElement>(".lib-split-row");
    btn?.classList.remove("is-active");
    btn?.setAttribute("aria-selected", "false");
  });
  const nextWrap = tree.querySelector<HTMLElement>(`.lib-split-row-wrap[data-split-row="${CSS.escape(appName)}"]`);
  if (!nextWrap) return;
  nextWrap.classList.add("is-active");
  const btn = nextWrap.querySelector<HTMLElement>(".lib-split-row");
  btn?.classList.add("is-active");
  btn?.setAttribute("aria-selected", "true");
}

/** Mounts the live Game Page in the Split right pane whenever a game is selected. */
export function hydrateSplitGamePage(): void {
  if (S.view !== "library" || S.epicViewMode !== "split") return;
  const host = document.getElementById("lib-split-detail");
  if (!host) {
    if (S.currentModalAppName) closeModal();
    return;
  }
  const appName = host.dataset.libItem || S.splitSelectedAppName || "";
  if (!appName || !summaryOf(appName)) return;
  const sameGame = S.currentModalAppName === appName;
  if (sameGame && host.querySelector(".game-hub")) return;
  // A remount after a results rebuild keeps the open tab; a newly selected
  // game opens on Overview.
  openSplitGamePage(appName, !sameGame);
}

if (typeof window !== "undefined") {
  // closeModal clears the embedded page; if Split is still on screen after the
  // closing action settles, mount the selected game again.
  window.addEventListener("efxlve-split-game-closed", () => {
    queueMicrotask(() => hydrateSplitGamePage());
  });
}

/**
 * Renders the complete Split master-detail workspace for the given visible
 * games. The optional context strip heads the detail pane so the tree column
 * stays flush under the page header.
 */
export function renderSplitLibrary(visible: EpicSummary[], contextHtml = ""): string {
  lastVisible = visible;
  lastVisibleById = new Map(visible.map((s) => [s.appName, s]));
  const selected = resolveSelectedGame(visible);
  if (!selected) {
    return emptyState("gamepad-2", t("lib.noGames"), "");
  }
  const installedTitle = t("lib.splitInstalledOnly");
  const searchOpen = S.splitSearchOpen || S.splitSearchQuery.trim().length > 0;
  const filterTitle = t("lib.filterSearch");
  return `
    <div class="lib-split" id="lib-split">
      <aside class="lib-split-nav" id="lib-split-nav" aria-label="${esc(t("nav.library"))}">
        <div class="lib-split-nav-head">
          <button type="button" class="lib-split-nav-btn lib-split-search-toggle${searchOpen ? " is-active" : ""}" data-act="split-toggle-search" title="${esc(filterTitle)}" aria-label="${esc(filterTitle)}" aria-pressed="${searchOpen}">${icon("search", 14)}</button>
          <span class="lib-split-nav-spacer"></span>
          <button type="button" class="lib-split-nav-btn${S.splitInstalledOnly ? " is-active" : ""}" data-act="split-toggle-installed" title="${esc(installedTitle)}" aria-label="${esc(installedTitle)}" aria-pressed="${S.splitInstalledOnly}">${icon("hard-drive", 14)}</button>
          <button type="button" class="lib-split-nav-btn" data-act="open-col-gallery" title="${esc(t("col.manageCollections"))}" aria-label="${esc(t("col.manageCollections"))}">${icon("layout-grid", 14)}</button>
        </div>
        <div class="lib-split-search-bar${searchOpen ? " is-open" : ""}">
          <div class="lib-split-search-wrap">
            <span class="lib-split-search-icon">${icon("search", 13)}</span>
            <input id="lib-split-search" class="lib-split-search" type="text" value="${esc(S.splitSearchQuery)}" placeholder="${esc(filterTitle)}" autocomplete="off" spellcheck="false" aria-label="${esc(t("lib.searchLibrary"))}" />
            <button type="button" id="lib-split-clear" class="lib-split-search-clear" data-act="split-clear-search" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.splitSearchQuery ? "" : " hidden"}>${icon("x", 11)}</button>
          </div>
        </div>
        <div class="lib-split-tree" id="lib-split-tree" role="tree" aria-label="${esc(t("nav.library"))}">
          ${renderSplitTreeBody(visible, selected.appName)}
        </div>
      </aside>
      <div class="lib-split-pane" id="lib-split-pane">
        ${contextHtml}
        <section class="lib-split-detail" id="lib-split-detail" data-lib-item="${esc(selected.appName)}" aria-label="${esc(selected.title)}"></section>
      </div>
    </div>`;
}

/** Switches the active game: highlights its tree row and mounts its Game Page in the right pane. */
export function selectSplitGame(appName: string): void {
  const s = lastVisibleById.get(appName) ?? summaryOf(appName);
  if (!s) return;
  markSplitSelection(s.appName);
  openSplitGamePage(s.appName);
}

/** Shows or hides the Split tree's filter input, focusing it on open. */
export function toggleSplitSearch(force?: boolean): void {
  const nav = document.getElementById("lib-split-nav");
  const next = typeof force === "boolean" ? force : !S.splitSearchOpen;
  S.splitSearchOpen = next;
  if (!next && S.splitSearchQuery) syncSplitTreeFilter("");
  nav?.querySelector<HTMLElement>(".lib-split-search-bar")?.classList.toggle("is-open", next);
  const toggleBtn = nav?.querySelector<HTMLElement>("[data-act='split-toggle-search']");
  if (toggleBtn) {
    toggleBtn.classList.toggle("is-active", next);
    toggleBtn.setAttribute("aria-pressed", String(next));
  }
  if (next) {
    window.requestAnimationFrame(() => {
      const input = document.getElementById("lib-split-search") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    });
  }
}

/** Filters the left-hand Split tree in place without touching search focus or detail pane. */
export function syncSplitTreeFilter(query: string): void {
  S.splitSearchQuery = query;
  const input = document.getElementById("lib-split-search") as HTMLInputElement | null;
  if (input && input.value !== query) input.value = query;
  const clearBtn = document.getElementById("lib-split-clear");
  if (clearBtn) clearBtn.hidden = query.length === 0;
  const tree = document.getElementById("lib-split-tree");
  if (tree) tree.innerHTML = renderSplitTreeBody(lastVisible, S.splitSelectedAppName);
}

/** Toggles the installed-only switch in the Split tree header in place. */
export function toggleSplitInstalledOnly(): void {
  S.splitInstalledOnly = !S.splitInstalledOnly;
  const btn = document.querySelector<HTMLElement>("[data-act='split-toggle-installed']");
  if (btn) {
    btn.classList.toggle("is-active", S.splitInstalledOnly);
    btn.setAttribute("aria-pressed", String(S.splitInstalledOnly));
  }
  const tree = document.getElementById("lib-split-tree");
  if (tree) tree.innerHTML = renderSplitTreeBody(lastVisible, S.splitSelectedAppName);
}

/** Collapses or expands one group in the Split tree in place. */
export function toggleSplitGroup(groupId: string): void {
  if (!groupId) return;
  if (S.splitCollapsedGroups.has(groupId)) S.splitCollapsedGroups.delete(groupId);
  else S.splitCollapsedGroups.add(groupId);
  const tree = document.getElementById("lib-split-tree");
  if (tree) tree.innerHTML = renderSplitTreeBody(lastVisible, S.splitSelectedAppName);
}

/** Loads the next progressive chunk of rows inside one Split tree group. */
export function expandSplitGroup(groupId: string): void {
  if (!groupId) return;
  const current = S.splitExpandedLimits.get(groupId) ?? SPLIT_GROUP_CHUNK;
  S.splitExpandedLimits.set(groupId, current + SPLIT_GROUP_CHUNK);
  const tree = document.getElementById("lib-split-tree");
  if (tree) tree.innerHTML = renderSplitTreeBody(lastVisible, S.splitSelectedAppName);
}
