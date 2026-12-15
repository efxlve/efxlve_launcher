import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import {
  persistSteamDirectPaused,
  restoreSteamDirectPaused,
  steamDepotLanguage,
} from "./steam-direct-actions";

beforeEach(() => {
  localStorage.clear();
  S.steamDirectPaused = {};
});

describe("steam direct paused persistence", () => {
  it("restores a paused transfer after a restart", () => {
    S.steamDirectPaused["480"] = {
      appId: "480",
      appName: "steam::480",
      title: "Spacewar",
      library: null,
      language: "english",
      plan: null,
      doneBytes: 5,
      totalBytes: 10,
    };
    persistSteamDirectPaused();
    S.steamDirectPaused = {};

    restoreSteamDirectPaused();
    expect(S.steamDirectPaused["480"]?.title).toBe("Spacewar");
    expect(S.steamDirectPaused["480"]?.doneBytes).toBe(5);
  });

  it("ignores a malformed saved entry", () => {
    localStorage.setItem("efxlve.steamDirectPaused.v1", "{not json");
    restoreSteamDirectPaused();
    expect(Object.keys(S.steamDirectPaused)).toHaveLength(0);
  });

  it("maps Brazilian Portuguese to Steam's brazilian depot language", () => {
    expect(steamDepotLanguage("pt-BR")).toBe("brazilian");
    expect(steamDepotLanguage("tr")).toBe("turkish");
  });
});
