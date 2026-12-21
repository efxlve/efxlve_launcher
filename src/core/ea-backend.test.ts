import { beforeEach, describe, expect, it } from "vitest";
import { epicActionButtons, libraryInstalledIcon } from "./game-view";
import { delegatedPrimaryCopy, libraryBaseSummaries, rebuildAllGamesMap, summaryOf } from "./selectors";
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
  it("launches the installed EA App copy from the Steam card instead of handing the launch to Steam", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    expect(S.epicBackendLaunch.get("steam::123")).toBe("ea::555");
    expect(S.epicEaSource.get("steam::123")).toBe("ea::555");

    const rows = libraryBaseSummaries();
    expect(rows.map((row) => row.appName)).toEqual(["steam::123"]);
    expect(rows[0].installed).toBe(true);
    expect(rows[0].installPath).toBe("D:\\EA Games\\FC 25");

    const summary = summaryOf("steam::123")!;
    const action = epicActionButtons(summary, "small", { primaryOnly: true });
    expect(action).toContain('data-act="epic-play" data-id="steam::123"');
    expect(action).not.toContain("steam-action");
    // The cover play chip follows the same backend route.
    expect(libraryInstalledIcon("steam::123", true)).toContain('data-act="epic-play" data-id="steam::123"');
    expect(libraryInstalledIcon("steam::123", true)).not.toContain("steam-action");
  });

  it("keeps Steam Play when the Steam copy itself is installed", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", true, "C:\\Steam\\common\\FC25")],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );
    expect(S.epicBackendLaunch.has("steam::123")).toBe(false);
    const summary = summaryOf("steam::123")!;
    const action = epicActionButtons(summary, "small", { primaryOnly: true });
    expect(action).toContain('data-act="steam-action" data-id="123" data-mode="launch"');
    expect(libraryInstalledIcon("steam::123", true)).toContain('data-act="steam-action" data-id="123" data-mode="launch"');
  });

  it("keeps an EA-only store filter showing the EA App copy of a title also owned on Steam", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    const eaOnly = libraryBaseSummaries({ stores: new Set(["ea"]) });
    expect(eaOnly.map((row) => row.appName)).toEqual(["ea::555"]);

    const steamOnly = libraryBaseSummaries({ stores: new Set(["steam"]) });
    expect(steamOnly.map((row) => row.appName)).toEqual(["steam::123"]);

    const combined = libraryBaseSummaries({ stores: new Set(["steam", "ea"]) });
    expect(combined.map((row) => row.appName)).toEqual(["steam::123"]);
  });

  it("opens the EA App copy's own page in separate-copies mode or when the primary store is filtered out", () => {
    setLibrary(
      [storeItem("steam", "123", "EA SPORTS FC 25", false)],
      [storeItem("ea", "555", "EA SPORTS FC 25", true, "D:\\EA Games\\FC 25")],
    );

    // Combined view with every store visible: the EA copy delegates to Steam.
    expect(delegatedPrimaryCopy("ea::555")).toBe("steam::123");

    // Separate copies show the EA App card, so its page must stay the EA page.
    S.separateCopies = true;
    expect(delegatedPrimaryCopy("ea::555")).toBeNull();
    S.separateCopies = false;

    // EA-only store filter hides the Steam copy, so the EA page is the only entry.
    S.enabledStores = new Set(["ea"]);
    expect(delegatedPrimaryCopy("ea::555")).toBeNull();

    // Both stores visible again: the combined library presents the Steam page.
    S.enabledStores = new Set(["steam", "ea"]);
    expect(delegatedPrimaryCopy("ea::555")).toBe("steam::123");
  });
});
