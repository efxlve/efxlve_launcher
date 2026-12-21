import { beforeEach, describe, expect, it } from "vitest";
import { S, applyTabSort } from "../../../core/state";

const { handleCollectionAction } = await import("./collection-handlers");

beforeEach(() => {
  S.view = "library";
  S.currentModalAppName = null;
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.libraryViewPrefs = {
    "tab:all": { sort: "alpha", groupBy: "letter" },
    "tab:fav": { sort: "played", groupBy: "none" },
    "col:c1": { sort: "rating", groupBy: "status" },
  };
  applyTabSort();
});

describe("collection rail selection applies each view's own order", () => {
  it("switches to the collection's saved sort and grouping and back to All's", () => {
    const collectionTab = document.createElement("button");
    collectionTab.dataset.colId = "c1";

    expect(handleCollectionAction("select-collection", collectionTab)).toBe(true);
    expect(S.activeCollectionId).toBe("c1");
    expect(S.epicSort).toBe("rating");
    expect(S.libGroupBy).toBe("status");

    const allTab = document.createElement("button");
    allTab.dataset.colId = "all";
    expect(handleCollectionAction("select-collection", allTab)).toBe(true);
    expect(S.activeCollectionId).toBeNull();
    expect(S.epicSort).toBe("alpha");
    expect(S.libGroupBy).toBe("letter");
  });

  it("applies the Favorites tab's own order", () => {
    const favTab = document.createElement("button");
    favTab.dataset.colId = "fav";
    expect(handleCollectionAction("select-collection", favTab)).toBe(true);
    expect(S.activeCollectionId).toBe("fav");
    expect(S.epicSort).toBe("played");
    expect(S.libGroupBy).toBe("none");
  });
});
