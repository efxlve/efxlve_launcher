/**
 * Persistent card summaries for the achievement sources that answer per game.
 *
 * Epic, GOG, Steam and Ubisoft keep their sets on disk, so the bulk pass can
 * rebuild their counts at boot. EA, the EOS/Steam definition reader and Xbox
 * answer only when asked, which used to leave those covers blank until the
 * idle pass reached them. Keep the last real answer here so the first paint
 * already shows a count; the live maps stay authoritative and overwrite it as
 * soon as a fresh answer lands.
 *
 * Rows are stored without the launcher's local edits. The display map gets the
 * current deltas folded in when it is read, so an edit is never applied twice.
 */

import type { EpicAchievementSummary } from "../epic";
import { applyAchievementEditsToSummary } from "./achievement-edits";
import { ACH_SUMMARY_CACHE_KEY } from "./constants";
import { S } from "./state";

/**
 * localStorage is a hard, per-origin quota (commonly about 5 MB, counted in
 * UTF-16) and a failed write stores nothing at all. Keep the payload under a
 * character budget instead of an arbitrary row count: a 10k-game library still
 * fits, and the budget leaves room for the launcher's other keys. Xbox answers
 * totals without progress until the paged pass, so a trimmed row makes the
 * cover start at 0/N on every launch.
 */
const CACHE_MAX_CHARS = 2_500_000;
const SAVE_DELAY_MS = 1_200;

/** Raw rows: the store answer before any local achievement edit. */
let rows: Record<string, EpicAchievementSummary> | null = null;
let loadDone = false;
let saveTimer = 0;
let pagehideBound = false;

function bindFlush(): void {
  if (pagehideBound || typeof window === "undefined") return;
  pagehideBound = true;
  window.addEventListener("pagehide", flushAchievementSummaryCache);
}

/**
 * Reads the last snapshot and folds the current edits into the lookup map.
 * Called before the first library paint; a damaged cache is ignored.
 */
export function loadCachedAchievementSummaries(): void {
  if (loadDone) return;
  loadDone = true;
  bindFlush();
  try {
    const raw = localStorage.getItem(ACH_SUMMARY_CACHE_KEY);
    if (!raw) {
      rows = {};
      return;
    }
    const parsed = JSON.parse(raw) as { rows?: unknown };
    const source = parsed && typeof parsed === "object" ? parsed.rows : null;
    if (!source || typeof source !== "object") {
      rows = {};
      return;
    }
    const clean: Record<string, EpicAchievementSummary> = {};
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (!key || !value || typeof value !== "object") continue;
      const row = value as EpicAchievementSummary;
      if (!row.supported || (row.total_achievements ?? 0) <= 0) continue;
      clean[key] = {
        ...row,
        app_name: row.app_name || key,
        progress_known: row.progress_known !== false,
      };
    }
    rows = clean;
    refreshCachedAchievementSummaries();
  } catch {
    rows = {};
  }
}

/**
 * Keeps the last real answer for one game. Failures and metadata-only rows are
 * not stored: they would hide a better previous answer on the next launch.
 */
export function rememberAchievementSummary(
  appName: string,
  summary: EpicAchievementSummary,
): void {
  if (!appName || !summary.supported || (summary.total_achievements ?? 0) <= 0) return;
  if (summary.progress_known === false) return;
  const store = ensureRows();
  store[appName] = {
    ...summary,
    app_name: summary.app_name || appName,
    progress_known: true,
  };
  S.cachedAchSummaries[appName] = applyAchievementEditsToSummary(appName, store[appName]);
  scheduleSave();
}

/** Rebuilds the lookup map after a local achievement edit changes or is dropped. */
export function refreshCachedAchievementSummaries(): void {
  if (!rows) return;
  const next: Record<string, EpicAchievementSummary> = {};
  for (const [key, summary] of Object.entries(rows)) {
    next[key] = applyAchievementEditsToSummary(key, summary);
  }
  S.cachedAchSummaries = next;
}

/** Drops the rows that belong to one store, e.g. GOG on an account switch. */
export function clearAchievementSummaryCacheFor(prefix: string): void {
  const store = ensureRows();
  let changed = false;
  for (const key of Object.keys(store)) {
    if (!key.startsWith(prefix)) continue;
    delete store[key];
    delete S.cachedAchSummaries[key];
    changed = true;
  }
  if (changed) {
    scheduleSave();
  }
}

/** Drops every row; account switches and companion unlinks call this. */
export function clearAchievementSummaryCache(): void {
  if (saveTimer) {
    if (typeof window !== "undefined") window.clearTimeout(saveTimer);
    saveTimer = 0;
  }
  rows = {};
  loadDone = true;
  S.cachedAchSummaries = {};
  try {
    localStorage.removeItem(ACH_SUMMARY_CACHE_KEY);
  } catch {
    // Storage unavailable: the cache is optional.
  }
}

/**
 * Drops the Epic account's rows but keeps GOG, Steam and companion answers.
 * An Epic sign-out or switch must not empty every other store's card cache.
 */
export function clearEpicAchievementSummaryCache(): void {
  const store = ensureRows();
  let changed = false;
  for (const key of Object.keys(store)) {
    // Epic app names carry no `store::` prefix; GOG may also keep a bare id
    // beside its prefixed row, so dropping the bare copy is harmless.
    if (key.includes("::")) continue;
    delete store[key];
    delete S.cachedAchSummaries[key];
    changed = true;
  }
  if (changed) scheduleSave();
}

/** Serialized size of one snapshot, in characters. */
function snapshotSize(store: Record<string, EpicAchievementSummary>): number {
  return JSON.stringify({ savedAt: 0, rows: store }).length;
}

/**
 * Keeps the newest rows under the character budget. Object insertion order is
 * the age order here; older rows are dropped first when the library is larger
 * than localStorage can hold.
 */
function trimToBudget(
  store: Record<string, EpicAchievementSummary>,
  budget: number,
): Record<string, EpicAchievementSummary> {
  if (snapshotSize(store) <= budget) return store;
  const kept = { ...store };
  let keys = Object.keys(kept);
  while (keys.length > 0 && snapshotSize(kept) > budget) {
    // A tenth at a time keeps the repeated stringify count low.
    const drop = Math.max(1, Math.ceil(keys.length / 10));
    for (const key of keys.slice(0, drop)) delete kept[key];
    keys = Object.keys(kept);
  }
  return kept;
}

export function flushAchievementSummaryCache(): void {
  if (!rows) return;
  // The budget is a best guess; the browser's real quota can be lower (private
  // mode, other keys). On a rejected write, halve the snapshot and retry until
  // it fits instead of leaving the previous snapshot stale forever.
  let snapshot = trimToBudget(rows, CACHE_MAX_CHARS);
  for (;;) {
    try {
      localStorage.setItem(
        ACH_SUMMARY_CACHE_KEY,
        JSON.stringify({ savedAt: Date.now(), rows: snapshot }),
      );
      return;
    } catch {
      const keys = Object.keys(snapshot);
      if (keys.length === 0) return;
      const drop = Math.max(1, Math.ceil(keys.length / 2));
      snapshot = { ...snapshot };
      for (const key of keys.slice(0, drop)) delete snapshot[key];
    }
  }
}

function ensureRows(): Record<string, EpicAchievementSummary> {
  if (!loadDone) loadCachedAchievementSummaries();
  if (!rows) rows = {};
  return rows;
}

function scheduleSave(): void {
  if (typeof window === "undefined") {
    flushAchievementSummaryCache();
    return;
  }
  if (saveTimer) return;
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    flushAchievementSummaryCache();
  }, SAVE_DELAY_MS);
}

/** Used by callers that receive a full achievement answer; kept beside the store. */
export function achievementSummaryFrom(
  appName: string,
  data: {
    user_unlocked: number;
    total_achievements: number;
    user_xp: number;
    total_xp: number;
    is_platinum: boolean;
    is_mythic?: boolean;
    base_achievements?: number;
    base_unlocked?: number;
    progress_known?: boolean;
  },
): EpicAchievementSummary {
  return {
    app_name: appName,
    user_unlocked: data.user_unlocked,
    total_achievements: data.total_achievements,
    user_xp: data.user_xp,
    total_xp: data.total_xp,
    is_platinum: data.is_platinum,
    is_mythic: data.is_mythic,
    base_achievements: data.base_achievements,
    base_unlocked: data.base_unlocked,
    supported: (data.total_achievements ?? 0) > 0,
    progress_known: data.progress_known !== false,
  };
}
