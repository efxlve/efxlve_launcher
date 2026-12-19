/**
 * Series grouping wired to live library state.
 *
 * `uniqueStoreSummaries()` is already deduplicated per game and prefers the
 * installed copy, so each series lists one entry per owned title. Results are
 * memoised by `libraryDataRev`, which is bumped whenever IGDB data, library
 * membership or custom sort titles change.
 */

import { cachedReleaseYearOf, cachedSeriesOf, hasIgdbData } from "../../core/game-ratings";
import {
  groupLibrarySeries,
  seriesCollectionId,
  seriesKeyFromCollectionId,
  type SeriesEntry,
  type SeriesGroup,
} from "../../core/series";
import { canonicalGameTitle, storeKeysForTitle, summaryOf, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { customSortNameOf } from "./sort-name";

let seriesRev = -1;
let seriesCache: SeriesGroup[] = [];

/** All detected series (two or more owned games), largest first. */
export function librarySeriesGroups(): readonly SeriesGroup[] {
  if (seriesRev === S.libraryDataRev) return seriesCache;
  const entries: SeriesEntry[] = uniqueStoreSummaries().map((s) => ({
    appName: s.appName,
    title: s.title,
    series: cachedSeriesOf(s.appName, s.title),
    customSort: customSortNameOf(s.appName, s.title),
    releaseYear: cachedReleaseYearOf(s.appName, s.title) ?? (typeof s.releaseYear === "number" ? s.releaseYear : null),
  }));
  seriesRev = S.libraryDataRev;
  seriesCache = groupLibrarySeries(entries);
  return seriesCache;
}

export function seriesGroupByKey(key: string): SeriesGroup | undefined {
  if (!key) return undefined;
  return librarySeriesGroups().find((group) => group.key === key);
}

/** Series selected through the virtual `series:<slug>` collection id, if any. */
export function activeSeriesGroup(): SeriesGroup | undefined {
  return seriesGroupByKey(seriesKeyFromCollectionId(S.activeCollectionId));
}

export interface SeriesMembership {
  group: SeriesGroup;
  /** Virtual collection id (`series:<slug>`). */
  id: string;
  /** Lower-cased library keys for every store copy of every member. */
  keys: Set<string>;
  /** Canonical titles, matched with originalTitle first like manual collections. */
  titles: Set<string>;
}

let membershipRev = -1;
let membershipCache = new Map<string, SeriesMembership>();

/** Membership sets for one series, or null when no such series exists. */
export function seriesMembership(key: string): SeriesMembership | null {
  const group = seriesGroupByKey(key);
  if (!group) return null;
  if (membershipRev !== S.libraryDataRev) {
    membershipRev = S.libraryDataRev;
    membershipCache = new Map();
  }
  const cached = membershipCache.get(group.key);
  if (cached) return cached;
  const keys = new Set<string>();
  const titles = new Set<string>();
  for (const appName of group.games) {
    keys.add(appName.toLowerCase());
    const sum = summaryOf(appName);
    const title = sum?.originalTitle || sum?.title || "";
    if (title) {
      for (const sibling of storeKeysForTitle(title)) keys.add(sibling.toLowerCase());
    }
    for (const raw of [sum?.title, sum?.originalTitle]) {
      const canon = raw ? canonicalGameTitle(raw) : "";
      if (canon) titles.add(canon);
    }
  }
  const membership: SeriesMembership = { group, id: seriesCollectionId(group.key), keys, titles };
  membershipCache.set(group.key, membership);
  return membership;
}

/** True when a library row belongs to the series (through any store copy). */
export function seriesHasSummary(
  membership: SeriesMembership,
  game: { appName: string; title: string; originalTitle?: string },
): boolean {
  if (membership.keys.has(game.appName.toLowerCase())) return true;
  for (const raw of [game.originalTitle, game.title]) {
    const canon = raw ? canonicalGameTitle(raw) : "";
    if (canon && membership.titles.has(canon)) return true;
  }
  return false;
}

let nameIndexRev = -1;
let nameByKey = new Map<string, string[]>();
let nameByCanon = new Map<string, string[]>();

function pushSeriesName(map: Map<string, string[]>, key: string, name: string): void {
  if (!key) return;
  const list = map.get(key);
  if (!list) {
    map.set(key, [name]);
    return;
  }
  if (!list.some((entry) => entry.toLowerCase() === name.toLowerCase())) list.push(name);
}

function ensureSeriesNameIndex(): void {
  if (nameIndexRev === S.libraryDataRev) return;
  nameIndexRev = S.libraryDataRev;
  nameByKey = new Map();
  nameByCanon = new Map();
  for (const group of librarySeriesGroups()) {
    const membership = seriesMembership(group.key);
    if (!membership) continue;
    for (const key of membership.keys) pushSeriesName(nameByKey, key, group.name);
    for (const canon of membership.titles) pushSeriesName(nameByCanon, canon, group.name);
  }
}

/**
 * Series names a library row belongs to: its detected group names plus the
 * IGDB collection/franchise names cached on the game. Used by smart rules with
 * the `series` field, so a series rule also catches heuristic-merged entries.
 */
export function seriesNamesForSummary(game: { appName: string; title: string; originalTitle?: string }): readonly string[] {
  ensureSeriesNameIndex();
  const names: string[] = [];
  const add = (raw: string | undefined): void => {
    const name = raw?.trim();
    if (!name) return;
    if (names.some((entry) => entry.toLowerCase() === name.toLowerCase())) return;
    names.push(name);
  };
  const title = game.originalTitle || game.title;
  for (const name of cachedSeriesOf(game.appName, title)) add(name);
  for (const raw of [game.title, game.originalTitle]) {
    const canon = raw ? canonicalGameTitle(raw) : "";
    if (!canon) continue;
    for (const name of nameByCanon.get(canon) ?? []) add(name);
  }
  for (const name of nameByKey.get(game.appName.toLowerCase()) ?? []) add(name);
  return names;
}

export interface SeriesCoverage {
  total: number;
  /** Games IGDB has already answered for (even when they belong to no series). */
  known: number;
}

let coverageRev = -1;
let coverageCache: SeriesCoverage = { total: 0, known: 0 };

/** How many library games carry IGDB data, for the rail footer and sync job. */
export function librarySeriesCoverage(): SeriesCoverage {
  if (coverageRev === S.libraryDataRev) return coverageCache;
  const games = uniqueStoreSummaries();
  let known = 0;
  for (const s of games) {
    if (hasIgdbData(s.appName, s.title)) known++;
  }
  coverageRev = S.libraryDataRev;
  coverageCache = { total: games.length, known };
  return coverageCache;
}
