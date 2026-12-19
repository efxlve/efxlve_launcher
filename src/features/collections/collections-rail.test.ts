import { beforeEach, describe, expect, it } from "vitest";
import { setEpicSummaries, setSteamSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import type { LibraryItem } from "../../core/types";
import {
  clearCollectionRailSearch,
  collectionRailData,
  filterCollectionRailRows,
  renderCollectionRail,
  syncCollectionRailActive,
} from "./collections-rail";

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

beforeEach(() => {
  document.body.innerHTML = "";
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.gameSeries = new Map();
  S.gameFranchises = new Map();
  S.igdbEnrichedKeys = new Set();
  S.colRailQuery = "";
  S.activeCollectionId = null;
  S.isColRailOpen = false;
  S.colRailCollapsed = false;
  S.hiddenGames = new Set();
  S.epicFav = new Set();
  S.epicSummaries = [];
  setSteamSummaries([]);
  setEpicSummaries([]);
});

function seedYakuzaLibrary(): void {
  setEpicSummaries([
    epic("epic:yakuza0", "Yakuza 0", true),
    epic("epic:kiwami2", "Yakuza Kiwami 2", false),
  ]);
  setSteamSummaries([steamItem("steam::2058190", "2058190", "Like a Dragon: Infinite Wealth", false)]);
  S.gameSeries.set("epic:yakuza0", ["Yakuza: Like a Dragon"]);
  S.gameSeries.set("steam::2058190", ["Yakuza: Like a Dragon"]);
  S.gameSeries.set("meta:likeadragoninfinitewealth", ["Yakuza: Like a Dragon"]);
  S.gameSeries.set("canon:likeadragoninfinitewealth", ["Yakuza: Like a Dragon"]);
  S.epicCollections = [
    { id: "story", name: "Story", app_names: ["epic:yakuza0"], emoji: "heart" },
  ];
  S.pinnedCollections = new Set(["story"]);
  S.libraryDataRev++;
}

describe("collections rail", () => {
  it("builds smart, series and manual rows from live state", () => {
    seedYakuzaLibrary();
    const data = collectionRailData();
    expect(data.series).toEqual([
      {
        key: "yakuza-like-a-dragon",
        id: "series:yakuza-like-a-dragon",
        name: "Yakuza: Like a Dragon",
        count: 3,
      },
    ]);
    expect(data.manual).toHaveLength(1);
    expect(data.manual[0]).toMatchObject({ id: "story", name: "Story", count: 1, pinned: true });
    expect(data.smart.some((entry) => entry.id === "smart:not-played" && entry.count > 0)).toBe(true);
  });

  it("renders the series section with save/pin actions and coverage", () => {
    seedYakuzaLibrary();
    const html = renderCollectionRail();
    expect(html).toContain('data-col-id="series:yakuza-like-a-dragon"');
    expect(html).toContain('data-act="series-pin"');
    expect(html).toContain('data-act="series-save"');
    expect(html).toContain("Yakuza: Like a Dragon");
    expect(html).toContain("Story");
    expect(html).toContain('data-act="toggle-pinned-collection"');
    expect(html).toContain('id="col-rail-series-foot"');
  });

  it("filters rows in place without dropping the series footer from the DOM", () => {
    seedYakuzaLibrary();
    document.body.innerHTML = renderCollectionRail();
    filterCollectionRailRows("story");
    const seriesWrap = document.querySelector<HTMLElement>('.col-rail-series-row[data-col-id="series:yakuza-like-a-dragon"]');
    const seriesSection = seriesWrap?.closest<HTMLElement>("[data-rail-section]");
    const storyWrap = document.querySelector<HTMLElement>('.col-rail-row-wrap[data-col-id="story"]');
    expect(seriesWrap?.hidden).toBe(true);
    expect(seriesSection?.hidden).toBe(true);
    expect(storyWrap?.hidden).toBe(false);
    clearCollectionRailSearch();
    expect(seriesWrap?.hidden).toBe(false);
    expect(S.colRailQuery).toBe("");
  });

  it("lists saved smart collections beside built-in smart rows with rule text", () => {
    setEpicSummaries([
      epic("epic:elden", "Elden Ring", true, ["Action", "RPG"]),
      epic("epic:hades", "Hades", false, ["Action"]),
      epic("epic:puzzle", "Tetris", false, ["Puzzle"]),
    ]);
    S.epicCollections = [
      {
        id: "smart_action",
        name: "Action games",
        app_names: [],
        kind: "smart",
        rules: { v: 1, all: [{ field: "genre", op: "any", values: ["Action"] }] },
      },
    ];
    S.pinnedCollections = new Set(["smart_action"]);
    S.libraryDataRev++;
    const data = collectionRailData();
    expect(data.smartStored).toHaveLength(1);
    expect(data.smartStored[0]).toMatchObject({ id: "smart_action", name: "Action games", count: 2, kind: "smart", pinned: true });
    expect(data.smartStored[0].ruleText.length).toBe(1);
    const html = renderCollectionRail();
    expect(html).toContain('data-act="open-new-smart-collection"');
    expect(html).toContain('data-col-id="smart_action"');
    expect(html).toContain('data-act="edit-collection"');
  });

  it("syncs the active series row and drawer state in place", () => {
    seedYakuzaLibrary();
    document.body.innerHTML = `<div class="lib-page col-rail-open">${renderCollectionRail()}</div>`;
    S.activeCollectionId = "series:yakuza-like-a-dragon";
    S.isColRailOpen = true;
    syncCollectionRailActive();
    const row = document.querySelector<HTMLElement>('.col-rail-row[data-col-id="series:yakuza-like-a-dragon"]');
    expect(row?.classList.contains("active")).toBe(true);
    expect(row?.getAttribute("aria-current")).toBe("true");
    expect(S.isColRailOpen).toBe(false);
    expect(document.querySelector(".lib-page")?.classList.contains("col-rail-open")).toBe(false);
  });
});
