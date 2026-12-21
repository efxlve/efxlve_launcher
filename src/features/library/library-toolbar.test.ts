import { beforeEach, describe, expect, it } from "vitest";
import { libraryHeadingLabel, setEpicSummaries, totalLibraryGamesCount } from "../../core/selectors";
import { S } from "../../core/state";
import type { EpicSummary } from "../../epic-model";
import { t } from "../../i18n";
import {
  closeLibraryMenus,
  consumePinnedChipDragClick,
  initPinnedChipDrag,
  mountLibraryHeaderToolbar,
  quickViewActive,
  renderLibraryNavStrip,
  renderLibraryToolbar,
  setLibraryMenu,
  syncLibraryToolbar,
  toggleLibraryMenu,
} from "./library-toolbar";

function epic(appName: string, title: string): EpicSummary {
  return {
    appName,
    title,
    version: "1.0",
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

function resetFilters(): void {
  S.libFilters.status.clear();
  S.libFilters.playtime.clear();
  S.libFilters.size.clear();
  S.libFilters.genres.clear();
  S.libFilters.years.clear();
  S.libFilters.ratings.clear();
  S.libFilters.developers.clear();
  S.libFilters.achievements.clear();
}

beforeEach(() => {
  document.body.innerHTML = "";
  S.view = "library";
  S.currentModalAppName = null;
  S.query = "";
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.epicSort = "alpha";
  S.libGroupBy = "none";
  S.libOpenMenu = null;
  S.libPageSize = 50;
  S.libPagination = false;
  S.epicViewMode = "grid";
  S.coverSize = "auto";
  S.listDensity = "standard";
  S.epicFav = new Set();
  S.hiddenGames = new Set();
  S.enabledStores = new Set(["epic", "gog", "amazon", "itch", "steam", "xbox", "battlenet", "ubisoft", "ea", "riot", "rockstar", "custom"]);
  S.epicSummaries = [epic("epic:one", "One"), epic("epic:two", "Two")];
  S.gogSummaries = [];
  S.amazonSummaries = [];
  S.itchSummaries = [];
  S.steamSummaries = [];
  S.companionSummaries = [];
  S.customSummaries = [];
  S.libraryVisibleCount = -1;
  resetFilters();
  setEpicSummaries(S.epicSummaries);
  S.libraryDataRev++;
});

describe("library toolbar", () => {
  it("renders one toolbar with search, store, unified sort/group, filters, view and overflow controls", () => {
    S.libGroupBy = "status";
    S.libFilters.status.add("installed");
    const html = renderLibraryToolbar();
    expect(html).toContain('class="lib-head lib-toolbar"');
    expect(html).toContain('id="lib-search-input"');
    expect(html).toContain(`placeholder="${t("backups.searchPlaceholder")}"`);
    expect(html).toContain('data-act="toggle-lib-menu" data-menu="store"');
    expect(html).toContain('data-act="toggle-lib-menu" data-menu="sort"');
    expect(html).toContain('data-act="toggle-lib-menu" data-menu="view"');
    expect(html).toContain('data-act="toggle-lib-menu" data-menu="more"');
    expect(html).toContain('id="lib-header-add-btn"');
    expect(html).toContain('id="lib-add-menu"');
    expect(html).toContain('id="lib-toolbar-filters-btn"');
    expect(html).toContain('id="sort-dropdown-menu"');
    expect(html).toContain('data-act="select-group-by" data-group-by="status"');
    expect(html).toContain('id="view-dropdown-menu"');
    expect(html).toContain('data-act="lib-random-game"');
    expect(html).toContain('data-act="open-hide-games"');
    expect(html).toContain('data-act="epic-refresh"');
    expect(html).toContain('data-lib-menu-root="store"');
    expect(html).toContain('data-lib-menu-root="view"');
    // Filters badge counts the active advanced filter.
    expect(html).toMatch(/id="lib-toolbar-filter-badge"[^>]*>1</);
  });

  it("orders View, +, then ⋯ and keeps quick views off the page-view data-view slot", () => {
    const html = renderLibraryToolbar();
    const viewAt = html.indexOf('data-menu="view"');
    const addAt = html.indexOf('id="lib-header-add-btn"');
    const moreAt = html.indexOf('data-menu="more"');
    expect(viewAt).toBeGreaterThan(-1);
    expect(addAt).toBeGreaterThan(viewAt);
    expect(moreAt).toBeGreaterThan(addAt);
    expect(html).not.toMatch(/data-act="lib-quick-view"[^>]*data-view=/);
    expect(html).toContain('data-act="lib-quick-view" data-quick-view="all"');
    expect(html).toContain('data-act="lib-quick-view" data-quick-view="installed"');
    expect(html).toContain('data-act="lib-quick-view" data-quick-view="fav"');
  });

  it("keeps quick-view tabs free of count badges", () => {
    S.epicSummaries = [{ ...epic("epic:one", "One"), installed: true }, epic("epic:two", "Two")];
    setEpicSummaries(S.epicSummaries);
    S.epicFav = new Set(["epic:one"]);
    const html = renderLibraryToolbar();
    expect(html).not.toContain("data-tab-count");
    expect(html).not.toContain("lib-tab-count tabular-nums\" data");
    document.body.innerHTML = html;
    const installed = document.querySelector<HTMLElement>('[data-act="lib-quick-view"][data-quick-view="installed"]');
    const fav = document.querySelector<HTMLElement>('[data-act="lib-quick-view"][data-quick-view="fav"]');
    expect(installed?.querySelector(".lib-tab-count")).toBeNull();
    expect(fav?.querySelector(".lib-tab-count")).toBeNull();
    expect(installed?.textContent).toBe(t("library.installed"));
    expect(fav?.textContent).toBe(t("library.favorites"));
    syncLibraryToolbar();
    expect(installed?.querySelector(".lib-tab-count")).toBeNull();
    expect(fav?.querySelector(".lib-tab-count")).toBeNull();
  });

  it("opens exactly one menu at a time and closes the rest", () => {
    document.body.innerHTML = renderLibraryToolbar();
    setLibraryMenu("sort");
    expect(S.libOpenMenu).toBe("sort");
    expect(document.getElementById("sort-dropdown-menu")?.classList.contains("show")).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-menu="sort"]')?.getAttribute("aria-expanded")).toBe("true");

    toggleLibraryMenu("view");
    expect(S.libOpenMenu).toBe("view");
    expect(document.getElementById("sort-dropdown-menu")?.classList.contains("show")).toBe(false);
    expect(document.getElementById("view-dropdown-menu")?.classList.contains("show")).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-menu="view"]')?.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector<HTMLElement>('[data-menu="sort"]')?.getAttribute("aria-expanded")).toBe("false");

    toggleLibraryMenu("view");
    expect(S.libOpenMenu).toBeNull();
    expect(document.getElementById("view-dropdown-menu")?.classList.contains("show")).toBe(false);

    setLibraryMenu("store");
    closeLibraryMenus();
    expect(S.libOpenMenu).toBeNull();
    expect(document.querySelector<HTMLElement>('[data-menu="store"]')?.getAttribute("aria-expanded")).toBe("false");

    setLibraryMenu("add");
    expect(document.getElementById("lib-add-menu")?.classList.contains("show")).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-menu="add"]')?.getAttribute("aria-expanded")).toBe("true");
  });

  it("uses radio semantics for quick views", () => {
    expect(quickViewActive("all")).toBe(true);
    expect(quickViewActive("installed")).toBe(false);
    S.epicFilter = "installed";
    expect(quickViewActive("all")).toBe(false);
    expect(quickViewActive("installed")).toBe(true);
    S.activeCollectionId = "fav";
    S.epicFilter = "all";
    expect(quickViewActive("fav")).toBe(true);
    expect(quickViewActive("installed")).toBe(false);
  });

  it("patches quick views, labels, filter badge and search in place", () => {
    document.body.innerHTML = renderLibraryToolbar();
    S.activeCollectionId = "story";
    S.libFilters.status.add("installed");
    S.query = "hades";
    S.libGroupBy = "status";
    syncLibraryToolbar();

    const installed = document.querySelector<HTMLElement>('[data-act="lib-quick-view"][data-quick-view="installed"]');
    expect(installed?.classList.contains("active")).toBe(false);
    const fav = document.querySelector<HTMLElement>('[data-act="lib-quick-view"][data-quick-view="fav"]');
    expect(fav?.getAttribute("aria-pressed")).toBe("false");

    S.activeCollectionId = "fav";
    syncLibraryToolbar();
    expect(document.querySelector<HTMLElement>('[data-act="lib-quick-view"][data-quick-view="fav"]')?.classList.contains("active")).toBe(true);

    expect(document.getElementById("lib-toolbar-filter-badge")?.textContent).toBe("1");
    expect(document.getElementById("lib-toolbar-filters-btn")?.classList.contains("active")).toBe(true);
    const search = document.getElementById("lib-search-input") as HTMLInputElement;
    expect(search.value).toBe("hades");
    expect(document.querySelector<HTMLElement>(".lib-search-clear")?.hidden).toBe(false);
    expect(document.querySelector<HTMLElement>('#sort-dropdown-menu [data-group-by="status"]')?.getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector<HTMLElement>(".lib-toolbar .lib-sort-trigger")?.getAttribute("aria-label")).toContain(t("lib.groupStatus"));
  });

  it("reorders pinned chips by pointer-dragging one chip before or after another", () => {
    S.epicCollections = [
      { id: "c1", name: "Story", app_names: [] },
      { id: "c2", name: "Co-op", app_names: [] },
      { id: "c3", name: "Backlog", app_names: [] },
    ];
    S.pinnedCollections = new Set(["c1", "c2", "c3"]);
    document.body.innerHTML = renderLibraryNavStrip();
    initPinnedChipDrag();

    const pointer = (type: string, clientX: number, clientY = 0) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
    const chip = (id: string) =>
      document.querySelector<HTMLElement>(`.lib-pinned-chip[data-col-id="${id}"]`)!;

    // Drag c1 past the right edge of every chip (all rects are 0 in jsdom): it lands last.
    chip("c1").dispatchEvent(pointer("pointerdown", 0));
    chip("c1").dispatchEvent(pointer("pointermove", 10));
    expect(chip("c1").classList.contains("is-dragging")).toBe(true);
    chip("c1").dispatchEvent(pointer("pointerup", 10));
    expect([...S.pinnedCollections]).toEqual(["c2", "c3", "c1"]);
    expect([...document.querySelectorAll<HTMLElement>(".lib-pinned-chip")].map((el) => el.dataset.colId))
      .toEqual(["c2", "c3", "c1"]);
    expect(consumePinnedChipDragClick()).toBe(true);
    expect(consumePinnedChipDragClick()).toBe(false);

    // Drag c1 before c2.
    chip("c1").dispatchEvent(pointer("pointerdown", 0));
    chip("c1").dispatchEvent(pointer("pointermove", -20));
    chip("c1").dispatchEvent(pointer("pointerup", -20));
    expect([...S.pinnedCollections]).toEqual(["c1", "c2", "c3"]);
    expect([...document.querySelectorAll<HTMLElement>(".lib-pinned-chip")].map((el) => el.dataset.colId))
      .toEqual(["c1", "c2", "c3"]);

    // A plain click (no movement) does not reorder or consume the click.
    chip("c3").dispatchEvent(pointer("pointerdown", 0));
    chip("c3").dispatchEvent(pointer("pointerup", 0));
    expect(consumePinnedChipDragClick()).toBe(false);
    expect([...S.pinnedCollections]).toEqual(["c1", "c2", "c3"]);
  });

  it("ignores a second pointer during a pinned chip drag", () => {
    S.epicCollections = [
      { id: "c1", name: "Story", app_names: [] },
      { id: "c2", name: "Co-op", app_names: [] },
    ];
    S.pinnedCollections = new Set(["c1", "c2"]);
    document.body.innerHTML = renderLibraryNavStrip();
    initPinnedChipDrag();
    const pointer = (type: string, clientX: number, pointerId: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 0, pointerId });
    const chip = (id: string) =>
      document.querySelector<HTMLElement>(`.lib-pinned-chip[data-col-id="${id}"]`)!;

    chip("c1").dispatchEvent(pointer("pointerdown", 0, 7));
    chip("c1").dispatchEvent(pointer("pointermove", 10, 8));
    expect(chip("c1").classList.contains("is-dragging")).toBe(false);
    chip("c1").dispatchEvent(pointer("pointerup", 10, 8));
    expect([...S.pinnedCollections]).toEqual(["c1", "c2"]);

    chip("c1").dispatchEvent(pointer("pointermove", 10, 7));
    expect(chip("c1").classList.contains("is-dragging")).toBe(true);
    chip("c1").dispatchEvent(pointer("pointerup", 10, 7));
    expect([...S.pinnedCollections]).toEqual(["c2", "c1"]);
    consumePinnedChipDragClick();
  });

  it("captures the pointer only after a pinned chip drag crosses the threshold", () => {
    S.epicCollections = [
      { id: "c1", name: "Story", app_names: [] },
      { id: "c2", name: "Co-op", app_names: [] },
    ];
    S.pinnedCollections = new Set(["c1", "c2"]);
    document.body.innerHTML = renderLibraryNavStrip();
    initPinnedChipDrag();
    const chip = document.querySelector<HTMLElement>('.lib-pinned-chip[data-col-id="c1"]')!;
    const captured: number[] = [];
    Object.defineProperty(chip, "setPointerCapture", {
      value: (id: number) => captured.push(id),
      configurable: true,
    });
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 0, pointerId: 4 });

    chip.dispatchEvent(pointer("pointerdown", 0));
    expect(captured).toEqual([]);
    chip.dispatchEvent(pointer("pointermove", 3));
    expect(captured).toEqual([]);
    chip.dispatchEvent(pointer("pointermove", 6));
    expect(captured).toEqual([4]);
    chip.dispatchEvent(pointer("pointerup", 6));
    consumePinnedChipDragClick();
  });

  it("does not swallow the click of a single pinned chip moved slightly", () => {
    S.epicCollections = [{ id: "c1", name: "Story", app_names: [] }];
    S.pinnedCollections = new Set(["c1"]);
    document.body.innerHTML = renderLibraryNavStrip();
    initPinnedChipDrag();
    const chip = document.querySelector<HTMLElement>('.lib-pinned-chip[data-col-id="c1"]')!;
    const pointer = (type: string, clientX: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 0 });
    chip.dispatchEvent(pointer("pointerdown", 0));
    chip.dispatchEvent(pointer("pointermove", 6));
    chip.dispatchEvent(pointer("pointerup", 6));
    expect(consumePinnedChipDragClick()).toBe(false);
    expect(chip.classList.contains("is-dragging")).toBe(false);
  });

  it("formats the header count as a narrowed X of Y only while a lens is active", () => {
    const total = totalLibraryGamesCount();
    expect(total).toBe(2);
    expect(libraryHeadingLabel()).toBe(t("lib.gameCount", { count: total }));
    S.activeCollectionId = "fav";
    S.libraryVisibleCount = 1;
    expect(libraryHeadingLabel()).toBe(t("lib.gameCountOf", { visible: 1, total }));
    S.activeCollectionId = null;
    S.query = "one";
    expect(libraryHeadingLabel()).toBe(t("lib.gameCountOf", { visible: 1, total }));
  });

  it("renders pinned collection chips, Micro cover size, Letter grouping, and Split view mode", () => {
    S.epicCollections = [
      { id: "c1", name: "Story", app_names: ["epic:one"] },
      { id: "c2", name: "Co-op", app_names: ["epic:two"] },
    ];
    S.pinnedCollections = new Set(["c1", "c2"]);
    S.activeCollectionId = "c1";
    const html = renderLibraryToolbar();
    expect(html).toContain('class="lib-nav-strip"');
    expect(html).toContain('id="lib-pinned-chips"');
    expect(html).toContain('data-act="select-col-filter" data-col-id="c1"');
    expect(html).toContain('data-act="select-col-filter" data-col-id="c2"');
    expect(html).toContain('data-act="open-col-rail"');
    expect(html).not.toContain("lib-tab-count");
    expect(html).toContain('data-act="select-group-by" data-group-by="letter"');
    expect(html).toContain('data-act="lib-view-mode" data-val="split"');
    expect(html).toContain('data-act="cover-size-set" data-size="micro"');

    S.epicViewMode = "split";
    const splitHtml = renderLibraryToolbar();
    expect(splitHtml).toMatch(/id="lib-view-density-wrap"[^>]*hidden/);
  });

  it("mounts tools in #lib-header-toolbar and Search games in #lib-header-search, preserving focus", () => {
    document.body.innerHTML = `<header id="page-header"><div id="lib-header-toolbar" hidden></div><div id="lib-header-search" hidden></div></header>`;
    expect(mountLibraryHeaderToolbar(true)).toBe(true);
    const toolsHost = document.getElementById("lib-header-toolbar")!;
    const searchHost = document.getElementById("lib-header-search")!;
    expect(toolsHost.hidden).toBe(false);
    expect(searchHost.hidden).toBe(false);
    expect(toolsHost.querySelector("#sort-dropdown-menu")).toBeTruthy();
    expect(searchHost.querySelector("#lib-search-input")).toBeTruthy();

    // Preserves focus on #lib-search-input across re-syncs.
    const input = document.getElementById("lib-search-input") as HTMLInputElement;
    input.focus();
    mountLibraryHeaderToolbar(true);
    expect(document.activeElement).toBe(input);

    mountLibraryHeaderToolbar(false);
    expect(toolsHost.hidden).toBe(true);
    expect(toolsHost.innerHTML).toBe("");
    expect(searchHost.hidden).toBe(true);
    expect(searchHost.innerHTML).toBe("");
  });
});
