import { describe, expect, it } from "vitest";
import {
  collectionRulesKey,
  defaultOpForField,
  defaultValuesFor,
  isRuleConditionComplete,
  matchesCollectionRules,
  matchesRuleCondition,
  normalizeCollectionRules,
  ruleOpsForField,
  type CollectionRules,
  type RuleCondition,
  type RuleFacts,
} from "./collection-rules";

function facts(partial: Partial<RuleFacts> = {}): RuleFacts {
  return {
    installed: true,
    favorite: false,
    update: false,
    source: "steam",
    genres: ["Action", "RPG"],
    status: "playing",
    playtime: "10to50",
    year: 2015,
    yearBucket: "2010s",
    rating: 86,
    ratingBucket: "80",
    developer: "CD Projekt RED",
    achievements: { has: true, inProgress: true, complete: false },
    size: "10to50",
    series: ["The Witcher", "Yakuza: Like a Dragon"],
    title: "The Witcher 3: Wild Hunt",
    ...partial,
  };
}

function cond(field: RuleCondition["field"], op: RuleCondition["op"], values: RuleCondition["values"]): RuleCondition {
  return { field, op, values };
}

describe("collection rule model", () => {
  it("cleans stored rules and drops malformed or incomplete conditions", () => {
    const normalized = normalizeCollectionRules({
      v: 1,
      all: [
        { field: "genre", op: "any", values: ["Action", "  "] },
        { field: "unknown", op: "any", values: ["x"] },
        { field: "installed", op: "any", values: [true] },
        { field: "title", op: "contains", values: ["  "] },
        { field: "rating", op: "none", values: [] },
      ],
    });
    expect(normalized).toEqual({
      v: 1,
      all: [
        { field: "genre", op: "any", values: ["Action"] },
        { field: "rating", op: "none", values: [] },
      ],
    });
    expect(normalizeCollectionRules({ v: 1, all: [] })).toBeNull();
    expect(normalizeCollectionRules(null)).toBeNull();
    expect(normalizeCollectionRules({ v: 1, all: "nope" })).toBeNull();
  });

  it("detects incomplete conditions", () => {
    expect(isRuleConditionComplete(cond("genre", "any", []))).toBe(false);
    expect(isRuleConditionComplete(cond("genre", "any", ["Action"]))).toBe(true);
    expect(isRuleConditionComplete(cond("installed", "is", [true]))).toBe(true);
    expect(isRuleConditionComplete(cond("installed", "is", []))).toBe(false);
    expect(isRuleConditionComplete(cond("rating", "none", []))).toBe(true);
    expect(isRuleConditionComplete(cond("rating", "gte", ["80"]))).toBe(true);
    expect(isRuleConditionComplete(cond("rating", "gte", [""]))).toBe(false);
    expect(isRuleConditionComplete(cond("year", "between", ["2010", ""]))).toBe(true);
    expect(isRuleConditionComplete(cond("year", "between", ["", ""]))).toBe(false);
    expect(isRuleConditionComplete(cond("year", "between", ["2020", "2010"]))).toBe(false);
    expect(isRuleConditionComplete(cond("title", "contains", ["x"]))).toBe(true);
    expect(isRuleConditionComplete(cond("title", "contains", [""]))).toBe(false);
  });

  it("offers field-appropriate operators and defaults", () => {
    expect(ruleOpsForField("genre")).toEqual(["any", "none"]);
    expect(ruleOpsForField("installed")).toEqual(["is"]);
    expect(ruleOpsForField("title")).toEqual(["contains", "startsWith", "notContains"]);
    expect(ruleOpsForField("rating")).toEqual(["any", "gte", "lt", "none"]);
    expect(defaultOpForField("title")).toBe("contains");
    expect(defaultValuesFor("installed", "is")).toEqual([true]);
    expect(defaultValuesFor("rating", "gte")).toEqual([80]);
    expect(defaultValuesFor("rating", "none")).toEqual([]);
    expect(defaultValuesFor("year", "between")).toEqual(["", ""]);
  });

  it("keeps open-ended year ranges through normalisation", () => {
    expect(normalizeCollectionRules({ v: 1, all: [{ field: "year", op: "between", values: ["2010", ""] }] })).toEqual({
      v: 1,
      all: [{ field: "year", op: "between", values: [2010, ""] }],
    });
    expect(normalizeCollectionRules({ v: 1, all: [{ field: "year", op: "between", values: ["", "2015"] }] })).toEqual({
      v: 1,
      all: [{ field: "year", op: "between", values: ["", 2015] }],
    });
    expect(normalizeCollectionRules({ v: 1, all: [{ field: "year", op: "between", values: ["", ""] }] })).toBeNull();
  });

  it("keeps only the fields/ops each field supports", () => {
    const normalized = normalizeCollectionRules({
      v: 1,
      all: [{ field: "genre", op: "contains", values: ["Action"] }],
    });
    expect(normalized).toBeNull();
  });

  it("builds a deterministic cache key and ignores empty rules", () => {
    const rules: CollectionRules = { v: 1, all: [cond("genre", "any", ["Action"])] };
    expect(collectionRulesKey(rules)).toBe(collectionRulesKey({ v: 1, all: [cond("genre", "any", ["Action"])] }));
    expect(collectionRulesKey(rules)).not.toBe(collectionRulesKey({ v: 1, all: [cond("genre", "any", ["RPG"])] }));
    expect(collectionRulesKey({ v: 1, all: [] })).toBe("");
  });
});

describe("matchesRuleCondition", () => {
  it("evaluates boolean fields", () => {
    expect(matchesRuleCondition(cond("installed", "is", [true]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("installed", "is", [false]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("favorite", "is", [false]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("update", "is", [true]), facts())).toBe(false);
  });

  it("evaluates OR inside a condition and case-insensitive text values", () => {
    expect(matchesRuleCondition(cond("genre", "any", ["Horror"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("genre", "any", ["Horror", "RPG"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("genre", "none", ["Action"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("genre", "none", ["Horror"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("source", "any", ["steam"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("source", "none", ["epic"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("status", "any", ["Playing"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("status", "none", ["playing"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("status", "none", ["playing"]), facts({ status: "" }))).toBe(true);
    expect(matchesRuleCondition(cond("playtime", "any", ["10to50"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("playtime", "none", ["never"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("size", "any", ["10to50"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("size", "any", ["under1"]), facts({ size: "" }))).toBe(false);
    expect(matchesRuleCondition(cond("developer", "any", ["cd projekt red"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("developer", "none", ["CD Projekt RED"]), facts())).toBe(false);
  });

  it("evaluates achievement buckets including none", () => {
    expect(matchesRuleCondition(cond("achievements", "any", ["complete"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("achievements", "any", ["inProgress"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("achievements", "any", ["none"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("achievements", "any", ["none"]), facts({ achievements: { has: false, inProgress: false, complete: false } }))).toBe(true);
    expect(matchesRuleCondition(cond("achievements", "none", ["complete"]), facts())).toBe(true);
  });

  it("evaluates series names case-insensitively", () => {
    expect(matchesRuleCondition(cond("series", "any", ["yakuza: like a dragon"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("series", "any", ["Tomb Raider"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("series", "none", ["The Witcher"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("series", "none", ["Tomb Raider"]), facts())).toBe(true);
  });

  it("evaluates year ranges, buckets and boundaries", () => {
    expect(matchesRuleCondition(cond("year", "between", [2010, 2020]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "between", [2016, 2020]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("year", "between", ["2010", ""]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "between", ["", "2014"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("year", "between", [2015, 2015]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "any", ["2010s"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "any", ["2010s"]), facts({ year: null, yearBucket: "" }))).toBe(false);
    expect(matchesRuleCondition(cond("year", "none", ["2010s"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("year", "gte", [2015]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "lt", [2016]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("year", "between", [2010, 2020]), facts({ year: null }))).toBe(false);
  });

  it("evaluates ratings, buckets and unrated", () => {
    expect(matchesRuleCondition(cond("rating", "gte", [80]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("rating", "gte", [90]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("rating", "lt", [90]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("rating", "lt", [80]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("rating", "none", []), facts())).toBe(false);
    expect(matchesRuleCondition(cond("rating", "none", []), facts({ rating: null, ratingBucket: "unrated" }))).toBe(true);
    expect(matchesRuleCondition(cond("rating", "gte", [50]), facts({ rating: null }))).toBe(false);
    expect(matchesRuleCondition(cond("rating", "any", ["80"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("rating", "any", ["unrated"]), facts({ rating: null, ratingBucket: "unrated" }))).toBe(true);
  });

  it("evaluates title operators", () => {
    expect(matchesRuleCondition(cond("title", "contains", ["witcher"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("title", "contains", ["Cyberpunk", "wild hunt"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("title", "contains", ["yakuza"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("title", "startsWith", ["the witcher"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("title", "startsWith", ["wild hunt"]), facts())).toBe(false);
    expect(matchesRuleCondition(cond("title", "notContains", ["Cyberpunk"]), facts())).toBe(true);
    expect(matchesRuleCondition(cond("title", "notContains", ["witcher"]), facts())).toBe(false);
  });

  it("ANDs every condition and never matches an empty rule list", () => {
    const rules: CollectionRules = {
      v: 1,
      all: [
        cond("genre", "any", ["Action"]),
        cond("installed", "is", [true]),
        cond("playtime", "any", ["10to50"]),
      ],
    };
    expect(matchesCollectionRules(rules, facts())).toBe(true);
    expect(matchesCollectionRules({ v: 1, all: [...rules.all, cond("favorite", "is", [true])] }, facts())).toBe(false);
    expect(matchesCollectionRules({ v: 1, all: [] }, facts())).toBe(false);
    expect(matchesCollectionRules(null, facts())).toBe(false);
  });

  it("skips incomplete conditions while the builder is editing", () => {
    const rules: CollectionRules = {
      v: 1,
      all: [cond("installed", "is", [true]), cond("genre", "any", [])],
    };
    expect(matchesCollectionRules(rules, facts())).toBe(true);
  });
});
