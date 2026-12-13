import { beforeEach, describe, expect, it } from "vitest";
import { PINNED_GAMES_KEY } from "./constants";
import { S } from "./state";
import {
  SIDEBAR_GAME_SLOTS,
  isGamePinned,
  pinnedGameKeys,
  toggleGamePin,
  updateSidebarGames,
} from "./sidebar-games";

function fakeSteamLibrary(count: number): void {
  const state = S as unknown as Record<string, unknown>;
  state.epicSummaries = [];
  state.gogSummaries = [];
  state.amazonSummaries = [];
  state.companionSummaries = [];
  state.customSummaries = [];
  state.epicCopyOverrides = new Map();
  state.hiddenGames = new Set();
  state.customCovers = {};
  state.epicRecent = [];
  state.currentModalAppName = null;
  state.appLanguage = "en";
  state.libraryDataRev = Number(state.libraryDataRev ?? 0) + 1;
  state.steamSummaries = Array.from({ length: count }, (_, index) => ({
    key: `steam::${index + 1}`,
    id: index + 1,
    title: `Game ${String.fromCharCode(65 + index)}`,
    coverUrl: "",
    installed: true,
  }));
}

describe("sidebar game pins", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("repairs the stored pin list", () => {
    localStorage.setItem(PINNED_GAMES_KEY, JSON.stringify(["game-a", "game-a", 42, "", "game-b"]));
    expect(pinnedGameKeys()).toEqual(["game-a", "game-b"]);
    expect(isGamePinned("game-a")).toBe(true);
    expect(isGamePinned("game-c")).toBe(false);
  });

  it("keeps pin order and toggles one game", () => {
    const installed = new Set(["game-a", "game-b", "game-c"]);

    expect(toggleGamePin("game-b", installed)).toBe("pinned");
    expect(toggleGamePin("game-a", installed)).toBe("pinned");
    expect(pinnedGameKeys()).toEqual(["game-b", "game-a"]);
    expect(toggleGamePin("game-b", installed)).toBe("unpinned");
    expect(pinnedGameKeys()).toEqual(["game-a"]);
  });

  it("closes the fifth slot to new pins", () => {
    const installed = new Set(["a", "b", "c", "d", "e", "f"]);
    for (const game of ["a", "b", "c", "d", "e"]) {
      expect(toggleGamePin(game, installed)).toBe("pinned");
    }
    expect(pinnedGameKeys()).toHaveLength(SIDEBAR_GAME_SLOTS);
    expect(toggleGamePin("f", installed)).toBe("limit");
    expect(pinnedGameKeys()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("drops pins for games that are no longer installed before counting", () => {
    localStorage.setItem(PINNED_GAMES_KEY, JSON.stringify(["gone", "a", "b", "c", "d"]));
    const installed = new Set(["a", "b", "c", "d", "e"]);

    expect(toggleGamePin("e", installed)).toBe("pinned");
    expect(pinnedGameKeys()).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("gives a pinned game one of the five rows and leaves four recent", () => {
    document.body.innerHTML = '<div id="sb-games" hidden></div>';
    fakeSteamLibrary(6);
    localStorage.setItem(PINNED_GAMES_KEY, JSON.stringify(["steam::1"]));

    updateSidebarGames();

    const host = document.getElementById("sb-games")!;
    expect(host.hidden).toBe(false);
    expect(host.querySelectorAll(".sb-game-row.is-pinned")).toHaveLength(1);
    expect(host.querySelectorAll(".sb-game-row:not(.is-pinned)")).toHaveLength(4);
    expect(host.querySelectorAll(".sb-game-row")).toHaveLength(SIDEBAR_GAME_SLOTS);
    expect(host.querySelector(".sb-game-row.is-pinned .sb-game-pin")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("closes the recent list when five games are pinned", () => {
    document.body.innerHTML = '<div id="sb-games" hidden></div>';
    fakeSteamLibrary(6);
    localStorage.setItem(
      PINNED_GAMES_KEY,
      JSON.stringify(["steam::1", "steam::2", "steam::3", "steam::4", "steam::5"]),
    );

    updateSidebarGames();

    const host = document.getElementById("sb-games")!;
    expect(host.querySelectorAll(".sb-game-row.is-pinned")).toHaveLength(SIDEBAR_GAME_SLOTS);
    expect(host.querySelectorAll(".sb-game-row:not(.is-pinned)")).toHaveLength(0);
    expect(host.textContent).not.toContain("Recently Played");
  });

  it("deduplicates the same game installed across multiple stores in Recently Played", () => {
    document.body.innerHTML = '<div id="sb-games" hidden></div>';
    fakeSteamLibrary(1);
    const state = S as unknown as Record<string, unknown>;
    state.steamSummaries = [
      { key: "steam::3240220", id: 3240220, title: "Grand Theft Auto V Enhanced", coverUrl: "", installed: true },
    ];
    state.epicSummaries = [
      { appName: "epic-gtav", title: "Grand Theft Auto V Enhanced", cover: "", installed: true },
    ];
    state.companionSummaries = [
      { key: "rockstar::gtav", id: "gtav", source: "rockstar", title: "Grand Theft Auto V Enhanced", coverUrl: "", installed: true },
    ];
    state.libraryDataRev = Number(state.libraryDataRev ?? 0) + 1;

    updateSidebarGames();

    const host = document.getElementById("sb-games")!;
    expect(host.querySelectorAll(".sb-game-row")).toHaveLength(1);
  });
});
