import { beforeEach, describe, expect, it } from "vitest";
import type { ClipItem, GameScreenshotItem } from "../epic-commands";
import {
  MEDIA_CACHE_KEY,
  clearMediaCache,
  loadMediaCache,
  saveMediaCache,
} from "./media-cache";

const SHOT: GameScreenshotItem = {
  id: "shot-1",
  file_path: "C:\\Pictures\\shot.png",
  file_name: "shot.png",
  date_str: "2026-01-01",
  timestamp: 1_700_000_000,
  size_bytes: 1234,
  size_str: "1.2 KB",
  data_url: "data:image/png;base64,AAAA",
  full_data_url: "data:image/png;base64,BBBB",
  game_title: "Test Game",
};

const CLIP: ClipItem = {
  path: "C:\\Videos\\clip.mp4",
  name: "clip.mp4",
  sizeBytes: 5678,
  dateStr: "2026-01-01",
  seconds: 12,
};

beforeEach(() => {
  localStorage.clear();
});

describe("media cache", () => {
  it("restores the last listing", () => {
    saveMediaCache([SHOT], [CLIP], 1_700_000_000_000);

    const restored = loadMediaCache(1_700_000_001_000);

    expect(restored?.shots[0]?.file_name).toBe("shot.png");
    expect(restored?.clips[0]?.name).toBe("clip.mp4");
  });

  it("drops preview payloads so the listing stays small", () => {
    saveMediaCache([SHOT], [], 1_700_000_000_000);

    const restored = loadMediaCache(1_700_000_001_000);
    const raw = localStorage.getItem(MEDIA_CACHE_KEY) ?? "";

    expect(restored?.shots[0]?.data_url).toBe("");
    expect(restored?.shots[0]?.full_data_url).toBe("");
    expect(raw).not.toContain("base64");
  });

  it("ignores and removes an old listing", () => {
    localStorage.setItem(
      MEDIA_CACHE_KEY,
      JSON.stringify({ savedAt: 0, shots: [SHOT], clips: [] }),
    );

    expect(loadMediaCache()).toBeNull();
    expect(localStorage.getItem(MEDIA_CACHE_KEY)).toBeNull();
  });

  it("filters malformed rows instead of painting them", () => {
    localStorage.setItem(
      MEDIA_CACHE_KEY,
      JSON.stringify({ savedAt: Date.now(), shots: [{ id: "x" }, SHOT], clips: [{}] }),
    );

    const restored = loadMediaCache();

    expect(restored?.shots).toHaveLength(1);
    expect(restored?.clips).toHaveLength(0);
  });

  it("clears the listing", () => {
    saveMediaCache([SHOT], [CLIP]);
    clearMediaCache();
    expect(localStorage.getItem(MEDIA_CACHE_KEY)).toBeNull();
  });
});
