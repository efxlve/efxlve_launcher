import { afterEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { currentFocusedEl, getNavigableElements, moveGamepadFocus, refreshGamepadFocus, setFocus } from "./focus-engine";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function setBox(el: HTMLElement, box: Box): HTMLElement {
  const rect = {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => ({}),
  } as DOMRect;
  el.getBoundingClientRect = () => rect;
  return el;
}

function buildLibraryDom(opts: {
  withSidebar?: boolean;
  withCouchBar?: boolean;
  topRowCount?: number;
  secondRowCount?: number;
  withCollectionBanner?: boolean;
  withOpenStoreDropdown?: boolean;
} = {}) {
  const {
    withSidebar = true,
    withCouchBar = false,
    topRowCount = 6,
    secondRowCount = 6,
    withCollectionBanner = false,
    withOpenStoreDropdown = false,
  } = opts;

  document.body.innerHTML = "";
  S.view = "library";
  S.currentModalAppName = null;

  const sidebar = document.createElement("aside");
  sidebar.id = "sidebar";
  const sbLibrary = setBox(document.createElement("button"), {
    left: 10,
    top: 210,
    width: 50,
    height: 36,
  });
  sbLibrary.className = "sb-item active";
  sbLibrary.dataset.view = "library";
  if (withSidebar) {
    sidebar.appendChild(sbLibrary);
  }
  document.body.appendChild(sidebar);

  let couchLibrary: HTMLButtonElement | null = null;
  if (withCouchBar) {
    const bar = document.createElement("header");
    bar.id = "couch-bar";
    couchLibrary = setBox(document.createElement("button"), {
      left: 220,
      top: 12,
      width: 110,
      height: 40,
    }) as HTMLButtonElement;
    couchLibrary.className = "couch-nav-item active";
    couchLibrary.dataset.gpItem = "";
    couchLibrary.dataset.couchView = "library";
    bar.appendChild(couchLibrary);
    document.body.appendChild(bar);
  }

  const pageHeader = document.createElement("header");
  pageHeader.id = "page-header";
  // Header toolbar (.lib-head.lib-toolbar) hosts the utility controls.
  const headerToolbar = document.createElement("div");
  headerToolbar.id = "lib-header-toolbar";
  const libHead = document.createElement("div");
  libHead.className = "lib-head lib-toolbar";
  const libTools = document.createElement("div");
  libTools.className = "lib-tools lib-toolbar-right";
  libHead.appendChild(libTools);
  headerToolbar.appendChild(libHead);

  // Far-right header search slot.
  const headerSearchSlot = document.createElement("div");
  headerSearchSlot.id = "lib-header-search";
  const searchWrap = setBox(document.createElement("div"), { left: 1150, top: 40, width: 200, height: 32 });
  searchWrap.className = "lib-search-wrap";
  const searchInput = document.createElement("input");
  searchInput.id = "lib-search-input";
  searchInput.className = "lib-search-input";
  searchWrap.appendChild(searchInput);
  headerSearchSlot.appendChild(searchWrap);
  pageHeader.append(headerToolbar, headerSearchSlot);
  document.body.appendChild(pageHeader);

  const content = document.createElement("main");
  content.id = "content";
  const view = document.createElement("section");
  view.id = "view";
  const libPage = document.createElement("div");
  libPage.className = "page lib-page";
  const libContent = document.createElement("div");
  libContent.className = "lib-content";

  // Navigation strip (.lib-nav-strip) below the header: quick views on the left.
  const navStrip = document.createElement("nav");
  navStrip.className = "lib-nav-strip";
  const navLeft = document.createElement("div");
  navLeft.className = "lib-nav-left";
  const libFilters = document.createElement("div");
  libFilters.className = "lib-quick-tabs";

  const tabAll = setBox(document.createElement("button"), { left: 90, top: 100, width: 42, height: 28 });
  tabAll.className = "lib-tab";
  tabAll.dataset.act = "lib-quick-view";
  tabAll.dataset.quickView = "all";

  const tabInstalled = setBox(document.createElement("button"), { left: 136, top: 100, width: 72, height: 28 });
  tabInstalled.className = "lib-tab active";
  tabInstalled.dataset.act = "lib-quick-view";
  tabInstalled.dataset.quickView = "installed";

  const tabFav = setBox(document.createElement("button"), { left: 212, top: 100, width: 76, height: 28 });
  tabFav.className = "lib-tab";
  tabFav.dataset.act = "lib-quick-view";
  tabFav.dataset.quickView = "fav";

  const colToggle = setBox(document.createElement("button"), { left: 1188, top: 100, width: 100, height: 32 });
  colToggle.className = "lib-col-toggle";
  colToggle.dataset.act = "open-col-rail";

  libFilters.append(tabAll, tabInstalled, tabFav);
  navLeft.appendChild(libFilters);
  navStrip.append(navLeft, colToggle);

  const headerAdd = setBox(document.createElement("button"), {
    left: 1150,
    top: 40,
    width: 32,
    height: 32,
  });
  headerAdd.dataset.act = "toggle-lib-menu";
  headerAdd.dataset.menu = "add";

  const storeContainer = document.createElement("div");
  storeContainer.className = "store-dropdown-container";
  storeContainer.dataset.libMenuRoot = "store";
  const storeBtn = setBox(document.createElement("button"), { left: 860, top: 40, width: 120, height: 34 });
  storeBtn.className = "btn lib-sort-btn lib-store-btn";
  storeBtn.dataset.act = "toggle-lib-menu";
  storeBtn.dataset.menu = "store";
  storeContainer.appendChild(storeBtn);

  let storeOptAll: HTMLButtonElement | null = null;
  let storeOptEpic: HTMLButtonElement | null = null;
  if (withOpenStoreDropdown) {
    const menu = document.createElement("div");
    menu.id = "store-dropdown-menu";
    menu.className = "sort-dropdown-menu store-dropdown-menu show";
    storeOptAll = setBox(document.createElement("button"), {
      left: 840,
      top: 152,
      width: 220,
      height: 32,
    }) as HTMLButtonElement;
    storeOptAll.dataset.act = "source-filter";
    storeOptAll.dataset.val = "all";
    storeOptEpic = setBox(document.createElement("button"), {
      left: 840,
      top: 186,
      width: 220,
      height: 32,
    }) as HTMLButtonElement;
    storeOptEpic.dataset.act = "source-filter";
    storeOptEpic.dataset.val = "epic";
    menu.append(storeOptAll, storeOptEpic);
    storeContainer.appendChild(menu);
  }

  const sortBtn = setBox(document.createElement("button"), { left: 990, top: 40, width: 110, height: 34 });
  sortBtn.className = "btn lib-sort-btn lib-sort-trigger";
  sortBtn.dataset.act = "toggle-lib-menu";
  sortBtn.dataset.menu = "sort";

  const moreBtn = setBox(document.createElement("button"), { left: 1110, top: 40, width: 34, height: 34 });
  moreBtn.className = "btn ghost icon-only lib-more-btn";
  moreBtn.dataset.act = "toggle-lib-menu";
  moreBtn.dataset.menu = "more";

  libTools.append(storeContainer, sortBtn, moreBtn, headerAdd);

  const results = document.createElement("div");
  results.id = "lib-results";

  let bannerClear: HTMLButtonElement | null = null;
  if (withCollectionBanner) {
    const banner = document.createElement("div");
    banner.className = "lib-context";
    banner.id = "lib-context";
    bannerClear = setBox(document.createElement("button"), {
      left: 1170,
      top: 162,
      width: 28,
      height: 28,
    }) as HTMLButtonElement;
    bannerClear.className = "lib-context-close";
    bannerClear.dataset.act = "select-col-filter";
    bannerClear.dataset.colId = "all";
    banner.appendChild(bannerClear);
    results.appendChild(banner);
  }

  const pgrid = document.createElement("div");
  pgrid.className = "pgrid";
  const topOffset = withCollectionBanner ? 210 : 166;
  const colWidth = 175;
  const colGap = 18;
  const rowHeight = 255;
  const rowGap = 20;

  const makeCard = (id: string, row: number, col: number): HTMLElement => {
    const card = setBox(document.createElement("div"), {
      left: 90 + col * (colWidth + colGap),
      top: topOffset + row * (rowHeight + rowGap),
      width: colWidth,
      height: rowHeight,
    });
    card.className = "pcard";
    card.dataset.act = "epic-detail";
    card.dataset.id = id;
    card.dataset.libItem = id;
    return card;
  };

  const row1: HTMLElement[] = [];
  for (let c = 0; c < topRowCount; c++) {
    const card = makeCard(`r1c${c}`, 0, c);
    row1.push(card);
    pgrid.appendChild(card);
  }

  const row2: HTMLElement[] = [];
  for (let c = 0; c < secondRowCount; c++) {
    const card = makeCard(`r2c${c}`, 1, c);
    row2.push(card);
    pgrid.appendChild(card);
  }

  results.appendChild(pgrid);
  libContent.append(navStrip, results);
  libPage.appendChild(libContent);
  view.appendChild(libPage);
  content.appendChild(view);
  document.body.appendChild(content);

  return {
    sbLibrary,
    couchLibrary,
    headerAdd,
    tabAll,
    tabInstalled,
    tabFav,
    colToggle,
    searchInput,
    storeBtn,
    storeOptAll,
    storeOptEpic,
    sortBtn,
    moreBtn,
    bannerClear,
    row1,
    row2,
  };
}

describe("gamepad focus engine library navigation", () => {
  afterEach(() => {
    setFocus(null);
    document.body.innerHTML = "";
  });

  it("never jumps from the top row into filters or store filters when moving left or right", () => {
    const ui = buildLibraryDom({ withSidebar: false, topRowCount: 6, secondRowCount: 6 });

    // Walk across the entire top row rightwards and keep pressing Right past the last card.
    setFocus(ui.row1[0]);
    for (let i = 1; i < ui.row1.length; i++) {
      moveGamepadFocus("right");
      expect(currentFocusedEl).toBe(ui.row1[i]);
    }
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.row1[5]);

    // Walk back leftwards and press Left past the first card (no sidebar in fullscreen).
    for (let i = ui.row1.length - 2; i >= 0; i--) {
      moveGamepadFocus("left");
      expect(currentFocusedEl).toBe(ui.row1[i]);
    }
    moveGamepadFocus("left");
    expect(currentFocusedEl).toBe(ui.row1[0]);
  });

  it("never jumps into store filters on a short top row or into collection banner controls", () => {
    const ui = buildLibraryDom({
      withSidebar: false,
      topRowCount: 3,
      secondRowCount: 0,
      withCollectionBanner: true,
    });

    setFocus(ui.row1[2]);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.row1[2]);
  });

  it("moves from the first card to the sidebar instead of the filter tabs when sidebar is visible", () => {
    const ui = buildLibraryDom({ withSidebar: true, topRowCount: 6, secondRowCount: 6 });

    setFocus(ui.row1[0]);
    moveGamepadFocus("left");
    expect(currentFocusedEl).toBe(ui.sbLibrary);
  });

  it("keeps incomplete second row right-edge presses from jumping up to row 1", () => {
    const ui = buildLibraryDom({ withSidebar: false, topRowCount: 6, secondRowCount: 2 });

    setFocus(ui.row2[1]);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.row2[1]);
  });

  it("climbs cleanly from the grid to the nav strip and header tools", () => {
    const ui = buildLibraryDom({
      withSidebar: false,
      withCouchBar: true,
      topRowCount: 6,
      secondRowCount: 6,
    });

    setFocus(ui.row1[0]);
    moveGamepadFocus("up");
    expect([ui.tabAll, ui.tabInstalled]).toContain(currentFocusedEl);

    // Horizontal navigation inside the nav strip walks the quick views to the
    // Collections drawer trigger.
    setFocus(ui.tabAll);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.tabInstalled);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.tabFav);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.colToggle);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.colToggle);

    // Down from the nav strip lands on the card grid.
    moveGamepadFocus("down");
    expect(ui.row1).toContain(currentFocusedEl);

    // Horizontal navigation inside the header toolbar walks the utility tools.
    setFocus(ui.storeBtn);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.sortBtn);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.moreBtn);
    moveGamepadFocus("right");
    expect(currentFocusedEl).toBe(ui.headerAdd);

    // Up from the left side of the nav strip reaches the couch bar instead of
    // jumping to a far-right header tool.
    setFocus(ui.tabAll);
    moveGamepadFocus("up");
    expect(currentFocusedEl).toBe(ui.couchLibrary);
  });

  it("walks down into an open store dropdown menu from the store filter button", () => {
    const ui = buildLibraryDom({
      withSidebar: true,
      topRowCount: 6,
      secondRowCount: 0,
      withOpenStoreDropdown: true,
    });

    setFocus(ui.storeBtn);
    moveGamepadFocus("down");
    expect(currentFocusedEl).toBe(ui.storeOptAll);
    moveGamepadFocus("down");
    expect(currentFocusedEl).toBe(ui.storeOptEpic);
    // Left inside the dropdown must stay inside the dropdown instead of fleeing to sidebar.
    moveGamepadFocus("left");
    expect(currentFocusedEl).toBe(ui.storeOptEpic);
    moveGamepadFocus("up");
    expect(currentFocusedEl).toBe(ui.storeOptAll);
    moveGamepadFocus("up");
    expect(currentFocusedEl).toBe(ui.storeBtn);
  });
});

describe("gamepad focus engine dialogs", () => {
  afterEach(() => {
    setFocus(null);
    document.body.innerHTML = "";
  });

  it("never focuses the dialog sheet itself", () => {
    document.body.innerHTML = "";
    S.view = "library";
    S.currentModalAppName = null;

    const root = document.createElement("div");
    root.id = "collection-root";
    const backdrop = setBox(document.createElement("div"), {
      left: 0,
      top: 0,
      width: 1280,
      height: 800,
    });
    backdrop.className = "col-gallery-backdrop";
    backdrop.dataset.act = "close-col-gallery";

    const sheet = setBox(document.createElement("section"), {
      left: 80,
      top: 60,
      width: 1120,
      height: 680,
    });
    sheet.className = "col-gallery";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.dataset.act = "col-gallery-panel";

    const close = setBox(document.createElement("button"), {
      left: 1100,
      top: 80,
      width: 32,
      height: 32,
    });
    close.dataset.act = "close-col-gallery";

    const card = setBox(document.createElement("div"), {
      left: 120,
      top: 220,
      width: 260,
      height: 150,
    });
    card.className = "col-gallery-card";
    card.setAttribute("role", "button");
    card.dataset.act = "select-col-filter";
    card.dataset.colId = "col-1";

    sheet.append(close, card);
    backdrop.appendChild(sheet);
    root.appendChild(backdrop);
    document.body.appendChild(root);

    const candidates = getNavigableElements();
    expect(candidates).not.toContain(sheet);
    expect(candidates).toContain(close);
    expect(candidates).toContain(card);

    setFocus(close);
    moveGamepadFocus("down");
    expect(currentFocusedEl).toBe(card);
  });

  it("lets an open context menu own the pad", () => {
    document.body.innerHTML = "";
    S.view = "library";
    S.currentModalAppName = null;

    const ctxRoot = document.createElement("div");
    ctxRoot.id = "ctx-root";
    const menu = setBox(document.createElement("div"), { left: 600, top: 300, width: 240, height: 110 });
    menu.className = "ctx-menu";
    const edit = setBox(document.createElement("button"), { left: 604, top: 304, width: 232, height: 32 });
    edit.className = "ctx-item";
    edit.dataset.act = "edit-collection";
    edit.dataset.colId = "col-1";
    menu.appendChild(edit);
    ctxRoot.appendChild(menu);
    document.body.appendChild(ctxRoot);

    expect(getNavigableElements()).toContain(edit);
  });

  it("keeps collection-picker rows as focus stops", () => {
    document.body.innerHTML = "";
    S.view = "library";
    S.currentModalAppName = null;

    const root = document.createElement("div");
    root.id = "collection-root";
    const backdrop = setBox(document.createElement("div"), {
      left: 0,
      top: 0,
      width: 900,
      height: 700,
    });
    backdrop.className = "col-modal-backdrop";

    const card = setBox(document.createElement("div"), {
      left: 150,
      top: 80,
      width: 600,
      height: 540,
    });
    card.className = "col-modal-card";
    card.setAttribute("role", "dialog");

    const makeRow = (id: string, top: number): HTMLElement => {
      const row = setBox(document.createElement("div"), { left: 170, top, width: 560, height: 44 });
      row.className = "col-game-item";
      row.setAttribute("role", "button");
      row.dataset.act = "toggle-game-collection";
      row.dataset.colId = id;
      return row;
    };
    const first = makeRow("col-a", 120);
    const second = makeRow("col-b", 176);

    card.append(first, second);
    backdrop.appendChild(card);
    root.appendChild(backdrop);
    document.body.appendChild(root);

    const candidates = getNavigableElements();
    expect(candidates).not.toContain(card);
    expect(candidates).toContain(first);
    expect(candidates).toContain(second);

    setFocus(first);
    moveGamepadFocus("down");
    expect(currentFocusedEl).toBe(second);
  });
});

describe("gamepad focus keys across achievement rows", () => {
  afterEach(() => {
    setFocus(null);
    S.currentModalAppName = null;
    document.body.innerHTML = "";
  });

  it("restores the selected achievement row instead of the first row after a repaint", () => {
    document.body.innerHTML = "";
    S.currentModalAppName = "steam::123";
    const root = document.createElement("div");
    root.id = "modal-root";
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    setBox(overlay, { left: 0, top: 0, width: 1200, height: 800 });
    const list = document.createElement("div");
    const makeRow = (ach: string): HTMLElement => {
      const row = setBox(document.createElement("div"), {
        left: 20,
        top: 100,
        width: 800,
        height: 50,
      });
      row.className = "ach-row";
      row.dataset.act = "ach-open";
      row.dataset.id = "steam::123";
      row.dataset.ach = ach;
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      return row;
    };
    const rowA = makeRow("roll");
    const rowB = makeRow("swing");
    list.append(rowA, rowB);
    overlay.appendChild(list);
    root.appendChild(overlay);
    document.body.appendChild(root);

    // Settle the game scope first, then move the ring to the second row.
    setFocus(rowA);
    refreshGamepadFocus();
    setFocus(rowB);
    const nextA = makeRow("roll");
    const nextB = makeRow("swing");
    list.replaceChildren(nextA, nextB);
    refreshGamepadFocus();

    expect(currentFocusedEl).toBe(nextB);
    expect(currentFocusedEl?.dataset.ach).toBe("swing");
  });
});

describe("gamepad focus across embedded children", () => {
  afterEach(() => {
    S.isFullscreen = false;
    S.view = "library";
    setFocus(null);
    document.body.innerHTML = "";
  });

  it("restores the Apps tile ring after returning from a pointer-driven app", () => {
    document.body.innerHTML = "";
    S.isFullscreen = true;
    S.view = "apps";
    S.currentModalAppName = null;
    const view = document.createElement("section");
    view.id = "view";
    const first = setBox(document.createElement("button"), { left: 20, top: 100, width: 200, height: 80 });
    first.className = "card app-card";
    first.dataset.view = "spotify";
    first.dataset.gpKey = "app:spotify:pinned";
    first.setAttribute("data-gp-default", "");
    const second = setBox(document.createElement("button"), { left: 240, top: 100, width: 200, height: 80 });
    second.className = "card app-card";
    second.dataset.view = "twitch";
    second.dataset.gpKey = "app:twitch:group";
    view.append(first, second);
    document.body.appendChild(view);

    // settle the scope first, then remember the second tile as Apps' focus
    setFocus(first);
    refreshGamepadFocus();
    setFocus(second);
    // Entering an embedded view clears the DOM ring but suspends the scope.
    S.view = "spotify";
    refreshGamepadFocus();
    expect(currentFocusedEl).toBeNull();
    // Returning to Apps restores the remembered tile immediately, without
    // spending the next D-pad press just to put a ring back on screen.
    S.view = "apps";
    refreshGamepadFocus();
    expect(currentFocusedEl).toBe(second);
  });
});
