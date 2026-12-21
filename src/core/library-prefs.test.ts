import { beforeEach, describe, expect, it } from "vitest";
import { LIB_GROUP_BY_KEY, SORT_TABS_KEY } from "./constants";
import {
  defaultLibraryGroupBy,
  defaultLibrarySort,
  isPlanToPlayCollection,
  LIB_VIEW_PREFS_KEY,
  libraryViewKey,
  loadLibraryViewPrefs,
  resolveLibraryViewGroupBy,
  resolveLibraryViewSort,
  saveLibraryViewPref,
} from "./library-prefs";

beforeEach(() => {
  localStorage.clear();
});

describe("library view preferences", () => {
  it("maps tabs and collections to stable view keys", () => {
    expect(libraryViewKey("all", null)).toBe("tab:all");
    expect(libraryViewKey("installed", null)).toBe("tab:installed");
    expect(libraryViewKey("all", "fav")).toBe("tab:fav");
    expect(libraryViewKey("platinum", null)).toBe("tab:platinum");
    expect(libraryViewKey("all", "plan-to-play")).toBe("col:plan-to-play");
    expect(libraryViewKey("all", "uncategorized")).toBe("col:uncategorized");
  });

  it("defaults All to letter grouping with A-Z, Installed to no grouping, and Plan to Play to HowLongToBeat length", () => {
    expect(defaultLibrarySort("tab:all")).toBe("alpha");
    expect(defaultLibraryGroupBy("tab:all")).toBe("letter");
    expect(defaultLibrarySort("tab:installed")).toBe("recent");
    expect(defaultLibraryGroupBy("tab:installed")).toBe("none");
    expect(defaultLibrarySort("col:plan-to-play")).toBe("storyShort");
    expect(defaultLibrarySort("col:whatever", "Plan to Play")).toBe("storyShort");
    expect(defaultLibrarySort("col:whatever", "Story games")).toBe("recent");
    expect(defaultLibraryGroupBy("col:whatever")).toBe("none");
    expect(isPlanToPlayCollection("plan-to-play-2")).toBe(true);
    expect(isPlanToPlayCollection("x", "  plan   to play  ")).toBe(true);
    expect(isPlanToPlayCollection("планы", "В планах играть")).toBe(true);
    expect(isPlanToPlayCollection("в-планах-играть-482913", "")).toBe(true);
    expect(isPlanToPlayCollection("x", "В планах играть - низкий приоритет")).toBe(true);
    expect(isPlanToPlayCollection("plans")).toBe(false);
  });

  it("remembers sort and grouping per tab and per collection independently", () => {
    const prefs = {};
    expect(resolveLibraryViewSort("tab:installed", prefs)).toBe("recent");
    expect(resolveLibraryViewGroupBy("tab:installed", prefs)).toBe("none");

    saveLibraryViewPref("tab:installed", { sort: "played", groupBy: "status" });
    saveLibraryViewPref("col:plan-to-play", { groupBy: "year" });
    saveLibraryViewPref("col:rpg", { sort: "rating" });

    const loaded = loadLibraryViewPrefs();
    expect(resolveLibraryViewSort("tab:installed", loaded)).toBe("played");
    expect(resolveLibraryViewGroupBy("tab:installed", loaded)).toBe("status");
    // Plan to Play keeps its HowLongToBeat default sort and only the chosen grouping.
    expect(resolveLibraryViewSort("col:plan-to-play", loaded)).toBe("storyShort");
    expect(resolveLibraryViewGroupBy("col:plan-to-play", loaded)).toBe("year");
    expect(resolveLibraryViewSort("col:rpg", loaded)).toBe("rating");
    // All was never changed, so its defaults still apply.
    expect(resolveLibraryViewSort("tab:all", loaded)).toBe("alpha");
    expect(resolveLibraryViewGroupBy("tab:all", loaded)).toBe("letter");
    // Another collection still starts from its own default.
    expect(resolveLibraryViewSort("col:next", loaded)).toBe("recent");
  });

  it("updates one field without dropping the other", () => {
    saveLibraryViewPref("tab:fav", { sort: "rating", groupBy: "letter" });
    saveLibraryViewPref("tab:fav", { sort: "alpha" });
    expect(loadLibraryViewPrefs()["tab:fav"]).toEqual({ sort: "alpha", groupBy: "letter" });
  });

  it("ignores malformed stored entries", () => {
    localStorage.setItem(
      LIB_VIEW_PREFS_KEY,
      JSON.stringify({
        "tab:all": { sort: "bogus", groupBy: "letter" },
        "col:x": "oops",
        "col:y": { sort: "platinum", groupBy: "nope" },
      }),
    );
    const prefs = loadLibraryViewPrefs();
    expect(prefs["tab:all"]).toEqual({ groupBy: "letter" });
    expect(prefs["col:x"]).toBeUndefined();
    expect(prefs["col:y"]).toEqual({ sort: "achievements" });
  });

  it("honours explicit legacy choices while keeping the new defaults elsewhere", () => {
    // The retired single value was written from every tab, so on its own it
    // must not hide the A-Z default for All.
    localStorage.setItem("efxlve-sort", "played");
    localStorage.setItem(LIB_GROUP_BY_KEY, "status");
    localStorage.setItem(SORT_TABS_KEY, JSON.stringify({ all: "series", installed: "alpha" }));

    expect(resolveLibraryViewSort("tab:all", {})).toBe("series");
    expect(resolveLibraryViewGroupBy("tab:all", {})).toBe("status");
    expect(resolveLibraryViewSort("tab:installed", {})).toBe("alpha");
    expect(resolveLibraryViewGroupBy("tab:installed", {})).toBe("none");
    expect(resolveLibraryViewSort("col:plan-to-play", {})).toBe("storyShort");

    localStorage.removeItem(SORT_TABS_KEY);
    expect(resolveLibraryViewSort("tab:all", {})).toBe("alpha");
  });

  it("explicit stored preferences win over legacy keys", () => {
    localStorage.setItem("efxlve-sort", "played");
    localStorage.setItem(LIB_GROUP_BY_KEY, "status");
    localStorage.setItem(LIB_VIEW_PREFS_KEY, JSON.stringify({ "tab:all": { sort: "alpha", groupBy: "letter" } }));
    const prefs = loadLibraryViewPrefs();
    expect(resolveLibraryViewSort("tab:all", prefs)).toBe("alpha");
    expect(resolveLibraryViewGroupBy("tab:all", prefs)).toBe("letter");
  });
});
