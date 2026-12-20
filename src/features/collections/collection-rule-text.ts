/**
 * Translated labels, builder option lists and one-line summaries for smart
 * collection rules. Keeps every i18n key literal so the locale checker sees it.
 */

import type { CollectionRules, RuleCondition, RuleField, RuleOp, RuleValue } from "../../core/collection-rules";
import { normalizeCollectionRules } from "../../core/collection-rules";
import { formatGenreLabel } from "../../core/genres";
import { uniqueStoreSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import { t } from "../../i18n";
import { ruleFactsOf } from "./collection-rule-facts";

export function ruleFieldLabel(field: RuleField): string {
  switch (field) {
    case "installed": return t("col.fieldInstalled");
    case "favorite": return t("col.fieldFavorite");
    case "update": return t("col.fieldUpdate");
    case "source": return t("col.fieldSource");
    case "genre": return t("col.fieldGenre");
    case "status": return t("col.fieldStatus");
    case "playtime": return t("col.fieldPlaytime");
    case "year": return t("col.fieldYear");
    case "rating": return t("col.fieldRating");
    case "developer": return t("col.fieldDeveloper");
    case "achievements": return t("col.fieldAchievements");
    case "size": return t("col.fieldSize");
    case "series": return t("col.fieldSeries");
    case "title": return t("col.fieldTitle");
  }
}

export function ruleOpLabel(op: RuleOp): string {
  switch (op) {
    case "is": return t("col.opIs");
    case "any": return t("col.opAny");
    case "none": return t("col.opNone");
    case "between": return t("col.opBetween");
    case "gte": return t("col.opGte");
    case "lt": return t("col.opLt");
    case "contains": return t("col.opContains");
    case "startsWith": return t("col.opStartsWith");
    case "notContains": return t("col.opNotContains");
  }
}

export function playtimeBucketLabel(value: string): string {
  switch (value) {
    case "never": return t("lib.ptNever");
    case "under1": return t("lib.ptUnder1");
    case "1to10": return t("lib.pt1to10");
    case "10to50": return t("lib.pt10to50");
    case "over50": return t("lib.ptOver50");
    default: return value;
  }
}

export function sizeBucketLabel(value: string): string {
  switch (value) {
    case "under1": return t("lib.sizeUnder1");
    case "1to10": return t("lib.size1to10");
    case "10to50": return t("lib.size10to50");
    case "over50": return t("lib.sizeOver50");
    default: return value;
  }
}

export function achievementBucketLabel(value: string): string {
  switch (value) {
    case "has": return t("lib.achHas");
    case "inProgress": return t("lib.achInProgress");
    case "complete": return t("lib.achComplete");
    case "none": return t("col.achNone");
    default: return value;
  }
}

export function statusLabel(value: string): string {
  switch (value) {
    case "playing": return t("drawer.statePlaying");
    case "completed": return t("drawer.stateCompleted");
    case "onhold": return t("status.onHold");
    case "dropped": return t("status.dropped");
    default: return value;
  }
}

export function ratingBucketLabel(value: string): string {
  switch (value) {
    case "90": return "90+";
    case "80": return "80–89";
    case "70": return "70–79";
    case "60": return "60–69";
    case "50": return "50–59";
    case "under50": return "< 50";
    case "unrated": return t("lib.ratingUnrated");
    default: return value;
  }
}

export function yearBucketLabel(value: string): string {
  switch (value) {
    case "2010s": return t("lib.yr2010s");
    case "2000s": return t("lib.yr2000s");
    case "1990s": return t("lib.yr1990s");
    case "pre1990": return t("lib.yrPre1990");
    default: return value;
  }
}

export function sourceLabel(value: string): string {
  switch (value) {
    case "epic": return "Epic Games";
    case "gog": return "GOG";
    case "steam": return "Steam";
    case "amazon": return "Amazon Games";
    case "itch": return "itch.io";
    case "ea": return "EA";
    case "ubisoft": return "Ubisoft Connect";
    case "xbox": return "Xbox";
    case "battlenet": return "Battle.net";
    case "riot": return "Riot Games";
    case "rockstar": return "Rockstar Games";
    case "custom": return t("customGames.storeLabel");
    default: return value;
  }
}

export function ruleValueLabel(field: RuleField, value: string): string {
  switch (field) {
    case "playtime": return playtimeBucketLabel(value);
    case "size": return sizeBucketLabel(value);
    case "achievements": return achievementBucketLabel(value);
    case "status": return statusLabel(value);
    case "rating": return ratingBucketLabel(value);
    case "year": return yearBucketLabel(value);
    case "source": return sourceLabel(value);
    case "genre": return formatGenreLabel(value);
    default: return value;
  }
}

/** Human-readable one-liner for one rule condition. */
export function ruleConditionText(cond: RuleCondition): string {
  const fieldLabel = ruleFieldLabel(cond.field);
  const values = cond.values
    .map((value) => ruleValueLabel(cond.field, String(value)))
    .filter((value) => value.length > 0);
  switch (cond.field) {
    case "installed":
    case "favorite":
    case "update":
      return `${fieldLabel}: ${cond.values[0] ? t("col.boolTrue") : t("col.boolFalse")}`;
    case "rating":
      if (cond.op === "none") return `${fieldLabel}: ${t("lib.ratingUnrated")}`;
      if (cond.op === "gte") return t("col.ruleRatingGte", { n: Number(cond.values[0]) });
      if (cond.op === "lt") return t("col.ruleRatingLt", { n: Number(cond.values[0]) });
      return `${fieldLabel}: ${values.join(", ")}`;
    case "year": {
      if (cond.op === "between") {
        const lo = Number(cond.values[0]);
        const hi = Number(cond.values[1]);
        const loOn = Number.isFinite(lo) && lo > 0;
        const hiOn = Number.isFinite(hi) && hi > 0;
        if (loOn && hiOn) return t("col.ruleYearRange", { from: lo, to: hi });
        if (loOn) return t("col.ruleYearFrom", { year: lo });
        return t("col.ruleYearTo", { year: hi });
      }
      if (cond.op === "none") return t("col.ruleNoneOf", { field: fieldLabel, values: values.join(", ") });
      return `${fieldLabel}: ${values.join(", ")}`;
    }
    case "title": {
      const text = cond.values.map((value) => String(value)).filter(Boolean).join(", ");
      if (cond.op === "startsWith") return t("col.ruleTitleStarts", { values: text });
      if (cond.op === "notContains") return t("col.ruleTitleNotContains", { values: text });
      return t("col.ruleTitleContains", { values: text });
    }
    default:
      if (cond.op === "none") return t("col.ruleNoneOf", { field: fieldLabel, values: values.join(", ") });
      return `${fieldLabel}: ${values.join(", ")}`;
  }
}

/** One chip string per rule condition, for banners and settings cards. */
export function describeCollectionRules(rules: CollectionRules | null | undefined): string[] {
  const normalized = normalizeCollectionRules(rules);
  if (!normalized) return [];
  return normalized.all.map(ruleConditionText);
}

export interface RuleValueOption {
  value: string;
  label: string;
  count?: number;
}

interface OptionCacheEntry {
  rev: number;
  lang: string;
  options: RuleValueOption[];
}

const optionCache = new Map<string, OptionCacheEntry>();

/**
 * Value choices for a multi-value condition field, built from the current
 * library (plus the fixed bucket lists). Cached per library revision.
 */
export function ruleValueOptions(field: RuleField): RuleValueOption[] {
  const cached = optionCache.get(field);
  if (cached && cached.rev === S.libraryDataRev && cached.lang === S.appLanguage) return cached.options;
  let options: RuleValueOption[] = [];
  switch (field) {
    case "status":
      options = ["playing", "completed", "onhold", "dropped"].map((value) => ({ value, label: statusLabel(value) }));
      break;
    case "playtime":
      options = ["never", "under1", "1to10", "10to50", "over50"].map((value) => ({ value, label: playtimeBucketLabel(value) }));
      break;
    case "size":
      options = ["under1", "1to10", "10to50", "over50"].map((value) => ({ value, label: sizeBucketLabel(value) }));
      break;
    case "achievements":
      options = ["has", "inProgress", "complete", "none"].map((value) => ({ value, label: achievementBucketLabel(value) }));
      break;
    case "rating":
      options = ["90", "80", "70", "60", "50", "under50", "unrated"].map((value) => ({ value, label: ratingBucketLabel(value) }));
      break;
    case "year": {
      // Keep the exact-year chips current: the newest year is either this
      // calendar year or the latest release year present in the library.
      let newest = new Date().getFullYear();
      for (const summary of uniqueStoreSummaries()) {
        if (typeof summary.releaseYear === "number" && summary.releaseYear > newest) {
          newest = summary.releaseYear;
        }
      }
      const years: string[] = [];
      for (let year = newest; year >= 2020; year--) years.push(String(year));
      options = [...years, "2010s", "2000s", "1990s", "pre1990"]
        .map((value) => ({ value, label: yearBucketLabel(value) }));
      break;
    }
    case "source":
    case "genre":
    case "developer":
    case "series": {
      // Keyed lower-case for counting, keeping the first seen display value.
      const entries = new Map<string, { value: string; count: number }>();
      for (const summary of uniqueStoreSummaries()) {
        const facts = ruleFactsOf(summary);
        const add = (raw: string): void => {
          const value = raw.trim();
          if (!value) return;
          const key = value.toLowerCase();
          const entry = entries.get(key);
          if (entry) entry.count++;
          else entries.set(key, { value, count: 1 });
        };
        if (field === "source") add(facts.source);
        else if (field === "genre") for (const genre of facts.genres) add(genre);
        else if (field === "developer") add(facts.developer);
        else for (const name of facts.series) add(name);
      }
      const labelFor = (value: string): string => {
        if (field === "source") return sourceLabel(value);
        if (field === "genre") return formatGenreLabel(value);
        return value;
      };
      const limit = field === "developer" ? 40 : Number.POSITIVE_INFINITY;
      options = [...entries.values()]
        .sort((a, b) => b.count - a.count || labelFor(a.value).localeCompare(labelFor(b.value)))
        .slice(0, limit)
        .map((entry) => ({ value: entry.value, label: labelFor(entry.value), count: entry.count }));
      break;
    }
    default:
      options = [];
  }
  optionCache.set(field, { rev: S.libraryDataRev, lang: S.appLanguage, options });
  return options;
}

/** Option label for one stored value, falling back to the raw value. */
export function ruleFieldValueDisplay(field: RuleField, value: RuleValue): string {
  if (typeof value === "boolean") return value ? t("col.boolTrue") : t("col.boolFalse");
  return ruleValueLabel(field, String(value));
}
