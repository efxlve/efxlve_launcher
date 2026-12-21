import { beforeEach, describe, expect, it } from "vitest";
import { epicActionButtons, libraryInstalledIcon } from "./game-view";
import {
  canonicalGameTitle,
  gameVersionsOf,
  libraryBaseSummaries,
  rebuildAllGamesMap,
  summaryOf,
} from "./selectors";
import { S } from "./state";
import type { LibraryItem } from "./types";

function storeItem(
  source: "steam" | "ea",
  id: string,
  title: string,
  installed: boolean,
  installPath: string | null = null,
): LibraryItem {
  return {
    key: `${source}::${id}`,
    source,
    id,
    title,
    developer: "",
    version: "—",
    installedVersion: null,
    installed,
    installPath,
    installSize: installed ? 1000 : 0,
    coverUrl: null,
    heroUrl: null,
    description: "",
    updateAvailable: false,
    cloudSavesSupported: false,
    dlcCount: 0,
  };
}

function setLibrary(steam: LibraryItem[], companion: LibraryItem[]): void {
  S.steamSummaries = steam;
  S.steamSummariesMap = new Map(steam.map((item) => [item.key, item]));
  S.companionSummaries = companion;
  rebuildAllGamesMap();
}

beforeEach(() => {
  S.epicSummaries = [];
  S.epicSummariesMap = new Map();
  S.gogSummaries = [];
  S.gogSummariesMap = new Map();
  S.amazonSummaries = [];
  S.itchSummaries = [];
  S.customSummaries = [];
  S.steamSummaries = [];
  S.steamSummariesMap = new Map();
  S.companionSummaries = [];
  S.allGamesMap = new Map();
  S.hiddenGames = new Set();
  S.enabledStores = new Set();
  S.separateCopies = false;
  S.showSharedLibrary = false;
  S.sharedOwners = new Map();
  S.preferredVersions = {};
  S.playtimeMap = new Map();
  S.epicFav = new Set();
  S.availableUpdates = new Map();
  S.downloads = new Map();
  S.runningGames = new Set();
  S.showInstalledIcon = true;
  S.showCoverTitles = true;
  S.showStoreBadge = false;
  S.steamDirectInstalling = new Set();
  S.steamDirectProgress = {};
  S.steamDirectUpdates = {};
});

describe("EA App copies of Steam purchases", () => {
  it("shows the installed EA App copy and launches it when the Steam copy is not installed", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    const rows = libraryBaseSummaries();
    expect(rows.map((row) => row.appName)).toEqual(["ea::555"]);
    expect(rows[0].installed).toBe(true);
    expect(rows[0].installPath).toBe("D:\\EA Games\\FC 25");

    // The EA copy is a real EA App card and launches through the EA App.
    const summary = summaryOf("ea::555")!;
    expect(summary.installed).toBe(true);
    const action = epicActionButtons(summary, "small", { primaryOnly: true });
    expect(action).toContain('data-act="epic-play" data-id="ea::555"');
    expect(action).not.toContain("steam-action");
    expect(libraryInstalledIcon("ea::555", true)).toContain('data-act="epic-play" data-id="ea::555"');

    // The Steam purchase stays truthful: the EA install is not borrowed into it.
    expect(S.epicBackendLaunch.has("steam::123")).toBe(false);
    expect(summaryOf("steam::123")?.installed).toBe(false);
    expect(epicActionButtons(summaryOf("steam::123")!, "small", { primaryOnly: true })).toContain(
      'data-act="steam-action" data-id="123" data-mode="install"',
    );
  });

  it("keeps Steam as the representative when both are installed and lets the player switch to EA App", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", true, "C:\\Steam\\common\\FC25")],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    expect(libraryBaseSummaries().map((row) => row.appName)).toEqual(["steam::123"]);
    // The version selector lists both copies from either page.
    expect(gameVersionsOf("steam::123").map((version) => version.appName)).toEqual([
      "steam::123",
      "ea::555",
    ]);
    expect(gameVersionsOf("ea::555").map((version) => version.appName)).toContain("steam::123");

    // Choosing EA App as the preferred version switches the card to the EA copy.
    const canon = canonicalGameTitle("EA SPORTS FC 25");
    S.preferredVersions[canon] = "ea::555";
    const switched = libraryBaseSummaries();
    expect(switched.map((row) => row.appName)).toEqual(["ea::555"]);
    expect(epicActionButtons(summaryOf(switched[0].appName)!, "small", { primaryOnly: true })).toContain(
      'data-act="epic-play" data-id="ea::555"',
    );

    // Preferring Steam again restores the Steam card, which launches via Steam.
    S.preferredVersions[canon] = "steam::123";
    const back = libraryBaseSummaries();
    expect(back.map((row) => row.appName)).toEqual(["steam::123"]);
    expect(epicActionButtons(summaryOf(back[0].appName)!, "small", { primaryOnly: true })).toContain(
      'data-act="steam-action" data-id="123" data-mode="launch"',
    );
  });

  it("keeps both copies truthful in separate-copies mode and under each store filter", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    S.separateCopies = true;
    const both = libraryBaseSummaries();
    expect(both.map((row) => row.appName).sort()).toEqual(["ea::555", "steam::123"]);
    expect(both.find((row) => row.appName === "steam::123")?.installed).toBe(false);
    expect(both.find((row) => row.appName === "ea::555")?.installed).toBe(true);
    // In separate-copies mode the EA App copy keeps its own page (no Steam redirect).
    expect(epicActionButtons(summaryOf("steam::123")!, "small", { primaryOnly: true })).toContain(
      'data-act="steam-action" data-id="123" data-mode="install"',
    );
    S.separateCopies = false;

    expect(libraryBaseSummaries({ stores: new Set(["ea"]) }).map((row) => row.appName)).toEqual(["ea::555"]);
    const steamOnly = libraryBaseSummaries({ stores: new Set(["steam"]) });
    expect(steamOnly.map((row) => row.appName)).toEqual(["steam::123"]);
    expect(steamOnly[0].installed).toBe(false);
  });

  it("lets the installed EA App copy represent the title in an old collection that stored the Steam key", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );
    const rows = libraryBaseSummaries({ prefer: new Set(["steam::123"]) });
    expect(rows.map((row) => row.appName)).toEqual(["ea::555"]);

    // A preferred copy that is installed keeps its place over an installed sibling.
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", true, "C:\\Steam\\common\\FC25")],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );
    expect(libraryBaseSummaries({ prefer: new Set(["ea::555"]) }).map((row) => row.appName)).toEqual([
      "ea::555",
    ]);
    expect(libraryBaseSummaries({ prefer: new Set(["steam::123"]) }).map((row) => row.appName)).toEqual([
      "steam::123",
    ]);
  });

  it("lets the EA App copy show when the Steam copy is hidden", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );
    S.hiddenGames = new Set(["steam::123"]);
    expect(libraryBaseSummaries().map((row) => row.appName)).toEqual(["ea::555"]);
  });
});
