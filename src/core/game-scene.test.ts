import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "./types";

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  document.body.innerHTML = `<div id="view" class="lib-card-scrolling"><div class="pcard" data-lib-item="steam::1"></div></div><div id="game-scene"></div>`;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("game scene hover during library scroll", () => {
  it("waits for the scroll to settle before decoding the hovered cover", async () => {
    const { S } = await import("./state");
    S.gameScene = true;
    S.view = "library";
    S.currentModalAppName = null;
    S.customHeroes = {};
    const item: LibraryItem = {
      key: "steam::1",
      source: "steam",
      id: "1",
      title: "Test Game",
      developer: "",
      version: "—",
      installedVersion: null,
      installed: false,
      installPath: null,
      installSize: 0,
      coverUrl: "https://cdn.example/cover.jpg",
      heroUrl: "https://cdn.example/hero.jpg",
      description: "",
      updateAvailable: false,
      cloudSavesSupported: false,
      dlcCount: 0,
    };
    S.steamSummaries = [item];
    S.steamSummariesMap = new Map([["steam::1", item]]);
    S.allGamesMap = new Map([["steam::1", item]]);

    const probes: string[] = [];
    class ProbeImage {
      decoding = "";
      complete = false;
      naturalWidth = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        probes.push(value);
      }
    }
    vi.stubGlobal("Image", ProbeImage as unknown as typeof Image);

    const { initGameSceneHover } = await import("./game-scene");
    initGameSceneHover();
    const card = document.querySelector<HTMLElement>("[data-lib-item]")!;
    const view = document.getElementById("view")!;

    // A hover settle timer that was pending when scrolling begins is cancelled
    // and never paints the pre-scroll card behind the moving grid.
    view.classList.remove("lib-card-scrolling");
    card.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(30);
    view.classList.add("lib-card-scrolling");
    view.dispatchEvent(new Event("scroll"));
    vi.advanceTimersByTime(300);
    expect(probes).toEqual([]);

    // Cards sliding under a stationary pointer while the grid scrolls must not
    // start hero-art decodes or backdrop layer swaps.
    card.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(600);
    expect(probes).toEqual([]);

    // Once the scroll settles, the next hover warms the backdrop again.
    view.classList.remove("lib-card-scrolling");
    card.dispatchEvent(new Event("pointerover", { bubbles: true }));
    vi.advanceTimersByTime(70);
    expect(probes.length).toBe(1);
  });
});
