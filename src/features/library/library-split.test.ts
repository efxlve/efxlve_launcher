import { beforeEach, describe, expect, it } from "vitest";
import { registerOpenSplitGamePage } from "../../core/render";
import { setEpicSummaries } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import {
  SPLIT_GROUP_CHUNK,
  buildSplitTreeGroups,
  expandSplitGroup,
  hydrateSplitGamePage,
  renderSplitLibrary,
  selectSplitGame,
  syncSplitTreeFilter,
  toggleSplitGroup,
  toggleSplitInstalledOnly,
  toggleSplitSearch,
} from "./library-split";

let opened: string[] = [];

/** Stand-in for the drawer-view impl: records the game and mounts a stub hub. */
function stubOpenSplitGame(appName: string): void {
  opened.push(appName);
  S.currentModalAppName = appName;
  const host = document.getElementById("lib-split-detail");
  if (host) {
    host.dataset.libItem = appName;
    host.innerHTML = `<div class="game-hub"></div>`;
  }
}

function game(appName: string, title: string, installed: boolean, desc = ""): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: desc,
    dlcCount: 0,
    installed,
    installPath: installed ? `C:\\Games\\${appName}` : null,
    installSize: installed ? 4_000_000_000 : 0,
    installedVersion: installed ? "1.0" : null,
    updateAvailable: false,
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
  S.epicViewMode = "split";
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.epicFav = new Set();
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.runningGames = new Set();
  S.downloads = new Map();
  S.splitSelectedAppName = null;
  S.splitInstalledOnly = false;
  S.splitSearchOpen = false;
  S.splitSearchQuery = "";
  S.splitCollapsedGroups = new Set();
  S.splitExpandedLimits = new Map();
  S.currentModalAppName = null;
  opened = [];
  registerOpenSplitGamePage(stubOpenSplitGame);
  setEpicSummaries([]);
});

describe("split master-detail library view", () => {
  it("groups visible games into Favorites, user collections (pinned first), and Uncategorized", () => {
    const games = [
      game("epic:a", "Alan Wake", true, "Atmospheric thriller."),
      game("epic:b", "Baldur's Gate 3", false),
      game("epic:c", "Celeste", true),
    ];
    setEpicSummaries(games);
    S.epicFav = new Set(["epic:c"]);
    S.epicCollections = [
      { id: "rpg", name: "RPG", app_names: ["epic:b"] },
      { id: "story", name: "Story", app_names: ["epic:a"] },
    ];
    S.pinnedCollections = new Set(["story"]);

    const groups = buildSplitTreeGroups(games);
    expect(groups.map((g) => g.id)).toEqual(["favorites", "col:story", "col:rpg", "uncategorized"]);
    expect(groups[0].items.map((g) => g.appName)).toEqual(["epic:c"]);
    expect(groups[1].items.map((g) => g.appName)).toEqual(["epic:a"]);
    expect(groups[2].items.map((g) => g.appName)).toEqual(["epic:b"]);
    expect(groups[3].items.map((g) => g.appName)).toEqual(["epic:c"]);
  });

  it("renders an active collection lens as a flat list with no group header", () => {
    const games = [
      game("epic:w1", "The Walking Dead", false),
      game("epic:w2", "The Walking Dead: Season Two", false),
    ];
    setEpicSummaries(games);
    S.activeCollectionId = "twd";
    const groups = buildSplitTreeGroups(games);
    expect(groups).toHaveLength(1);
    expect(groups[0].flat).toBe(true);
    expect(groups[0].items.map((g) => g.appName)).toEqual(["epic:w1", "epic:w2"]);

    document.body.innerHTML = renderSplitLibrary(games);
    expect(document.querySelector(".lib-split-group-head")).toBeNull();
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);
  });

  it("mounts the context strip at the top of the detail pane, not above the split", () => {
    const games = [game("epic:a", "Alan Wake", true)];
    setEpicSummaries(games);
    const contextHtml = `<div class="lib-context" id="lib-context"></div>`;
    document.body.innerHTML = renderSplitLibrary(games, contextHtml);
    const pane = document.getElementById("lib-split-pane");
    expect(pane?.firstElementChild?.id).toBe("lib-context");
    expect(pane?.querySelector("#lib-split-detail")).toBeTruthy();
    expect(document.querySelector("#lib-split > #lib-context")).toBeNull();
  });

  it("auto-selects an installed game and mounts the real game page in the right pane", () => {
    const games = [
      game("epic:uninstalled", "Uninstalled Title", false),
      game("epic:installed", "Installed Title", true, "Ready to play."),
    ];
    setEpicSummaries(games);
    document.body.innerHTML = renderSplitLibrary(games);

    expect(S.splitSelectedAppName).toBe("epic:installed");
    const host = document.getElementById("lib-split-detail");
    expect(host?.dataset.libItem).toBe("epic:installed");
    expect(host?.querySelector(".game-hub")).toBeNull();

    hydrateSplitGamePage();
    expect(opened).toEqual(["epic:installed"]);
    expect(host?.querySelector(".game-hub")).toBeTruthy();
    // Hydrating an already-mounted page for the same game is a no-op.
    hydrateSplitGamePage();
    expect(opened).toEqual(["epic:installed"]);

    selectSplitGame("epic:uninstalled");
    expect(S.splitSelectedAppName).toBe("epic:uninstalled");
    expect(opened).toEqual(["epic:installed", "epic:uninstalled"]);
    expect(document.getElementById("lib-split-detail")?.dataset.libItem).toBe("epic:uninstalled");
    expect(
      document.querySelector('.lib-split-row-wrap[data-split-row="epic:uninstalled"]')?.classList.contains("is-active"),
    ).toBe(true);
    expect(
      document.querySelector('.lib-split-row-wrap[data-split-row="epic:installed"]')?.classList.contains("is-active"),
    ).toBe(false);
  });

  it("filters by search and installed toggle and collapses groups in place", () => {
    const games = [
      game("epic:hades", "Hades", true),
      game("epic:hollow", "Hollow Knight", false),
      game("epic:yakuza", "Yakuza 0", true),
    ];
    setEpicSummaries(games);
    document.body.innerHTML = renderSplitLibrary(games);

    toggleSplitInstalledOnly();
    expect(S.splitInstalledOnly).toBe(true);
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);

    syncSplitTreeFilter("yakuza");
    expect(document.querySelectorAll(".lib-split-row").length).toBe(1);
    expect(document.querySelector(".lib-split-row-name")?.textContent).toBe("Yakuza 0");

    syncSplitTreeFilter("");
    toggleSplitGroup("all");
    expect(S.splitCollapsedGroups.has("all")).toBe(true);
    expect(document.querySelectorAll(".lib-split-row").length).toBe(0);

    toggleSplitGroup("all");
    expect(S.splitCollapsedGroups.has("all")).toBe(false);
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);
  });

  it("keeps the tree filter collapsed until its toggle opens it", () => {
    const games = [
      game("epic:hades", "Hades", true),
      game("epic:yakuza", "Yakuza 0", true),
    ];
    setEpicSummaries(games);
    document.body.innerHTML = renderSplitLibrary(games);
    const bar = document.querySelector<HTMLElement>(".lib-split-search-bar");
    const toggle = document.querySelector<HTMLElement>('[data-act="split-toggle-search"]');
    expect(bar?.classList.contains("is-open")).toBe(false);
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");

    toggleSplitSearch();
    expect(S.splitSearchOpen).toBe(true);
    expect(bar?.classList.contains("is-open")).toBe(true);
    expect(toggle?.classList.contains("is-active")).toBe(true);
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");

    syncSplitTreeFilter("yakuza");
    expect(document.querySelectorAll(".lib-split-row").length).toBe(1);

    toggleSplitSearch();
    expect(S.splitSearchOpen).toBe(false);
    expect(S.splitSearchQuery).toBe("");
    expect(bar?.classList.contains("is-open")).toBe(false);
    expect(toggle?.classList.contains("is-active")).toBe(false);
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);
  });

  it("chunks large groups progressively and expands on demand", () => {
    const games = Array.from({ length: SPLIT_GROUP_CHUNK + 15 }, (_, i) =>
      game(`epic:g${i}`, `Game ${i}`, i === 0),
    );
    setEpicSummaries(games);
    document.body.innerHTML = renderSplitLibrary(games);

    expect(document.querySelectorAll(".lib-split-row").length).toBe(SPLIT_GROUP_CHUNK);
    expect(document.querySelector('[data-act="split-group-more"]')?.textContent).toContain("+15");

    expandSplitGroup("all");
    expect(document.querySelectorAll(".lib-split-row").length).toBe(SPLIT_GROUP_CHUNK + 15);
    expect(document.querySelector('[data-act="split-group-more"]')).toBeNull();
  });
});
