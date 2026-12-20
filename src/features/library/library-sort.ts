/**
 * Library title, custom sort-name and series ordering.
 *
 * The collator is numeric, so "Assassin's Creed 2" sorts before "… 10". Roman
 * numerals in titles are folded to Arabic ones before comparing, keeping "II"
 * beside "2" without turning pronouns ("Who Am I") or hyphenated marks
 * ("X-Wing") into numbers. Series mode groups titles by custom sort prefix,
 * IGDB franchise, or shared title prefix (including "… of the <Series>") and
 * orders entries inside each franchise by release year.
 */

import { cachedFranchiseOf, cachedReleaseYearOf } from "../../core/game-ratings";
import { seriesPrefixOfTitle, seriesWordTokens, titleSortKey, trailingOfSeriesName } from "../../core/series";
import { storeKeysForTitle } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSort } from "../../core/types";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import { customSortNameOf, effectiveSortTitle } from "./sort-name";

export { titleSortKey };

/** First bucket character of a sort key; diacritics fold onto ASCII A–Z, digits/other onto `#`. */
export function alphaLetterOf(rawTitle: string): string {
  const key = titleSortKey(rawTitle)
    .replace(/[\u0130]/g, "I")
    .replace(/[\u0131]/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim();
  const first = key.charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : "#";
}

/** The sort menu, in the order it is shown. */
export function getSortOptions(): { id: EpicSort; label: string }[] {
  return [
    { id: "alpha", label: t("lib.sortAlpha") },
    { id: "series", label: t("lib.sortSeries") },
    { id: "genre", label: t("lib.groupGenre") },
    { id: "yearNew", label: t("lib.sortYearNew") },
    { id: "yearOld", label: t("lib.sortYearOld") },
    { id: "rating", label: t("lib.sortRating") },
    { id: "recent", label: t("lib.sortRecent") },
    { id: "played", label: t("lib.sortPlayed") },
    { id: "storyShort", label: t("lib.sortStoryShort") },
    { id: "storyLong", label: t("lib.sortStoryLong") },
    { id: "achievements", label: t("lib.sortAchievements") },
    { id: "installed", label: t("lib.sortInstalled") },
    { id: "alphaDesc", label: t("lib.sortAlphaDesc") },
  ];
}

let cachedCollatorLang = "";
let cachedCollator: Intl.Collator | null = null;

/** Collator for the current app language; cached until the language changes. */
export function libraryCollator(): Intl.Collator {
  const lang = S.appLanguage || "en";
  if (cachedCollator && cachedCollatorLang === lang) return cachedCollator;
  try {
    cachedCollator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  } catch {
    cachedCollator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
  }
  cachedCollatorLang = lang;
  S.trCollator = cachedCollator;
  return cachedCollator;
}

/** Best known PC/original release year across IGDB, store metadata and merged copies. */
export function effectiveReleaseYear(s: EpicSummary): number | null {
  const igdbOrDetailsYear = cachedReleaseYearOf(s.appName, s.title);
  if (igdbOrDetailsYear !== null) return igdbOrDetailsYear;
  if (typeof s.releaseYear === "number" && s.releaseYear >= 1970 && s.releaseYear <= 2100) {
    // Prefer non-Epic sibling store metadata (e.g. Steam appinfo.vdf) over Epic creationDate when merged.
    if (!S.separateCopies && !s.appName.includes("::")) {
      for (const key of storeKeysForTitle(s.title)) {
        if (key === s.appName) continue;
        const siblingYear = S.allGamesMap.get(key)?.releaseYear;
        if (typeof siblingYear === "number" && siblingYear >= 1970 && siblingYear <= 2100) {
          return siblingYear;
        }
      }
    }
    return s.releaseYear;
  }
  if (!S.separateCopies) {
    for (const key of storeKeysForTitle(s.title)) {
      const siblingYear = S.allGamesMap.get(key)?.releaseYear;
      if (typeof siblingYear === "number" && siblingYear >= 1970 && siblingYear <= 2100) {
        return siblingYear;
      }
    }
  }
  return null;
}

/** Every game keeps its full title unless it belongs to a multi-game franchise. */
export function seriesSortKeys(list: EpicSummary[]): Map<string, string> {
  const explicitPrefixes = new Map<string, string>();
  const counts = new Map<string, number>();

  for (const item of list) {
    const custom = customSortNameOf(item.appName, item.title);
    const franchise = !custom ? cachedFranchiseOf(item.appName, item.title) : "";
    const prefix = custom
      ? seriesPrefixOfTitle(custom)
      : franchise
        ? seriesWordTokens(franchise).join(" ")
        : seriesPrefixOfTitle(item.title);
    explicitPrefixes.set(item.appName, prefix);
    if (prefix) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }

  // Second pass: let "Rise of the Tomb Raider" / "Shadow of the Tomb Raider"
  // join "tomb raider" when another game in the library already establishes it.
  for (const item of list) {
    if (customSortNameOf(item.appName, item.title)) continue;
    const cur = explicitPrefixes.get(item.appName) ?? "";
    if ((counts.get(cur) ?? 0) > 1) continue;
    const trailing = trailingOfSeriesName(item.title);
    if (trailing && (counts.get(trailing) ?? 0) >= 1 && trailing !== cur) {
      explicitPrefixes.set(item.appName, trailing);
      counts.set(trailing, (counts.get(trailing) ?? 0) + 1);
    }
  }

  const keys = new Map<string, string>();
  for (const item of list) {
    const prefix = explicitPrefixes.get(item.appName) ?? "";
    const full = seriesWordTokens(effectiveSortTitle(item)).join(" ");
    keys.set(item.appName, prefix && (counts.get(prefix) ?? 0) > 1 ? prefix : full);
  }
  return keys;
}

/**
 * Title comparator with the sort key precomputed once per result set.
 * Respects custom per-game Sort Names (`effectiveSortTitle`) first.
 */
export function titleComparator(
  collator: Intl.Collator,
  list: EpicSummary[],
): (left: EpicSummary, right: EpicSummary) => number {
  const keys = new Map<string, string>();
  for (const item of list) keys.set(item.appName, titleSortKey(effectiveSortTitle(item)));
  return (left, right) => {
    const cmp = collator.compare(keys.get(left.appName) ?? "", keys.get(right.appName) ?? "");
    return cmp !== 0 ? cmp : collator.compare(left.title, right.title);
  };
}
