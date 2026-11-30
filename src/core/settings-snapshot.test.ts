import { beforeEach, describe, expect, it } from "vitest";
import { SETTINGS_SNAPSHOT_KEY } from "./constants";
import {
  clearSettingsSnapshot,
  loadSettingsSnapshot,
  saveSettingsSnapshot,
} from "./settings-snapshot";
import { S } from "./state";

beforeEach(() => {
  localStorage.clear();
  S.epicDefaultDir = "";
  S.gogInstallDir = "";
  S.screenshotDir = "";
  S.startWithWindows = false;
  S.screenshotScanRoots = [];
  S.screenshotScanAll = true;
  S.pictureCacheBytes = null;
  S.steamGridApiKey = null;
  S.igdbMode = "off";
});

describe("settings snapshot", () => {
  it("restores the last local settings values", () => {
    S.epicDefaultDir = "D:\\Games";
    S.gogInstallDir = "E:\\GOG";
    S.screenshotDir = "F:\\Shots";
    S.startWithWindows = true;
    S.screenshotScanRoots = ["F:\\Shots", "G:\\Captures"];
    S.screenshotScanAll = false;
    S.pictureCacheBytes = 1234;
    S.steamGridApiKey = "key";
    S.igdbMode = "proxy";
    saveSettingsSnapshot(1_700_000_000_000);

    S.epicDefaultDir = "";
    S.gogInstallDir = "";
    S.screenshotDir = "";
    S.startWithWindows = false;
    S.screenshotScanRoots = [];
    S.screenshotScanAll = true;
    S.pictureCacheBytes = null;
    S.steamGridApiKey = null;
    S.igdbMode = "off";

    const savedAt = loadSettingsSnapshot(1_700_000_001_000);

    expect(savedAt).toBe(1_700_000_000_000);
    expect(S.epicDefaultDir).toBe("D:\\Games");
    expect(S.gogInstallDir).toBe("E:\\GOG");
    expect(S.screenshotDir).toBe("F:\\Shots");
    expect(S.startWithWindows).toBe(true);
    expect(S.screenshotScanRoots).toEqual(["F:\\Shots", "G:\\Captures"]);
    expect(S.screenshotScanAll).toBe(false);
    expect(S.pictureCacheBytes).toBe(1234);
    expect(S.steamGridApiKey).toBe("key");
    expect(S.igdbMode).toBe("proxy");
  });

  it("restores a cleared API key instead of keeping the old one", () => {
    S.steamGridApiKey = null;
    saveSettingsSnapshot(1_700_000_000_000);
    S.steamGridApiKey = "old";

    loadSettingsSnapshot(1_700_000_001_000);

    expect(S.steamGridApiKey).toBeNull();
  });

  it("drops an old snapshot", () => {
    localStorage.setItem(
      SETTINGS_SNAPSHOT_KEY,
      JSON.stringify({ savedAt: 0, epicDefaultDir: "D:\\Old" }),
    );

    expect(loadSettingsSnapshot()).toBe(0);
    expect(localStorage.getItem(SETTINGS_SNAPSHOT_KEY)).toBeNull();
  });

  it("ignores malformed storage without throwing", () => {
    localStorage.setItem(SETTINGS_SNAPSHOT_KEY, "{not json");
    expect(loadSettingsSnapshot()).toBe(0);
    expect(localStorage.getItem(SETTINGS_SNAPSHOT_KEY)).toBeNull();
  });

  it("clears the snapshot", () => {
    saveSettingsSnapshot();
    clearSettingsSnapshot();
    expect(localStorage.getItem(SETTINGS_SNAPSHOT_KEY)).toBeNull();
  });
});
