/**
 * Actions behind the Series rows: save/pin a series as a smart collection, run
 * the manual IGDB "update series data" job and offer the snapshot / upgrade
 * paths for collections that mirror a series.
 *
 * Series detection itself is computed in `library/library-series.ts`; this
 * module turns the current series view into stored collections and wires the
 * sync job's progress into the rail.
 */

import { isCollectionPinned, toggleCollectionPin, MAX_PINNED_COLLECTIONS } from "../../core/collection-pins";
import type { CollectionRules } from "../../core/collection-rules";
import { askChoice } from "../../core/confirm-dialog";
import { syncLibrarySeriesData, type IgdbSyncProgress } from "../../core/game-ratings";
import { render } from "../../core/render";
import { canonicalGameTitle, summaryOf } from "../../core/selectors";
import { S, applyTabSort } from "../../core/state";
import { toast } from "../../core/toast";
import { epicSaveCollection } from "../../epic";
import type { GameCollection } from "../../epic-model";
import { t } from "../../i18n";
import { seriesMembership } from "../library/library-series";
import { resetCardChunk, syncPinnedCollectionTabs } from "../library/library-view";
import { loadEpicCollections } from "./collections-view";
import { updateSeriesSyncUi } from "./collections-rail";
import {
  collectionMemberGames,
  collectionNameTokens,
  isSmartStoredCollection,
  normalizeCollectionName,
  seriesUpgradeTarget,
  uniqueCollectionName,
} from "./collection-rule-facts";

/** Rule document that keeps a collection in step with a detected series. */
export function seriesRulesFor(seriesName: string): CollectionRules {
  return { v: 1, all: [{ field: "series", op: "any", values: [seriesName] }] };
}

/** Canonical identity of a library key, matching `collectionGames` dedupe. */
function canonicalIdentity(appName: string): string {
  const sum = summaryOf(appName);
  const title = sum?.originalTitle || sum?.title || "";
  return canonicalGameTitle(title) || `key:${appName.toLowerCase()}`;
}

interface ExistingMatch {
  col: GameCollection;
  present: number;
  missing: string[];
}

/**
 * Finds a hand-made collection that already represents this series: same name,
 * a shared name word ("Yakuza Series" vs "Yakuza: Like a Dragon"), a list made
 * only of series games (two or more), or a list that already holds at least 80%
 * of the series. Returns the strongest match.
 */
function findExistingSeriesCollection(seriesName: string, seriesGames: string[]): ExistingMatch | null {
  if (S.epicCollections.length === 0) return null;
  const canonical = seriesGames.map(canonicalIdentity);
  const seriesNameNorm = normalizeCollectionName(seriesName);
  const seriesWords = new Set(collectionNameTokens(seriesName));
  let best: ExistingMatch | null = null;
  let bestScore = 0;

  for (const col of S.epicCollections) {
    const smartCol = isSmartStoredCollection(col);
    const members = collectionMemberGames(col);
    if (members.length === 0) continue;
    const memberIds = new Set(members.map(canonicalIdentity));
    const present = canonical.filter((id) => memberIds.has(id)).length;
    const missing = seriesGames.filter((_, index) => !memberIds.has(canonical[index]));
    // Smart collections have no stored member list, so a partial overlap is
    // not a merge or upgrade target.
    if (smartCol && missing.length > 0) continue;
    const exact = normalizeCollectionName(col.name) === seriesNameNorm;
    const sharesWord = !exact && collectionNameTokens(col.name).some((word) => seriesWords.has(word));
    const subset = members.length >= 2 && present === members.length;
    const covered = present / canonical.length >= 0.8;
    const score = exact
      ? 4000
      : sharesWord
        ? 2000 + present
        : subset
          ? 1000 + members.length
          : covered
            ? 500 + present
            : 0;
    if (score > bestScore) {
      bestScore = score;
      best = { col, present, missing };
    }
  }
  return best;
}

function mergeAppNames(current: readonly string[], additions: readonly string[]): string[] {
  const seen = new Set(current.map((key) => key.toLowerCase()));
  const out = [...current];
  for (const key of additions) {
    const lower = key.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(key);
  }
  return out;
}

function pinCollection(id: string): boolean {
  if (isCollectionPinned(id)) return true;
  const result = toggleCollectionPin(id);
  if (result === "limit_reached") {
    toast(t("col.pinLimitReached", { max: MAX_PINNED_COLLECTIONS }), "err");
    return false;
  }
  return result === "pinned";
}

async function activateCollection(id: string, pinId?: string): Promise<void> {
  S.activeCollectionId = id;
  S.epicFilter = "all";
  applyTabSort();
  await loadEpicCollections();
  resetCardChunk();
  syncPinnedCollectionTabs(pinId);
  render();
}

/**
 * Saves the series as a smart series collection (rule field "series"), so new
 * games in the series join automatically. Pin also pins it to the library tabs.
 * An existing matching collection is offered as an auto-update target (manual
 * lists are converted in place), a merge target, or left alone for a separate
 * collection.
 */
export async function createCollectionFromSeries(seriesKey: string, pin: boolean): Promise<void> {
  const membership = seriesMembership(seriesKey);
  if (!membership) return;
  const group = membership.group;
  let targetId: string | null = null;
  let targetName = group.name;
  let mergedCount = 0;
  let upgraded = false;

  try {
    const existing = findExistingSeriesCollection(group.name, group.games);
    if (existing && existing.missing.length === 0) {
      const pinned = pin ? pinCollection(existing.col.id) : false;
      await activateCollection(existing.col.id, pinned ? existing.col.id : undefined);
      toast(
        pinned
          ? t("col.seriesPinned", { name: existing.col.name })
          : t("col.seriesAlreadyIn", { name: existing.col.name }),
        pinned ? "ok" : "",
      );
      return;
    }

    if (existing) {
      const manualExisting = !isSmartStoredCollection(existing.col);
      const options: Array<{ value: string; label: string; hint: string; primary?: boolean }> = [];
      if (manualExisting) {
        options.push({
          value: "upgrade",
          label: t("col.seriesUpgradeOption"),
          hint: t("col.seriesUpgradeOptionHint", { name: existing.col.name }),
          primary: true,
        });
        options.push({
          value: "merge",
          label: t("col.seriesMergeOption", { count: existing.missing.length }),
          hint: t("col.seriesMergeHint", { name: existing.col.name }),
        });
      }
      options.push({
        value: "new",
        label: t("col.seriesNewOption"),
        hint: t("col.seriesNewHint", { name: group.name }),
      });
      const choice = await askChoice({
        title: t("col.seriesExistsTitle", { name: existing.col.name }),
        body: t("col.seriesExistsBody", {
          name: existing.col.name,
          present: existing.present,
          missing: existing.missing.length,
        }),
        options,
        cancel: t("common.cancel"),
      });
      if (!choice) return;
      if (choice === "upgrade") {
        const saved = await epicSaveCollection(
          existing.col.name,
          [],
          existing.col.id,
          existing.col.emoji ?? "layers",
          "smart",
          seriesRulesFor(group.name),
          "series",
        );
        targetId = saved.id;
        targetName = saved.name;
        upgraded = true;
      } else if (choice === "merge") {
        const union = mergeAppNames(existing.col.app_names, existing.missing);
        const saved = await epicSaveCollection(existing.col.name, union, existing.col.id, existing.col.emoji ?? null);
        targetId = saved.id;
        targetName = saved.name;
        mergedCount = existing.missing.length;
      }
    }

    if (!targetId) {
      const saved = await epicSaveCollection(
        group.name,
        [],
        undefined,
        "layers",
        "smart",
        seriesRulesFor(group.name),
        "series",
      );
      targetId = saved.id;
      targetName = saved.name;
    }

    const pinned = pin ? pinCollection(targetId) : false;
    await activateCollection(targetId, pinned ? targetId : undefined);
    if (upgraded) {
      toast(t("col.seriesUpgraded", { name: targetName }), "ok");
    } else if (mergedCount > 0) {
      toast(t("col.seriesMerged", { count: mergedCount, name: targetName }), "ok");
    } else if (pin && pinned) {
      toast(t("col.seriesSavedPinned", { name: targetName }), "ok");
    } else {
      toast(t("col.saved", { name: targetName }), "ok");
    }
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
  }
}

/** Creates a manual snapshot of the series' current members for hand editing. */
export async function snapshotSeriesToManual(seriesKey: string): Promise<void> {
  const membership = seriesMembership(seriesKey);
  if (!membership) return;
  const group = membership.group;
  if (group.games.length === 0) {
    toast(t("col.snapshotEmpty"), "");
    return;
  }
  try {
    const name = uniqueCollectionName(t("col.snapshotName", { name: group.name }));
    const saved = await epicSaveCollection(name, group.games, undefined, "layers", "manual", null, "snapshot");
    toast(t("col.snapshotDone", { name: saved.name }), "ok");
    await activateCollection(saved.id);
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
  }
}

/**
 * Converts a hand-made collection that mirrors a detected series into a smart
 * series collection in place (same id, name, marker and pin).
 */
export async function upgradeManualCollectionToSeries(colId: string): Promise<void> {
  const col = S.epicCollections.find((c) => c.id === colId);
  if (!col) return;
  const group = seriesUpgradeTarget(col);
  if (!group) return;
  try {
    const saved = await epicSaveCollection(
      col.name,
      [],
      col.id,
      col.emoji ?? "layers",
      "smart",
      seriesRulesFor(group.name),
      "series",
    );
    toast(t("col.seriesUpgraded", { name: saved.name }), "ok");
    await activateCollection(saved.id);
  } catch (e) {
    toast(t("col.saveFailed", { msg: String(e) }), "err");
  }
}

let seriesSyncCancelled = false;

/** Runs the uncapped IGDB enrichment for every library game without an answer. */
export async function startSeriesSync(): Promise<void> {
  if (S.seriesSyncRunning) return;
  if (!S.igdbConfigured) {
    toast(t("col.seriesIgdbHint"), "");
    return;
  }
  if (S.offlineMode) {
    toast(t("col.seriesOffline"), "");
    return;
  }
  seriesSyncCancelled = false;
  S.seriesSyncRunning = true;
  S.seriesSyncDone = 0;
  S.seriesSyncTotal = 0;
  updateSeriesSyncUi();

  try {
    const outcome = await syncLibrarySeriesData(
      (progress: IgdbSyncProgress) => {
        S.seriesSyncDone = progress.done;
        S.seriesSyncTotal = progress.total;
        updateSeriesSyncUi();
      },
      () => seriesSyncCancelled,
    );
    S.seriesSyncRunning = false;
    updateSeriesSyncUi();
    if (outcome.unavailable) {
      toast(S.offlineMode ? t("col.seriesOffline") : t("col.seriesIgdbHint"), "");
    } else if (outcome.failed) {
      toast(t("col.seriesUpdateFailed"), "err");
    } else if (outcome.stopped) {
      toast(t("col.seriesUpdateStopped"), "");
    } else if (outcome.total === 0) {
      toast(t("col.seriesUpToDate"), "");
    } else {
      toast(t("col.seriesUpdateDone", { count: outcome.done }), "ok");
    }
    if (S.view === "library") render();
  } catch (e) {
    S.seriesSyncRunning = false;
    updateSeriesSyncUi();
    toast(t("col.seriesUpdateFailedWith", { msg: String(e) }), "err");
  }
}

/** Stops the running sync after the current request; fetched answers stay cached. */
export function cancelSeriesSync(): void {
  if (S.seriesSyncRunning) seriesSyncCancelled = true;
}
