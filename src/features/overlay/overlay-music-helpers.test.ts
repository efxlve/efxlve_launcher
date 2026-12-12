import { describe, expect, it } from "vitest";
import { t } from "../../i18n";
import { sourceIcon, sourceLabel } from "./overlay-music-helpers";

describe("overlay source helpers", () => {
  it("uses the brand mark for every embedded web app", () => {
    expect(sourceIcon("applemusic")).toBe("applemusic");
    expect(sourceIcon("twitch")).toBe("twitch");
    expect(sourceIcon("kick")).toBe("kick");
    expect(sourceIcon("spotify")).toBe("spotify");
    expect(sourceIcon("ytmusic")).toBe("youtube-music");
    expect(sourceIcon("youtube")).toBe("youtube");
  });

  it("labels the web apps with their shelf names", () => {
    expect(sourceLabel("applemusic")).toBe(t("apps.appleMusic"));
    expect(sourceLabel("twitch")).toBe(t("apps.twitch"));
    expect(sourceLabel("kick")).toBe(t("apps.kick"));
    expect(sourceLabel("spotify")).toBe(t("overlay.tabSpotify"));
    expect(sourceLabel("ytmusic")).toBe(t("music.youtubeMusic"));
    expect(sourceLabel("youtube")).toBe(t("music.youtube"));
  });
});
