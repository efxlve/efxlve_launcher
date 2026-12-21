import { beforeEach, describe, expect, it } from "vitest";
import type { CompanionStoreStatus, CompanionStore } from "../../companion";
import type { EpicSummary } from "../../epic";
import type { GameSource, LibraryItem } from "../../core/types";
import { SOURCE_FILTER_KEY } from "../../core/constants";
import { S } from "../../core/state";
import { availableStores, effectiveEnabledStores, repairStoreFilterSelection, singleStoreFilter, storeFilterCounts, storeFilterMenuHtml } from "./store-filter";

function menuRow(html: string, value: string): string {
  return html.match(new RegExp(`<button[^>]*data-val="${value}"[^>]*>.*?</button>`))?.[0] ?? "";
}

const ALL_STORES: GameSource[] = [
  "epic",
  "gog",
  "amazon",
  "itch",
  "steam",
  "xbox",
  "battlenet",
  "ubisoft",
  "ea",
  "riot",
  "rockstar",
  "custom",
];

function status(store: CompanionStore, over: Partial<CompanionStoreStatus> = {}): CompanionStoreStatus {
  return {
    store,
    clientInstalled: false,
    accountName: "",
    linked: false,
    needsLogin: false,
    gameCount: 0,
    ...over,
  };
}

function epicGame(appName: string, title: string): EpicSummary {
  return {
    appName,
    title,
    version: "",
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

function libraryItem(source: GameSource, id: string, title: string): LibraryItem {
  return {
    key: `${source}::${id}`,
    source,
    id,
    title,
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
    cloudSavesSupported: false,
    dlcCount: 0,
  } as LibraryItem;
}

beforeEach(() => {
  S.epicSummaries = [];
  S.gogSummaries = [];
  S.amazonSummaries = [];
  S.itchSummaries = [];
  S.steamSummaries = [];
  S.companionSummaries = [];
  S.customSummaries = [];
  S.companionStatus = [];
  S.hiddenGames = new Set();
  S.enabledStores = new Set(ALL_STORES);
  S.separateCopies = true;
  S.epicAccount = "";
  S.gogAccount = "";
  S.itchAccount = "";
  S.amazonStatus = null;
  S.steamStatus = null;
  S.libraryDataRev++;
});

describe("library store filter rows", () => {
  it("keeps Rockstar listed at zero while hiding other stores without games", () => {
    S.companionStatus = [
      status("rockstar", { clientInstalled: true, gameCount: 0 }),
      status("battlenet", { linked: true, accountName: "Player#1234", gameCount: 0 }),
    ];
    S.itchAccount = "player";
    S.libraryDataRev++;

    expect(availableStores()).toEqual(["rockstar"]);
    const html = storeFilterMenuHtml(storeFilterCounts());
    expect(html).toContain('data-val="all"');
    expect(menuRow(html, "rockstar")).toContain('store-option-count tabular-nums">0<');
    expect(html).not.toContain('data-val="battlenet"');
    expect(html).not.toContain('data-val="itch"');
  });

  it("shows other stores only while they have a visible game", () => {
    S.gogSummaries = [libraryItem("gog", "1", "The Witcher")];
    S.companionSummaries = [libraryItem("rockstar", "gta5", "Grand Theft Auto V")];
    S.libraryDataRev++;

    expect(storeFilterCounts().gog).toBe(1);
    expect(storeFilterCounts().rockstar).toBe(1);
    expect(availableStores()).toEqual(["gog", "rockstar"]);
    const shown = storeFilterMenuHtml(storeFilterCounts());
    expect(menuRow(shown, "gog")).toContain('store-option-count tabular-nums">1<');
    expect(menuRow(shown, "rockstar")).toContain('store-option-count tabular-nums">1<');

    S.hiddenGames = new Set(["gog::1", "rockstar::gta5"]);
    S.libraryDataRev++;
    expect(storeFilterCounts().gog).toBe(0);
    expect(storeFilterCounts().rockstar).toBe(0);
    expect(availableStores()).toEqual(["rockstar"]);
    const hidden = storeFilterMenuHtml(storeFilterCounts());
    expect(hidden).not.toContain('data-val="gog"');
    expect(menuRow(hidden, "rockstar")).toContain('store-option-count tabular-nums">0<');
  });

  it("ignores the zero-count Rockstar row when naming a sole storefront", () => {
    S.epicSummaries = [epicGame("game", "Game")];
    S.libraryDataRev++;

    expect(singleStoreFilter()).toBe("epic");
  });

  it("falls back to every store with games when the saved selection has no available store", () => {
    S.epicSummaries = [epicGame("game", "Game")];
    S.steamSummaries = [libraryItem("steam", "10", "Other")];
    S.enabledStores = new Set(["riot"]);
    S.libraryDataRev++;

    expect(availableStores()).toEqual(["epic", "steam", "rockstar"]);
    expect([...effectiveEnabledStores()].sort()).toEqual(["epic", "rockstar", "steam"]);

    S.enabledStores = new Set(["riot", "steam"]);
    expect([...effectiveEnabledStores()]).toEqual(["steam"]);
  });

  it("repairs a saved selection whose stores no longer have games", () => {
    S.epicSummaries = [epicGame("game", "Game")];
    S.enabledStores = new Set(["riot"]);
    localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(["riot"]));
    S.libraryDataRev++;

    expect(repairStoreFilterSelection()).toBe(true);
    expect([...S.enabledStores].sort()).toEqual([...ALL_STORES].sort());
    expect(localStorage.getItem(SOURCE_FILTER_KEY)).toContain("epic");
    expect(repairStoreFilterSelection()).toBe(false);

    S.enabledStores = new Set(["riot", "epic"]);
    expect(repairStoreFilterSelection()).toBe(false);
    expect([...effectiveEnabledStores()]).toEqual(["epic"]);
  });

  it("keeps an explicit Rockstar-only selection at zero without resetting it", () => {
    S.epicSummaries = [epicGame("game", "Game")];
    S.enabledStores = new Set(["rockstar"]);
    S.libraryDataRev++;

    expect(repairStoreFilterSelection()).toBe(false);
    expect([...effectiveEnabledStores()]).toEqual(["rockstar"]);
  });

  it("delegates Rockstar copies of primary-store titles unless separate copies are on, while keeping EA App copies listed", () => {
    S.epicSummaries = [epicGame("gta", "Grand Theft Auto V")];
    S.companionSummaries = [
      libraryItem("ea", "gta", "Grand Theft Auto V"),
      libraryItem("rockstar", "gta5", "Grand Theft Auto V"),
    ];
    S.amazonSummaries = [libraryItem("amazon", "amzn1", "Prime Game")];
    S.separateCopies = false;
    S.libraryDataRev++;

    // EA App copies are first-class selectable copies, not a hidden backend.
    expect(storeFilterCounts().ea).toBe(1);
    expect(storeFilterCounts().rockstar).toBe(0);
    expect(storeFilterCounts().epic).toBe(1);
    expect(availableStores()).toEqual(["epic", "amazon", "ea", "rockstar"]);

    S.separateCopies = true;
    S.libraryDataRev++;
    expect(storeFilterCounts().rockstar).toBe(1);
    expect(availableStores()).toEqual(["epic", "amazon", "ea", "rockstar"]);
  });

  it("keeps Rockstar copies that are not owned on a primary store", () => {
    S.epicSummaries = [epicGame("gta", "Grand Theft Auto V")];
    S.companionSummaries = [
      libraryItem("rockstar", "rdr2", "Red Dead Redemption 2"),
      libraryItem("rockstar", "gta5", "Grand Theft Auto V"),
    ];
    S.separateCopies = false;
    S.libraryDataRev++;

    expect(storeFilterCounts().rockstar).toBe(1);
    expect(availableStores()).toEqual(["epic", "rockstar"]);
  });

  it("wires the store trigger and open menu state through S.libOpenMenu", () => {
    S.gogSummaries = [libraryItem("gog", "1", "The Witcher")];
    S.libraryDataRev++;
    S.libOpenMenu = null;
    const closed = storeFilterMenuHtml(storeFilterCounts());
    expect(closed).toContain('data-act="toggle-lib-menu" data-menu="store"');
    expect(closed).toContain('data-lib-menu-root="store"');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain('id="store-dropdown-menu" class="sort-dropdown-menu store-dropdown-menu show"');

    S.libOpenMenu = "store";
    const open = storeFilterMenuHtml(storeFilterCounts());
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('class="sort-dropdown-menu store-dropdown-menu show"');
  });
});
