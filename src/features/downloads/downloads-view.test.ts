import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import type { LibraryItem } from "../../core/types";
import type { EpicSummary } from "../../epic";
import { beginDlTransfer, endDlTransfer } from "../../core/download-metrics";
import { t } from "../../i18n";
import { fmtBytes } from "../../core/utils";
import { dlActiveRowMeta, fmtPercent, genericActiveJob, renderDownloads } from "./downloads-view";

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

const WOLF_ID = "9169017b792048adb36edca90bc0f081";
const DOGS_KEY = "gog::1741843789";

function epicUpdate(): EpicSummary {
  return {
    appName: WOLF_ID,
    title: "The Wolf Among Us Remastered",
    version: "",
    cover: null,
    description: "",
    dlcCount: 0,
    installed: true,
    installPath: "C:\\Users\\Efe\\Games\\Epic\\TheWolfAmongUsRemastered",
    installSize: 17_994_658_145,
    installedVersion: "PCE.18.3.7620.5_Ship",
    updateAvailable: true,
  };
}

function gogGame(): LibraryItem {
  return {
    key: DOGS_KEY,
    source: "gog",
    id: "1741843789",
    title: "Sleeping Dogs: Definitive Edition",
    developer: "",
    version: "",
    installedVersion: null,
    installed: false,
    installPath: null,
    installSize: 0,
    coverUrl: null,
    heroUrl: null,
    description: "",
    updateAvailable: false,
    cloudSavesSupported: true,
    dlcCount: 0,
  } as LibraryItem;
}

/** The featured card slice: from its root marker to the next section. */
function heroSlice(html: string, id: string): string {
  const start = html.indexOf(`data-dl-hero-id="${id}"`);
  if (start < 0) return "";
  const next = html.indexOf("<section", start + 1);
  return html.slice(start, next < 0 ? undefined : next);
}

describe("renderDownloads with concurrent store transfers", () => {
  beforeEach(() => {
    S.dlMetrics = new Map();
    S.activeDlMetrics = null;
    S.downloads = new Map();
    S.dlQueueStatus = { isPaused: false, queue: [] };
    S.gogDlPaused = false;
    S.epicSummaries = [epicUpdate()];
    S.epicSummariesMap = new Map([[WOLF_ID, S.epicSummaries[0]]]);
    S.availableUpdates = new Map([[WOLF_ID, {
      appName: WOLF_ID,
      title: "The Wolf Among Us Remastered",
      installedVersion: "PCE.18.3.7620.5_Ship",
      latestVersion: "PCE.18.3.7896_Ship",
    }]]);
    S.gogSummaries = [gogGame()];
    S.gogSummariesMap = new Map([["1741843789", S.gogSummaries[0]]]);
    S.gogUpdates = new Map();
    S.ignoredUpdates = new Set();
    S.epicResumable = new Map();
    S.amazonSummaries = [];
    S.itchSummaries = [];
    S.steamSummaries = [];
    S.steamGames = [];
    S.companionSummaries = [];
    S.speedHistory = new Array(60).fill(0);
    S.diskHistory = new Array(60).fill(0);
    S.peakNetSpeedBytes = 0;
  });

  function startWolf(): void {
    beginDlTransfer({
      id: WOLF_ID,
      title: "The Wolf Among Us Remastered",
      progress: 7,
      done: false,
      speed: "3.0 MiB/s",
      speedBytes: 3_145_728,
      diskSpeed: "9.0 MiB/s",
      diskBytes: 9_437_184,
      eta: "01:42:37",
      downloadedBytes: 239_000_000,
      totalBytes: 3_735_069_655,
      phase: "downloading",
    });
    S.downloads.set(WOLF_ID, { progress: 7, done: false, title: "The Wolf Among Us Remastered" });
  }

  function startDogs(): void {
    beginDlTransfer({
      id: DOGS_KEY,
      title: "Sleeping Dogs: Definitive Edition",
      progress: 0,
      done: false,
      speed: "0 B/s",
      speedBytes: 0,
      diskSpeed: "0 B/s",
      diskBytes: 0,
      eta: "00:00:00",
      downloadedBytes: 0,
      totalBytes: 17_000_000_000,
      phase: "starting",
    });
    S.downloads.set(DOGS_KEY, { progress: 0, done: false, title: "Sleeping Dogs: Definitive Edition" });
  }

  it("keeps each store's numbers on its own card or row and hides the in-flight update", () => {
    startWolf();
    startDogs();

    const html = renderDownloads();
    const wolf = S.dlMetrics.get(WOLF_ID);
    expect(S.activeDlMetrics).toBe(wolf);
    expect(html).toContain(t("dl.activeTitle"));

    // The Epic update stays the featured card with its own 3.5 GB update size.
    const hero = heroSlice(html, WOLF_ID);
    expect(hero).toContain("The Wolf Among Us Remastered");
    expect(hero).toContain("228 MB / 3.5 GB");
    expect(hero).not.toContain("15.8 GB");

    // The GOG install from the other store gets its own row and 15.8 GB total.
    const rowStart = html.indexOf(`data-dl-active-row="${DOGS_KEY}"`);
    expect(rowStart).toBeGreaterThan(-1);
    const rowHtml = html.slice(rowStart, html.indexOf("</section>", rowStart));
    expect(rowHtml).toContain("Sleeping Dogs: Definitive Edition");
    expect(rowHtml).toContain(t("dl.starting"));
    expect(rowHtml).toContain("15.8 GB");
    expect(rowHtml).not.toContain("3.5 GB");
    expect(rowHtml).toContain(`data-dlbar="${DOGS_KEY}"`);

    // The update that is still transferring is not offered again below.
    expect(html).not.toContain(`data-act="epic-install" data-id="${WOLF_ID}"`);
  });

  it("promotes the next store transfer and lists the update once it is no longer busy", () => {
    startWolf();
    startDogs();
    endDlTransfer(WOLF_ID);
    S.downloads.set(WOLF_ID, { progress: 100, done: true, title: "The Wolf Among Us Remastered" });

    const html = renderDownloads();
    expect(S.activeDlMetrics).toBe(S.dlMetrics.get(DOGS_KEY));
    expect(html).toContain(`data-dl-hero-id="${DOGS_KEY}"`);
    expect(html).not.toContain(`data-dl-active-row="${WOLF_ID}"`);
    expect(html).not.toContain(`data-dl-active-row="${DOGS_KEY}"`);
    expect(html).toContain(`data-act="epic-install" data-id="${WOLF_ID}"`);
  });

  it("formats a secondary row from its own metrics only", () => {
    startWolf();
    startDogs();
    const rowMeta = dlActiveRowMeta(S.dlMetrics.get(DOGS_KEY)!);
    expect(rowMeta).toContain(t("dl.starting"));
    expect(rowMeta).toContain("15.8 GB");
    expect(rowMeta).not.toContain("3.5 GB");
    expect(rowMeta).not.toContain("MiB/s");
  });

  it("lists every resumable GOG game with its saved progress and per-game actions", () => {
    const other = { ...gogGame(), key: "gog::123", id: "123", title: "Second GOG Game" };
    S.gogSummaries = [gogGame(), other];
    S.gogSummariesMap = new Map([[other.id, other], ["1741843789", S.gogSummaries[0]]]);
    S.epicResumable = new Map([
      [DOGS_KEY, {
        appName: DOGS_KEY,
        installDir: "C:\\Games\\GOG",
        installTags: [],
        repair: false,
        progress: 42,
        downloadedBytes: 420 * 1024 * 1024,
        totalBytes: 1000 * 1024 * 1024,
      }],
      ["gog::123", {
        appName: "gog::123",
        installDir: "C:\\Games\\GOG",
        installTags: [],
        repair: false,
        progress: 10,
        downloadedBytes: 10 * 1024 * 1024,
        totalBytes: 100 * 1024 * 1024,
      }],
    ]);

    const html = renderDownloads();
    expect(html).toContain("Sleeping Dogs: Definitive Edition");
    expect(html).toContain("Second GOG Game");
    expect(html).toContain(`data-act="gog-clear-resumable" data-id="${DOGS_KEY}"`);
    expect(html).toContain('data-act="gog-clear-resumable" data-id="gog::123"');
    expect(html).toContain(fmtPercent(42));
    expect(html).toContain(fmtBytes(420 * 1024 * 1024));
    expect(html).toContain(fmtPercent(10));
  });

  it("hides a Steam update row while the direct update card is running", () => {
    const steamItem: LibraryItem = {
      key: "steam::2221490",
      source: "steam",
      id: "2221490",
      title: "Tom Clancy's The Division 2",
      developer: "",
      version: "—",
      installedVersion: null,
      installed: true,
      installPath: "C:\\SteamLibrary\\steamapps\\common\\TheDivision2",
      installSize: 100_500_000_000,
      coverUrl: null,
      heroUrl: null,
      description: "",
      updateAvailable: true,
      downloading: false,
      bytesDownloaded: 0,
      bytesToDownload: 0,
      cloudSavesSupported: false,
      dlcCount: 0,
    };
    S.steamSummaries = [steamItem];
    S.steamSummariesMap = new Map([[steamItem.key, steamItem]]);
    S.steamDirectInstalling.add("2221490");
    S.steamDirectProgress["2221490"] = {
      appId: "2221490",
      name: "Tom Clancy's The Division 2",
      phase: "downloading",
      doneBytes: 128 * 1024 * 1024,
      totalBytes: 400 * 1024 * 1024,
      bytesPerSec: 1_700_000,
      filesDone: 1,
      totalFiles: 2,
      file: "TheDivision2.exe",
    };

    const html = renderDownloads();
    expect(html).toContain("128 MB / 400 MB");
    expect(html).not.toContain("100.5 GB");
    expect(html).not.toContain(`data-act="steam-action" data-id="2221490"`);
  });
});
