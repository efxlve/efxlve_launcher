import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { clearAmazonQueue, startAmazonOrQueue } from "./amazon-queue";
import { clearGogQueue, gogInstallOrQueue } from "./gog-queue";
import { clearItchQueue } from "./itch-queue";
import { epicActionButtons, epicDlProgress, isAppDownloading, isAppQueued } from "./game-view";
import { libraryItemToSummary } from "./selectors";
import { S } from "./state";
import type { LibraryItem } from "./types";
import { t } from "../i18n";

function item(key: string, source: LibraryItem["source"]): LibraryItem {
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
  S.dlQueueStatus = { active: null, isPaused: false, queue: [] };
  S.downloads = new Map();
  S.epicResumable = new Map();
  S.amazonProgress = new Map();
  S.gogUpdates = new Map();
  S.availableUpdates = new Map();
  S.runningGames = new Set();
  S.verifyingMap = new Map();
  S.customGames = [];
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

afterEach(() => {
  clearGogQueue();
  clearAmazonQueue();
  clearItchQueue();
});

describe("queued store actions", () => {
  it("shows a disabled Queued action for a waiting GOG install", async () => {
    const gog = libraryItemToSummary(item("gog::1741843789", "gog"));
    expect(isAppQueued(gog.appName)).toBe(false);

    expect(await gogInstallOrQueue(gog.appName)).toBe("queued");

    expect(isAppQueued(gog.appName)).toBe(true);
    expect(isAppDownloading(gog.appName)).toBe(true);
    expect(epicDlProgress(gog.appName)).toBe(0);
    const actions = epicActionButtons(gog, "full", { primaryOnly: true });
    expect(actions).toContain("disabled");
    expect(actions).toContain(t("dl.queued"));
    expect(actions).not.toContain("epic-install");
  });

  it("shows a saved GOG transfer with its progress and a per-game clear action", () => {
    const gog = libraryItemToSummary(item("gog::1741843789", "gog"));
    S.epicResumable.set(gog.appName, {
      appName: gog.appName,
      installDir: "C:\\Games\\GOG",
      installTags: [],
      repair: false,
      progress: 42,
      downloadedBytes: 420,
      totalBytes: 1000,
    });

    const actions = epicActionButtons(gog, "full");
    expect(actions).toContain('data-act="dl-resume"');
    expect(actions).toContain("%42");
    expect(actions).toContain('data-act="gog-clear-resumable"');
    expect(actions).not.toContain('data-act="epic-cancel"');
  });

  it("shows a disabled Queued action for a waiting Amazon install", async () => {
    const amazon = libraryItemToSummary(item("amazon::amzn-product", "amazon"));

    expect(await startAmazonOrQueue("amzn-product", null, 8)).toBe("queued");

    expect(isAppQueued(amazon.appName)).toBe(true);
    expect(isAppDownloading(amazon.appName)).toBe(true);
    expect(epicDlProgress(amazon.appName)).toBe(0);
    const actions = epicActionButtons(amazon, "full", { primaryOnly: true });
    expect(actions).toContain("disabled");
    expect(actions).toContain(t("dl.queued"));
    expect(actions).not.toContain("amazon-install");
  });

  it("keeps an Amazon install shown as active while it finalizes at 100%", () => {
    const amazon = libraryItemToSummary(item("amazon::amzn-product", "amazon"));
    S.amazonProgress.set(amazon.appName, { percent: 100, speed: 0 });
    const actions = epicActionButtons(amazon, "full", { primaryOnly: true });
    expect(actions).toContain(`data-amazon-btn="${amazon.appName}"`);
    expect(actions).toContain(t("common.downloading", { p: 100 }));
    expect(actions).not.toContain("amazon-install");
  });
});
