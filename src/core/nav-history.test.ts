import { describe, expect, it } from "vitest";
import { closeNavDrawer, pushNavEntry, replaceNavEntry, type NavHistory } from "./nav-history";

describe("navigation history stack", () => {
  it("lands on the page under a closed game page", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "library", appName: "game-a" }],
      index: 1,
    };

    const closed = closeNavDrawer(stack);

    expect(closed.entries).toEqual([{ view: "library" }]);
    expect(closed.index).toBe(0);
  });

  it("collapses game pages stacked on the same page", () => {
    const stack: NavHistory = {
      entries: [
        { view: "library" },
        { view: "library", appName: "game-a" },
        { view: "library", appName: "game-b" },
      ],
      index: 2,
    };

    const closed = closeNavDrawer(stack);

    // One page entry is left: Back must leave the library, not reopen game A.
    expect(closed.entries).toEqual([{ view: "library" }]);
    expect(closed.index).toBe(0);
  });

  it("keeps the page entry a game page was opened from", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "store", appName: "game-a" }],
      index: 1,
    };

    const closed = closeNavDrawer(stack);

    expect(closed.entries).toEqual([
      { view: "library" },
      { view: "store", appName: null },
    ]);
    expect(closed.index).toBe(1);
  });

  it("leaves the cursor alone when no game page is open", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "settings", settingsSection: "account" }],
      index: 1,
    };

    expect(closeNavDrawer(stack)).toBe(stack);
  });

  it("drops the forward entries on a real navigation", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "downloads" }],
      index: 0,
    };

    const pushed = pushNavEntry(stack, { view: "profile" });

    expect(pushed?.entries).toEqual([
      { view: "library" },
      { view: "profile", appName: null, collectionId: null, settingsSection: null },
    ]);
    expect(pushed?.index).toBe(1);
  });

  it("does not push the screen the cursor already describes", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "store" }],
      index: 1,
    };

    expect(pushNavEntry(stack, { view: "store" })).toBeNull();
    expect(pushNavEntry(stack, { view: "store", appName: null })).toBeNull();
  });

  it("replaces a switched-off app with the shelf it came from", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "spotify" }],
      index: 1,
    };

    const replaced = replaceNavEntry(stack, { view: "apps" });

    expect(replaced.entries).toEqual([
      { view: "library" },
      { view: "apps", appName: null, collectionId: null, settingsSection: null },
    ]);
    expect(replaced.index).toBe(1);
  });

  it("collapses the shelf when the replaced app was opened from it", () => {
    const stack: NavHistory = {
      entries: [{ view: "library" }, { view: "apps" }, { view: "spotify" }],
      index: 2,
    };

    const replaced = replaceNavEntry(stack, { view: "apps" });

    expect(replaced.entries).toEqual([{ view: "library" }, { view: "apps" }]);
    expect(replaced.index).toBe(1);
  });
});
