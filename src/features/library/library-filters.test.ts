import { beforeEach, describe, expect, it } from "vitest";
import { rebuildAllGamesMap } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicAchievementSummary, EpicSummary } from "../../epic";
import { achievementBucketsOf, matchesLibFilters } from "./library-filters";

function summary(over: Partial<EpicAchievementSummary>): EpicAchievementSummary {
  return {
    app_name: "App",
    user_unlocked: 0,
    total_achievements: 0,
    user_xp: 0,
    total_xp: 0,
    is_platinum: false,
    supported: true,
    progress_known: true,
    ...over,
  };
}

function game(appName = "App", title = "Game"): EpicSummary {
  return {
    appName,
    title,
    version: "",
    cover: null,
    description: "",
    dlcCount: 0,
    installed: false,
    installPath: null,
    installSize: 0,
    installedVersion: null,
    updateAvailable: false,
  };
}

beforeEach(() => {
  S.separateCopies = true;
  S.epicAchSummaries = {};
  S.companionAchSummaries = {};
  S.cachedAchSummaries = {};
  S.epicSummaries = [];
  S.steamSummaries = [];
  S.gogSummaries = [];
  S.companionSummaries = [];
  S.amazonSummaries = [];
  S.itchSummaries = [];
  S.customSummaries = [];
  rebuildAllGamesMap();
  for (const set of Object.values(S.libFilters)) set.clear();
  S.libFiltersRev = 0;
});

describe("library achievement facet", () => {
  it("knows the set size but not progress from metadata alone", () => {
    S.epicAchSummaries.App = summary({ total_achievements: 10, progress_known: false });
    expect(achievementBucketsOf(game())).toEqual({
      has: true,
      inProgress: false,
      complete: false,
    });
  });

  it("separates partial progress from a finished set", () => {
    S.epicAchSummaries.App = summary({ total_achievements: 10, user_unlocked: 4 });
    expect(achievementBucketsOf(game()).inProgress).toBe(true);
    expect(achievementBucketsOf(game()).complete).toBe(false);

    S.epicAchSummaries.App = summary({ total_achievements: 10, user_unlocked: 10 });
    expect(achievementBucketsOf(game()).inProgress).toBe(false);
    expect(achievementBucketsOf(game()).complete).toBe(true);
  });

  it("uses the platinum and mythic flags as a finished set", () => {
    S.epicAchSummaries.App = summary({ total_achievements: 10, user_unlocked: 4, is_platinum: true });
    expect(achievementBucketsOf(game()).complete).toBe(true);

    S.epicAchSummaries.App = summary({ total_achievements: 10, user_unlocked: 4, is_mythic: true });
    expect(achievementBucketsOf(game()).complete).toBe(true);
  });

  it("ignores a game the stores have no set for", () => {
    expect(achievementBucketsOf(game())).toEqual({
      has: false,
      inProgress: false,
      complete: false,
    });
  });

  it("filters the library by the selected bucket", () => {
    S.epicAchSummaries.Done = summary({
      app_name: "Done",
      total_achievements: 10,
      user_unlocked: 10,
    });
    S.epicAchSummaries.Started = summary({
      app_name: "Started",
      total_achievements: 10,
      user_unlocked: 3,
    });

    S.libFilters.achievements.add("complete");
    expect(matchesLibFilters(game("Done"))).toBe(true);
    expect(matchesLibFilters(game("Started"))).toBe(false);

    S.libFilters.achievements.clear();
    S.libFilters.achievements.add("inProgress");
    expect(matchesLibFilters(game("Done"))).toBe(false);
    expect(matchesLibFilters(game("Started"))).toBe(true);
  });

  it("follows a sibling copy's set in a merged library", () => {
    S.separateCopies = false;
    S.epicSummaries = [game("EpicKey", "Shared Game")];
    S.steamSummaries = [
      {
        key: "steam::42",
        source: "steam",
        id: "42",
        title: "Shared Game",
        developer: "",
        version: "",
        installedVersion: null,
        installed: false,
        installPath: null,
        installSize: 0,
        coverUrl: null,
        heroUrl: null,
        description: "",
        updateAvailable: false,
        cloudSavesSupported: false,
        dlcCount: 0,
      },
    ];
    rebuildAllGamesMap();
    // The Epic copy knows the set but has no progress on it.
    S.epicAchSummaries.EpicKey = summary({
      app_name: "EpicKey",
      total_achievements: 10,
      user_unlocked: 0,
    });
    S.epicAchSummaries["steam::42"] = summary({
      app_name: "steam::42",
      total_achievements: 40,
      user_unlocked: 40,
    });

    const done = achievementBucketsOf(game("EpicKey", "Shared Game"));
    expect(done.has).toBe(true);
    expect(done.complete).toBe(true);
    expect(done.inProgress).toBe(false);

    S.epicAchSummaries["steam::42"] = summary({
      app_name: "steam::42",
      total_achievements: 40,
      user_unlocked: 20,
    });
    const partial = achievementBucketsOf(game("EpicKey", "Shared Game"));
    expect(partial.complete).toBe(false);
    expect(partial.inProgress).toBe(true);
  });
});
