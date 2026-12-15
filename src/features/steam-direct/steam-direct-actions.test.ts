import { beforeEach, describe, expect, it, vi } from "vitest";
import { S } from "../../core/state";
import {
  persistSteamDirectPaused,
  refreshSteamDirectAfterAccountChange,
  resetSteamDirectSessionState,
  restoreSteamDirectPaused,
  steamDepotLanguage,
} from "./steam-direct-actions";

const steam = vi.hoisted(() => ({
  directStatus: vi.fn(),
  checkUpdates: vi.fn(),
}));
const render = vi.hoisted(() => vi.fn());

vi.mock("../../steam", () => ({
  steamDirectStatus: steam.directStatus,
  steamDirectCheckUpdates: steam.checkUpdates,
}));
vi.mock("../../core/render", () => ({ render }));

beforeEach(() => {
  localStorage.clear();
  S.steamDirectPaused = {};
  S.steamDirectUpdates = {};
  S.steamDirectStatus = null;
  S.steamDirectEnabled = false;
  S.offlineMode = false;
  steam.directStatus.mockReset();
  steam.checkUpdates.mockReset();
  render.mockReset();
});

function directStatus(state: "idle" | "reauth" | "signed_in") {
  return {
    enabled: true,
    installed: true,
    clientRunning: false,
    auth: {
      state,
      accountName: state === "idle" ? "" : "efxlve",
      steamId: state === "idle" ? "" : "76561198000000001",
    },
    active: [],
    lastError: "",
  };
}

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

  it("clears account-scoped direct state on logout or account switch", () => {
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
    S.steamDirectPauseRequested.add("480");
    S.steamDirectNeedsRepair.add("480");
    persistSteamDirectPaused();

    resetSteamDirectSessionState();

    expect(Object.keys(S.steamDirectPaused)).toHaveLength(0);
    expect(S.steamDirectPauseRequested.size).toBe(0);
    expect(S.steamDirectNeedsRepair.size).toBe(0);
    const saved = JSON.parse(localStorage.getItem("efxlve.steamDirectPaused.v1") || "{}");
    expect(saved.entries).toEqual([]);
  });
});

describe("steam direct shared account sync", () => {
  it("shows reauth without checking updates when the saved token is web-only", async () => {
    S.steamDirectEnabled = true;
    steam.directStatus.mockResolvedValue(directStatus("reauth"));

    await refreshSteamDirectAfterAccountChange();

    expect(S.steamDirectStatus?.auth.state).toBe("reauth");
    expect(steam.checkUpdates).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalled();
  });

  it("checks updates after the shared account signs in", async () => {
    S.steamDirectEnabled = true;
    steam.directStatus.mockResolvedValue(directStatus("signed_in"));
    steam.checkUpdates.mockResolvedValue([]);

    await refreshSteamDirectAfterAccountChange();

    expect(S.steamDirectStatus?.auth.state).toBe("signed_in");
    await vi.waitFor(() => expect(steam.checkUpdates).toHaveBeenCalled());
  });
});
