import { beforeEach, describe, expect, it } from "vitest";
import {
  SHOT_PREVIEW_CACHE_KEY,
  loadShotPreviewCache,
  saveShotPreviewCache,
} from "./shot-preview-cache";
import { S } from "./state";

const PREVIEW = "data:image/jpeg;base64,AAAA";

beforeEach(() => {
  localStorage.clear();
  S.screenshotPreviewSrc.clear();
});

describe("shot preview cache", () => {
  it("restores generated previews for the next launch", () => {
    S.screenshotPreviewSrc.set("C:\\Shots\\a.png", PREVIEW);
    saveShotPreviewCache(1_700_000_000_000);

    S.screenshotPreviewSrc.clear();
    loadShotPreviewCache(1_700_000_001_000);

    expect(S.screenshotPreviewSrc.get("C:\\Shots\\a.png")).toBe(PREVIEW);
  });

  it("drops old previews", () => {
    localStorage.setItem(
      SHOT_PREVIEW_CACHE_KEY,
      JSON.stringify({ savedAt: 0, previews: [["C:\\Shots\\a.png", PREVIEW]] }),
    );

    loadShotPreviewCache();

    expect(S.screenshotPreviewSrc.size).toBe(0);
    expect(localStorage.getItem(SHOT_PREVIEW_CACHE_KEY)).toBeNull();
  });

  it("ignores malformed entries", () => {
    localStorage.setItem(
      SHOT_PREVIEW_CACHE_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        previews: [["ok", PREVIEW], ["bad", "nope"], [1, PREVIEW]],
      }),
    );

    loadShotPreviewCache();

    expect(S.screenshotPreviewSrc.get("ok")).toBe(PREVIEW);
    expect(S.screenshotPreviewSrc.has("bad")).toBe(false);
  });

  it("clears the stored cache when every preview is gone", () => {
    S.screenshotPreviewSrc.set("C:\\Shots\\a.png", PREVIEW);
    saveShotPreviewCache();
    S.screenshotPreviewSrc.clear();

    saveShotPreviewCache();

    expect(localStorage.getItem(SHOT_PREVIEW_CACHE_KEY)).toBeNull();
  });
});
