import { beforeEach, describe, expect, it, vi } from "vitest";
import { SOURCE_FILTER_INTRODUCED_KEY, SOURCE_FILTER_KEY } from "./constants";

const ALL_STORES = [
  "amazon",
  "battlenet",
  "custom",
  "ea",
  "epic",
  "gog",
  "itch",
  "riot",
  "rockstar",
  "steam",
  "ubisoft",
  "xbox",
];

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

/** Read the filter state a fresh launch would build, sorted for comparison. */
async function launchedStores(): Promise<string[]> {
  const { S } = await import("./state");
  return [...S.enabledStores].sort();
}

describe("library store filter save", () => {
  it("keeps a single selected store across a restart", async () => {
    localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(["xbox"]));
    localStorage.setItem(SOURCE_FILTER_INTRODUCED_KEY, JSON.stringify(["amazon", "custom", "itch", "rockstar"]));

    expect(await launchedStores()).toEqual(["xbox"]);
  });

  it("turns a store added after the save on once, then keeps the choice", async () => {
    localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(["xbox"]));

    expect(await launchedStores()).toEqual(["amazon", "custom", "itch", "rockstar", "xbox"]);

    // The player turns them off again; the next launch must respect that.
    vi.resetModules();
    localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(["xbox"]));
    expect(await launchedStores()).toEqual(["xbox"]);
  });

  it("does not re-add stores after a fresh install start", async () => {
    expect(await launchedStores()).toEqual(ALL_STORES);

    vi.resetModules();
    localStorage.setItem(SOURCE_FILTER_KEY, JSON.stringify(["xbox"]));
    expect(await launchedStores()).toEqual(["xbox"]);
  });
});
