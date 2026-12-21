import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";

// load the library view first so the alpha rail's jump registration runs in the app's order
await import("./library-view");
const { syncLibraryAlphaRail } = await import("./library-alpha");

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
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  originalRaf = window.requestAnimationFrame;
  S.view = "library";
  S.currentModalAppName = null;
  S.epicViewMode = "grid";
  S.libGroupBy = "letter";
  S.epicSort = "alpha";
  S.collapsedLibGroups = new Set();
});

afterEach(() => {
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  window.requestAnimationFrame = originalRaf;
});

describe("library alphabet rail on a letter-grouped shelf", () => {
  it("tracks the active letter from shelf sections without measuring any card", () => {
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

    const rafQueue: FrameRequestCallback[] = [];
    let rafId = 0;
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      rafId += 1;
      return rafId;
    };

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
  });
});
