/**
 * Smart collection rules: a small, versioned condition language.
 *
 * This module is pure: it knows nothing about the library, state or UI. A game
 * is reduced to `RuleFacts` by the collections feature and then matched against
 * a rule document. Conditions are AND-ed; values inside one condition are
 * OR-ed (or "none" for exclusion).
 */

export type RuleField =
  | "installed"
  | "favorite"
  | "update"
  | "source"
  | "genre"
  | "status"
  | "playtime"
  | "year"
  | "rating"
  | "developer"
  | "achievements"
  | "size"
  | "series"
  | "title";

export type RuleOp =
  | "is"
  | "any"
  | "none"
  | "between"
  | "gte"
  | "lt"
  | "contains"
  | "startsWith"
  | "notContains";

export type RuleValue = string | number | boolean;

export interface RuleCondition {
  field: RuleField;
  op: RuleOp;
  values: RuleValue[];
}

export interface CollectionRules {
  v: 1;
  all: RuleCondition[];
}

export interface RuleFacts {
  installed: boolean;
  favorite: boolean;
  update: boolean;
  /** Store source id: epic, gog, steam, amazon, itch, custom, ea, ... */
  source: string;
  /** Canonical genre ids. */
  genres: readonly string[];
  /** Personal status id or "" when unset. */
  status: string;
  /** Playtime bucket: never, under1, 1to10, 10to50, over50. */
  playtime: string;
  year: number | null;
  /** Release-year bucket id (2026, 2025, …, 2010s, 2000s, 1990s, pre1990) or "". */
  yearBucket: string;
  rating: number | null;
  /** Rating bucket id: 90, 80, 70, 60, 50, under50, unrated. */
  ratingBucket: string;
  developer: string;
  achievements: { has: boolean; inProgress: boolean; complete: boolean };
  /** Install-size bucket id (under1, 1to10, 10to50, over50) or "". */
  size: string;
  /** IGDB series names and detected series group names this game belongs to. */
  series: readonly string[];
  title: string;
}

export const RULE_FIELDS: readonly RuleField[] = [
  "installed",
  "favorite",
  "update",
  "source",
  "genre",
  "status",
  "playtime",
  "year",
  "rating",
  "developer",
  "achievements",
  "size",
  "series",
  "title",
];

const VALID_OPS: ReadonlySet<string> = new Set<RuleOp>([
  "is",
  "any",
  "none",
  "between",
  "gte",
  "lt",
  "contains",
  "startsWith",
  "notContains",
]);

export function isRuleField(value: unknown): value is RuleField {
  return typeof value === "string" && (RULE_FIELDS as readonly string[]).includes(value);
}

export function isRuleOp(value: unknown): value is RuleOp {
  return typeof value === "string" && VALID_OPS.has(value);
}

/** Ops offered for one field, in display order. */
export function ruleOpsForField(field: RuleField): RuleOp[] {
  switch (field) {
    case "installed":
    case "favorite":
    case "update":
      return ["is"];
    case "rating":
      return ["any", "gte", "lt", "none"];
    case "year":
      return ["between", "any", "none"];
    case "title":
      return ["contains", "startsWith", "notContains"];
    default:
      return ["any", "none"];
  }
}

/** Default operator when a condition switches to `field`. */
export function defaultOpForField(field: RuleField): RuleOp {
  return field === "title" ? "contains" : ruleOpsForField(field)[0];
}

/** Default values when a condition switches to a field/op pair. */
export function defaultValuesFor(field: RuleField, op: RuleOp): RuleValue[] {
  if (field === "installed" || field === "favorite" || field === "update") return [true];
  if (field === "year") {
    if (op === "between") return ["", ""];
    return [];
  }
  if (field === "rating") {
    if (op === "gte") return [80];
    if (op === "lt") return [50];
    return [];
  }
  if (field === "title") return [""];
  return [];
}

function cleanValues(raw: unknown): RuleValue[] {
  if (!Array.isArray(raw)) return [];
  const out: RuleValue[] = [];
  for (const item of raw) {
    if (typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) {
      out.push(item);
    } else if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

/** A condition whose value side is filled in enough to evaluate and save. */
export function isRuleConditionComplete(cond: RuleCondition): boolean {
  if (cond.field === "rating" && cond.op === "none") return true;
  if (cond.field === "installed" || cond.field === "favorite" || cond.field === "update") {
    return cond.op === "is" && cond.values.length > 0 && typeof cond.values[0] === "boolean";
  }
  if (cond.field === "year" && cond.op === "between") {
    if (cond.values.length !== 2) return false;
    const lo = Number(cond.values[0]);
    const hi = Number(cond.values[1]);
    const loOn = Number.isFinite(lo) && lo > 0;
    const hiOn = Number.isFinite(hi) && hi > 0;
    if (!loOn && !hiOn) return false;
    if (loOn && hiOn && lo > hi) return false;
    return true;
  }
  if (cond.field === "rating" && (cond.op === "gte" || cond.op === "lt")) {
    const n = Number(cond.values[0]);
    return cond.values.length > 0 && Number.isFinite(n) && n > 0 && n <= 100;
  }
  if (cond.field === "title") {
    return cond.values.some((v) => typeof v === "string" && v.trim().length > 0);
  }
  return cond.values.length > 0;
}

/**
 * Sanitises a stored rule document. Unknown fields/ops and malformed
 * conditions are dropped; null means "not a rule document".
 */
export function normalizeCollectionRules(raw: unknown): CollectionRules | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { v?: unknown; all?: unknown };
  if (!Array.isArray(record.all)) return null;
  const all: RuleCondition[] = [];
  for (const entry of record.all) {
    if (!entry || typeof entry !== "object") continue;
    const cond = entry as { field?: unknown; op?: unknown; values?: unknown };
    if (!isRuleField(cond.field) || !isRuleOp(cond.op)) continue;
    if (!ruleOpsForField(cond.field).includes(cond.op)) continue;
    let values = cleanValues(cond.values);
    if (cond.field === "year" && cond.op === "between") {
      // A range may leave either bound open: keep both slots, normalising
      // filled bounds to positive years and empty bounds to "".
      const raw = Array.isArray(cond.values) ? cond.values : [];
      values = [0, 1].map((slot) => {
        const value = raw[slot];
        if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
        if (typeof value === "string") {
          const trimmed = value.trim();
          const num = Number(trimmed);
          return trimmed !== "" && Number.isFinite(num) && num > 0 ? num : "";
        }
        return "";
      });
    }
    const clean: RuleCondition = { field: cond.field, op: cond.op, values };
    if (!isRuleConditionComplete(clean)) continue;
    all.push(clean);
  }
  if (all.length === 0) return null;
  return { v: 1, all };
}

/** One condition with its value list pre-lowercased for repeated game checks. */
export interface CompiledRuleCondition {
  field: RuleField;
  op: RuleOp;
  values: readonly RuleValue[];
  lower: readonly string[];
  lowerSet: ReadonlySet<string>;
  complete: boolean;
}

export interface CompiledCollectionRules {
  all: readonly CompiledRuleCondition[];
}

function compileRuleCondition(cond: RuleCondition): CompiledRuleCondition {
  const lower = cond.values.map((value) => String(value).toLowerCase());
  return {
    field: cond.field,
    op: cond.op,
    values: cond.values,
    lower,
    lowerSet: new Set(lower),
    complete: isRuleConditionComplete(cond),
  };
}

/** Pre-lowercases a rule document once before matching many library games. */
export function compileCollectionRules(rules: CollectionRules | null | undefined): CompiledCollectionRules | null {
  if (!rules || rules.all.length === 0) return null;
  return { all: rules.all.map(compileRuleCondition) };
}

function achievementHit(value: string, facts: RuleFacts): boolean {
  switch (value) {
    case "has": return facts.achievements.has;
    case "inprogress": return facts.achievements.inProgress;
    case "complete": return facts.achievements.complete;
    case "none": return !facts.achievements.has;
    default: return false;
  }
}

/** Evaluates one pre-compiled condition against a game's facts. */
export function matchesCompiledRuleCondition(
  compiled: CompiledRuleCondition,
  facts: RuleFacts,
): boolean {
  if (!compiled.complete) return true;
  const { op, values, lower, lowerSet } = compiled;
  const anyOf = (actual: string): boolean => lowerSet.has(actual.toLowerCase());
  switch (compiled.field) {
    case "installed":
      return facts.installed === Boolean(values[0]);
    case "favorite":
      return facts.favorite === Boolean(values[0]);
    case "update":
      return facts.update === Boolean(values[0]);
    case "source":
      return op === "none" ? !anyOf(facts.source) : anyOf(facts.source);
    case "genre": {
      const hit = facts.genres.some((genre) => anyOf(genre));
      return op === "none" ? !hit : hit;
    }
    case "status": {
      const hit = facts.status !== "" && anyOf(facts.status);
      return op === "none" ? !hit : hit;
    }
    case "playtime":
      return op === "none" ? !anyOf(facts.playtime) : anyOf(facts.playtime);
    case "size": {
      const hit = facts.size !== "" && anyOf(facts.size);
      return op === "none" ? !hit : hit;
    }
    case "achievements": {
      const hit = lower.some((value) => achievementHit(value, facts));
      return op === "none" ? !hit : hit;
    }
    case "year": {
      if (op === "any") return facts.yearBucket !== "" && anyOf(facts.yearBucket);
      if (op === "none") return facts.yearBucket === "" || !anyOf(facts.yearBucket);
      if (facts.year === null) return false;
      const lo = Number(values[0]);
      const hi = Number(values[1]);
      if (Number.isFinite(lo) && lo > 0 && facts.year < lo) return false;
      if (Number.isFinite(hi) && hi > 0 && facts.year > hi) return false;
      return true;
    }
    case "rating": {
      if (op === "any") return anyOf(facts.ratingBucket);
      if (op === "none") return facts.rating === null;
      if (facts.rating === null) return false;
      const value = Number(values[0]);
      if (!Number.isFinite(value)) return false;
      return op === "gte" ? facts.rating >= value : facts.rating < value;
    }
    case "developer": {
      const hit = facts.developer !== "" && anyOf(facts.developer);
      return op === "none" ? !hit : hit;
    }
    case "series": {
      const hit = facts.series.some((name) => anyOf(name));
      return op === "none" ? !hit : hit;
    }
    case "title": {
      const title = facts.title.toLowerCase();
      if (op === "startsWith") return lower.some((value) => title.startsWith(value));
      if (op === "notContains") return lower.every((value) => !title.includes(value));
      return lower.some((value) => title.includes(value));
    }
    default:
      return true;
  }
}

/** Evaluates one condition against a game's facts. */
export function matchesRuleCondition(cond: RuleCondition, facts: RuleFacts): boolean {
  return matchesCompiledRuleCondition(compileRuleCondition(cond), facts);
}

/** Every condition must match (AND); an empty rule list matches nothing. */
export function matchesCompiledCollectionRules(
  compiled: CompiledCollectionRules | null | undefined,
  facts: RuleFacts,
): boolean {
  if (!compiled || compiled.all.length === 0) return false;
  for (const cond of compiled.all) {
    if (!matchesCompiledRuleCondition(cond, facts)) return false;
  }
  return true;
}

/** Every condition must match (AND); an empty rule list matches nothing. */
export function matchesCollectionRules(rules: CollectionRules | null | undefined, facts: RuleFacts): boolean {
  return matchesCompiledCollectionRules(compileCollectionRules(rules), facts);
}

/** Deterministic cache key for a normalised rule document. */
export function collectionRulesKey(rules: CollectionRules | null | undefined): string {
  if (!rules || rules.all.length === 0) return "";
  return JSON.stringify(rules);
}
