import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both store slots report as occupied so the start helpers park their request
// in the waiting queue, which is the state the sidebar badge has to count.
vi.mock("../gog", () => ({
  gogInstallGame: vi.fn(async () => {
    throw new Error("@t:dl.anotherActive");
  }),
}));
vi.mock("../nile", () => ({
  nileInstall: vi.fn(async () => {
    throw new Error("@t:dl.anotherActive");
  }),
}));

import { downloadBadgeCounts } from "./download-badge";
import { clearAmazonQueue, removeAmazonQueuedInstall, startAmazonOrQueue } from "./amazon-queue";
import { clearGogQueue, gogInstallOrQueue, removeGogQueuedInstall } from "./gog-queue";
import { clearItchQueue, queueItchInstall } from "./itch-queue";
import { S } from "./state";

beforeEach(() => {
  vi.useFakeTimers();
  S.downloads = new Map();
  S.dlMetrics = new Map();
  S.dlQueueStatus = { active: null, isPaused: false, queue: [] };
  S.steamGames = [];
  S.itchProgress = new Map();
  S.ubiDirectInstalling = new Set();
  S.steamDirectInstalling = new Set();
  S.eaContentInstalling = new Set();
  S.companionDirectActive = new Set();
  S.epicSummaries = [];
  S.gogSummaries = [];
  S.amazonSummaries = [];
  S.itchSummaries = [];
  S.steamSummaries = [];
  S.companionSummaries = [];
  S.hiddenGames = new Set();
  S.ignoredUpdates = new Set();
  S.availableUpdates = new Map();
  S.gogUpdates = new Map();
  S.ubiDirectUpdates = {};
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

describe("downloadBadgeCounts", () => {
  it("counts the active Epic transfer and its queued sibling once each", () => {
    S.dlQueueStatus = { active: "epic-a", isPaused: false, queue: ["epic-b"] };
    S.downloads.set("epic-a", { progress: 10, done: false, title: "A" });
    // The API keeps a queued request in S.downloads too; it must not double count.
    S.downloads.set("epic-b", { progress: 0, done: false, title: "B" });

    const counts = downloadBadgeCounts("full");
    expect(counts.active).toBe(1);
    expect(counts.queued).toBe(1);
    expect(counts.downloads).toBe(2);
  });

  it("counts GOG, Amazon and itch queues beside the active downloads", async () => {
    S.downloads.set("epic-a", { progress: 10, done: false, title: "A" });
    S.dlQueueStatus = { active: "epic-a", isPaused: false, queue: [] };

    expect(await gogInstallOrQueue("gog::1741843789")).toBe("queued");
    expect(await startAmazonOrQueue("amzn-product", null, 8)).toBe("queued");
    queueItchInstall(42, false);

    const counts = downloadBadgeCounts("full");
    expect(counts.active).toBe(1);
    expect(counts.queued).toBe(2);
    expect(counts.downloads).toBe(4);

    removeGogQueuedInstall(0);
    removeAmazonQueuedInstall(0);
    expect(downloadBadgeCounts("full").queued).toBe(0);
    expect(downloadBadgeCounts("full").downloads).toBe(2);
  });

  it("counts companion direct CDN jobs in the badge", () => {
    S.companionDirectActive.add("rockstar::gta5");
    const counts = downloadBadgeCounts("full");
    expect(counts.downloads).toBe(1);
    expect(counts.total).toBe(1);
  });

  it("counts EA content installs and direct store jobs in the badge", () => {
    S.eaContentInstalling.add("ea-game");
    S.ubiDirectInstalling.add(12);
    S.steamDirectInstalling.add("480");

    const counts = downloadBadgeCounts("full");
    expect(counts.active).toBe(0);
    expect(counts.downloads).toBe(3);
    expect(counts.total).toBe(3);
  });
});
