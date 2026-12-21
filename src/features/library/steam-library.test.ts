import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const steamMock = vi.hoisted(() => ({
  listInstalled: vi.fn(),
  syncPlaytime: vi.fn(),
  status: vi.fn(),
  appMetadata: vi.fn(),
  ownedGames: vi.fn(),
  familyShared: vi.fn(),
}));

vi.mock("../../core/nav", () => ({ updateBadge: vi.fn() }));
vi.mock("../../steam", () => ({
  steamAppMetadata: () => steamMock.appMetadata(),
  steamDownloadLive: async () => [],
  steamFamilySharedApps: (force = false) => steamMock.familyShared(force),
  steamListInstalled: () => steamMock.listInstalled(),
  steamLoginStatus: async () => null,
  steamOwnedGames: (force = false) => steamMock.ownedGames(force),
  steamSetAchievementNotifications: async () => {},
  steamStartAchievementWatcher: async () => {},
  steamStatus: () => steamMock.status(),
  steamStopAchievementWatcher: async () => {},
  steamSyncPlaytime: () => steamMock.syncPlaytime(),
  steamWatchRunning: async () => [],
}));
import { S } from "../../core/state";
import type { SteamGame, SteamLoginStatus } from "../../steam";
import {
  applySteamInstalledSnapshot,
  isSteamPlaceholderName,
  loadSteamLibrary,
  steamGameToItem,
} from "./steam-library";

function steamGame(overrides: Partial<SteamGame> = {}): SteamGame {
  return {
    appId: "637650",
    name: "appid_637650",
    installDir: "FINAL FANTASY XV",
    sizeBytes: 0,
    stateFlags: 4,
    library: "D:\\SteamLibrary\\steamapps",
    downloading: false,
    bytesDownloaded: 0,
    bytesToDownload: 0,
    ...overrides,
  };
}

describe("isSteamPlaceholderName", () => {
  it("recognizes the app-id names Steam writes while updating", () => {
    expect(isSteamPlaceholderName("appid_637650")).toBe(true);
    expect(isSteamPlaceholderName("appid 637650")).toBe(true);
    expect(isSteamPlaceholderName("app_id-637650")).toBe(true);
    expect(isSteamPlaceholderName("637650")).toBe(true);
  });

  it("keeps real titles", () => {
    expect(isSteamPlaceholderName("FINAL FANTASY XV WINDOWS EDITION")).toBe(false);
    expect(isSteamPlaceholderName("Portal 2")).toBe(false);
  });
});

describe("steamGameToItem", () => {
  it("uses the install folder when the manifest only carries the app id", () => {
    const item = steamGameToItem(steamGame());
    expect(item.title).toBe("FINAL FANTASY XV");
  });

  it("keeps a live direct update in the downloading state with its delta counters", () => {
    const saved = {
      installing: S.steamDirectInstalling,
      progress: S.steamDirectProgress,
      updates: S.steamDirectUpdates,
    };
    try {
      S.steamDirectInstalling = new Set(["637650"]);
      S.steamDirectProgress = {
        "637650": {
          appId: "637650",
          name: "FINAL FANTASY XV",
          phase: "downloading",
          doneBytes: 134_000_000,
          totalBytes: 500_000_000,
          bytesPerSec: 1_700_000,
          filesDone: 1,
          totalFiles: 4,
          file: "TheDivision2.exe",
        },
      };
      S.steamDirectUpdates = {};
      const item = steamGameToItem(
        steamGame({ downloading: false, bytesDownloaded: 0, bytesToDownload: 100_000_000_000 }),
      );
      expect(item.downloading).toBe(true);
      expect(item.bytesDownloaded).toBe(134_000_000);
      expect(item.bytesToDownload).toBe(500_000_000);
    } finally {
      S.steamDirectInstalling = saved.installing;
      S.steamDirectProgress = saved.progress;
      S.steamDirectUpdates = saved.updates;
    }
  });

  it("finalizes a Steam update row when Steam commits and clears the byte counters", () => {
    const saved = {
      games: S.steamGames,
      summaries: S.steamSummaries,
      map: S.steamSummariesMap,
      installing: S.steamDirectInstalling,
      progress: S.steamDirectProgress,
      updates: S.steamDirectUpdates,
    };
    try {
      S.steamDirectInstalling = new Set();
      S.steamDirectProgress = {};
      S.steamDirectUpdates = {};
      S.steamGames = [
        steamGame({
          appId: "730",
          name: "Counter-Strike 2",
          stateFlags: 1026,
          downloading: true,
          bytesDownloaded: 3_000_000,
          bytesToDownload: 48_000_000,
        }),
      ];
      S.steamSummaries = [steamGameToItem(S.steamGames[0])];
      S.steamSummariesMap = new Map(S.steamSummaries.map((item) => [item.key, item]));

      // Steam commits the new build: StateFlags drops UpdateRequired and the
      // manifest no longer carries transfer counters.
      const committed = steamGame({
        appId: "730",
        name: "Counter-Strike 2",
        stateFlags: 4,
        downloading: false,
        bytesDownloaded: 0,
        bytesToDownload: 0,
      });
      // First snapshot inside the phase transition: manifest still says running.
      expect(applySteamInstalledSnapshot([S.steamGames[0]])).toBe(false);
      expect(applySteamInstalledSnapshot([committed])).toBe(true);
      const item = S.steamSummaries.find((entry) => entry.id === "730");
      expect(item?.downloading).toBe(false);
      expect(item?.updateAvailable).toBe(false);
      expect(item?.installed).toBe(true);
      expect(S.steamGames.find((game) => game.appId === "730")?.downloading).toBe(false);
    } finally {
      S.steamGames = saved.games;
      S.steamSummaries = saved.summaries;
      S.steamSummariesMap = saved.map;
      S.steamDirectInstalling = saved.installing;
      S.steamDirectProgress = saved.progress;
      S.steamDirectUpdates = saved.updates;
    }
  });

  it("keeps the update marker while a direct update job runs so a failure can offer it again", () => {
    const saved = {
      games: S.steamGames,
      summaries: S.steamSummaries,
      map: S.steamSummariesMap,
      installing: S.steamDirectInstalling,
      progress: S.steamDirectProgress,
      updates: S.steamDirectUpdates,
    };
    try {
      S.steamDirectInstalling = new Set(["637650"]);
      S.steamDirectProgress = {
        "637650": {
          appId: "637650",
          name: "FINAL FANTASY XV",
          phase: "downloading",
          doneBytes: 3_000_000,
          totalBytes: 48_000_000,
          bytesPerSec: 1_700_000,
          filesDone: 1,
          totalFiles: 4,
          file: "",
        },
      };
      S.steamDirectUpdates = {};
      const pending = steamGame({ stateFlags: 6, downloading: false });
      S.steamGames = [pending];
      // The card still shows its pending Update action when the job starts.
      const pendingItem = {
        ...steamGameToItem(pending),
        downloading: false,
        bytesDownloaded: 0,
        bytesToDownload: 0,
        updateAvailable: true,
      };
      S.steamSummaries = [pendingItem];
      S.steamSummariesMap = new Map([[pendingItem.key, pendingItem]]);
      const running = steamGame({
        stateFlags: 1026,
        downloading: true,
        bytesDownloaded: 3_000_000,
        bytesToDownload: 48_000_000,
      });
      expect(applySteamInstalledSnapshot([running])).toBe(true);
      const item = S.steamSummaries.find((entry) => entry.id === "637650");
      expect(item?.downloading).toBe(true);
      expect(item?.updateAvailable).toBe(true);
    } finally {
      S.steamGames = saved.games;
      S.steamSummaries = saved.summaries;
      S.steamSummariesMap = saved.map;
      S.steamDirectInstalling = saved.installing;
      S.steamDirectProgress = saved.progress;
      S.steamDirectUpdates = saved.updates;
    }
  });

  it("keeps a Steam client update row through a manifest phase flicker and finalizes when Steam commits", () => {
    const saved = {
      games: S.steamGames,
      summaries: S.steamSummaries,
      map: S.steamSummariesMap,
      installing: S.steamDirectInstalling,
      progress: S.steamDirectProgress,
      updates: S.steamDirectUpdates,
    };
    try {
      S.steamDirectInstalling = new Set();
      S.steamDirectProgress = {};
      S.steamDirectUpdates = {};
      const pending = steamGame({ appId: "730", name: "Counter-Strike 2", stateFlags: 6 });
      S.steamGames = [pending];
      const pendingItem = {
        ...steamGameToItem(pending),
        downloading: false,
        bytesDownloaded: 0,
        bytesToDownload: 0,
        updateAvailable: true,
      };
      S.steamSummaries = [pendingItem];
      S.steamSummariesMap = new Map([[pendingItem.key, pendingItem]]);

      // Steam starts the update and has pulled ~3 MB when it first flushes the manifest.
      const running = steamGame({
        appId: "730",
        name: "Counter-Strike 2",
        stateFlags: 1026,
        downloading: true,
        bytesDownloaded: 3_000_000,
        bytesToDownload: 48_000_000,
      });
      expect(applySteamInstalledSnapshot([running])).toBe(true);
      let item = S.steamSummaries.find((entry) => entry.id === "730");
      expect(item?.downloading).toBe(true);
      expect(item?.bytesDownloaded).toBe(3_000_000);
      expect(item?.updateAvailable).toBe(false);

      // Phase change: the manifest momentarily stops reporting the job while the
      // client is still updating. The row must stay as downloading instead of
      // vanishing or flipping back to an Update button.
      const flicker = steamGame({
        appId: "730",
        name: "Counter-Strike 2",
        stateFlags: 6,
        downloading: false,
        bytesDownloaded: 3_000_000,
        bytesToDownload: 48_000_000,
      });
      applySteamInstalledSnapshot([flicker]);
      item = S.steamSummaries.find((entry) => entry.id === "730");
      expect(item?.downloading).toBe(true);
      expect(item?.updateAvailable).toBe(false);

      // The transfer resumes and reports more bytes.
      const moving = steamGame({
        appId: "730",
        name: "Counter-Strike 2",
        stateFlags: 1026,
        downloading: true,
        bytesDownloaded: 20_000_000,
        bytesToDownload: 48_000_000,
      });
      expect(applySteamInstalledSnapshot([moving])).toBe(true);
      item = S.steamSummaries.find((entry) => entry.id === "730");
      expect(item?.downloading).toBe(true);
      expect(item?.bytesDownloaded).toBe(20_000_000);

      // Steam commits the build and clears the transfer counters; the row
      // finalizes immediately instead of lingering or reappearing as pending.
      const committed = steamGame({
        appId: "730",
        name: "Counter-Strike 2",
        stateFlags: 4,
        downloading: false,
        bytesDownloaded: 0,
        bytesToDownload: 0,
      });
      expect(applySteamInstalledSnapshot([committed])).toBe(true);
      item = S.steamSummaries.find((entry) => entry.id === "730");
      expect(item?.downloading).toBe(false);
      expect(item?.updateAvailable).toBe(false);
      expect(item?.installed).toBe(true);
    } finally {
      S.steamGames = saved.games;
      S.steamSummaries = saved.summaries;
      S.steamSummariesMap = saved.map;
      S.steamDirectInstalling = saved.installing;
      S.steamDirectProgress = saved.progress;
      S.steamDirectUpdates = saved.updates;
    }
  });

  it("does not let a library snapshot reset a running direct update row", () => {
    const saved = {
      installing: S.steamDirectInstalling,
      progress: S.steamDirectProgress,
      updates: S.steamDirectUpdates,
      games: S.steamGames,
      summaries: S.steamSummaries,
    };
    try {
      S.steamDirectInstalling = new Set(["637650"]);
      S.steamDirectProgress = {
        "637650": {
          appId: "637650",
          name: "FINAL FANTASY XV",
          phase: "downloading",
          doneBytes: 134_000_000,
          totalBytes: 500_000_000,
          bytesPerSec: 1_700_000,
          filesDone: 1,
          totalFiles: 4,
          file: "TheDivision2.exe",
        },
      };
      S.steamDirectUpdates = {};
      S.steamGames = [];
      S.steamSummaries = [];
      expect(applySteamInstalledSnapshot([steamGame()])).toBe(true);
      const item = S.steamSummaries.find((entry) => entry.id === "637650");
      expect(item?.downloading).toBe(true);
      expect(item?.bytesDownloaded).toBe(134_000_000);
      expect(item?.bytesToDownload).toBe(500_000_000);
    } finally {
      S.steamDirectInstalling = saved.installing;
      S.steamDirectProgress = saved.progress;
      S.steamDirectUpdates = saved.updates;
      S.steamGames = saved.games;
      S.steamSummaries = saved.summaries;
    }
  });
});

describe("loadSteamLibrary", () => {
  const signedIn: SteamLoginStatus = {
    state: "signed_in",
    accountName: "tester",
    steamId: "76561199140017878",
    emailHint: "",
    interval: 0,
    confirm: false,
  };
  const owned = (appId: string, name: string) => ({
    appId,
    name,
    playtimeForever: 0,
    playtimeTwoWeeks: 0,
    iconUrl: "",
  });

  beforeEach(() => {
    S.steamAuth = { ...signedIn };
    S.offlineMode = false;
    S.steamGames = [];
    S.steamSummaries = [];
    S.steamSummariesMap = new Map();
    S.steamDirectInstalling = new Set();
    S.steamDirectUpdates = {};
    S.playtimeMap = new Map();
    steamMock.listInstalled.mockReset().mockResolvedValue([]);
    steamMock.syncPlaytime.mockReset().mockResolvedValue({});
    steamMock.status.mockReset().mockResolvedValue(null);
    steamMock.appMetadata.mockReset().mockResolvedValue({});
    steamMock.familyShared.mockReset().mockResolvedValue([]);
  });

  afterEach(() => {
    S.steamAuth = null;
    S.steamGames = [];
    S.steamSummaries = [];
    S.steamSummariesMap = new Map();
  });

  it("passes the caller's force flag to the owned list and family sharing", async () => {
    steamMock.ownedGames
      .mockReset()
      .mockResolvedValue({ gameCount: 1, games: [owned("620", "Portal 2")] });

    expect(await loadSteamLibrary()).toBeNull();
    expect(steamMock.ownedGames).toHaveBeenCalledWith(false);
    expect(steamMock.familyShared).toHaveBeenCalledWith(false);

    steamMock.ownedGames.mockClear();
    steamMock.familyShared.mockClear();
    expect(await loadSteamLibrary(true)).toBeNull();
    expect(steamMock.ownedGames).toHaveBeenCalledWith(true);
    expect(steamMock.familyShared).toHaveBeenCalledWith(true);
  });

  it("runs a manual refresh after an in-flight cached pass instead of joining it", async () => {
    type Owned = { gameCount: number; games: ReturnType<typeof owned>[] };
    let releaseCached: (value: Owned) => void = () => {};
    const cachedAnswer = new Promise<Owned>((resolve) => {
      releaseCached = resolve;
    });
    steamMock.ownedGames
      .mockReset()
      .mockImplementationOnce(() => cachedAnswer)
      .mockResolvedValueOnce({
        gameCount: 2,
        games: [owned("620", "Portal 2"), owned("927380", "Yakuza Kiwami 2")],
      });

    const cachedPass = loadSteamLibrary();
    const manualRefresh = loadSteamLibrary(true);
    await vi.waitFor(() => expect(steamMock.ownedGames).toHaveBeenCalledTimes(1));
    expect(steamMock.ownedGames).toHaveBeenLastCalledWith(false);

    releaseCached({ gameCount: 1, games: [owned("620", "Portal 2")] });
    await Promise.all([cachedPass, manualRefresh]);

    expect(steamMock.ownedGames).toHaveBeenCalledTimes(2);
    expect(steamMock.ownedGames).toHaveBeenLastCalledWith(true);
    expect(
      S.steamSummaries.some((item) => item.id === "927380" && item.title === "Yakuza Kiwami 2"),
    ).toBe(true);
  });
});
