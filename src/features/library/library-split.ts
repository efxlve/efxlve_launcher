/**
 * Split (master-detail) library view: collapsible collections-and-games tree
 * on the left paired with a live game showcase on the right.
 *
 * Designed as an optional third view mode (`S.epicViewMode === "split"`) next
 * to Grid and List. Reuses existing hero art, live card patching hooks
 * (`data-lib-item`, `data-card-action`, `data-badge-host`, `data-lib-playtime`,
 * `data-lib-ach`) and opens the full Game Page modal on demand.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { MAX_PINNED_COLLECTIONS } from "../../core/collection-pins";
import { collectionMatch, matchCollectionGame } from "../../core/game-collections";
import { gameRatingOf } from "../../core/game-ratings";
import {
  achSummaryOf,
  coverThumb,
  epicActionButtons,
  epicDlProgress,
  installPathIssue,
  isAchievementSetComplete,
  isAppDownloading,
  libraryCardBadge,
  libraryDlBar,
} from "../../core/game-view";
import { formatGenreLabel } from "../../core/genres";
import { hltbStoryHoursOf } from "../../core/hltb-times";
import { emptyState, epicPlatinumIcon, icon, type IconName } from "../../core/icons";
import { cachedImage, IMAGE_HERO_WIDTH } from "../../core/picture-cache";
import {
  epicWideArt,
  libraryPlaytime,
  sourceOfKey,
  storeKeysForTitle,
  summaryOf,
} from "../../core/selectors";
import { S } from "../../core/state";
import { esc, fmtBytes, fmtPlaytime } from "../../core/utils";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import {
  collectionRulesOf,
  isSmartStoredCollection,
  smartCollectionMembership,
  summaryMatchesSmartMembership,
} from "../collections/collection-rule-facts";
import { storeLogo } from "../store/store-logos";
import { effectiveInstallSize, genresOf, studioOf } from "./library-filters";
import { effectiveReleaseYear } from "./library-sort";
import { storeShortName } from "./store-filter";

/** Default maximum rows mounted per expanded tree group before "Show More". */
export const SPLIT_GROUP_CHUNK = 60;

export interface SplitTreeGroup {
  id: string;
  label: string;
  iconHtml: string;
  items: EpicSummary[];
  collapsed: boolean;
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
        label: t("library.all"),
        iconHtml: icon("layers", 13),
        items: filtered,
        collapsed: false,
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
        : `<div class="lib-split-group-body" role="group">
            ${shown.map((item) => renderSplitRow(item, activeApp)).join("")}
            ${
              remaining > 0
                ? `<button type="button" class="lib-split-more-btn" data-act="split-group-more" data-group="${esc(group.id)}">${esc(t("profile.showMore"))} <span class="tabular-nums">(+${remaining})</span></button>`
                : ""
            }
          </div>`;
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

function collectionsContainingGame(s: EpicSummary): Array<{ id: string; name: string; emoji: string | null; smart: boolean }> {
  const out: Array<{ id: string; name: string; emoji: string | null; smart: boolean }> = [];
  for (const col of S.epicCollections) {
    const smart = isSmartStoredCollection(col);
    const hits = smart
      ? summaryMatchesSmartMembership(smartCollectionMembership(collectionRulesOf(col)), s)
      : matchCollectionGame(collectionMatch(col), s);
    if (hits) {
      out.push({
        id: col.id,
        name: col.name,
        emoji: isCollectionIcon(col.emoji) ? col.emoji : null,
        smart,
      });
    }
  }
  return out;
}

function renderSplitAchievementsCard(s: EpicSummary): string {
  const ach = achSummaryOf(s.appName);
  const hasSet = Boolean(ach?.supported && ach.total_achievements > 0);
  if (!hasSet) {
    return `
      <div class="lib-split-card">
        <div class="lib-split-card-head">
          <h3>${icon("trophy", 14)}<span>${esc(t("lib.colAchievements"))}</span></h3>
        </div>
        <p class="lib-split-muted">${esc(t("col.achNone"))}</p>
      </div>`;
  }
  const known = ach?.progress_known !== false;
  const total = ach!.total_achievements;
  const unlocked = known ? ach!.user_unlocked : 0;
  const pct = total > 0 ? Math.round((unlocked / total) * 100) : 0;
  const done = isAchievementSetComplete(ach);
  return `
    <div class="lib-split-card lib-split-ach-card${done ? " is-done" : ""}">
      <div class="lib-split-card-head">
        <h3>${done ? `<span class="lib-split-plat">${epicPlatinumIcon(16)}</span>` : icon("trophy", 14)}<span>${esc(t("lib.colAchievements"))}</span></h3>
        <span class="lib-split-ach-pct tabular-nums">${pct}%</span>
      </div>
      <div class="lib-split-ach-bar"><span class="lib-split-ach-fill" style="width:${pct}%"></span></div>
      <div class="lib-split-ach-foot">
        <span class="lib-split-ach-nums tabular-nums" data-lib-ach>${unlocked} / ${total}</span>
        <button type="button" class="lib-split-link-btn" data-act="epic-detail" data-id="${esc(s.appName)}">${esc(t("drawer.viewAchievements"))} ${icon("chevron-right", 13)}</button>
      </div>
    </div>`;
}

export function renderSplitDetail(s: EpicSummary): string {
  const heroUrl = epicWideArt(s);
  const heroSrc = heroUrl ? cachedImage(heroUrl, IMAGE_HERO_WIDTH) : "";
  const source = sourceOfKey(s.appName);
  const storeName = storeShortName(source);
  const studio = studioOf(s);
  const year = effectiveReleaseYear(s);
  const genres = genresOf(s).slice(0, 5);
  const secs = libraryPlaytime({ appName: s.appName, title: s.title }).seconds;
  const playText = secs > 0 ? fmtPlaytime(secs) : "—";
  const installBytes = s.installed ? effectiveInstallSize(s) : 0;
  const faved = S.epicFav.has(s.appName);
  const dlProgress = epicDlProgress(s.appName);
  const storyHours = hltbStoryHoursOf(s.appName, s.title);
  const rating = gameRatingOf(s.appName, s.title);

  const steamDesc = S.steamDetails.get(s.appName)?.shortDescription || "";
  const descText = cleanPlainDescription(s.description || steamDesc);
  const cols = collectionsContainingGame(s);
  const storeCopies = storeKeysForTitle(s.title)
    .map((key) => storeShortName(sourceOfKey(key)))
    .filter((v, idx, arr) => arr.indexOf(v) === idx);
  const storesLabel = storeCopies.length > 0 ? storeCopies.join(", ") : storeName;

  const eyebrowParts = [storeName, studio, year ? String(year) : ""].filter(Boolean);

  const facts: Array<{ iconName: IconName; label: string; value: string; numeric?: boolean }> = [
    { iconName: "store", label: t("lib.colStore"), value: storesLabel },
    {
      iconName: s.installed ? "check" : "download",
      label: t("lib.filterStatus"),
      value: s.installed ? t("common.installed") : t("common.notInstalled"),
    },
  ];
  if (year) facts.push({ iconName: "calendar", label: t("lib.filterYear"), value: String(year), numeric: true });
  if (studio) facts.push({ iconName: "user", label: t("lib.filterDeveloper"), value: studio });
  if (storyHours !== null && storyHours > 0) {
    facts.push({ iconName: "clock", label: t("drawer.statStory"), value: `~${Math.round(storyHours)} ${t("common.hoursShort")}`, numeric: true });
  }
  if (rating !== null && rating > 0) {
    facts.push({ iconName: "star", label: t("drawer.statReview"), value: `${Math.round(rating)} / 100`, numeric: true });
  }

  return `
    <section class="lib-split-detail" id="lib-split-detail" data-lib-item="${esc(s.appName)}" aria-label="${esc(s.title)}">
      <div class="lib-split-hero" data-card-art>
        ${
          heroSrc
            ? `<img class="lib-split-hero-img" src="${esc(heroSrc)}" alt="" decoding="async" />`
            : `<div class="lib-split-hero-fallback">${icon("gamepad-2", 44)}</div>`
        }
        <div class="lib-split-hero-scrim"></div>
        <div class="lib-split-hero-badges" data-badge-host>${libraryCardBadge(s)}</div>
        <div class="lib-split-hero-body">
          <div class="lib-split-eyebrow">
            <span class="lib-split-store-mark">${storeLogo(source, 14)}</span>
            <span>${esc(eyebrowParts.join(" · "))}</span>
          </div>
          <h2 class="lib-split-title">${esc(s.title)}</h2>
        </div>
        ${libraryDlBar(s.appName, dlProgress)}
      </div>

      <div class="lib-split-bar">
        <div class="lib-split-bar-left">
          <div class="lib-split-action" data-card-action>${epicActionButtons(s, "full", { primaryOnly: true })}</div>
          <div class="lib-split-metrics">
            <div class="lib-split-metric">
              <span class="lib-split-metric-label">${esc(t("lib.colPlaytime"))}</span>
              <span class="lib-split-metric-val tabular-nums" data-lib-playtime>${esc(playText)}</span>
            </div>
            ${
              installBytes > 0
                ? `<div class="lib-split-metric">
                    <span class="lib-split-metric-label">${esc(t("lib.colSize"))}</span>
                    <span class="lib-split-metric-val tabular-nums">${esc(fmtBytes(installBytes))}</span>
                  </div>`
                : ""
            }
          </div>
        </div>
        <div class="lib-split-bar-right">
          <button type="button" class="btn ghost icon-only${faved ? " faved" : ""}" data-act="epic-fav" data-id="${esc(s.appName)}" title="${esc(t("drawer.favTitle"))}" aria-label="${esc(t("drawer.favTitle"))}" aria-pressed="${faved}">${icon("heart", 15)}</button>
          <button type="button" class="btn ghost icon-only" data-act="manage-game-collections" data-id="${esc(s.appName)}" title="${esc(t("drawer.addCollection"))}" aria-label="${esc(t("drawer.addCollection"))}">${icon("folder", 15)}</button>
          <button type="button" class="btn ghost small lib-split-open-btn" data-act="epic-detail" data-id="${esc(s.appName)}">${icon("external", 14)}<span>${esc(t("lib.openGamePage"))}</span></button>
        </div>
      </div>

      <div class="lib-split-body">
        <div class="lib-split-main">
          <div class="lib-split-card">
            <div class="lib-split-card-head">
              <h3>${icon("info", 14)}<span>${esc(t("drawer.aboutGame"))}</span></h3>
            </div>
            <p class="lib-split-desc${descText ? "" : " is-empty"}">${esc(descText || t("drawer.noDescription"))}</p>
            ${
              genres.length > 0
                ? `<div class="lib-split-tags">${genres.map((g) => `<span class="lib-split-tag">${esc(formatGenreLabel(g))}</span>`).join("")}</div>`
                : ""
            }
          </div>

          <div class="lib-split-card">
            <div class="lib-split-card-head">
              <h3>${icon("layers", 14)}<span>${esc(t("lib.collections"))}</span></h3>
              <button type="button" class="lib-split-link-btn" data-act="manage-game-collections" data-id="${esc(s.appName)}">${icon("plus", 13)}<span>${esc(t("drawer.addCollection"))}</span></button>
            </div>
            ${
              cols.length > 0
                ? `<div class="lib-split-col-pills">
                    ${cols
                      .map((c) => {
                        const marker = c.emoji ? collectionMarker(c.emoji, 13) : icon(c.smart ? "sparkles" : "folder", 13);
                        return `<button type="button" class="lib-split-col-pill" data-act="select-col-filter" data-col-id="${esc(c.id)}">${marker}<span>${esc(c.name)}</span></button>`;
                      })
                      .join("")}
                  </div>`
                : `<p class="lib-split-muted">${esc(t("lib.groupUncategorized"))}</p>`
            }
          </div>
        </div>

        <div class="lib-split-aside">
          ${renderSplitAchievementsCard(s)}
          <div class="lib-split-card">
            <div class="lib-split-card-head">
              <h3>${icon("sliders", 14)}<span>${esc(t("lib.colStore"))}</span></h3>
            </div>
            <dl class="lib-split-facts">
              ${facts
                .map(
                  (f) => `<div class="lib-split-fact">
                    <dt>${icon(f.iconName, 13)}<span>${esc(f.label)}</span></dt>
                    <dd class="${f.numeric ? "tabular-nums" : ""}">${esc(f.value)}</dd>
                  </div>`,
                )
                .join("")}
            </dl>
          </div>
        </div>
      </div>
    </section>`;
}

/** Renders the complete Split master-detail workspace for the given visible games. */
export function renderSplitLibrary(visible: EpicSummary[]): string {
  lastVisible = visible;
  lastVisibleById = new Map(visible.map((s) => [s.appName, s]));
  const selected = resolveSelectedGame(visible);
  if (!selected) {
    return emptyState("gamepad-2", t("lib.noGames"), "");
  }
  const installedTitle = t("lib.splitInstalledOnly");
  return `
    <div class="lib-split" id="lib-split">
      <aside class="lib-split-nav" id="lib-split-nav" aria-label="${esc(t("nav.library"))}">
        <div class="lib-split-nav-head">
          <div class="lib-split-search-wrap">
            <span class="lib-split-search-icon">${icon("search", 13)}</span>
            <input id="lib-split-search" class="lib-split-search" type="text" value="${esc(S.splitSearchQuery)}" placeholder="${esc(t("lib.filterSearch"))}" autocomplete="off" spellcheck="false" aria-label="${esc(t("lib.searchLibrary"))}" />
            <button type="button" id="lib-split-clear" class="lib-split-search-clear" data-act="split-clear-search" title="${esc(t("col.clear"))}" aria-label="${esc(t("col.clear"))}"${S.splitSearchQuery ? "" : " hidden"}>${icon("x", 11)}</button>
          </div>
          <button type="button" class="lib-split-nav-btn${S.splitInstalledOnly ? " is-active" : ""}" data-act="split-toggle-installed" title="${esc(installedTitle)}" aria-label="${esc(installedTitle)}" aria-pressed="${S.splitInstalledOnly}">${icon("hard-drive", 14)}</button>
          <button type="button" class="lib-split-nav-btn" data-act="open-col-gallery" title="${esc(t("col.manageCollections"))}" aria-label="${esc(t("col.manageCollections"))}">${icon("layout-grid", 14)}</button>
        </div>
        <div class="lib-split-tree" id="lib-split-tree" role="tree" aria-label="${esc(t("nav.library"))}">
          ${renderSplitTreeBody(visible, selected.appName)}
        </div>
      </aside>
      ${renderSplitDetail(selected)}
    </div>`;
}

/** Switches the active game in the right-hand showcase without rebuilding the tree. */
export function selectSplitGame(appName: string): void {
  const s = lastVisibleById.get(appName) ?? summaryOf(appName);
  if (!s) return;
  S.splitSelectedAppName = s.appName;

  const tree = document.getElementById("lib-split-tree");
  if (tree) {
    tree.querySelectorAll<HTMLElement>(".lib-split-row-wrap.is-active").forEach((wrap) => {
      wrap.classList.remove("is-active");
      const btn = wrap.querySelector<HTMLElement>(".lib-split-row");
      btn?.classList.remove("is-active");
      btn?.setAttribute("aria-selected", "false");
    });
    const nextWrap = tree.querySelector<HTMLElement>(`.lib-split-row-wrap[data-split-row="${CSS.escape(s.appName)}"]`);
    if (nextWrap) {
      nextWrap.classList.add("is-active");
      const btn = nextWrap.querySelector<HTMLElement>(".lib-split-row");
      btn?.classList.add("is-active");
      btn?.setAttribute("aria-selected", "true");
    }
  }

  const detail = document.getElementById("lib-split-detail");
  if (detail) {
    detail.outerHTML = renderSplitDetail(s);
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
