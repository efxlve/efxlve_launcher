/**
 * Per-view library ordering preferences.
 *
 * Every library tab (All, Installed, Favorites, ...) and every collection
 * remembers its own sort order and grouping mode. The storage shape is a map
 * from view key to the fields the player has chosen:
 *
 *   { "tab:all": { "sort": "alpha", "groupBy": "letter" }, "col:abc": { ... } }
 *
 * Views without an explicit entry fall back to built-in defaults:
 *   - All: Title (A-Z) grouped by letter.
 *   - Installed: Recently played, no grouping.
 *   - A collection named "Plan to Play": Shortest story (HowLongToBeat).
 *   - Everything else: Recently played, no grouping.
 *
 * An explicit legacy per-tab sort entry and the retired global grouping key
 * are read as upgrade fallbacks for the matching view, so a player who had
 * already chosen something keeps it; the built-in defaults apply otherwise.
 */

import { LIB_GROUP_BY_KEY, SORT_TABS_KEY, type SortTab } from "./constants";
import type { EpicFilter, EpicSort, LibGroupBy } from "./types";

export const LIB_VIEW_PREFS_KEY = "efxlve-lib-view-prefs";

export const EPIC_SORTS: readonly EpicSort[] = [
  "alpha",
  "alphaDesc",
  "series",
  "genre",
  "yearNew",
  "yearOld",
  "rating",
  "recent",
  "played",
  "storyShort",
  "storyLong",
  "achievements",
  "installed",
];

export const LIB_GROUP_MODES: readonly LibGroupBy[] = [
  "none",
  "letter",
  "status",
  "rating",
  "year",
  "store",
  "playtime",
  "genre",
];

export interface LibraryViewPrefs {
  sort?: EpicSort;
  groupBy?: LibGroupBy;
}

export type LibraryViewPrefsMap = Record<string, LibraryViewPrefs>;

/** Accepts a stored sort value; retired ids (`platinum`) fold into their replacement. */
export function normalizeEpicSortValue(raw: unknown): EpicSort | null {
  if (typeof raw !== "string") return null;
  if ((EPIC_SORTS as readonly string[]).includes(raw)) return raw as EpicSort;
  if (raw === "platinum") return "achievements";
  return null;
}

export function normalizeLibGroupByValue(raw: unknown): LibGroupBy | null {
  if (typeof raw === "string" && (LIB_GROUP_MODES as readonly string[]).includes(raw)) {
    return raw as LibGroupBy;
  }
  return null;
}

/** Storage key for the active library tab or collection. */
export function libraryViewKey(filter: EpicFilter, collectionId: string | null): string {
  if (filter === "installed") return "tab:installed";
  if (filter === "platinum") return "tab:platinum";
  if (filter === "updates") return "tab:updates";
  if (collectionId === "fav") return "tab:fav";
  if (collectionId && collectionId !== "all") return `col:${collectionId}`;
  return "tab:all";
}

/** Legacy tab bucket that owns a view key (collections share `collections`). */
export function sortTabOfViewKey(viewKey: string): SortTab {
  if (viewKey.startsWith("tab:")) {
    const tab = viewKey.slice(4);
    if (tab === "all" || tab === "installed" || tab === "fav" || tab === "platinum" || tab === "updates") {
      return tab;
    }
  }
  return "collections";
}

/** Normalized collection names for the "Plan to Play" backlog in shipped locales. */
const PLAN_TO_PLAY_PHRASES = [
  "plan to play",
  "plan to play games",
  "в планах играть",
  "в планах",
  "oynamayı planladıklarım",
  "oynamayı planlıyorum",
  "plan zu spielen",
  "plan para jugar",
  "prévu de jouer",
  "planejo jogar",
  "planuję zagrać",
  "in programma di giocare",
  "pianificato di giocare",
];

function normalizeCollectionKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ");
}

/**
 * True when a collection is the player's "Plan to Play" backlog. Both the id
 * (slug of the name) and the display name are checked, with the common
 * localized names so a Russian "В планах играть" or Turkish backlog matches
 * before collections have finished loading.
 */
export function isPlanToPlayCollection(collectionId: string, name = ""): boolean {
  for (const raw of [collectionId, name]) {
    const normalized = normalizeCollectionKey(raw);
    if (!normalized) continue;
    if (
      PLAN_TO_PLAY_PHRASES.some(
        (phrase) => normalized === phrase || normalized.startsWith(`${phrase} `),
      )
    ) {
      return true;
    }
  }
  return false;
}

/** Built-in sort order for a view without an explicit choice. */
export function defaultLibrarySort(viewKey: string, collectionName = ""): EpicSort {
  if (viewKey === "tab:all") return "alpha";
  if (viewKey.startsWith("col:") && isPlanToPlayCollection(viewKey.slice(4), collectionName)) {
    return "storyShort";
  }
  return "recent";
}

/** Built-in grouping for a view without an explicit choice. */
export function defaultLibraryGroupBy(viewKey: string): LibGroupBy {
  return viewKey === "tab:all" ? "letter" : "none";
}

/** Validated view preferences map; malformed entries are dropped, never fatal. */
export function loadLibraryViewPrefs(): LibraryViewPrefsMap {
  const out: LibraryViewPrefsMap = {};
  try {
    const raw = JSON.parse(localStorage.getItem(LIB_VIEW_PREFS_KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const entry = value as Record<string, unknown>;
      const prefs: LibraryViewPrefs = {};
      const sort = normalizeEpicSortValue(entry.sort);
      const groupBy = normalizeLibGroupByValue(entry.groupBy);
      if (sort) prefs.sort = sort;
      if (groupBy) prefs.groupBy = groupBy;
      if (prefs.sort || prefs.groupBy) out[key] = prefs;
    }
  } catch {
    // A corrupt map behaves like a fresh install.
  }
  return out;
}

/** Persists one view's changed fields and merges them into the stored map. */
export function saveLibraryViewPref(viewKey: string, patch: LibraryViewPrefs): void {
  try {
    const stored = loadLibraryViewPrefs();
    const next: LibraryViewPrefs = { ...stored[viewKey], ...patch };
    if (next.sort) stored[viewKey] = { ...next, sort: next.sort };
    else if (next.groupBy) stored[viewKey] = { groupBy: next.groupBy };
    localStorage.setItem(LIB_VIEW_PREFS_KEY, JSON.stringify(stored));
  } catch {
    // Storage is best-effort; the in-memory map still applies this session.
  }
}

/** Explicit legacy per-tab sort entry (written by older builds). */
function legacyTabSort(tab: SortTab): EpicSort | null {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_TABS_KEY) ?? "{}") as Record<string, unknown>;
    return normalizeEpicSortValue(raw[tab]);
  } catch {
    return null;
  }
}

/**
 * Sort order for a view: explicit choice, upgrade fallback, then the built-in
 * default. The retired single `efxlve-sort` value is intentionally ignored:
 * older builds wrote it from every tab, so it never proved an All choice and
 * would otherwise hide the A-Z letter default.
 */
export function resolveLibraryViewSort(
  viewKey: string,
  prefs: LibraryViewPrefsMap,
  collectionName = "",
): EpicSort {
  const explicit = prefs[viewKey]?.sort;
  if (explicit) return explicit;
  if (viewKey.startsWith("tab:")) {
    const legacy = legacyTabSort(sortTabOfViewKey(viewKey));
    if (legacy) return legacy;
  }
  return defaultLibrarySort(viewKey, collectionName);
}

/** The retired global grouping value, written by older builds for every view. */
function legacyGlobalGroupBy(): LibGroupBy | null {
  try {
    return normalizeLibGroupByValue(localStorage.getItem(LIB_GROUP_BY_KEY));
  } catch {
    return null;
  }
}

/** Grouping mode for a view: explicit choice, upgrade fallback for All, then default. */
export function resolveLibraryViewGroupBy(viewKey: string, prefs: LibraryViewPrefsMap): LibGroupBy {
  const explicit = prefs[viewKey]?.groupBy;
  if (explicit) return explicit;
  if (viewKey === "tab:all") {
    return legacyGlobalGroupBy() ?? defaultLibraryGroupBy(viewKey);
  }
  return defaultLibraryGroupBy(viewKey);
}
