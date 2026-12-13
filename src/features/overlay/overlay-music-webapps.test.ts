// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

import {
  launchWebAppTarget,
  loadStreamRecents,
  normalizeStreamTarget,
  rememberStreamRecent,
  removeStreamRecent,
  resetWebAppPaneState,
  safeOverlayArtUrl,
  submitWebAppChannel,
} from "./overlay-music-webapps";

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  resetWebAppPaneState();
  tauri.invoke.mockReset();
  tauri.invoke.mockResolvedValue(undefined);
});

describe("overlay Twitch / Kick / Apple Music quick-launch", () => {
  it("normalizes channel handles and full stream URLs while rejecting foreign origins", () => {
    expect(normalizeStreamTarget("twitch", "elraenn")).toEqual({
      label: "elraenn",
      url: "https://www.twitch.tv/elraenn",
    });
    expect(normalizeStreamTarget("kick", "@xqc")).toEqual({
      label: "xqc",
      url: "https://kick.com/xqc",
    });
    expect(normalizeStreamTarget("twitch", "https://www.twitch.tv/videos/12345?t=1m")).toEqual({
      label: "VOD 12345",
      url: "https://www.twitch.tv/videos/12345?t=1m",
    });
    expect(normalizeStreamTarget("kick", "kick.com/trainwreckstv")).toEqual({
      label: "trainwreckstv",
      url: "https://kick.com/trainwreckstv",
    });
    expect(normalizeStreamTarget("twitch", "https://evil.example/elraenn")).toBeNull();
    expect(normalizeStreamTarget("kick", "javascript:alert(1)")).toBeNull();
  });

  it("remembers unique stream recents and skips directory pages", () => {
    rememberStreamRecent("twitch", "https://www.twitch.tv/directory/gaming");
    expect(loadStreamRecents("twitch")).toEqual([]);

    rememberStreamRecent("twitch", "https://www.twitch.tv/elraenn");
    rememberStreamRecent("twitch", "https://www.twitch.tv/shroud");
    rememberStreamRecent("twitch", "https://www.twitch.tv/elraenn");
    expect(loadStreamRecents("twitch").map((item) => item.label)).toEqual(["elraenn", "shroud"]);

    removeStreamRecent("twitch", "https://www.twitch.tv/elraenn");
    expect(loadStreamRecents("twitch").map((item) => item.label)).toEqual(["shroud"]);
  });

  it("does not rewrite the same head entry on every media poll", () => {
    rememberStreamRecent("twitch", "https://www.twitch.tv/elraenn");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    rememberStreamRecent("twitch", "https://www.twitch.tv/elraenn");
    expect(setItem).not.toHaveBeenCalled();
    setItem.mockRestore();

    rememberStreamRecent("twitch", "https://www.twitch.tv/shroud");
    expect(loadStreamRecents("twitch").map((item) => item.label)).toEqual(["shroud", "elraenn"]);
  });

  it("launches channels directly into PiP or the embedded web app", async () => {
    document.body.innerHTML =
      '<input id="ov-webapp-channel-input" data-service="kick" value="xqc" />';
    await submitWebAppChannel("kick", true);
    expect(tauri.invoke).toHaveBeenCalledWith("youtube_pip_open_url", {
      service: "kick",
      url: "https://kick.com/xqc",
      positionMs: 0,
    });
    expect(loadStreamRecents("kick")[0]?.label).toBe("xqc");

    tauri.invoke.mockClear();
    await launchWebAppTarget("twitch", "https://www.twitch.tv/shroud", false);
    expect(tauri.invoke).toHaveBeenCalledWith("web_app_navigate", {
      service: "twitch",
      url: "https://www.twitch.tv/shroud",
    });
  });

  it("accepts only public HTTPS artwork URLs in the overlay", () => {
    expect(safeOverlayArtUrl("https://static-cdn.jtvnw.net/avatar.png")).toBe(
      "https://static-cdn.jtvnw.net/avatar.png",
    );
    expect(safeOverlayArtUrl("http://127.0.0.1:8080/internal")).toBe("");
    expect(safeOverlayArtUrl("https://localhost/secret.png")).toBe("");
    expect(safeOverlayArtUrl("https://efxlve.local/icon.png")).toBe("");
    expect(safeOverlayArtUrl("asset://localhost/x.png")).toBe("");
    expect(safeOverlayArtUrl("javascript:alert(1)")).toBe("");
  });
});
