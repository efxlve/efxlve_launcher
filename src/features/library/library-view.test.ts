import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

import { S } from "../../core/state";
import { libFiltersActiveCount } from "./library-filters";
const { resetLibraryForSplit } = await import("./library-view");

describe("resetLibraryForSplit", () => {
  beforeEach(() => {
    S.activeCollectionId = "twd";
    S.epicFilter = "installed";
    S.query = "walking";
    S.libFilters.status.add("installed");
    S.splitSearchQuery = "walk";
    S.splitInstalledOnly = true;
    S.tabSorts = { ...S.tabSorts, all: "alpha", collections: "recent" };
    S.epicSort = "recent";
  });

  it("drops carried-over filters and applies the All tab sort for Split", () => {
    resetLibraryForSplit();
    expect(S.activeCollectionId).toBeNull();
    expect(S.epicFilter).toBe("all");
    expect(S.query).toBe("");
    expect(libFiltersActiveCount()).toBe(0);
    expect(S.splitSearchQuery).toBe("");
    expect(S.splitInstalledOnly).toBe(false);
    expect(S.epicSort).toBe("alpha");
  });
});
