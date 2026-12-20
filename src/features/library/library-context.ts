/**
 * The slim library context strip.
 *
 * Replaces the old active-collection banner and separate filter-chip row with
 * one flat line: the active lens (collection, smart list, series, progress
 * filter) on the left with its rule chips and counts, the active advanced
 * filter chips next to it, and the contextual actions on the right.
 */

import { collectionMarker, isCollectionIcon } from "../../core/collection-icons";
import { icon, type IconName } from "../../core/icons";
import { seriesKeyFromCollectionId } from "../../core/series";
import { achSummaryOf } from "../../core/game-view";
import { libraryPlaytime, summaryOf, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { esc, fmtPlaytime } from "../../core/utils";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import {
  collectionMemberGames,
  collectionRulesOf,
  isSmartStoredCollection,
  seriesUpgradeTarget,
} from "../collections/collection-rule-facts";
import { describeCollectionRules } from "../collections/collection-rule-text";
import { seriesMembership } from "./library-series";
import { libFiltersActiveCount, renderActiveFilterChips } from "./library-filters";
import { isSmartCollection, smartCollection } from "./smart-collections";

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

interface ContextLens {
  html: string;
  actions: string;
}

function countMembers(apps: readonly string[]): {
  total: number;
  installed: number;
  seconds: number;
  achUnlocked: number;
  achTotal: number;
} {
  let installed = 0;
  let seconds = 0;
  let achUnlocked = 0;
  let achTotal = 0;
  for (let i = 0; i < apps.length; i++) {
    const appName = apps[i];
    const summary = summaryOf(appName);
    if (!summary) continue;
    if (summary.installed) installed++;
    seconds += libraryPlaytime(summary).seconds;
    const ach = achSummaryOf(appName);
    if (ach?.supported && ach.total_achievements > 0) {
      achTotal += ach.total_achievements;
      if (ach.progress_known !== false) {
        achUnlocked += Math.min(Math.max(ach.user_unlocked ?? 0, 0), ach.total_achievements);
      }
    }
  }
  return { total: apps.length, installed, seconds, achUnlocked, achTotal };
}

function renderLens(): ContextLens | null {
  if (!S.activeCollectionId) return null;
  const builtinSmart = isSmartCollection(S.activeCollectionId);
  const seriesKey = seriesKeyFromCollectionId(S.activeCollectionId);
  const activeSeries = seriesKey ? seriesMembership(seriesKey) : null;
  const storedCol = !builtinSmart && !activeSeries
    ? S.epicCollections.find((collection) => collection.id === S.activeCollectionId)
    : null;
  const smartStored = storedCol && isSmartStoredCollection(storedCol) ? storedCol : null;
  const manualCol = storedCol && !smartStored ? storedCol : null;
  const activeSmart = builtinSmart ? smartCollection(S.activeCollectionId) : undefined;
  if (!storedCol && !activeSmart && !activeSeries) return null;

  const title = storedCol
    ? storedCol.name
    : activeSeries
      ? activeSeries.group.name
      : activeSmart
        ? activeSmart.label()
        : "";
  const iconHtml = manualCol
    ? collectionMarker(manualCol.emoji, 16)
    : smartStored
      ? (isCollectionIcon(smartStored.emoji) ? collectionMarker(smartStored.emoji, 16) : icon("sparkles", 16))
      : activeSeries
        ? icon("clapperboard", 16)
        : activeSmart
          ? icon(smartIcon(activeSmart.id), 16)
          : icon("layers", 16);

  let counts: ReturnType<typeof countMembers>;
  if (storedCol) {
    counts = countMembers(collectionMemberGames(storedCol));
  } else if (activeSeries) {
    counts = countMembers(activeSeries.group.games);
  } else {
    const list = uniqueStoreSummaries().filter((summary) => activeSmart?.test(summary));
    counts = countMembers(list.map((summary: EpicSummary) => summary.appName));
  }

  // A rule that only names the collection itself ("Series: Spider-Man" on the
  // "Spider-Man" collection) repeats the title; drop the chip entirely.
  const ruleTexts = smartStored
    ? describeCollectionRules(collectionRulesOf(smartStored)).filter((text) => {
        const sep = text.indexOf(": ");
        return sep <= 0 || text.slice(sep + 2).trim().toLowerCase() !== title.trim().toLowerCase();
      })
    : [];
  const upgradeGroup = manualCol ? seriesUpgradeTarget(manualCol) : null;
  const playtime = counts.seconds > 0 ? fmtPlaytime(counts.seconds) : "";

  // The header already shows the visible count ("X of Y games") and the rail /
  // pinned chip own the collection's identity; the strip adds a compact
  // installed count, achievement progress (earned / total), playtime and
  // non-redundant rule chips.

  // The marker + title are already visible on the active rail row or pinned
  // nav-strip chip; repeating them here is noise. Split hides the nav strip, so
  // its context strip keeps the title unless the rail is pinned. Below 1100 px
  // the pinned rail becomes a drawer, so the title is no longer on screen.
  const narrowViewport = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 1100px)").matches;
  const railVisible = !S.colRailCollapsed && S.epicViewMode !== "split" && !narrowViewport;
  const chipVisible = S.colRailCollapsed && S.epicViewMode !== "split"
    && Boolean(storedCol && S.pinnedCollections.has(storedCol.id));
  const titleShownElsewhere = railVisible || chipVisible;

  const info = `
    <div class="lib-context-lens">
      ${titleShownElsewhere ? "" : `<span class="lib-context-icon">${iconHtml}</span>
      <span class="lib-context-title" title="${esc(title)}">${esc(title)}</span>`}
      <span class="lib-context-meta tabular-nums">
        <span class="lib-context-stat">${icon("hard-drive", 13)}<span>${esc(`${counts.installed} / ${counts.total} ${t("common.installed")}`)}</span></span>
        ${counts.achTotal > 0 ? `<span class="lib-context-stat lib-context-ach" title="${esc(`${counts.achUnlocked} / ${counts.achTotal} ${t("col.fieldAchievements")}`)}">${icon("trophy", 13)}<span>${counts.achUnlocked} / ${counts.achTotal}</span></span>` : ""}
        ${playtime ? `<span class="lib-context-stat">${icon("clock", 13)}<span>${esc(playtime)}</span></span>` : ""}
      </span>
      ${ruleTexts.length > 0 ? `<span class="lib-context-rules">${ruleTexts.map((text) => `<span class="lib-context-rule">${esc(text)}</span>`).join("")}</span>` : ""}
    </div>`;

  const actions: string[] = [];
  if (storedCol) {
    const pinned = S.pinnedCollections.has(storedCol.id);
    const pinTitle = pinned ? t("col.unpinFromTabs") : t("col.pinToTabs");
    actions.push(`<button type="button" class="btn ghost small lib-context-btn lib-col-banner-pin${pinned ? " is-pinned" : ""}" data-act="toggle-pinned-collection" data-col-id="${esc(storedCol.id)}" title="${esc(pinTitle)}" aria-pressed="${pinned}">
      <span class="lib-col-banner-pin-icon">${icon("pin", 13)}</span><span class="lib-context-btn-label lib-col-banner-pin-text">${esc(pinTitle)}</span>
    </button>`);
    actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="edit-collection" data-col-id="${esc(storedCol.id)}" title="${esc(t("col.edit"))}">
      ${icon(smartStored ? "sparkles" : "settings", 13)}<span class="lib-context-btn-label">${esc(t("col.edit"))}</span>
    </button>`);
    if (smartStored) {
      actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="snapshot-smart-collection" data-col-id="${esc(smartStored.id)}" title="${esc(t("col.snapshotHint"))}">
        ${icon("copy", 13)}<span class="lib-context-btn-label">${esc(t("col.snapshot"))}</span>
      </button>`);
    }
    if (manualCol && upgradeGroup) {
      actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="series-upgrade" data-col-id="${esc(manualCol.id)}" title="${esc(t("col.seriesUpgradeHint", { name: upgradeGroup.name }))}">
        ${icon("sparkles", 13)}<span class="lib-context-btn-label">${esc(t("col.seriesAutoUpdate"))}</span>
      </button>`);
    }
  } else if (activeSmart) {
    actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="snapshot-smart-collection" data-col-id="${esc(activeSmart.id)}" title="${esc(t("col.snapshotHint"))}">
      ${icon("copy", 13)}<span class="lib-context-btn-label">${esc(t("col.snapshot"))}</span>
    </button>`);
  } else if (activeSeries) {
    const key = activeSeries.group.key;
    actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="series-save" data-series="${esc(key)}" title="${esc(t("col.seriesSaveHint"))}">
      ${icon("plus", 13)}<span class="lib-context-btn-label">${esc(t("col.seriesSave"))}</span>
    </button>`);
    actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="series-pin" data-series="${esc(key)}" title="${esc(t("col.seriesPinHint"))}">
      ${icon("pin", 13)}<span class="lib-context-btn-label">${esc(t("col.seriesPin"))}</span>
    </button>`);
    actions.push(`<button type="button" class="btn ghost small lib-context-btn" data-act="series-snapshot" data-series="${esc(key)}" title="${esc(t("col.snapshotHint"))}">
      ${icon("copy", 13)}<span class="lib-context-btn-label">${esc(t("col.snapshot"))}</span>
    </button>`);
  }
  actions.push(`<button type="button" class="btn ghost small icon-only lib-context-close" data-act="select-col-filter" data-col-id="all" title="${esc(t("col.clearView"))}" aria-label="${esc(t("col.clearView"))}">
    ${icon("x", 14)}
  </button>`);

  return { html: info, actions: actions.join("") };
}

function renderFiltersBlock(hasLens: boolean): string {
  const count = libFiltersActiveCount();
  if (count === 0) return "";
  const chips = renderActiveFilterChips();
  return `
    <div class="lib-context-filters">
      ${hasLens ? `<span class="lib-context-sep" aria-hidden="true"></span>` : `<span class="lib-context-filters-label">${icon("sliders", 13)}<span>${esc(t("lib.filters"))}</span></span>`}
      <div class="lib-context-chips">${chips}</div>
      <button type="button" class="lib-context-link" data-act="lib-filter-clear">${icon("refresh", 12)}<span>${esc(t("lib.filterClear"))}</span></button>
      <button type="button" class="lib-context-link" data-act="save-filters-as-collection" title="${esc(t("col.saveFiltersHint"))}">${icon("sparkles", 12)}<span>${esc(t("col.saveFilters"))}</span></button>
    </div>`;
}

/** Active lens + active advanced filters, or "" when the library is unfiltered. */
export function renderLibraryContext(): string {
  const lens = renderLens();
  const filters = renderFiltersBlock(Boolean(lens));
  if (!lens && !filters) return "";
  return `
    <div class="lib-context${lens ? "" : " is-filters-only"}" id="lib-context">
      <div class="lib-context-main">
        ${lens ? lens.html : ""}
        ${filters}
      </div>
      ${lens ? `<div class="lib-context-actions">${lens.actions}</div>` : ""}
    </div>`;
}
