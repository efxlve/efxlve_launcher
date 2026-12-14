// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));

import { loadCrosshair } from "../../core/crosshair";
import { activeCrosshair, commitCrosshair } from "./overlay-settings";

const PROFILES_KEY = "efxlve-overlay-crosshair-profiles";

beforeEach(() => {
  localStorage.clear();
  tauri.invoke.mockReset();
  tauri.invoke.mockResolvedValue(undefined);
});

describe("overlay crosshair quick actions", () => {
  it("toggles the crosshair before Settings has ever rendered", () => {
    const current = activeCrosshair("steam::10");
    expect(() => commitCrosshair({ ...current, enabled: !current.enabled }, true)).not.toThrow();
    expect(loadCrosshair().enabled).toBe(!current.enabled);
  });

  it("reads the per-game profile before Settings has ever rendered", () => {
    const global = loadCrosshair();
    localStorage.setItem(
      PROFILES_KEY,
      JSON.stringify({ "steam::10": { ...global, enabled: !global.enabled, color: "#ff3b30" } }),
    );

    expect(activeCrosshair("steam::10").color).toBe("#ff3b30");
    expect(activeCrosshair("steam::10").enabled).toBe(!global.enabled);
    expect(activeCrosshair("steam::20").color).toBe(global.color);
  });
});
