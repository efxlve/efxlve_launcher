// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

import {
  configureMusic,
  getOverlayMedia,
  refreshMedia,
  renderMusicTab,
} from "./overlay-music";

const TWITCH = {
  title: "Test Stream",
  artist: "testchannel",
  album: "",
  art: "",
  playing: true,
  positionMs: 65_000,
  durationMs: 0,
  isLive: true,
  volumePercent: 80,
  muted: false,
  rate: 1,
  url: "https://www.twitch.tv/testchannel",
};

const APPLE_MUSIC = {
  title: "Test Track",
  artist: "Test Artist",
  album: "Test Album",
  art: "",
  playing: true,
  positionMs: 30_000,
  durationMs: 180_000,
  isLive: false,
  volumePercent: 55,
  muted: false,
  rate: 1,
  url: "https://music.apple.com/us/album/test",
};

function configure(): void {
  configureMusic({
    isWidgetOpen: () => true,
    viewEl: () => document.getElementById("ov-music-view"),
    renderHome: () => undefined,
    syncWidgetSizeClasses: () => undefined,
  });
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<div id="ov-widget-music"></div><div id="ov-music-view"></div>';
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) => {
    if (command === "web_app_media_snapshot") {
      return [{ service: "twitch", now: TWITCH }];
    }
    if (command === "spotify_playback_status") return { running: false, paired: false };
    return null;
  });
  configure();
});

describe("overlay web app media", () => {
  it("shows a live Twitch stream without skip or like controls", async () => {
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(getOverlayMedia().source).toBe("twitch");
    expect(view.textContent).toContain("Test Stream");
    expect(view.textContent).toContain(t("overlay.webAppHint"));
    expect(view.querySelector("#ov-sp-source-badge")?.textContent).toContain(t("apps.twitch"));
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-prev"]')?.disabled).toBe(true);
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-next"]')?.disabled).toBe(true);
    expect(view.querySelector('[data-ov="media-like"]')).toBeNull();
    expect(view.querySelector('[data-ov="media-pip"]')).toBeNull();
  });

  it("keeps Apple Music's track controls and shows the site hint", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") {
        return [{ service: "applemusic", now: APPLE_MUSIC }];
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(getOverlayMedia().source).toBe("applemusic");
    expect(view.textContent).toContain("Test Track");
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-prev"]')?.disabled).toBe(false);
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-next"]')?.disabled).toBe(false);
    expect(view.querySelector('[data-ov="media-like"]')).toBeNull();
  });

  it("routes play, seek and volume to the page bridge", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") {
        return [{ service: "applemusic", now: APPLE_MUSIC }];
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    const { overlayMediaControl } = await import("./overlay-music");
    await overlayMediaControl("play");
    expect(tauri.invoke).toHaveBeenCalledWith("web_app_media_control", {
      service: "applemusic",
      action: "play",
      value: null,
    });
    await overlayMediaControl("seek", 90_000);
    expect(tauri.invoke).toHaveBeenCalledWith("web_app_media_control", {
      service: "applemusic",
      action: "seek",
      value: 0.5,
    });
    await overlayMediaControl("volume", 40);
    expect(tauri.invoke).toHaveBeenCalledWith("web_app_media_control", {
      service: "applemusic",
      action: "volume",
      value: 0.4,
    });
  });

  it("opens the app in the launcher and ignores stream skip keys", async () => {
    await refreshMedia();
    const { openOverlayMediaPage, skipOverlayMedia } = await import("./overlay-music");
    tauri.invoke.mockClear();
    await openOverlayMediaPage();
    expect(tauri.invoke).toHaveBeenCalledWith("web_app_open_in_launcher", { service: "twitch" });

    tauri.invoke.mockClear();
    skipOverlayMedia(1);
    expect(tauri.invoke).not.toHaveBeenCalledWith("web_app_media_control", expect.anything());
  });
});
