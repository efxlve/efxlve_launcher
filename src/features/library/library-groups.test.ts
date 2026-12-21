import { beforeEach, describe, expect, it } from "vitest";
import { S, applyTabSort, setTabSort } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import { t } from "../../i18n";
import {
  buildLibraryGroups,
  libraryGroupsFor,
  renderGroupedLibraryItems,
  setLibGroupBy,
  toggleLibGroupCollapsed,
} from "./library-groups";

function epic(appName: string, title: string, installed: boolean, updateAvailable = false): EpicSummary {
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
    updateAvailable,
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
  S.libGroupBy = "status";
  S.epicSort = "alpha";
  S.collapsedLibGroups = new Set();
  S.availableUpdates = new Map();
});

describe("library grouping", () => {
  it("suppresses a single resulting group so the plain grid renders without a shelf header", () => {
    const games = [epic("a", "A", false), epic("b", "B", false), epic("c", "C", false)];
    const built = buildLibraryGroups(games);
    expect(built).toHaveLength(1);
    expect(built[0].label).toBe(t("lib.filterNotInstalled"));
    expect(libraryGroupsFor(games)).toEqual([]);
  });

  it("keeps multiple groups and mounts cards progressively", () => {
    const games = [
      epic("a", "A", true),
      epic("b", "B", false),
      epic("c", "C", false),
      epic("d", "D", false, true),
    ];
    const groups = libraryGroupsFor(games);
    expect(groups.map((group) => group.id)).toEqual(["update", "installed", "notInstalled"]);
    const rendered = renderGroupedLibraryItems(
      groups,
      2,
      (item) => `<div class="pcard" data-lib-item="${item.appName}"></div>`,
      (inner) => `<div class="pgrid">${inner}</div>`,
    );
    expect(rendered.html).toContain('data-lib-group="status:update"');
    expect(rendered.html).toContain('data-lib-group="status:installed"');
    expect(rendered.html).toContain('data-lib-group="status:notInstalled"');
    expect(rendered.html).toContain(`<span class="lib-group-title">${t("lib.filterNotInstalled")}</span>`);
    expect(rendered.mountedItems.map((item) => item.appName)).toEqual(["d", "a"]);
    expect(rendered.hasMore).toBe(true);
  });

  it("remembers collapsed shelves by group key", () => {
    const games = [epic("a", "A", true), epic("b", "B", false)];
    toggleLibGroupCollapsed("status:installed");
    const groups = libraryGroupsFor(games);
    expect(groups.find((group) => group.collapseKey === "status:installed")?.collapsed).toBe(true);
    expect(groups.find((group) => group.collapseKey === "status:notInstalled")?.collapsed).toBe(false);
  });

  it("returns no groups when grouping is off and sort is not genre", () => {
    S.libGroupBy = "none";
    S.epicSort = "alpha";
    expect(libraryGroupsFor([epic("a", "A", true), epic("b", "B", false)])).toEqual([]);
  });

  it("groups games alphabetically by letter (#, A–Z) with Turkish folding and reverse order under alphaDesc", () => {
    S.libGroupBy = "letter";
    S.epicSort = "alpha";
    const games = [
      epic("1", "2048", false),
      epic("2", "İstanbul Runner", false),
      epic("3", "Alan Wake", true),
      epic("4", "Zelda", false),
    ];
    const asc = libraryGroupsFor(games);
    expect(asc.map((g) => g.id)).toEqual(["#", "A", "I", "Z"]);
    expect(asc.map((g) => g.collapseKey)).toEqual(["letter:#", "letter:A", "letter:I", "letter:Z"]);

    S.epicSort = "alphaDesc";
    const desc = libraryGroupsFor(games);
    expect(desc.map((g) => g.id)).toEqual(["Z", "I", "A", "#"]);
  });

  it("marks each shelf with its first item so the alpha rail never has to scan cards", () => {
    const games = [epic("a", "Alan Wake", true), epic("b", "Braid", false)];
    S.libGroupBy = "letter";
    const groups = libraryGroupsFor(games);
    const rendered = renderGroupedLibraryItems(
      groups,
      10,
      (item) => `<div class="pcard" data-lib-item="${item.appName}"></div>`,
      (inner) => `<div class="pgrid">${inner}</div>`,
    );
    expect(rendered.html).toContain('data-lib-group="letter:A" data-lib-first="a"');
    expect(rendered.html).toContain('data-lib-group="letter:B" data-lib-first="b"');
  });

  it("places the scroll sentinel after the last mounted shelf, before the empty shelf headers", () => {
    const games = [epic("a", "A", true), epic("b", "B", false), epic("c", "C", false)];
    S.libGroupBy = "status";
    const groups = libraryGroupsFor(games);
    expect(groups.map((group) => group.id)).toEqual(["installed", "notInstalled"]);
    const rendered = renderGroupedLibraryItems(
      groups,
      1,
      (item) => `<div class="pcard" data-lib-item="${item.appName}"></div>`,
      (inner) => `<div class="pgrid">${inner}</div>`,
      `<div id="lib-scroll-sentinel" class="lib-sentinel"></div>`,
    );
    document.body.innerHTML = rendered.html;
    const sentinel = document.getElementById("lib-scroll-sentinel")!;
    expect((sentinel.previousElementSibling as HTMLElement).dataset.libGroup).toBe("status:installed");
    expect((sentinel.nextElementSibling as HTMLElement).dataset.libGroup).toBe("status:notInstalled");
    expect((sentinel.nextElementSibling as HTMLElement).classList.contains("lib-group")).toBe(true);
  });

  it("remembers sort and grouping separately for each tab and collection", () => {
    const saved = {
      prefs: S.libraryViewPrefs,
      tabSorts: S.tabSorts,
      sort: S.epicSort,
      group: S.libGroupBy,
      filter: S.epicFilter,
      col: S.activeCollectionId,
    };
    try {
      localStorage.clear();
      S.libraryViewPrefs = {};
      S.activeCollectionId = null;
      S.epicFilter = "all";
      applyTabSort();
      expect(S.epicSort).toBe("alpha");
      expect(S.libGroupBy).toBe("letter");

      S.epicFilter = "installed";
      applyTabSort();
      expect(S.epicSort).toBe("recent");
      expect(S.libGroupBy).toBe("none");
      setLibGroupBy("status");
      setTabSort("played");

      S.epicFilter = "all";
      applyTabSort();
      expect(S.epicSort).toBe("alpha");
      expect(S.libGroupBy).toBe("letter");

      S.epicFilter = "installed";
      applyTabSort();
      expect(S.epicSort).toBe("played");
      expect(S.libGroupBy).toBe("status");
    } finally {
      S.libraryViewPrefs = saved.prefs;
      S.tabSorts = saved.tabSorts;
      S.epicSort = saved.sort;
      S.libGroupBy = saved.group;
      S.epicFilter = saved.filter;
      S.activeCollectionId = saved.col;
      localStorage.clear();
    }
  });
});
