import { beforeEach, describe, expect, it, vi } from "vitest";
import { S } from "../../core/state";
import { applySurface, clearThemeCache, duplicateTheme } from "../../core/themes";
import { initChristmasTheme, syncChristmasTheme } from "./christmas-scene";

describe("christmas theme stage", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    localStorage.clear();
    clearThemeCache();
    document.documentElement.removeAttribute("data-surface");
    document.documentElement.classList.remove("reduce-effects");
    S.view = "library";
    initChristmasTheme();
    syncChristmasTheme();
  });

  it("mounts snowfall, garland, snow ground, tree, props, hugging sleeping dog & bunny, and snowball kids when active", () => {
    expect(document.getElementById("xmas-stage")).toBeNull();

    applySurface("christmas", false);
    const stage = document.getElementById("xmas-stage");
    expect(stage).not.toBeNull();
    expect(stage?.querySelector("#xmas-snow-canvas")).not.toBeNull();
    expect(stage?.querySelectorAll(".xmas-garland .xmas-bulb").length).toBeGreaterThanOrEqual(20);
    expect(stage?.querySelector(".xmas-ground .xmas-snow-back svg")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-snow-front svg")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-lamppost")).not.toBeNull();
    expect(stage?.querySelector('.xmas-ground .xmas-lamppost [data-part="robin"]')).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-bench")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-snowman")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-nap-duo")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-decor-duo")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-reindeer")).not.toBeNull();
    expect(stage?.querySelector('.xmas-ground .xmas-reindeer [data-part="santa"]')).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-fox")).toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-bunny")).toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-penguin")).toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-fire-duo")).toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-shoveler")).toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-kid-left")).not.toBeNull();
    expect(stage?.querySelector(".xmas-ground .xmas-kid-right")).not.toBeNull();
    const star = stage?.querySelector(".xmas-tree-corner .xmas-star-group");
    expect(star).not.toBeNull();
    expect(star?.getAttribute("transform")).toBeNull();
    expect(star?.parentElement?.getAttribute("transform")).toBe("translate(114, 20)");
    expect(stage?.querySelectorAll(".xmas-tree-corner .xmas-tree-sparkle").length).toBe(0);
    expect(stage?.querySelectorAll(".xmas-tree-corner .xmas-tree-bauble").length).toBe(18);
  });

  it("tears down the stage when switching back to another theme", () => {
    applySurface("christmas", false);
    expect(document.getElementById("xmas-stage")).not.toBeNull();

    applySurface("black", false);
    expect(document.getElementById("xmas-stage")).toBeNull();
  });

  it("keeps the festive stage active on cloned christmas themes", () => {
    const cloneId = duplicateTheme("christmas");
    applySurface(cloneId, false);
    expect(document.documentElement.dataset.surface).toBe("christmas");
    expect(document.getElementById("xmas-stage")).not.toBeNull();
  });

  it("hides the stage while a native child webview covers the view", () => {
    applySurface("christmas", false);
    const stage = document.getElementById("xmas-stage")!;
    expect(stage.classList.contains("is-native-webview")).toBe(false);

    S.view = "store";
    syncChristmasTheme();
    expect(stage.classList.contains("is-native-webview")).toBe(true);

    S.view = "library";
    syncChristmasTheme();
    expect(stage.classList.contains("is-native-webview")).toBe(false);
  });
});
