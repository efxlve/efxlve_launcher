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

  it("mounts snowfall and top garland lights without bottom ground or tree decorations", () => {
    expect(document.getElementById("xmas-stage")).toBeNull();

    applySurface("christmas", false);
    const stage = document.getElementById("xmas-stage");
    expect(stage).not.toBeNull();
    expect(stage?.querySelector("#xmas-snow-canvas")).not.toBeNull();
    expect(stage?.querySelectorAll(".xmas-garland .xmas-bulb").length).toBeGreaterThanOrEqual(20);
    expect(stage?.querySelector(".xmas-ground")).toBeNull();
    expect(stage?.querySelector(".xmas-tree-corner")).toBeNull();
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

  it("ignores taskbar minimize sizes and restores canvas resolution immediately without stretch", () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    try {
      Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 720, configurable: true });
      applySurface("christmas", false);
      const stage = document.getElementById("xmas-stage")!;
      const canvas = stage.querySelector<HTMLCanvasElement>("#xmas-snow-canvas")!;
      const beforeW = canvas.width;
      const beforeH = canvas.height;
      expect(stage.classList.contains("is-minimized")).toBe(false);

      Object.defineProperty(window, "innerWidth", { value: 160, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 28, configurable: true });
      window.dispatchEvent(new Event("resize"));
      expect(stage.classList.contains("is-minimized")).toBe(true);
      expect(canvas.width).toBe(beforeW);
      expect(canvas.height).toBe(beforeH);

      Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true });
      window.dispatchEvent(new Event("resize"));
      expect(stage.classList.contains("is-minimized")).toBe(false);
      expect(canvas.width).toBeGreaterThanOrEqual(1920);
      expect(canvas.height).toBeGreaterThanOrEqual(1080);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origW, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origH, configurable: true });
    }
  });
});
