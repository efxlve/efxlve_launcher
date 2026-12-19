import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both store slots report as occupied so the start helpers park their request
// in the waiting queue the finish watcher must treat as busy.
vi.mock("../../gog", () => ({
  gogInstallGame: vi.fn(async () => {
    throw new Error("@t:dl.anotherActive");
  }),
}));
vi.mock("../../nile", () => ({
  nileInstall: vi.fn(async () => {
    throw new Error("@t:dl.anotherActive");
  }),
}));

import { clearAmazonQueue, startAmazonOrQueue } from "../../core/amazon-queue";
import { clearGogQueue, gogInstallOrQueue } from "../../core/gog-queue";
import { clearItchQueue, queueItchInstall } from "../../core/itch-queue";
import { S } from "../../core/state";
import { launcherTransfersBusy } from "./finish-action";

beforeEach(() => {
  S.activeDlMetrics = null;
  S.dlQueueStatus = { active: null, isPaused: false, queue: [] };
  S.downloads = new Map();
  S.amazonProgress = new Map();
  S.isMovingGame = false;
  S.ubiDirectInstalling = new Set();
  S.eaContentInstalling = new Set();
  S.verifyingMap = new Map();
  S.steamGames = [];
  S.companionSummaries = [];
  S.itchProgress = new Map();
  S.steamDirectInstalling = new Set();
  S.steamDirectVerifying = new Set();
  S.steamDirectMoving = new Set();
  S.xboxWaiting = new Set();
  S.companionDirectActive = new Set();
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

afterEach(() => {
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

describe("launcherTransfersBusy", () => {
  it("is idle when no transfer or queue entry is active", () => {
    expect(launcherTransfersBusy()).toBe(false);
    S.itchProgress.set("itch::1", {
      id: "itch::1",
      percent: 100,
      downloaded: 10,
      total: 10,
      speed: 0,
      eta: null,
      done: true,
    });
    expect(launcherTransfersBusy()).toBe(false);
  });

  it("counts a live itch.io transfer but not a finished lingering row", () => {
    S.itchProgress.set("itch::42", {
      id: "itch::42",
      percent: 30,
      downloaded: 300,
      total: 1_000,
      speed: 100,
      eta: 7,
      done: false,
    });
    expect(launcherTransfersBusy()).toBe(true);
    S.itchProgress.set("itch::42", {
      ...S.itchProgress.get("itch::42")!,
      done: true,
    });
    expect(launcherTransfersBusy()).toBe(false);
  });

  it("counts direct Steam and Xbox transfers through their own state", () => {
    S.steamDirectInstalling.add("480");
    expect(launcherTransfersBusy()).toBe(true);
    S.steamDirectInstalling.clear();

    S.steamDirectVerifying.add("480");
    expect(launcherTransfersBusy()).toBe(true);
    S.steamDirectVerifying.clear();

    S.steamDirectMoving.add("480");
    expect(launcherTransfersBusy()).toBe(true);
    S.steamDirectMoving.clear();

    S.xboxWaiting.add("Halo");
    expect(launcherTransfersBusy()).toBe(true);
    S.xboxWaiting.clear();

    S.companionDirectActive.add("rockstar::gta5");
    expect(launcherTransfersBusy()).toBe(true);
    S.companionDirectActive.clear();
  });

  it("counts GOG, Amazon and itch.io queue entries waiting for their slot", async () => {
    expect(await gogInstallOrQueue("gog::1741843789")).toBe("queued");
    expect(launcherTransfersBusy()).toBe(true);
    clearGogQueue();
    expect(launcherTransfersBusy()).toBe(false);

    expect(await startAmazonOrQueue("amzn-product", null, 8)).toBe("queued");
    expect(launcherTransfersBusy()).toBe(true);
    clearAmazonQueue();
    expect(launcherTransfersBusy()).toBe(false);

    queueItchInstall(42, true);
    expect(launcherTransfersBusy()).toBe(true);
    clearItchQueue();
    expect(launcherTransfersBusy()).toBe(false);
  });
});
