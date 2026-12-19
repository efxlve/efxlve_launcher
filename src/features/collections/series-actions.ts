/**
 * Actions behind the Series rows: save/pin a series as a real collection and
 * run the manual IGDB "update series data" job.
 *
 * Series detection itself is computed in `library/library-series.ts`; this
 * module only turns the current series view into stored collections and wires
 * the sync job's progress into the rail.
 */

import { isCollectionPinned, toggleCollectionPin, MAX_PINNED_COLLECTIONS } from "../../core/collection-pins";
import { askChoice } from "../../core/confirm-dialog";
import { syncLibrarySeriesData, type IgdbSyncProgress } from "../../core/game-ratings";
import { collectionGames } from "../../core/game-collections";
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

const GENERIC_NAME_WORDS = new Set([
  "series", "collection", "collections", "games", "game", "the", "of", "and",
  "trilogy", "saga", "pack", "bundle", "franchise",
]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !GENERIC_NAME_WORDS.has(word));
}

function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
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
  const seriesNameNorm = normalizedName(seriesName);
  const seriesWords = new Set(nameTokens(seriesName));
  let best: ExistingMatch | null = null;
  let bestScore = 0;

  for (const col of S.epicCollections) {
    const members = collectionGames(col);
    if (members.length === 0) continue;
    const memberIds = new Set(members.map(canonicalIdentity));
    const present = canonical.filter((id) => memberIds.has(id)).length;
    const missing = seriesGames.filter((_, index) => !memberIds.has(canonical[index]));
    const exact = normalizedName(col.name) === seriesNameNorm;
    const sharesWord = !exact && nameTokens(col.name).some((word) => seriesWords.has(word));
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
 * Saves the series as a collection from its current members. Pin also pins it
 * to the library tabs. An existing matching collection is offered as the merge
 * target instead of being duplicated.
 */
export async function createCollectionFromSeries(seriesKey: string, pin: boolean): Promise<void> {
  const membership = seriesMembership(seriesKey);
  if (!membership) return;
  const group = membership.group;
  let targetId: string | null = null;
  let targetName = group.name;
  let mergedCount = 0;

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
      const choice = await askChoice({
        title: t("col.seriesExistsTitle", { name: existing.col.name }),
        body: t("col.seriesExistsBody", {
          name: existing.col.name,
          present: existing.present,
          missing: existing.missing.length,
        }),
        options: [
          {
            value: "merge",
            label: t("col.seriesMergeOption", { count: existing.missing.length }),
            hint: t("col.seriesMergeHint", { name: existing.col.name }),
            primary: true,
          },
          {
            value: "new",
            label: t("col.seriesNewOption"),
            hint: t("col.seriesNewHint", { name: group.name }),
          },
        ],
        cancel: t("common.cancel"),
      });
      if (!choice) return;
      if (choice === "merge") {
        const union = mergeAppNames(existing.col.app_names, existing.missing);
        const saved = await epicSaveCollection(existing.col.name, union, existing.col.id, existing.col.emoji ?? null);
        targetId = saved.id;
        targetName = saved.name;
        mergedCount = existing.missing.length;
      }
    }

    if (!targetId) {
      const saved = await epicSaveCollection(group.name, group.games, undefined, "layers");
      targetId = saved.id;
      targetName = saved.name;
    }

    const pinned = pin ? pinCollection(targetId) : false;
    await activateCollection(targetId, pinned ? targetId : undefined);
    if (mergedCount > 0) {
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
