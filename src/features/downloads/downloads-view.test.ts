import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { genericActiveJob } from "./downloads-view";

beforeEach(() => {
  S.steamDirectProgress = {};
  S.steamDirectInstalling = new Set();
  S.steamDirectApps = {};
  S.steamDirectPauseRequested = new Set();
  S.steamDirectVerifying = new Set();
  S.itchProgress = new Map();
  S.ubiDirectInstalling = new Set();
  S.ubiDirectProgress = {};
  S.ubiDirectApps = {};
  S.ubiDirectUpdates = {};
  S.eaContentInstalling = new Set();
  S.eaContentProgress = {};
  S.companionSummaries = [];
});

describe("genericActiveJob", () => {
  it("normalizes a Steam direct transfer into the shared card model", () => {
    S.steamDirectProgress["480"] = {
      appId: "480",
      name: "Spacewar",
      phase: "downloading",
      doneBytes: 125,
      totalBytes: 1_000,
      bytesPerSec: 50,
      filesDone: 1,
      totalFiles: 2,
      file: "a.bin",
    };
    S.steamDirectInstalling.add("480");

    const hero = genericActiveJob();
    expect(hero?.kind).toBe("steamDirect");
    expect(hero?.pct).toBe(13);
    expect(hero?.title).toBe("Spacewar");
    expect(hero?.actions).toContain("steam-direct-pause");
    expect(hero?.barAttr).toContain("data-steam-direct-page-bar");
    expect(hero?.metaAttr).toContain("data-steam-direct-meta");
  });

  it("normalizes an itch transfer without borrowing another store's action", () => {
    S.itchProgress.set("itch::42", {
      id: "itch::42",
      percent: 40,
      downloaded: 400,
      total: 1_000,
      speed: 100,
      eta: 6,
      done: false,
    });

    const hero = genericActiveJob();
    expect(hero?.kind).toBe("itch");
    expect(hero?.source).toBe("itch");
    expect(hero?.pct).toBe(40);
    expect(hero?.actions).toContain("itch-cancel");
    expect(hero?.barAttr).toBe("");
  });

  it("normalizes a native Ubisoft transfer", () => {
    S.ubiDirectInstalling.add(12);
    S.ubiDirectProgress[12] = {
      productId: 12,
      doneBytes: 250,
      totalBytes: 500,
      bytesPerSecond: 25,
      etaSeconds: 10,
      filesDone: 2,
      totalFiles: 4,
      file: "data.bin",
    };

    const hero = genericActiveJob();
    expect(hero?.kind).toBe("ubi");
    expect(hero?.pct).toBe(50);
    expect(hero?.barAttr).toContain("data-ubi-direct-page-bar");
    expect(hero?.actions).toContain("ubi-direct-cancel");
  });

  it("normalizes an EA content transfer", () => {
    S.eaContentInstalling.add("ea-game");
    S.eaContentProgress["ea-game"] = {
      id: "ea-game",
      offerId: "offer",
      name: "EA Game",
      phase: "downloading",
      files: 3,
      bytes: 300,
      skipped: 0,
      skippedBytes: 0,
      doneBytes: 300,
      totalFiles: 6,
      totalBytes: 600,
    };

    const hero = genericActiveJob();
    expect(hero?.kind).toBe("ea");
    expect(hero?.pct).toBe(50);
    expect(hero?.title).toBe("EA Game");
    expect(hero?.actions).toContain("ea-content-cancel");
  });
});
