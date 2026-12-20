import { beforeEach, describe, expect, it } from "vitest";
import type { GameCollection } from "../epic-model";
import {
  isCollectionPinned,
  movePinnedCollection,
  pinnedCollectionsForTabs,
  pruneCollectionPins,
  reorderPinnedCollections,
  reorderPinnedIds,
  toggleCollectionPin,
  MAX_PINNED_COLLECTIONS,
} from "./collection-pins";
import { S } from "./state";

function collection(id: string): GameCollection {
  return { id, name: id, app_names: [] };
}

beforeEach(() => {
  S.pinnedCollections = new Set();
  S.epicCollections = [];
});

describe("collection pins", () => {
  it("pins and unpins one collection", () => {
    S.epicCollections = [collection("story")];

    expect(toggleCollectionPin("story")).toBe("pinned");
    expect(isCollectionPinned("story")).toBe(true);
    expect(toggleCollectionPin("story")).toBe("unpinned");
    expect(isCollectionPinned("story")).toBe(false);
  });

  it("skips a pin whose collection is gone", () => {
    S.pinnedCollections.add("gone");

    expect(pinnedCollectionsForTabs()).toEqual([]);
    S.epicCollections = [collection("story")];
    expect(toggleCollectionPin("story")).toBe("pinned");
    expect(pinnedCollectionsForTabs().map((col) => col.id)).toEqual(["story"]);
  });

  it("enforces the maximum pinned collections", () => {
    for (let i = 1; i <= MAX_PINNED_COLLECTIONS; i++) {
      expect(toggleCollectionPin(String(i))).toBe("pinned");
    }
    expect(toggleCollectionPin("overflow")).toBe("limit_reached");
    expect(isCollectionPinned("overflow")).toBe(false);
    expect(S.pinnedCollections.size).toBe(MAX_PINNED_COLLECTIONS);
  });

  it("prunes excess pinned collections to the limit", () => {
    S.pinnedCollections = new Set(["1", "2", "3", "4", "5", "6", "7", "8"]);
    pruneCollectionPins();
    expect([...S.pinnedCollections]).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(S.pinnedCollections.size).toBe(MAX_PINNED_COLLECTIONS);
  });

  it("reorders pinned collections", () => {
    S.pinnedCollections = new Set(["a", "b", "c"]);
    reorderPinnedCollections(["c", "a", "b"]);
    expect([...S.pinnedCollections]).toEqual(["c", "a", "b"]);
  });

  it("computes the dragged pinned id before or after its drop target", () => {
    const ids = ["a", "b", "c", "d"];
    expect(reorderPinnedIds(ids, "a", "c", false)).toEqual(["b", "a", "c", "d"]);
    expect(reorderPinnedIds(ids, "a", "c", true)).toEqual(["b", "c", "a", "d"]);
    expect(reorderPinnedIds(ids, "d", "b", false)).toEqual(["a", "d", "b", "c"]);
    expect(reorderPinnedIds(ids, "b", "b", true)).toEqual(ids);
  });

  it("moves a pinned collection left and right", () => {
    S.pinnedCollections = new Set(["a", "b", "c"]);
    expect(movePinnedCollection("c", -1)).toBe(true);
    expect([...S.pinnedCollections]).toEqual(["a", "c", "b"]);
    expect(movePinnedCollection("a", -1)).toBe(false);
    expect(movePinnedCollection("b", 1)).toBe(false);
  });
});
