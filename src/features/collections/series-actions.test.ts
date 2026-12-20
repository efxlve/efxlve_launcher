import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

const { S } = await import("../../core/state");
const { setEpicSummaries } = await import("../../core/selectors");
const { findExistingSeriesCollection } = await import("./series-actions");

function epic(appName: string, title: string) {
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

beforeEach(() => {
  S.epicCollections = [];
  S.libraryDataRev++;
  setEpicSummaries([
    epic("portal1", "Portal"),
    epic("portal2", "Portal 2"),
    epic("other1", "Unrelated One"),
    epic("other2", "Unrelated Two"),
  ]);
});

describe("findExistingSeriesCollection", () => {
  it("ignores a large unrelated collection that merely contains the whole series", () => {
    S.epicCollections = [
      {
        id: "favorites",
        name: "Favorite RPGs",
        app_names: ["portal1", "portal2", "other1", "other2"],
      },
    ];
    expect(findExistingSeriesCollection("Portal", ["portal1", "portal2"])).toBeNull();
  });

  it("keeps a same-name empty manual collection as the series target", () => {
    S.epicCollections = [{ id: "portal", name: "Portal", app_names: [] }];
    const match = findExistingSeriesCollection("Portal", ["portal1", "portal2"]);
    expect(match?.col.id).toBe("portal");
    expect(match?.present).toBe(0);
    expect(match?.missing).toEqual(["portal1", "portal2"]);
  });

  it("matches a manual collection made mainly of the series", () => {
    S.epicCollections = [
      { id: "portal", name: "My Portal Games", app_names: ["portal1", "portal2", "other1"] },
    ];
    const match = findExistingSeriesCollection("Portal", ["portal1", "portal2"]);
    expect(match?.col.id).toBe("portal");
    expect(match?.missing).toEqual([]);
  });
});
