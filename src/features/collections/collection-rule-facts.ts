/**
 * Library adapter for smart collection rules.
 *
 * Turns one library row into `RuleFacts`, evaluates saved rule documents
 * against the deduplicated library (the same "one row per game" view the
 * manual collections use), and converts the active advanced library filters
 * into a rule draft for "Save filters as collection".
 */

import {
  collectionRulesKey,
  compileCollectionRules,
  matchesCompiledCollectionRules,
  normalizeCollectionRules,
  type CollectionRules,
  type CompiledCollectionRules,
  type RuleCondition,
  type RuleFacts,
} from "../../core/collection-rules";
import { collectionGames } from "../../core/game-collections";
import { gameRatingOf, ratingBucket } from "../../core/game-ratings";
import type { SeriesGroup } from "../../core/series";
import { canonicalGameTitle, libraryPlaytime, sourceOfKey, storeKeysForTitle, summaryOf, uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import type { LibFilters } from "../../core/types";
import type { EpicSummary } from "../../epic";
import type { GameCollection } from "../../epic-model";
import { gameStatusOf } from "../library/game-status";
import {
  achievementBucketsOf,
  effectiveInstallSize,
  genresOf,
  playtimeBucket,
  sizeBucket,
  studioOf,
  yearBucket,
} from "../library/library-filters";
import { librarySeriesGroups, seriesHasSummary, seriesMembership, seriesNamesForSummary } from "../library/library-series";
import { effectiveReleaseYear } from "../library/library-sort";

let factsRev = -1;
const factsCache = new Map<string, RuleFacts>();

/** All facts a rule can ask about one library row, cached per library revision. */
export function ruleFactsOf(summary: EpicSummary): RuleFacts {
  if (factsRev !== S.libraryDataRev) {
    factsRev = S.libraryDataRev;
    factsCache.clear();
  }
  const cached = factsCache.get(summary.appName);
  if (cached) return cached;
  const rating = gameRatingOf(summary.appName, summary.title);
  const year = effectiveReleaseYear(summary);
  const facts: RuleFacts = {
    installed: Boolean(summary.installed),
    favorite: S.epicFav.has(summary.appName),
    update: Boolean(summary.updateAvailable || S.availableUpdates.has(summary.appName)),
    source: sourceOfKey(summary.appName),
    genres: genresOf(summary),
    status: gameStatusOf(summary.appName) ?? "",
    playtime: playtimeBucket(libraryPlaytime(summary).seconds),
    year,
    yearBucket: year ? yearBucket(year) : "",
    rating,
    ratingBucket: ratingBucket(rating),
    developer: studioOf(summary),
    achievements: achievementBucketsOf(summary),
    size: sizeBucket(effectiveInstallSize(summary)) ?? "",
    series: seriesNamesForSummary(summary),
    title: summary.originalTitle || summary.title,
  };
  factsCache.set(summary.appName, facts);
  return facts;
}

export function summaryMatchesCompiledRules(
  compiled: CompiledCollectionRules | null,
  summary: EpicSummary,
): boolean {
  return matchesCompiledCollectionRules(compiled, ruleFactsOf(summary));
}

export function summaryMatchesRules(rules: CollectionRules | null | undefined, summary: EpicSummary): boolean {
  return summaryMatchesCompiledRules(compileCollectionRules(rules), summary);
}

export interface SmartMembership {
  /** Lower-cased library keys of every member (all store copies). */
  keys: Set<string>;
  /** Canonical titles of every member. */
  titles: Set<string>;
  /** One representative appName per member, in library order. */
  games: string[];
}

let membershipRev = -1;
const membershipCache = new Map<string, SmartMembership>();

/** Deduplicated member sets for a rule document, memoised per library revision. */
export function smartCollectionMembership(rules: CollectionRules | null | undefined): SmartMembership {
  const normalized = normalizeCollectionRules(rules);
  const key = collectionRulesKey(normalized);
  if (membershipRev !== S.libraryDataRev) {
    membershipRev = S.libraryDataRev;
    membershipCache.clear();
  }
  if (key) {
    const cached = membershipCache.get(key);
    if (cached) return cached;
  }
  const membership: SmartMembership = { keys: new Set(), titles: new Set(), games: [] };
  const compiled = compileCollectionRules(normalized);
  if (normalized) {
    for (const summary of uniqueStoreSummaries()) {
      if (!matchesCompiledCollectionRules(compiled, ruleFactsOf(summary))) continue;
      membership.games.push(summary.appName);
      membership.keys.add(summary.appName.toLowerCase());
      const title = summary.originalTitle || summary.title;
      for (const sibling of storeKeysForTitle(title)) membership.keys.add(sibling.toLowerCase());
      for (const raw of [summary.title, summary.originalTitle]) {
        const canon = raw ? canonicalGameTitle(raw) : "";
        if (canon) membership.titles.add(canon);
      }
    }
  }
  if (key) membershipCache.set(key, membership);
  return membership;
}

/** Representative appNames of the games matching a rule document. */
export function smartCollectionGames(rules: CollectionRules | null | undefined): string[] {
  return smartCollectionMembership(rules).games;
}

/** True when a library row belongs to the smart membership (any store copy). */
export function summaryMatchesSmartMembership(
  membership: SmartMembership,
  summary: { appName: string; title: string; originalTitle?: string },
): boolean {
  if (membership.keys.has(summary.appName.toLowerCase())) return true;
  for (const raw of [summary.originalTitle, summary.title]) {
    const canon = raw ? canonicalGameTitle(raw) : "";
    if (canon && membership.titles.has(canon)) return true;
  }
  return false;
}

/** True for a stored collection that computes its games from rules. */
export function isSmartStoredCollection(collection: Pick<GameCollection, "kind"> | null | undefined): boolean {
  return collection?.kind === "smart";
}

/** Sanitised rule document of a stored smart collection. */
export function collectionRulesOf(collection: Pick<GameCollection, "rules"> | null | undefined): CollectionRules | null {
  return normalizeCollectionRules(collection?.rules);
}

/** Current member games of any stored collection: manual list or smart rules. */
export function collectionMemberGames(collection: GameCollection): string[] {
  if (isSmartStoredCollection(collection)) return [...smartCollectionGames(collectionRulesOf(collection))];
  return collectionGames(collection);
}

/** Current member count of any stored collection. */
export function collectionMemberCount(collection: GameCollection): number {
  return collectionMemberGames(collection).length;
}

/**
 * Serialises the active advanced library filters into rule conditions.
 * Facet groups are AND-ed and selections inside a group are OR-ed, matching
 * the library filter semantics.
 */
export function rulesFromLibFilters(filters: LibFilters): CollectionRules {
  const all: RuleCondition[] = [];
  const bothInstalled = filters.status.has("installed") && filters.status.has("notInstalled");
  if (!bothInstalled && (filters.status.has("installed") || filters.status.has("notInstalled"))) {
    all.push({ field: "installed", op: "is", values: [filters.status.has("installed")] });
  }
  if (filters.status.has("update")) all.push({ field: "update", op: "is", values: [true] });
  if (filters.achievements.size > 0) all.push({ field: "achievements", op: "any", values: [...filters.achievements] });
  if (filters.playtime.size > 0) all.push({ field: "playtime", op: "any", values: [...filters.playtime] });
  if (filters.size.size > 0) all.push({ field: "size", op: "any", values: [...filters.size] });
  if (filters.genres.size > 0) all.push({ field: "genre", op: "any", values: [...filters.genres] });
  if (filters.years.size > 0) all.push({ field: "year", op: "any", values: [...filters.years] });
  if (filters.ratings.size > 0) all.push({ field: "rating", op: "any", values: [...filters.ratings] });
  if (filters.developers.size > 0) all.push({ field: "developer", op: "any", values: [...filters.developers] });
  return { v: 1, all };
}

const GENERIC_NAME_WORDS = new Set([
  "series", "collection", "collections", "games", "game", "the", "of", "and",
  "trilogy", "saga", "pack", "bundle", "franchise",
]);

/** Meaningful lowercase words of a collection name, for "Yakuza Series" ≈ "Yakuza: Like a Dragon". */
export function collectionNameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !GENERIC_NAME_WORDS.has(word));
}

/** Punctuation- and case-insensitive collection name key. */
export function normalizeCollectionName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Returns `base`, or `base 2`, `base 3`, … when a collection already uses the name.
 */
export function uniqueCollectionName(base: string): string {
  const taken = new Set(S.epicCollections.map((c) => normalizeCollectionName(c.name)));
  if (!taken.has(normalizeCollectionName(base))) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(normalizeCollectionName(candidate))) return candidate;
  }
  return `${base} ${Date.now()}`;
}

/**
 * The detected series a manual collection mirrors, when it has at least one
 * game, every game belongs to that series, and the names are equal or share a
 * meaningful word ("Yakuza Series" / "Yakuza: Like a Dragon"). Used for the
 * "auto-update" offer that turns the hand list into a smart series collection.
 */
export function seriesUpgradeTarget(collection: GameCollection): SeriesGroup | null {
  if (isSmartStoredCollection(collection)) return null;
  const members = collectionGames(collection);
  if (members.length === 0) return null;
  const colTokens = collectionNameTokens(collection.name);
  const colNorm = normalizeCollectionName(collection.name);
  for (const group of librarySeriesGroups()) {
    const membership = seriesMembership(group.key);
    if (!membership) continue;
    let allInside = true;
    for (const appName of members) {
      const summary = summaryOf(appName);
      if (!summary || !seriesHasSummary(membership, summary)) {
        allInside = false;
        break;
      }
    }
    if (!allInside) continue;
    const sameName = colNorm.length > 0 && colNorm === normalizeCollectionName(group.name);
    const sharesWord = colTokens.some((word) => collectionNameTokens(group.name).includes(word));
    if (sameName || sharesWord) return group;
  }
  return null;
}
