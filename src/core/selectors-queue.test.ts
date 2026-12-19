import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both store slots report as occupied so the start helpers park their request
// in the waiting queue `pendingGameUpdates` has to exclude.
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

import { clearAmazonQueue, removeAmazonQueuedInstall, startAmazonOrQueue } from "./amazon-queue";
import { clearGogQueue, gogInstallOrQueue, removeGogQueuedInstall } from "./gog-queue";
import { clearItchQueue, queueItchInstall } from "./itch-queue";
import { pendingGameUpdates } from "./selectors";
import { S } from "./state";
import type { LibraryItem } from "./types";

function updateItem(key: string, source: LibraryItem["source"]): LibraryItem {
  const id = key.slice(key.indexOf("::") + 2);
  return {
    key,
    source,
    id,
    title: id,
    developer: "",
    version: "1",
    installedVersion: "1",
    installed: true,
    installPath: null,
    installSize: 0,
    coverUrl: null,
    heroUrl: null,
    description: "",
    updateAvailable: true,
    cloudSavesSupported: false,
    dlcCount: 0,
  };
}

beforeEach(() => {
  S.epicSummaries = [];
  S.gogSummaries = [updateItem("gog::1741843789", "gog")];
  S.amazonSummaries = [updateItem("amazon::amzn-product", "amazon")];
  S.itchSummaries = [updateItem("itch::42", "itch")];
  S.companionSummaries = [];
  S.steamSummaries = [];
  S.hiddenGames = new Set();
  S.ignoredUpdates = new Set();
  S.availableUpdates = new Map();
  S.gogUpdates = new Map();
  S.ubiDirectUpdates = {};
  S.dlQueueStatus = { active: null, isPaused: false, queue: [] };
  S.downloads = new Map();
  S.itchProgress = new Map();
  S.eaContentInstalling = new Set();
  S.ubiDirectInstalling = new Set();
  S.steamDirectInstalling = new Set();
  S.steamDirectProgress = {};
  S.customTitles = {};
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

afterEach(() => {
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

describe("pendingGameUpdates", () => {
  it("hides GOG, Amazon and itch updates that are already queued", async () => {
    expect(pendingGameUpdates().map((item) => item.appName).sort()).toEqual([
      "amazon::amzn-product",
      "gog::1741843789",
      "itch::42",
    ]);

    expect(await gogInstallOrQueue("gog::1741843789")).toBe("queued");
    expect(await startAmazonOrQueue("amzn-product", null, 8)).toBe("queued");
    queueItchInstall(42, true);

    expect(pendingGameUpdates()).toEqual([]);

    removeGogQueuedInstall(0);
    removeAmazonQueuedInstall(0);
    clearItchQueue();
    expect(pendingGameUpdates()).toHaveLength(3);
  });

  it("hides a Steam update while its direct transfer runs", () => {
    S.steamSummaries = [updateItem("steam::2221490", "steam")];
    expect(pendingGameUpdates().map((item) => item.appName)).toContain("steam::2221490");

    S.steamDirectInstalling.add("2221490");
    expect(pendingGameUpdates().some((item) => item.appName === "steam::2221490")).toBe(false);
  });
});
