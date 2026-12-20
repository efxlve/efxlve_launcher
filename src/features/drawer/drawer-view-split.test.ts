import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

import type { EpicSummary } from "../../epic-model";

// The shell roots exist before the app modules load, as in index.html: core/dom
// captures them once at import time.
document.body.innerHTML = `<section id="view"><div id="lib-results"></div></section><div id="modal-root"></div>`;
const { closeModal, isGameOverlayOpen, isSplitGamePageOpen } = await import("../../core/dom");
const { registerOpenSplitGamePage } = await import("../../core/render");
const { setEpicSummaries } = await import("../../core/selectors");
const { S } = await import("../../core/state");
const { hydrateSplitGamePage, renderSplitLibrary } = await import("../library/library-split");
const { openEpicModal } = await import("./drawer-view");

function game(appName: string, title: string, installed: boolean): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "Desc",
    dlcCount: 0,
    installed,
    installPath: installed ? `C:\\Games\\${title}` : null,
    installSize: installed ? 4_000_000_000 : 0,
    installedVersion: installed ? "1.0" : null,
    updateAvailable: false,
  };
}

describe("game page hosts", () => {
  beforeEach(() => {
    document.body.classList.remove("game-hub-open");
    document.getElementById("lib-results")!.innerHTML = "";
    document.getElementById("modal-root")!.innerHTML = "";
    S.view = "library";
    S.epicViewMode = "split";
    S.currentModalAppName = null;
    S.splitGameAppName = null;
    S.activeDrawerTab = "overview";
    S.epicCollections = [];
    S.pinnedCollections = new Set();
    S.splitSelectedAppName = null;
    S.splitSearchQuery = "";
    S.splitInstalledOnly = false;
    S.splitCollapsedGroups = new Set();
    S.splitExpandedLimits = new Map();
    S.epicFav = new Set();
    S.runningGames = new Set();
    S.downloads = new Map();
    S.loadedAchievements = new Map();
    S.loadedScreenshots = new Map();
    S.loadedRequirements = new Map();
    S.loadingReqFor = new Set();
    S.loadingAchFor = new Set();
    S.loadingScreenshotsFor = new Set();
    S.dlcCache = new Map();
    registerOpenSplitGamePage(openEpicModal);
    const games = [game("epic:a", "Game A", true), game("epic:b", "Game B", false)];
    setEpicSummaries(games);
    document.getElementById("lib-results")!.innerHTML = renderSplitLibrary(games);
  });

  it("embeds the real game hub in the Split pane instead of opening the modal overlay", () => {
    hydrateSplitGamePage();
    const host = document.getElementById("lib-split-detail")!;
    expect(S.currentModalAppName).toBe("epic:a");
    expect(host.querySelector(".game-hub")).toBeTruthy();
    expect(host.querySelector(".gp-hero")).toBeTruthy();
    expect(host.querySelector("#drawer-tab-content")).toBeTruthy();
    expect(document.getElementById("modal-root")!.innerHTML).toBe("");
    expect(document.body.classList.contains("game-hub-open")).toBe(false);

    openEpicModal("epic:b");
    expect(S.currentModalAppName).toBe("epic:b");
    expect(host.dataset.libItem).toBe("epic:b");
    expect(host.querySelector(".gp-title-text")?.textContent).toBe("Game B");
    expect(document.getElementById("modal-root")!.innerHTML).toBe("");
  });

  it("patches tabs in the embedded page without rebuilding its hub node", () => {
    hydrateSplitGamePage();
    const host = document.getElementById("lib-split-detail")!;
    const hub = host.querySelector(".game-hub");
    S.activeDrawerTab = "achievements";
    openEpicModal("epic:a", false);
    expect(host.querySelector(".game-hub")).toBe(hub);
    expect(host.querySelector('.drawer-tab[data-tab="achievements"]')?.classList.contains("active")).toBe(true);
  });

  it("keeps the Split embedded game page out of the overlay back state", () => {
    hydrateSplitGamePage();
    expect(S.currentModalAppName).toBe("epic:a");
    expect(isSplitGamePageOpen()).toBe(true);
    // Back/Alt+Left must follow history instead of trying to dismiss this page.
    expect(isGameOverlayOpen()).toBe(false);
  });

  it("closes the embedded page through the shared closeModal state reset", () => {
    hydrateSplitGamePage();
    const host = document.getElementById("lib-split-detail")!;
    expect(host.querySelector(".game-hub")).toBeTruthy();
    closeModal();
    expect(S.currentModalAppName).toBeNull();
    expect(S.splitGameAppName).toBeNull();
    expect(isSplitGamePageOpen()).toBe(false);
    expect(host.innerHTML).toBe("");
  });

  it("keeps the embedded Split game page mounted when only dialogs are dismissed", () => {
    hydrateSplitGamePage();
    const host = document.getElementById("lib-split-detail")!;
    const hub = host.querySelector(".game-hub");
    document.getElementById("modal-root")!.innerHTML = `<div class="overlay"></div>`;
    closeModal(true);
    expect(host.querySelector(".game-hub")).toBe(hub);
    expect(S.currentModalAppName).toBe("epic:a");
    expect(S.splitGameAppName).toBe("epic:a");
    expect(isSplitGamePageOpen()).toBe(true);
    expect(document.getElementById("modal-root")!.innerHTML).toBe("");
  });

  it("keeps the full-page overlay path when Split view is not active", () => {
    S.epicViewMode = "grid";
    S.splitSelectedAppName = "epic:a";
    openEpicModal("epic:a");
    const modal = document.getElementById("modal-root")!;
    expect(modal.querySelector(".overlay .game-hub")).toBeTruthy();
    expect(document.body.classList.contains("game-hub-open")).toBe(true);
    expect(S.currentModalAppName).toBe("epic:a");
    expect(S.splitGameAppName).toBeNull();
    expect(isGameOverlayOpen()).toBe(true);
  });
});
