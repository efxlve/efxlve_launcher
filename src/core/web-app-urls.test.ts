import { beforeEach, describe, expect, it } from "vitest";
import { WEB_APP_URLS_KEY } from "./constants";
import {
  cleanWebAppUrl,
  isRestorableWebAppUrl,
  rememberWebAppUrl,
  savedWebAppUrl,
} from "./web-app-urls";

describe("web app last-page memory", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("accepts only the app's own http(s) site", () => {
    expect(isRestorableWebAppUrl("applemusic", "https://music.apple.com/us/album/x")).toBe(true);
    expect(isRestorableWebAppUrl("applemusic", "https://music.apple.com.evil.example/")).toBe(false);
    expect(isRestorableWebAppUrl("twitch", "https://www.twitch.tv/somechannel")).toBe(true);
    expect(isRestorableWebAppUrl("twitch", "https://clips.twitch.tv/abc")).toBe(true);
    expect(isRestorableWebAppUrl("twitch", "https://passport.twitch.tv/login")).toBe(false);
    expect(isRestorableWebAppUrl("twitch", "https://twitch.tv.evil.example/")).toBe(false);
    expect(isRestorableWebAppUrl("kick", "https://kick.com/somechannel")).toBe(true);
    expect(isRestorableWebAppUrl("kick", "https://kick.com.evil.example/")).toBe(false);
    expect(isRestorableWebAppUrl("kick", "javascript:alert(1)")).toBe(false);
    expect(isRestorableWebAppUrl("kick", "not a url")).toBe(false);
    // The Rust host accepts these regional login/streaming hosts too; a saved
    // page there must not be dropped on the next launch.
    expect(isRestorableWebAppUrl("primevideo", "https://www.amazon.de/gp/video/storefront")).toBe(
      true,
    );
    expect(isRestorableWebAppUrl("primevideo", "https://www.amazon.co.jp/gp/video/detail/x")).toBe(
      true,
    );
    expect(isRestorableWebAppUrl("disneyplus", "https://registerdisney.go.com/signup")).toBe(true);
    expect(isRestorableWebAppUrl("geforcenow", "https://abya.com/")).toBe(true);
    expect(isRestorableWebAppUrl("hbomax", "https://play.hbomax.com/video/watch/123")).toBe(true);
    expect(isRestorableWebAppUrl("hbomax", "https://play.max.com/video/watch/123")).toBe(true);
    expect(isRestorableWebAppUrl("crunchyroll", "https://www.crunchyroll.com/watch/G123")).toBe(true);
    expect(isRestorableWebAppUrl("appletv", "https://tv.apple.com/us/show/severance")).toBe(true);
    expect(isRestorableWebAppUrl("appletv", "https://www.apple.com/iphone/")).toBe(false);
    expect(isRestorableWebAppUrl("plex", "https://app.plex.tv/desktop/")).toBe(true);
    expect(isRestorableWebAppUrl("xboxcloud", "https://www.xbox.com/en-US/play")).toBe(true);
    expect(isRestorableWebAppUrl("telegram", "https://web.telegram.org/k/")).toBe(true);
    expect(isRestorableWebAppUrl("steamdb", "https://steamdb.info/charts/")).toBe(true);
    expect(isRestorableWebAppUrl("hltb", "https://howlongtobeat.com/")).toBe(true);
    expect(isRestorableWebAppUrl("pcgamingwiki", "https://www.pcgamingwiki.com/wiki/Home")).toBe(true);
    expect(isRestorableWebAppUrl("nexusmods", "https://www.nexusmods.com/")).toBe(true);
  });

  it("strips the state fragment and auth query values before storing", () => {
    expect(cleanWebAppUrl("https://www.twitch.tv/channel#efxlve-webapp=%7B%7D")).toBe(
      "https://www.twitch.tv/channel",
    );
    expect(
      cleanWebAppUrl("https://www.twitch.tv/?code=abc&state=xyz&filter=live"),
    ).toBe("https://www.twitch.tv/?filter=live");
    expect(
      cleanWebAppUrl(
        "https://example.com/?token=abc&session=def&auth=ghi&sig=jkl&filter=live",
      ),
    ).toBe("https://example.com/?filter=live");
  });

  it("remembers the last same-site page and ignores auth or external ones", () => {
    rememberWebAppUrl("twitch", "https://www.twitch.tv/somechannel#efxlve-webapp=%7B%7D");
    expect(savedWebAppUrl("twitch")).toBe("https://www.twitch.tv/somechannel");

    rememberWebAppUrl("twitch", "https://passport.twitch.tv/login");
    expect(savedWebAppUrl("twitch")).toBe("https://www.twitch.tv/somechannel");

    rememberWebAppUrl("twitch", "https://evil.example/");
    expect(savedWebAppUrl("twitch")).toBe("https://www.twitch.tv/somechannel");

    rememberWebAppUrl("kick", "https://kick.com/somechannel");
    expect(savedWebAppUrl("kick")).toBe("https://kick.com/somechannel");
    expect(savedWebAppUrl("applemusic")).toBeNull();
  });

  it("survives malformed storage", () => {
    localStorage.setItem(WEB_APP_URLS_KEY, "{not json");
    expect(savedWebAppUrl("twitch")).toBeNull();
    rememberWebAppUrl("twitch", "https://www.twitch.tv/x");
    expect(savedWebAppUrl("twitch")).toBe("https://www.twitch.tv/x");
  });
});
