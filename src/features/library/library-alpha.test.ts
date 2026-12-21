import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicSummary } from "../../epic-model";

function epic(appName: string, title: string): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "",
    dlcCount: 0,
    installed: false,
    installPath: null,
    installSize: 0,
    installedVersion: null,
    updateAvailable: false,
  };
}

let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;
let originalRaf: typeof window.requestAnimationFrame;

beforeEach(() => {
  vi.resetModules();
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  originalRaf = window.requestAnimationFrame;
});

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  window.requestAnimationFrame = originalRaf;
});

/** Fresh modules so each test binds the scroll listener to its own #view. */
async function loadAlpha() {
  const { S } = await import("../../core/state");
  S.view = "library";
  S.currentModalAppName = null;
  S.epicViewMode = "grid";
  S.libGroupBy = "letter";
  S.epicSort = "alpha";
  S.collapsedLibGroups = new Set();
  // Load the library view first so the alpha rail's jump registration runs in the app's order.
  await import("./library-view");
  const { syncLibraryAlphaRail } = await import("./library-alpha");
  return { S, syncLibraryAlphaRail };
}

function stubRafQueue(): FrameRequestCallback[] {
  const queue: FrameRequestCallback[] = [];
  window.requestAnimationFrame = (cb: FrameRequestCallback) => {
    queue.push(cb);
    return queue.length;
  };
  return queue;
}

describe("library alphabet rail on a letter-grouped shelf", () => {
  it("tracks the active letter from shelf sections without measuring any card", async () => {
    const { syncLibraryAlphaRail } = await loadAlpha();
    const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
    const visible: EpicSummary[] = [];
    const sections: string[] = [];
    for (const letter of letters) {
      const items: EpicSummary[] = [];
      for (let i = 0; i < 12; i++) {
        const item = epic(`${letter.toLowerCase()}-${i}`, `${letter} Game ${i}`);
        items.push(item);
        visible.push(item);
      }
      sections.push(
        `<section class="lib-group" data-lib-group="letter:${letter}" data-lib-first="${items[0].appName}">` +
          `<div class="lib-group-body"><div class="pgrid">${items
            .map((item) => `<div class="pcard" data-lib-item="${item.appName}"></div>`)
            .join("")}</div></div></section>`,
      );
    }
    document.body.innerHTML = `<div id="content"><div id="view">${sections.join("")}</div><nav id="lib-alpha" class="lib-alpha"></nav></div>`;

    const rafQueue = stubRafQueue();
    let cardRects = 0;
    let sectionRects = 0;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.classList.contains("pcard")) cardRects += 1;
      else if (this.classList.contains("lib-group")) sectionRects += 1;
      return originalRect.call(this);
    };

    syncLibraryAlphaRail(visible, "alpha");
    const nav = document.getElementById("lib-alpha")!;
    expect(nav.hidden).toBe(false);

    // Flush the initial highlight pass, then simulate one scroll frame.
    while (rafQueue.length > 0) rafQueue.shift()!(0);
    cardRects = 0;
    sectionRects = 0;
    document.getElementById("view")!.dispatchEvent(new Event("scroll"));
    expect(rafQueue.length).toBe(1);
    rafQueue.shift()!(16);

    // 312 mounted cards exist, yet the frame probes only the 26 shelf sections.
    expect(document.querySelectorAll(".pcard").length).toBe(312);
    expect(cardRects).toBe(0);
    expect(sectionRects).toBeLessThanOrEqual(27);
    expect(nav.querySelector(".lib-alpha-btn.is-current")?.textContent).toBe("Z");
  }, 20000);

  it("keeps a long letter highlighted in a flat grid until the next letter's first card reaches the probe line", async () => {
    const { S, syncLibraryAlphaRail } = await loadAlpha();
    const visible: EpicSummary[] = [];
    for (let i = 0; i < 10; i++) visible.push(epic(`a-${i}`, `Alpha ${i}`));
    for (let i = 0; i < 2; i++) visible.push(epic(`b-${i}`, `Beta ${i}`));
    document.body.innerHTML = `<div id="content"><div id="view"><div class="pgrid">${visible
      .map((item) => `<div class="pcard" data-lib-item="${item.appName}"></div>`)
      .join("")}</div></div><nav id="lib-alpha" class="lib-alpha"></nav></div>`;

    const rafQueue = stubRafQueue();
    const rects = new Map<string, { top: number; bottom: number }>([
      // The A group's first card has scrolled above the probe line, but the
      // player is still inside A: B's first card is far below.
      ["a-0", { top: -50, bottom: 50 }],
      ["b-0", { top: 400, bottom: 500 }],
    ]);
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const rect = rects.get(this.dataset.libItem ?? "");
      return {
        top: rect?.top ?? 0,
        bottom: rect?.bottom ?? 0,
        left: 0,
        right: 0,
        width: rect ? 100 : 0,
        height: rect ? rect.bottom - rect.top : 0,
        x: 0,
        y: rect?.top ?? 0,
        toJSON: () => ({}),
      } as DOMRect;
    };

    S.libGroupBy = "none";
    syncLibraryAlphaRail(visible, "alpha");
    const nav = document.getElementById("lib-alpha")!;
    expect(nav.hidden).toBe(false);
    while (rafQueue.length > 0) rafQueue.shift()!(0);
    expect(nav.querySelector(".lib-alpha-btn.is-current")?.textContent).toBe("A");

    document.getElementById("view")!.dispatchEvent(new Event("scroll"));
    rafQueue.shift()!(16);
    expect(nav.querySelector(".lib-alpha-btn.is-current")?.textContent).toBe("A");

    // Once B's first card crosses the probe line, B becomes active.
    rects.set("b-0", { top: 20, bottom: 120 });
    document.getElementById("view")!.dispatchEvent(new Event("scroll"));
    rafQueue.shift()!(32);
    expect(nav.querySelector(".lib-alpha-btn.is-current")?.textContent).toBe("B");
  }, 20000);
});
