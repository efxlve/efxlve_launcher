import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import type { LibraryItem } from "../../core/types";

await import("./library-view");
const {
  epicVisibleSummaries,
  invalidateLibraryVisibleCache,
  jumpToLibraryLetter,
  renderEpicItems,
  resetCardChunk,
} = await import("./library-view");

function steamItem(appId: string, title: string): LibraryItem {
  return {
    key: `steam::${appId}`,
    source: "steam",
    id: appId,
    title,
    developer: "",
    version: "—",
    installedVersion: null,
    installed: false,
    installPath: null,
    installSize: 0,
    coverUrl: null,
    heroUrl: null,
    description: "",
    updateAvailable: false,
    cloudSavesSupported: false,
    dlcCount: 0,
  };
}

beforeEach(() => {
  // jsdom lacks these browser APIs used by the scroll-into-view path.
  (globalThis as unknown as { CSS?: { escape: (value: string) => string } }).CSS = {
    escape: (value: string) => value.replace(/["\\]/g, "\\$&"),
  };
  Element.prototype.scrollIntoView = () => {};
  window.requestAnimationFrame = () => 1;
  S.view = "library";
  S.currentModalAppName = null;
  S.epicViewMode = "grid";
  S.libGroupBy = "letter";
  S.epicSort = "alpha";
  S.query = "";
  S.epicFilter = "all";
  S.activeCollectionId = null;
  S.enabledStores = new Set();
  S.separateCopies = false;
  S.showSharedLibrary = false;
  S.libPagination = false;
  S.collapsedLibGroups = new Set();
  S.hiddenGames = new Set();
  S.libFiltersRev += 1;
});

describe("letter jump mounting", () => {
  it("fills a far-away shelf in bounded animation-frame batches instead of one blocking insert", () => {
    const letters = [..."ABCDEFGHIJKLMNOPQRST"];
    const items: LibraryItem[] = [];
    for (const letter of letters) {
      for (let i = 0; i < 10; i++) {
        items.push(steamItem(`${letter.toLowerCase()}-${i}`, `${letter} Game ${i}`));
      }
    }
    S.steamSummaries = items;
    S.steamSummariesMap = new Map(items.map((item) => [item.key, item]));
    S.libraryDataRev += 1;
    invalidateLibraryVisibleCache();
    resetCardChunk();

    const html = renderEpicItems();
    document.body.innerHTML = `<div id="view"><div id="lib-results">${html}</div></div>`;
    const initial = S.renderedCardCount;
    expect(initial).toBe(72);
    expect(document.querySelectorAll("#lib-results [data-lib-item]").length).toBe(72);
    expect(document.querySelector('[data-lib-item="steam::t-0"]')).toBeNull();

    const queue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      queue.push(cb);
      return queue.length;
    };
    const visible = epicVisibleSummaries();
    const targetIndex = visible.findIndex((item) => item.appName === "steam::t-0");
    expect(targetIndex).toBe(190);

    jumpToLibraryLetter(targetIndex, true, "T");

    // First turn mounts at most one 96-card batch (72 -> 168) instead of all 200.
    expect(S.renderedCardCount).toBe(168);
    expect(document.querySelectorAll("#lib-results [data-lib-item]").length).toBe(168);
    expect(document.querySelector('[data-lib-item="steam::t-0"]')).toBeNull();

    // The remaining cards arrive over the following animation frames.
    for (let frame = 0; frame < 8 && queue.length > 0; frame++) {
      const callbacks = queue.splice(0);
      for (const cb of callbacks) cb(frame);
    }
    expect(S.renderedCardCount).toBe(visible.length);
    expect(document.querySelector('[data-lib-item="steam::t-0"]')).not.toBeNull();
    expect(document.querySelectorAll("#lib-results [data-lib-item]").length).toBe(visible.length);
  });
});
