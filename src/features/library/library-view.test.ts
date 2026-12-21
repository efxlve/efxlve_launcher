import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

import { rememberViewHtml, rememberedViewHtml } from "../../core/render";
import { rebuildAllGamesMap, setEpicSummaries, totalLibraryGamesCount } from "../../core/selectors";
import { S } from "../../core/state";
import type { LibraryItem } from "../../core/types";
import type { EpicSummary } from "../../epic-model";
import { libFiltersActiveCount } from "./library-filters";
const { epicVisibleSummaries, resetLibraryForSplit, updateLibraryFilterInPlace } = await import("./library-view");

function epic(appName: string, title: string): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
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

function companionItem(source: LibraryItem["source"], id: string, title: string): LibraryItem {
  return {
    key: `${source}::${id}`,
    source,
    id,
    title,
    developer: "",
    version: "1.0",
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
  };
}

describe("library base count", () => {
  beforeEach(() => {
    S.activeCollectionId = null;
    S.epicFilter = "all";
    S.query = "";
    S.separateCopies = false;
    S.showSharedLibrary = false;
    S.sharedOwners = new Map();
    S.gogSummaries = [];
    S.amazonSummaries = [];
    S.itchSummaries = [];
    S.steamSummaries = [];
    S.companionSummaries = [];
    S.customSummaries = [];
    S.hiddenGames = new Set();
    S.enabledStores = new Set();
    S.preferredVersions = {};
    S.epicCopyOverrides = new Map();
    for (const bucket of Object.values(S.libFilters)) bucket.clear();
    setEpicSummaries([]);
  });

  it("counts shared-library rows the same way as the grid", () => {
    S.showSharedLibrary = true;
    // The shared index carries a key the active library also owns, with a
    // different title: the grid shows it as its own card and the total must too.
    S.sharedOwners = new Map([
      ["epic:1", { key: "epic:1", title: "Other Game", cover: null, store: "epic", ownerKey: "epic:old", ownerName: "Old" }],
    ]);
    setEpicSummaries([epic("epic:1", "Active Game")]);

    expect(epicVisibleSummaries().length).toBe(2);
    expect(totalLibraryGamesCount()).toBe(2);
  });

  it("drops the remembered page HTML after an in-place filter update", () => {
    S.view = "library";
    S.epicViewMode = "grid";
    setEpicSummaries([epic("epic:1", "Spider-Man")]);
    document.body.innerHTML = `<div id="view"><div id="lib-results"></div></div>`;
    rememberViewHtml("<div>all view</div>");
    expect(updateLibraryFilterInPlace()).toBe(true);
    // The DOM now holds the collection result; a later All click must not skip
    // the full render because its HTML matches the stale remembered page.
    expect(rememberedViewHtml()).toBeNull();
  });

  it("keeps an EA App copy visible when only the primary store's copy is hidden", () => {
    setEpicSummaries([epic("epic:gta", "Grand Theft Auto V")]);
    S.companionSummaries = [companionItem("ea", "gta", "Grand Theft Auto V")];
    S.hiddenGames = new Set(["epic:gta"]);
    S.libraryDataRev++;
    rebuildAllGamesMap();

    expect(epicVisibleSummaries().map((item) => item.appName)).toEqual(["ea::gta"]);
    expect(totalLibraryGamesCount()).toBe(1);
  });
});

describe("resetLibraryForSplit", () => {
  const savedPrefs = S.libraryViewPrefs;
  beforeEach(() => {
    S.activeCollectionId = "twd";
    S.epicFilter = "installed";
    S.query = "walking";
    S.libFilters.status.add("installed");
    S.splitSearchQuery = "walk";
    S.splitInstalledOnly = true;
    S.libraryViewPrefs = { ...savedPrefs, "tab:all": { sort: "alpha", groupBy: "none" } };
    S.epicSort = "recent";
    S.libGroupBy = "letter";
  });

  it("drops carried-over filters and applies the All tab sort and grouping for Split", () => {
    resetLibraryForSplit();
    expect(S.activeCollectionId).toBeNull();
    expect(S.epicFilter).toBe("all");
    expect(S.query).toBe("");
    expect(libFiltersActiveCount()).toBe(0);
    expect(S.splitSearchQuery).toBe("");
    expect(S.splitInstalledOnly).toBe(false);
    expect(S.epicSort).toBe("alpha");
    expect(S.libGroupBy).toBe("none");
    S.libraryViewPrefs = savedPrefs;
  });
});
