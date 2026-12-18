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
  S.rockstarInstallDir = "";
  S.rockstarDefaultDir = "";
  S.battlenetInstallDir = "";
  S.battlenetDefaultDir = "";
  S.xboxInstallDir = "";
  S.xboxDefaultDir = "";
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
    S.rockstarInstallDir = "H:\\Rockstar";
    S.rockstarDefaultDir = "H:\\Games\\Rockstar";
    S.battlenetInstallDir = "H:\\Battle.net";
    S.battlenetDefaultDir = "H:\\Games\\Battle.net";
    S.xboxInstallDir = "H:\\Xbox";
    S.xboxDefaultDir = "H:\\Games\\Xbox";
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
    S.rockstarInstallDir = "";
    S.rockstarDefaultDir = "";
    S.battlenetInstallDir = "";
    S.battlenetDefaultDir = "";
    S.xboxInstallDir = "";
    S.xboxDefaultDir = "";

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
    expect(S.rockstarInstallDir).toBe("H:\\Rockstar");
    expect(S.rockstarDefaultDir).toBe("H:\\Games\\Rockstar");
    expect(S.battlenetInstallDir).toBe("H:\\Battle.net");
    expect(S.battlenetDefaultDir).toBe("H:\\Games\\Battle.net");
    expect(S.xboxInstallDir).toBe("H:\\Xbox");
    expect(S.xboxDefaultDir).toBe("H:\\Games\\Xbox");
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

  it("ignores a snapshot from the previous schema", () => {
    localStorage.setItem(
      "efxlve-settings-snapshot-v1",
      JSON.stringify({
        savedAt: Date.now(),
        epicDefaultDir: "D:\\Old",
        gogInstallDir: "D:\\OldGog",
      }),
    );

    expect(loadSettingsSnapshot()).toBe(0);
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
