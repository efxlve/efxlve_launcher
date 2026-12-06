import { beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

describe("pinned achievements", () => {
  it("keeps the order per game across a restart", async () => {
    const pins = await import("./achievement-pins");
    expect(pins.toggleAchievementPin("steam::42", "one")).toBe("pinned");
    expect(pins.toggleAchievementPin("steam::42", "two")).toBe("pinned");
    expect(pins.toggleAchievementPin("gog::7", "other")).toBe("pinned");
    expect(pins.pinnedAchievements("steam::42")).toEqual(["one", "two"]);

    vi.resetModules();
    const restored = await import("./achievement-pins");
    expect(restored.pinnedAchievements("steam::42")).toEqual(["one", "two"]);
    expect(restored.pinnedAchievements("gog::7")).toEqual(["other"]);
  });

  it("moves a pin and unpins it", async () => {
    const pins = await import("./achievement-pins");
    pins.toggleAchievementPin("ea::1", "one");
    pins.toggleAchievementPin("ea::1", "two");
    pins.toggleAchievementPin("ea::1", "three");

    expect(pins.moveAchievementPin("ea::1", "three", -1)).toBe(true);
    expect(pins.pinnedAchievements("ea::1")).toEqual(["one", "three", "two"]);
    expect(pins.moveAchievementPin("ea::1", "one", -1)).toBe(false);

    expect(pins.toggleAchievementPin("ea::1", "three")).toBe("unpinned");
    expect(pins.pinnedAchievements("ea::1")).toEqual(["one", "two"]);
  });

  it("refuses a seventh pin instead of dropping an older goal", async () => {
    const pins = await import("./achievement-pins");
    for (let index = 0; index < pins.MAX_ACHIEVEMENT_PINS; index += 1) {
      expect(pins.toggleAchievementPin("xbox::9", `goal-${index}`)).toBe("pinned");
    }
    expect(pins.toggleAchievementPin("xbox::9", "one-too-many")).toBe("full");
    expect(pins.pinnedAchievements("xbox::9")).toHaveLength(pins.MAX_ACHIEVEMENT_PINS);
  });

  it("moves the old overlay tracker into the shared pin store once", async () => {
    localStorage.setItem(
      "efxlve-overlay-ach-tracker",
      JSON.stringify({ "gog::2": ["old-goal"] }),
    );
    const pins = await import("./achievement-pins");
    expect(pins.pinnedAchievements("gog::2")).toEqual(["old-goal"]);
    expect(localStorage.getItem("efxlve-overlay-ach-tracker")).toBeNull();
    expect(localStorage.getItem("efxlve-ach-game-pins")).toContain("old-goal");
  });
});
