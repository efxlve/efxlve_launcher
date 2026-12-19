import { beforeEach, describe, expect, it } from "vitest";
import type { CollectionRules } from "../../core/collection-rules";
import { S } from "../../core/state";
import type { EpicSummary, GameCollection } from "../../epic-model";
import { setEpicSummaries, setSteamSummaries } from "../../core/selectors";
import {
  collectionMemberCount,
  collectionMemberGames,
  rulesFromLibFilters,
  seriesUpgradeTarget,
  smartCollectionGames,
  smartCollectionMembership,
  uniqueCollectionName,
} from "./collection-rule-facts";
import type { LibFilters, LibraryItem } from "../../core/types";

function epic(appName: string, title: string, installed: boolean, genres?: string[]): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "",
    dlcCount: 0,
    installed,
    installPath: installed ? `C:\\Games\\${appName}` : null,
    installSize: installed ? 1024 : 0,
    installedVersion: installed ? "1.0" : null,
    updateAvailable: false,
    ...(genres ? { genres } : {}),
  };
}

function steamItem(key: string, id: string, title: string, installed: boolean): LibraryItem {
  return {
    key,
    source: "steam",
    id,
    title,
    developer: "",
    version: "1.0",
    installedVersion: installed ? "1.0" : null,
    installed,
    installPath: installed ? `C:\\Games\\${id}` : null,
    installSize: installed ? 1024 : 0,
    coverUrl: null,
    heroUrl: null,
    description: "",
    updateAvailable: false,
    cloudSavesSupported: false,
    dlcCount: 0,
  };
}

function collection(id: string, name: string, appNames: string[]): GameCollection {
  return { id, name, app_names: appNames };
}

function emptyFilters(): LibFilters {
  return {
    status: new Set(),
    playtime: new Set(),
    size: new Set(),
    genres: new Set(),
    years: new Set(),
    ratings: new Set(),
    developers: new Set(),
    achievements: new Set(),
  };
}

beforeEach(() => {
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.gameSeries = new Map();
  S.gameFranchises = new Map();
  S.gameStatus = new Map();
  S.customSortNames = {};
  S.customTitles = {};
  S.hiddenGames = new Set();
  S.epicFav = new Set();
  S.availableUpdates = new Map();
  S.epicSummaries = [];
  setSteamSummaries([]);
  setEpicSummaries([]);
});

describe("rulesFromLibFilters", () => {
  it("serialises active facets into AND-ed conditions", () => {
    const f = emptyFilters();
    f.status.add("installed");
    f.achievements.add("complete");
    f.achievements.add("has");
    f.playtime.add("never");
    f.size.add("over50");
    f.genres.add("Action");
    f.genres.add("RPG");
    f.years.add("2010s");
    f.ratings.add("80");
    f.developers.add("FromSoftware");
    expect(rulesFromLibFilters(f)).toEqual({
      v: 1,
      all: [
        { field: "installed", op: "is", values: [true] },
        { field: "achievements", op: "any", values: ["complete", "has"] },
        { field: "playtime", op: "any", values: ["never"] },
        { field: "size", op: "any", values: ["over50"] },
        { field: "genre", op: "any", values: ["Action", "RPG"] },
        { field: "year", op: "any", values: ["2010s"] },
        { field: "rating", op: "any", values: ["80"] },
        { field: "developer", op: "any", values: ["FromSoftware"] },
      ],
    });
  });

  it("omits installed when both installed and not-installed are selected (OR = all)", () => {
    const f = emptyFilters();
    f.status.add("installed");
    f.status.add("notInstalled");
    f.status.add("update");
    expect(rulesFromLibFilters(f).all).toEqual([{ field: "update", op: "is", values: [true] }]);
    const onlyNot = emptyFilters();
    onlyNot.status.add("notInstalled");
    expect(rulesFromLibFilters(onlyNot).all).toEqual([{ field: "installed", op: "is", values: [false] }]);
  });

  it("returns an empty rule list for empty filters", () => {
    expect(rulesFromLibFilters(emptyFilters())).toEqual({ v: 1, all: [] });
  });
});

describe("smart collection membership", () => {
  it("evaluates genre and title rules over the deduplicated library", () => {
    setEpicSummaries([
      epic("epic:elden", "Elden Ring", true, ["Action", "RPG"]),
      epic("epic:dark", "Dark Souls", false, ["Action", "RPG"]),
    ]);
    setSteamSummaries([steamItem("steam::1145360", "1145360", "Hades", true)]);
    S.libraryDataRev++;

    const action: CollectionRules = { v: 1, all: [{ field: "genre", op: "any", values: ["Action"] }] };
    expect(smartCollectionGames(action)).toEqual(["epic:elden", "epic:dark"]);
    const membership = smartCollectionMembership(action);
    expect(membership.keys.has("epic:elden")).toBe(true);
    expect(membership.keys.has("steam::1145360")).toBe(false);

    const darkTitle: CollectionRules = { v: 1, all: [{ field: "title", op: "contains", values: ["dark"] }] };
    expect(smartCollectionGames(darkTitle)).toEqual(["epic:dark"]);
  });

  it("keeps approved/installed and title rules independent", () => {
    setEpicSummaries([epic("epic:a", "Installed One", true, ["Action"]), epic("epic:b", "Not Installed", false, ["Action"])]);
    S.libraryDataRev++;
    const installed: CollectionRules = {
      v: 1,
      all: [
        { field: "genre", op: "any", values: ["Action"] },
        { field: "installed", op: "is", values: [true] },
      ],
    };
    expect(smartCollectionGames(installed)).toEqual(["epic:a"]);
  });

  it("matches series rules through IGDB names, heuristic-merged groups and single-game series", () => {
    setEpicSummaries([
      epic("epic:y0", "Yakuza 0", true),
      epic("epic:kiwami2", "Yakuza Kiwami 2", false),
      epic("steam:lad8", "Like a Dragon: Infinite Wealth", false),
      epic("epic:ishin", "Like a Dragon: Ishin!", true),
      epic("epic:portal", "Portal 2", true),
    ]);
    S.gameSeries.set("epic:y0", ["Yakuza: Like a Dragon"]);
    S.gameSeries.set("steam:lad8", ["Yakuza: Like a Dragon"]);
    // Ishin is a single owned game in the series: no detected group, only IGDB data.
    S.gameSeries.set("epic:ishin", ["Yakuza: Like a Dragon"]);
    S.libraryDataRev++;

    const seriesRule: CollectionRules = {
      v: 1,
      all: [{ field: "series", op: "any", values: ["Yakuza: Like a Dragon"] }],
    };
    expect(smartCollectionGames(seriesRule)).toEqual(["epic:y0", "epic:kiwami2", "steam:lad8", "epic:ishin"]);
  });
});

describe("stored collection helpers", () => {
  it("reads smart member counts and manual member lists", () => {
    setEpicSummaries([epic("epic:a", "Alpha", true, ["Action"]), epic("epic:b", "Beta", false, ["Puzzle"])]);
    S.libraryDataRev++;
    const smart: GameCollection = {
      id: "smart_action",
      name: "Action",
      app_names: [],
      kind: "smart",
      rules: { v: 1, all: [{ field: "genre", op: "any", values: ["Action"] }] },
    };
    const manual = collection("manual", "Hand", ["epic:a", "epic:b"]);
    expect(collectionMemberGames(smart)).toEqual(["epic:a"]);
    expect(collectionMemberCount(smart)).toBe(1);
    expect(collectionMemberGames(manual)).toEqual(["epic:a", "epic:b"]);
  });

  it("offers the series upgrade only for manual collections that mirror a detected series", () => {
    setEpicSummaries([
      epic("epic:y0", "Yakuza 0", true),
      epic("epic:kiwami2", "Yakuza Kiwami 2", false),
      epic("epic:portal", "Portal 2", true),
    ]);
    S.gameSeries.set("epic:y0", ["Yakuza: Like a Dragon"]);
    S.gameSeries.set("epic:kiwami2", ["Yakuza: Like a Dragon"]);
    S.libraryDataRev++;

    expect(seriesUpgradeTarget(collection("y", "Yakuza Series", ["epic:y0"]))?.name).toBe("Yakuza: Like a Dragon");
    expect(seriesUpgradeTarget(collection("named", "Yakuza: Like a Dragon", ["epic:y0", "epic:kiwami2"]))?.name).toBe("Yakuza: Like a Dragon");
    expect(seriesUpgradeTarget(collection("story", "Story", ["epic:y0"]))).toBeNull();
    expect(seriesUpgradeTarget(collection("mixed", "Yakuza Series", ["epic:y0", "epic:portal"]))).toBeNull();
    expect(
      seriesUpgradeTarget({ id: "smart", name: "Yakuza Series", app_names: [], kind: "smart", rules: { v: 1, all: [] } }),
    ).toBeNull();
  });

  it("builds unique snapshot names", () => {
    S.epicCollections = [collection("1", "Hades (Snapshot)", [])];
    expect(uniqueCollectionName("Hades (Snapshot)")).toBe("Hades (Snapshot) 2");
    expect(uniqueCollectionName("Portal (Snapshot)")).toBe("Portal (Snapshot)");
  });
});
