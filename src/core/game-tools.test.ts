import { describe, expect, it } from "vitest";
import { gameToolLinks } from "./game-tools";

describe("gameToolLinks", () => {
  it("resolves exact Steam AppID and curated Nexus targets when known", () => {
    const links = gameToolLinks({ title: "Cyberpunk 2077", steamAppId: "1091500" });
    const byApp = Object.fromEntries(links.map((l) => [l.app, l]));

    expect(byApp.pcgamingwiki.url).toBe("https://www.pcgamingwiki.com/api/appid.php?appid=1091500");
    expect(byApp.pcgamingwiki.exact).toBe(true);
    expect(byApp.steamdb.url).toBe("https://steamdb.info/app/1091500/");
    expect(byApp.steamdb.exact).toBe(true);
    expect(byApp.hltb.url).toBe("https://howlongtobeat.com/?q=Cyberpunk%202077");
    expect(byApp.nexusmods.url).toBe("https://www.nexusmods.com/games/cyberpunk2077");
    expect(byApp.nexusmods.exact).toBe(true);
  });

  it("falls back to safe search/index URLs for non-Steam unknown titles", () => {
    const links = gameToolLinks({ title: "Alan Wake 2", steamAppId: "" });
    const byApp = Object.fromEntries(links.map((l) => [l.app, l]));

    expect(byApp.pcgamingwiki.url).toBe("https://www.pcgamingwiki.com/w/index.php?search=Alan%20Wake%202");
    expect(byApp.pcgamingwiki.exact).toBe(false);
    expect(byApp.steamdb.url).toBe("https://steamdb.info/search/?a=app&q=Alan%20Wake%202");
    expect(byApp.steamdb.exact).toBe(false);
    expect(byApp.hltb.url).toBe("https://howlongtobeat.com/?q=Alan%20Wake%202");
    expect(byApp.nexusmods.url).toBe("https://www.nexusmods.com/games");
    expect(byApp.nexusmods.exact).toBe(false);
  });

  it("ignores non-numeric Steam AppIDs", () => {
    const links = gameToolLinks({ title: "Hades", steamAppId: "not-a-number" });
    const byApp = Object.fromEntries(links.map((l) => [l.app, l]));
    expect(byApp.pcgamingwiki.exact).toBe(false);
    expect(byApp.steamdb.exact).toBe(false);
  });
});
