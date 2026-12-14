// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

import {
  configureMusic,
  getOverlayMedia,
  mediaCardInnerHtml,
  mediaCardTitleHtml,
  overlayHeroArtCss,
  refreshMedia,
  renderMusicTab,
  resetMusicSession,
  setOverlaySourceChoice,
} from "./overlay-music";
import { SHOW_TWITCH_KEY } from "../../core/constants";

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
  resetMusicSession();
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
  it("shows a live Twitch stream with PiP and quick-launch controls but without skip or like", async () => {
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(getOverlayMedia().source).toBe("twitch");
    expect(view.textContent).toContain("Test Stream");
    expect(view.querySelector("#ov-webapp-channel-input")).not.toBeNull();
    expect(view.querySelector("#ov-sp-source-badge")?.textContent).toContain(t("apps.twitch"));
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-prev"]')?.disabled).toBe(true);
    expect(view.querySelector<HTMLButtonElement>('[data-ov="media-next"]')?.disabled).toBe(true);
    expect(view.querySelector('[data-ov="media-like"]')).toBeNull();
    expect(view.querySelector('[data-ov="media-pip"]')).not.toBeNull();
  });

  it("keeps another app's session alone instead of opening the Spotify library", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") return [];
      if (command === "system_media_now") {
        return {
          title: "Some Video",
          artist: "Pixnu",
          album: "",
          artUrl: "",
          isPlaying: true,
          positionMs: 1000,
          durationMs: 60_000,
          canSeek: true,
          canNext: false,
          canPrevious: false,
          app: "chrome",
        };
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(view.textContent).toContain("Some Video");
    expect(view.querySelector("#ov-sp-playlist-list")).toBeNull();
    const commands = tauri.invoke.mock.calls.map((call) => call[0]);
    expect(commands).not.toContain("spotify_playback_playlists");
  });

  it("opens PiP directly for Twitch, Kick and Apple Music from the overlay", async () => {
    await refreshMedia();
    const { openMediaPip } = await import("./overlay-music");
    tauri.invoke.mockClear();
    await openMediaPip();
    expect(tauri.invoke).toHaveBeenCalledWith("youtube_pip_open_url", {
      service: "twitch",
      url: TWITCH.url,
      positionMs: TWITCH.positionMs,
    });
  });

  it("shows the active PiP control strip when PiP is open", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") {
        return [{ service: "twitch", now: TWITCH }];
      }
      if (command === "youtube_pip_state") {
        return {
          open: true,
          service: "twitch",
          title: "Test Stream",
          url: TWITCH.url,
          clickThrough: true,
          opacityPercent: 80,
        };
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    const strip = view.querySelector("#ov-pip-strip");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("80%");
    expect(strip?.querySelector('[data-ov="pip-click-through"]')?.classList.contains("active")).toBe(true);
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
    expect(view.querySelector('[data-ov="media-pip"]')).toBeNull();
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

  it("keeps a pinned web app while a media page plays", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") {
        return [{ service: "twitch", now: TWITCH }];
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      if (command === "spotify_page_now") {
        return {
          title: "Spotify Track",
          artist: "Spotify Artist",
          album: "",
          art: "",
          playing: true,
          audio: true,
          positionMs: 1000,
          durationMs: 180_000,
          videoId: "",
          volumePercent: 100,
          muted: false,
          rate: 1,
          isLive: false,
          isAd: false,
          canSkipAd: false,
          url: "spotify:",
        };
      }
      return null;
    });
    await refreshMedia();
    setOverlaySourceChoice("twitch");
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(getOverlayMedia().source).toBe("twitch");
    expect(
      view.querySelector('[data-ov="ov-source"][data-source="twitch"]')?.classList.contains("active"),
    ).toBe(true);
    expect(
      view.querySelector('[data-ov="ov-source"][data-source="spotify"]')?.classList.contains("playing"),
    ).toBe(true);
  });

  it("drops a hidden web app from the source pills", async () => {
    localStorage.setItem(SHOW_TWITCH_KEY, "false");
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(view.querySelector('[data-ov="ov-source"][data-source="twitch"]')).toBeNull();
    expect(getOverlayMedia().source).not.toBe("twitch");
  });

  it("shows the site hint for a pinned web app with no track", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") return [];
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    setOverlaySourceChoice("twitch");
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(getOverlayMedia().source).toBe("twitch");
    expect(getOverlayMedia().active).toBe(false);
    expect(view.textContent).toContain(t("overlay.webAppHint"));
    expect(
      view.querySelector('[data-ov="ov-source"][data-source="twitch"]')?.classList.contains("active"),
    ).toBe(true);
  });

  it("renders the Home media card for a live web app with a PiP button", async () => {
    await refreshMedia();
    expect(mediaCardTitleHtml()).toContain(t("apps.twitch"));
    const inner = mediaCardInnerHtml();
    document.body.insertAdjacentHTML("beforeend", `<div id="home-card">${inner}</div>`);
    const card = document.getElementById("home-card")!;
    expect(card.textContent).toContain("Test Stream");
    expect(card.textContent).toContain(t("apps.twitch"));
    expect(card.textContent).toContain(t("music.live"));
    expect(card.querySelector<HTMLButtonElement>('[data-ov="media-prev"]')?.disabled).toBe(true);
    expect(card.querySelector<HTMLButtonElement>('[data-ov="media-next"]')?.disabled).toBe(true);
    expect(card.querySelector('[data-ov="media-pip"]')).not.toBeNull();
  });

  it("leaves Apple Music's Home track buttons enabled", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") {
        return [{ service: "applemusic", now: APPLE_MUSIC }];
      }
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    expect(mediaCardTitleHtml()).toContain(t("apps.appleMusic"));
    document.body.insertAdjacentHTML("beforeend", `<div id="home-card">${mediaCardInnerHtml()}</div>`);
    const card = document.getElementById("home-card")!;
    expect(card.querySelector<HTMLButtonElement>('[data-ov="media-prev"]')?.disabled).toBe(false);
    expect(card.querySelector<HTMLButtonElement>('[data-ov="media-next"]')?.disabled).toBe(false);
  });

  it("renders a single idle surface for Disney+ without duplicating Nothing playing", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") return [];
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    setOverlaySourceChoice("disneyplus");
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(view.querySelector(".ov-sp-idle")).toBeNull();
    expect(view.querySelectorAll('[data-ov="sp-open"]').length).toBe(1);
    expect(view.textContent).toContain(t("apps.disneyPlus"));
  });

  it("shows the quick-launch media grid when Auto is idle", async () => {
    tauri.invoke.mockImplementation(async (command: string) => {
      if (command === "web_app_media_snapshot") return [];
      if (command === "spotify_playback_status") return { running: false, paired: false };
      return null;
    });
    await refreshMedia();
    renderMusicTab();
    const view = document.getElementById("ov-music-view")!;
    expect(view.querySelector(".ov-media-quick-grid")).not.toBeNull();
    expect(view.querySelectorAll(".ov-media-quick-tile").length).toBeGreaterThanOrEqual(4);
    expect(view.querySelector('[data-ov="ov-source-picker-toggle"]')).not.toBeNull();
  });

  it("builds a quote-safe CSS hero backdrop and rejects scripting URLs", () => {
    expect(overlayHeroArtCss("https://i.scdn.co/image/abc")).toBe(
      "url('https://i.scdn.co/image/abc')",
    );
    const injected = overlayHeroArtCss(
      "https://example.test/a');background:url(https://evil.test/x);'",
    );
    expect(injected).toBe("url('https://example.test/a\\');background:url(https://evil.test/x);\\'')");
    expect([...injected.matchAll(/(?<!\\)'/g)].length).toBe(2);
    expect(overlayHeroArtCss("javascript:alert(1)")).toBe("");
    expect(overlayHeroArtCss("data:image/svg+xml,<svg onload=alert(1)>")).toBe("");
    expect(overlayHeroArtCss("data:image/png;base64,AAAA")).toBe(
      "url('data:image/png;base64,AAAA')",
    );
  });
});
