import { describe, expect, it } from "vitest";
import type { SteamGame } from "../../steam";
import { isSteamPlaceholderName, steamGameToItem } from "./steam-library";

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
});
