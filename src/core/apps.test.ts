import { beforeEach, describe, expect, it } from "vitest";
import {
  APPS,
  appAvailable,
  appFor,
  isAppPinned,
  isPipCapableApp,
  isWebAppId,
  MAX_PINNED_APPS,
  pinnedApps,
  reorderPinnedApps,
  toggleAppPin,
} from "./apps";
import {
  PINNED_APPS_KEY,
  SHOW_APPLE_MUSIC_KEY,
  SHOW_DISCORD_KEY,
  SHOW_KICK_KEY,
  SHOW_NOTES_SIDEBAR_KEY,
  SHOW_SCREENSHOTS_SIDEBAR_KEY,
  SHOW_SPOTIFY_KEY,
  SHOW_TWITCH_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
} from "./constants";

describe("app shelf", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps one entry per app and one view per entry", () => {
    const ids = APPS.map((app) => app.id);
    const views = APPS.map((app) => app.view);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(views).size).toBe(views.length);
    expect(appFor("spotify")?.view).toBe("spotify");
    expect(appFor("applemusic")?.view).toBe("applemusic");
    expect(appFor("twitch")?.view).toBe("twitch");
    expect(appFor("kick")?.view).toBe("kick");
    expect(APPS.some((app) => app.group === "streaming")).toBe(true);
    expect(appFor("music")).toBeUndefined();
  });

  it("recognizes all built-in embedded web apps", () => {
    for (const id of [
      "applemusic",
      "twitch",
      "kick",
      "netflix",
      "primevideo",
      "disneyplus",
      "hbomax",
      "crunchyroll",
      "appletv",
      "plex",
      "soundcloud",
      "tidal",
      "deezer",
      "whatsapp",
      "telegram",
      "x",
      "reddit",
      "geforcenow",
      "xboxcloud",
      "steamdb",
      "hltb",
      "pcgamingwiki",
      "nexusmods",
    ]) {
      expect(isWebAppId(id)).toBe(true);
    }
    expect(isWebAppId("spotify")).toBe(false);
    expect(isWebAppId("youtube")).toBe(false);
    expect(isWebAppId(null)).toBe(false);
  });

  it("enables PiP only for video, streaming and custom web apps", () => {
    for (const id of [
      "youtube",
      "twitch",
      "kick",
      "netflix",
      "primevideo",
      "disneyplus",
      "hbomax",
      "crunchyroll",
      "appletv",
      "plex",
      "custom:demo",
    ]) {
      expect(isPipCapableApp(id)).toBe(true);
    }
    for (const id of [
      "spotify",
      "ytmusic",
      "applemusic",
      "soundcloud",
      "tidal",
      "deezer",
      "discord",
      "whatsapp",
      "telegram",
      "x",
      "reddit",
      "geforcenow",
      "xboxcloud",
      "steamdb",
      "hltb",
      "pcgamingwiki",
      "nexusmods",
      "notes",
      "screenshots",
      null,
      undefined,
    ]) {
      expect(isPipCapableApp(id)).toBe(false);
    }
  });

  it("repairs the stored pin list", () => {
    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(["spotify", "spotify", "music", 42, "discord"]));
    expect(pinnedApps()).toEqual(["spotify", "discord"]);
    expect(isAppPinned("spotify")).toBe(true);
    expect(isAppPinned("youtube")).toBe(false);
  });

  it("toggles a pin without disturbing the others and enforces the 6-app limit", () => {
    expect(toggleAppPin("ytmusic")).toBe("pinned");
    expect(pinnedApps()).toEqual(["ytmusic"]);
    expect(toggleAppPin("discord")).toBe("pinned");
    expect(pinnedApps()).toEqual(["ytmusic", "discord"]);
    expect(toggleAppPin("ytmusic")).toBe("unpinned");
    expect(pinnedApps()).toEqual(["discord"]);

    localStorage.clear();
    for (let i = 0; i < MAX_PINNED_APPS; i++) {
      expect(toggleAppPin(APPS[i].id)).toBe("pinned");
    }
    expect(pinnedApps()).toHaveLength(MAX_PINNED_APPS);
    expect(toggleAppPin(APPS[MAX_PINNED_APPS].id)).toBe("limit");
    expect(pinnedApps()).toHaveLength(MAX_PINNED_APPS);
    expect(toggleAppPin(APPS[0].id)).toBe("unpinned");
    expect(pinnedApps()).toHaveLength(MAX_PINNED_APPS - 1);
  });

  it("caps a stored pin list from the old ten-app limit", () => {
    localStorage.setItem(
      PINNED_APPS_KEY,
      JSON.stringify(APPS.slice(0, 10).map((app) => app.id)),
    );
    expect(pinnedApps()).toHaveLength(MAX_PINNED_APPS);
  });

  it("lets a new pin reclaim a slot held by a switched-off pin", () => {
    localStorage.setItem(
      PINNED_APPS_KEY,
      JSON.stringify(["spotify", "discord", "youtube", "applemusic", "twitch", "kick"]),
    );
    localStorage.setItem(SHOW_DISCORD_KEY, "false");
    expect(toggleAppPin("hbomax")).toBe("pinned");
    const pins = pinnedApps();
    expect(pins).toHaveLength(MAX_PINNED_APPS);
    expect(pins).toContain("hbomax");
    expect(pins).not.toContain("discord");
  });

  it("reorders pinned apps cleanly", () => {
    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(["spotify", "youtube", "twitch", "discord"]));
    expect(reorderPinnedApps("discord", "youtube")).toBe(true);
    expect(pinnedApps()).toEqual(["spotify", "discord", "youtube", "twitch"]);
    expect(reorderPinnedApps("spotify", "spotify")).toBe(false);
  });

  it("follows the page switches", () => {
    const spotify = appFor("spotify")!;
    const discord = appFor("discord")!;
    const notes = appFor("notes")!;
    const screenshots = appFor("screenshots")!;

    expect(appAvailable(spotify)).toBe(true);
    expect(appAvailable(discord)).toBe(true);
    expect(appAvailable(notes)).toBe(false);
    expect(appAvailable(screenshots)).toBe(false);
    expect(appAvailable(appFor("applemusic")!)).toBe(true);
    expect(appAvailable(appFor("twitch")!)).toBe(true);
    expect(appAvailable(appFor("kick")!)).toBe(true);

    localStorage.setItem(SHOW_SPOTIFY_KEY, "false");
    localStorage.setItem(SHOW_YTMUSIC_KEY, "false");
    localStorage.setItem(SHOW_YOUTUBE_KEY, "false");
    localStorage.setItem(SHOW_DISCORD_KEY, "false");
    localStorage.setItem(SHOW_NOTES_SIDEBAR_KEY, "true");
    localStorage.setItem(SHOW_SCREENSHOTS_SIDEBAR_KEY, "true");

    expect(appAvailable(spotify)).toBe(false);
    expect(appAvailable(discord)).toBe(false);
    expect(appAvailable(notes)).toBe(true);
    expect(appAvailable(screenshots)).toBe(true);
  });

  it("switches each embedded web app independently", () => {
    const apple = appFor("applemusic")!;
    const twitch = appFor("twitch")!;
    const kick = appFor("kick")!;
    expect(appAvailable(apple)).toBe(true);
    expect(appAvailable(twitch)).toBe(true);
    expect(appAvailable(kick)).toBe(true);

    localStorage.setItem(SHOW_TWITCH_KEY, "false");
    expect(appAvailable(apple)).toBe(true);
    expect(appAvailable(twitch)).toBe(false);
    expect(appAvailable(kick)).toBe(true);

    localStorage.setItem(SHOW_APPLE_MUSIC_KEY, "false");
    localStorage.setItem(SHOW_KICK_KEY, "false");
    expect(appAvailable(apple)).toBe(false);
    expect(appAvailable(kick)).toBe(false);

    localStorage.setItem(SHOW_TWITCH_KEY, "true");
    expect(appAvailable(twitch)).toBe(true);
  });
});
