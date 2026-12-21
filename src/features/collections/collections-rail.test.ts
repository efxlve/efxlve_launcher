import { beforeEach, describe, expect, it } from "vitest";
import { setEpicSummaries, setSteamSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import type { LibraryItem } from "../../core/types";
import {
  clearCollectionRailSearch,
  collectionRailData,
  collectionRailSignature,
  filterCollectionRailRows,
  openCollectionRail,
  refreshCollectionRailInPlace,
  renderCollectionRail,
  setRailSeriesExpanded,
  syncCollectionRailActive,
  toggleCollectionRailPin,
  toggleCollectionRailSearch,
  toggleRailSection,
} from "./collections-rail";
import { COL_RAIL_PINNED_KEY } from "../../core/constants";
import { setCustomSummaries } from "../../core/selectors";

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
  localStorage.clear();
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.gameSeries = new Map();
  S.gameFranchises = new Map();
  S.igdbEnrichedKeys = new Set();
  S.colRailQuery = "";
  S.colRailSearchOpen = false;
  S.colRailCollapsedSections = new Set();
  S.colRailSeriesExpanded = false;
  S.activeCollectionId = null;
  S.isColRailOpen = false;
  S.colRailCollapsed = false;
  S.hiddenGames = new Set();
  S.epicFav = new Set();
  S.showSharedLibrary = false;
  S.sharedOwners = new Map();
  S.epicSummaries = [];
  setCustomSummaries([]);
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

function seedManySeries(count: number): void {
  const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"];
  const summaries: EpicSummary[] = [];
  for (let i = 0; i < count; i++) {
    const name = names[i] ?? `Series ${i}`;
    for (let g = 0; g < 2; g++) {
      const app = `epic:series-${i}-${g}`;
      summaries.push(epic(app, `${name} ${g + 1}`, false));
      S.gameSeries.set(app, [`${name} Collection`]);
    }
  }
  setEpicSummaries(summaries);
  S.libraryDataRev++;
}

describe("collections rail", () => {
  it("builds progress, series and collection rows from live state", () => {
    seedYakuzaLibrary();
    const data = collectionRailData();
    expect(data.totalGames).toBe(3);
    expect(data.series).toEqual([
      {
        key: "yakuza-like-a-dragon",
        id: "series:yakuza-like-a-dragon",
        name: "Yakuza: Like a Dragon",
        count: 3,
      },
    ]);
    expect(data.collections).toHaveLength(1);
    expect(data.collections[0]).toMatchObject({ id: "story", name: "Story", count: 1, pinned: true, kind: "manual" });
    expect(data.progress.some((entry) => entry.id === "smart:not-played" && entry.count > 0)).toBe(true);
  });

  it("keeps the rail signature stable when a data revision leaves rail values unchanged", () => {
    seedYakuzaLibrary();
    const before = collectionRailSignature();
    S.libraryDataRev++;
    expect(collectionRailSignature()).toBe(before);

    S.runningGames.add("epic:yakuza0");
    S.libraryDataRev++;
    expect(collectionRailSignature()).not.toBe(before);
  });

  it("renders the sections in order and moves creation into the Collections + menu", () => {
    seedYakuzaLibrary();
    const html = renderCollectionRail();
    const order = ["collections", "progress", "series"].map((key) =>
      html.indexOf(`data-rail-section="${key}"`),
    );
    expect(order.every((idx) => idx >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('data-act="series-pin"');
    expect(html).toContain('data-act="series-save"');
    expect(html).toContain("Yakuza: Like a Dragon");
    expect(html).toContain("Story");
    expect(html).toContain('data-act="toggle-pinned-collection"');
    expect(html).toContain('data-act="open-new-collection-modal"');
    expect(html).toContain('data-act="open-new-smart-collection"');
    // Every section starts open, and IGDB sync is automatic: no footer or button.
    expect(html).not.toContain('class="col-rail-section is-collapsed" data-rail-section="progress"');
    expect(html).not.toContain("col-rail-series-foot");
    expect(html).not.toContain('data-act="series-sync"');
    // The library quick views live in the nav strip, never duplicated in the rail.
    expect(html).not.toContain('data-rail-section="library"');
    expect(html).not.toContain("col-rail-library-row");
    expect(html).not.toContain("data-quick-view=");
    // No Collections/Series tabs: the header is a plain title and every
    // section lives in the same scroll list, Series last.
    expect(html).toContain('class="col-rail-title"');
    expect(html).not.toContain("col-rail-tab");
    expect(html).not.toContain("data-rail-tab");
  });

  it("filters rows in place", () => {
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

  it("keeps rail search focus, caret and scroll position across an in-place refresh", () => {
    seedYakuzaLibrary();
    S.colRailQuery = "story";
    S.colRailSearchOpen = true;
    document.body.innerHTML = `<div class="lib-page"><div id="col-rail-host">${renderCollectionRail()}</div></div>`;
    const input = document.getElementById("col-rail-search") as HTMLInputElement;
    const scroll = document.querySelector<HTMLElement>(".col-rail-scroll")!;
    input.focus();
    input.setSelectionRange(1, 1);
    scroll.scrollTop = 120;

    refreshCollectionRailInPlace();

    const nextInput = document.getElementById("col-rail-search") as HTMLInputElement;
    expect(nextInput).not.toBe(input);
    expect(document.activeElement).toBe(nextInput);
    expect(nextInput.selectionStart).toBe(1);
    expect(nextInput.selectionEnd).toBe(1);
    expect(document.querySelector<HTMLElement>(".col-rail-scroll")?.scrollTop).toBe(120);
  });

  it("starts the empty-collections add row hidden when a pre-set search excludes it", () => {
    S.epicCollections = [];
    S.colRailQuery = "zzz";
    document.body.innerHTML = `<div class="lib-page"><div id="col-rail-host">${renderCollectionRail()}</div></div>`;
    const addRow = document.querySelector<HTMLElement>(".col-rail-row-add");
    expect(addRow).not.toBeNull();
    expect(addRow?.hidden).toBe(true);
    clearCollectionRailSearch();
    expect(addRow?.hidden).toBe(false);
  });

  it("keeps rows rendered while a search is active so clearing it restores the full rail", () => {
    seedYakuzaLibrary();
    S.colRailQuery = "story";
    document.body.innerHTML = `<div class="lib-page"><div id="col-rail-host">${renderCollectionRail()}</div></div>`;
    expect(document.querySelector<HTMLElement>("[data-rail-nomatch]")?.hidden).toBe(true);
    clearCollectionRailSearch();
    const story = document.querySelector<HTMLElement>('.col-rail-row-wrap[data-col-id="story"]');
    const series = document.querySelector<HTMLElement>('.col-rail-series-row[data-col-id="series:yakuza-like-a-dragon"]');
    expect(story?.hidden).toBe(false);
    expect(series?.hidden).toBe(false);
  });

  it("places saved smart and manual collections together under COLLECTIONS with rule text", () => {
    setEpicSummaries([
      epic("epic:elden", "Elden Ring", true, ["Action", "RPG"]),
      epic("epic:hades", "Hades", false, ["Action"]),
      epic("epic:puzzle", "Tetris", false, ["Puzzle"]),
    ]);
    S.epicCollections = [
      { id: "manual_favs", name: "Favourites", app_names: ["epic:hades"] },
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
    expect(data.progress.every((entry) => entry.id.startsWith("smart:"))).toBe(true);
    expect(data.collections.map((entry) => entry.id)).toEqual(["smart_action", "manual_favs"]);
    const smartEntry = data.collections.find((entry) => entry.id === "smart_action");
    expect(smartEntry).toMatchObject({ name: "Action games", count: 2, kind: "smart", pinned: true });
    expect(smartEntry?.ruleText.length).toBe(1);
    const html = renderCollectionRail();
    expect(html).toContain('data-col-id="smart_action"');
    expect(html).toContain('data-col-id="manual_favs"');
    expect(html).toContain('data-act="edit-collection"');
  });

  it("persists section collapse state and patches the section in place", () => {
    seedYakuzaLibrary();
    document.body.innerHTML = `<div id="col-rail-host">${renderCollectionRail()}</div>`;
    toggleRailSection("progress");
    expect(S.colRailCollapsedSections.has("progress")).toBe(true);
    const section = document.querySelector<HTMLElement>('[data-rail-section="progress"]');
    expect(section?.classList.contains("is-collapsed")).toBe(true);
    expect(section?.querySelector(".col-rail-section-head")?.getAttribute("aria-expanded")).toBe("false");
    toggleRailSection("progress");
    expect(S.colRailCollapsedSections.has("progress")).toBe(false);
    expect(section?.classList.contains("is-collapsed")).toBe(false);
  });

  it("previews five series, keeps an out-of-preview active series visible and expands inline", () => {
    seedManySeries(7);
    document.body.innerHTML = `<div id="col-rail-host">${renderCollectionRail()}</div>`;
    const rowsBefore = [...document.querySelectorAll<HTMLElement>(".col-rail-series-row")];
    expect(rowsBefore.length).toBe(7);
    expect(rowsBefore.filter((row) => !row.classList.contains("col-rail-extra")).length).toBe(5);
    expect(document.querySelector('[data-act="col-rail-series-more"]')).toBeTruthy();

    S.activeCollectionId = "series:golf-collection";
    refreshCollectionRailInPlace();
    const active = document.querySelector<HTMLElement>('.col-rail-series-row[data-col-id="series:golf-collection"]');
    expect(active).toBeTruthy();
    expect(active?.classList.contains("col-rail-extra")).toBe(false);
    expect(active?.classList.contains("active")).toBe(true);

    setRailSeriesExpanded(true);
    expect(S.colRailSeriesExpanded).toBe(true);
    expect(document.querySelector(".col-rail-series-list")?.classList.contains("is-expanded")).toBe(true);
    expect(document.querySelector('[data-act="col-rail-series-less"]')).toBeTruthy();
  });

  it("syncs the active rows and drawer state in place", () => {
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

    S.activeCollectionId = null;
    S.epicFilter = "installed";
    syncCollectionRailActive();
    expect(document.querySelector<HTMLElement>('.col-rail-row[data-col-id="series:yakuza-like-a-dragon"]')?.classList.contains("active")).toBe(false);
  });

  it("toggles the collapsible search bar", () => {
    seedYakuzaLibrary();
    document.body.innerHTML = `<div id="col-rail-host">${renderCollectionRail()}</div>`;
    const rail = document.getElementById("col-rail")!;
    expect(rail.querySelector(".col-rail-search-bar")?.classList.contains("is-open")).toBe(false);

    toggleCollectionRailSearch();
    expect(S.colRailSearchOpen).toBe(true);
    expect(rail.querySelector(".col-rail-search-bar")?.classList.contains("is-open")).toBe(true);

    toggleCollectionRailSearch(false);
    expect(S.colRailSearchOpen).toBe(false);
    expect(rail.querySelector(".col-rail-search-bar")?.classList.contains("is-open")).toBe(false);
  });

  it("opens as a slide-over drawer when unpinned and persists pin/unpin state", () => {
    seedYakuzaLibrary();
    S.colRailCollapsed = true;
    document.body.innerHTML = `<div class="lib-page col-rail-collapsed"><div id="col-rail-host">${renderCollectionRail()}</div></div>`;

    openCollectionRail();
    expect(S.isColRailOpen).toBe(true);
    expect(S.colRailCollapsed).toBe(true);
    expect(document.querySelector(".lib-page")?.classList.contains("col-rail-open")).toBe(true);

    toggleCollectionRailPin();
    expect(S.colRailCollapsed).toBe(false);
    expect(S.isColRailOpen).toBe(false);
    expect(localStorage.getItem(COL_RAIL_PINNED_KEY)).toBe("true");
    expect(document.querySelector(".lib-page")?.classList.contains("col-rail-collapsed")).toBe(false);

    toggleCollectionRailPin();
    expect(S.colRailCollapsed).toBe(true);
    expect(localStorage.getItem(COL_RAIL_PINNED_KEY)).toBe("false");
    expect(document.querySelector(".lib-page")?.classList.contains("col-rail-collapsed")).toBe(true);
  });
});
