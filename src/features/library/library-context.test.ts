import { beforeEach, describe, expect, it } from "vitest";
import { setEpicSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import { t } from "../../i18n";
import { renderLibraryContext } from "./library-context";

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

beforeEach(() => {
  document.body.innerHTML = "";
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.gameSeries = new Map();
  S.gameFranchises = new Map();
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.epicViewMode = "grid";
  S.colRailCollapsed = true;
  S.colRailSearchOpen = false;
  S.libFilters.status.clear();
  S.libFilters.playtime.clear();
  S.libFilters.size.clear();
  S.libFilters.genres.clear();
  S.libFilters.years.clear();
  S.libFilters.ratings.clear();
  S.libFilters.developers.clear();
  S.epicAchSummaries = {};
  S.cachedAchSummaries = {};
  S.libFilters.achievements.clear();
  setEpicSummaries([
    epic("epic:yakuza0", "Yakuza 0", true, ["Action"]),
    epic("epic:kiwami2", "Yakuza Kiwami 2", false, ["Action"]),
  ]);
  S.epicCollections = [
    { id: "story", name: "Story", app_names: ["epic:yakuza0"], emoji: "heart" },
  ];
  S.libraryDataRev++;
});

describe("library context strip", () => {
  it("renders nothing when no lens or advanced filter is active", () => {
    expect(renderLibraryContext()).toBe("");
  });

  it("renders the active manual collection with pin, edit, clear and an installed readout", () => {
    S.activeCollectionId = "story";
    const html = renderLibraryContext();
    expect(html).toContain('id="lib-context"');
    expect(html).toContain("Story");
    expect(html).not.toContain("lib-context-kind");
    expect(html).toContain(`1 / 1 ${t("common.installed")}`);
    expect(html).not.toContain("lib-context-progress");
    expect(html).not.toContain("lib-context-ach");
    // The header owns the visible count; the strip does not repeat it.
    expect(html).not.toContain(t("col.gameCount", { count: 1 }));
    expect(html).toContain(t("col.pinToTabs"));
    expect(html).toContain('data-act="toggle-pinned-collection"');
    expect(html).toContain('data-act="edit-collection"');
    expect(html).toContain('data-act="select-col-filter" data-col-id="all"');
    expect(html).not.toContain("lib-context-more");
  });

  it("keeps the title in the DOM and marks the pinned chip as its owner", () => {
    S.epicCollections = [
      {
        id: "spider",
        name: "Marvel's Spider-Man",
        app_names: [],
        kind: "smart",
        emoji: "spider",
        rules: { v: 1, all: [{ field: "series", op: "any", values: ["Marvel's Spider-Man"] }] },
      },
    ];
    S.pinnedCollections = new Set(["spider"]);
    S.colRailCollapsed = true;
    S.colRailSearchOpen = false;
    S.activeCollectionId = "spider";
    S.libraryDataRev++;
    const html = renderLibraryContext();
    expect(html).toContain(`0 / 0 ${t("common.installed")}`);
    expect(html).not.toContain("lib-context-progress");
    expect(html).not.toContain("lib-context-kind");
    expect(html).not.toContain("lib-context-rule");
    expect(html).not.toContain(t("col.smartTag"));
    expect(html).not.toContain(t("col.gameCount", { count: 0 }));
    document.body.innerHTML = `<div class="lib-page col-rail-collapsed">${html}</div>`;
    const lens = document.querySelector(".lib-context-lens")!;
    expect(lens.classList.contains("lib-context-repeat-chip")).toBe(true);
    expect(lens.classList.contains("lib-context-repeat-rail")).toBe(false);
    expect(document.querySelector(".lib-context-title")?.textContent).toBe("Marvel's Spider-Man");
  });

  it("marks the pinned rail as the title owner while keeping the title in the DOM", () => {
    S.activeCollectionId = "story";
    S.colRailCollapsed = false;
    const html = renderLibraryContext();
    document.body.innerHTML = `<div class="lib-page">${html}</div>`;
    const lens = document.querySelector(".lib-context-lens")!;
    expect(lens.classList.contains("lib-context-repeat-rail")).toBe(true);
    expect(lens.classList.contains("lib-context-repeat-chip")).toBe(false);
    expect(document.querySelector(".lib-context-title")?.textContent).toBe("Story");
  });

  it("keeps the collection title visible in Split view where the nav strip is hidden", () => {
    S.pinnedCollections = new Set(["story"]);
    S.colRailCollapsed = true;
    S.epicViewMode = "split";
    S.activeCollectionId = "story";
    const html = renderLibraryContext();
    expect(S.epicViewMode).toBe("split");
    expect(html).not.toContain("lib-context-repeat-");
    expect(html).toContain("lib-context-title");
    expect(html).toContain("Story");
  });

  it("renders Snapshot directly in the context strip of a smart collection", () => {
    S.epicCollections = [
      {
        id: "smart_action",
        name: "Action games",
        app_names: [],
        kind: "smart",
        rules: { v: 1, all: [{ field: "genre", op: "any", values: ["Action"] }] },
      },
    ];
    S.activeCollectionId = "smart_action";
    S.libraryDataRev++;
    const html = renderLibraryContext();
    expect(html).not.toContain("lib-context-kind");
    expect(html).not.toContain(t("col.smartTag"));
    // A rule that adds real information (Genre: Action) stays as a chip.
    expect(html).toContain("lib-context-rule");
    expect(html).not.toContain("lib-context-more");
    expect(html).toContain('data-act="snapshot-smart-collection"');
    expect(html).toContain(t("col.snapshot"));
  });

  it("renders virtual series actions (save, pin, snapshot) and the series kind", () => {
    S.gameSeries.set("epic:yakuza0", ["Yakuza: Like a Dragon"]);
    S.gameSeries.set("epic:kiwami2", ["Yakuza: Like a Dragon"]);
    S.libraryDataRev++;
    S.activeCollectionId = "series:yakuza-like-a-dragon";
    const html = renderLibraryContext();
    expect(html).toContain("Yakuza: Like a Dragon");
    expect(html).not.toContain("lib-context-kind");
    expect(html).toContain('data-act="series-save"');
    expect(html).toContain('data-act="series-pin"');
    expect(html).toContain('data-act="series-snapshot"');
    expect(html).toContain(t("col.seriesSave"));
  });

  it("renders a built-in progress lens with snapshot and clear only", () => {
    S.activeCollectionId = "smart:not-played";
    const html = renderLibraryContext();
    expect(html).not.toContain("lib-context-kind");
    expect(html).toContain('data-act="snapshot-smart-collection"');
    expect(html).not.toContain("lib-context-more");
    expect(html).not.toContain('data-act="edit-collection"');
    expect(html).toContain('data-act="select-col-filter" data-col-id="all"');
  });

  it("replaces the installed meter with earned and total achievements for the lens members", () => {
    S.epicAchSummaries = {
      "epic:yakuza0": {
        app_name: "epic:yakuza0",
        user_unlocked: 12,
        total_achievements: 50,
        user_xp: 120,
        total_xp: 500,
        is_platinum: false,
        supported: true,
        progress_known: true,
      },
      "epic:kiwami2": {
        app_name: "epic:kiwami2",
        user_unlocked: 0,
        total_achievements: 30,
        user_xp: 0,
        total_xp: 300,
        is_platinum: false,
        supported: true,
        progress_known: true,
      },
    };
    S.activeCollectionId = "story";
    const html = renderLibraryContext();
    // Story only contains yakuza0, so kiwami2's set is not summed.
    expect(html).toContain(`title="12 / 50 ${t("col.fieldAchievements")}"`);
    expect(html).toContain(">12 / 50<");
    expect(html).not.toContain("12 / 80");
    expect(html).not.toContain("lib-context-progress");

    S.activeCollectionId = "smart:not-played";
    const whole = renderLibraryContext();
    expect(whole).toContain("12 / 80");
  });

  it("combines the active lens with removable filter chips and filter actions", () => {
    S.activeCollectionId = "story";
    S.libFilters.status.add("installed");
    const html = renderLibraryContext();
    expect(html).toContain("lib-context-sep");
    expect(html).toContain('data-act="lib-filter-toggle" data-group="status" data-value="installed"');
    expect(html).toContain('data-act="lib-filter-clear"');
    expect(html).toContain('data-act="save-filters-as-collection"');
    expect(html).toContain(t("lib.filterClear"));
    expect(html).toContain(t("col.saveFilters"));

    S.activeCollectionId = null;
    const filtersOnly = renderLibraryContext();
    expect(filtersOnly).toContain("is-filters-only");
    expect(filtersOnly).toContain(t("lib.filters"));
    expect(filtersOnly).not.toContain("lib-context-actions");
  });
});
