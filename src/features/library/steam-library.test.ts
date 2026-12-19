import { describe, expect, it, vi } from "vitest";
vi.mock("../../core/nav", () => ({ updateBadge: vi.fn() }));
import { S } from "../../core/state";
import type { SteamGame } from "../../steam";
import {
  applySteamInstalledSnapshot,
  isSteamPlaceholderName,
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
