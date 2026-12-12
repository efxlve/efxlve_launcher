import { describe, expect, it } from "vitest";
import {
  DEFAULT_CROSSHAIR,
  isValidCrosshairHotkey,
  normalizeCrosshairHotkey,
  sanitizeCrosshair,
} from "./crosshair";

describe("crosshair hotkey", () => {
  it("accepts Ctrl/Alt/Shift plus a key, and bare F-keys", () => {
    expect(isValidCrosshairHotkey("Ctrl+Shift+X")).toBe(true);
    expect(isValidCrosshairHotkey("ctrl+alt+k")).toBe(true);
    expect(isValidCrosshairHotkey("shift+pageup")).toBe(true);
    expect(isValidCrosshairHotkey("F8")).toBe(true);
    expect(isValidCrosshairHotkey("f24")).toBe(true);
    expect(isValidCrosshairHotkey("K")).toBe(false);
    expect(isValidCrosshairHotkey("Ctrl+Q+Z")).toBe(false);
    expect(isValidCrosshairHotkey("Meta+K")).toBe(false);
    expect(isValidCrosshairHotkey("Ctrl+Ctrl+K")).toBe(false);
    expect(isValidCrosshairHotkey("Ctrl+")).toBe(false);
  });

  it("normalizes to the canonical display order", () => {
    expect(normalizeCrosshairHotkey("shift+ctrl+x")).toBe("Ctrl+Shift+X");
    expect(normalizeCrosshairHotkey("alt+ctrl+f9")).toBe("Ctrl+Alt+F9");
    expect(normalizeCrosshairHotkey("f8")).toBe("F8");
    expect(normalizeCrosshairHotkey("ctrl+pageup")).toBe("Ctrl+PageUp");
  });

  it("sanitizes custom combinations and falls back on invalid ones", () => {
    expect(sanitizeCrosshair({ hotkey: "ctrl+alt+k" }).hotkey).toBe("Ctrl+Alt+K");
    expect(sanitizeCrosshair({ hotkey: "ctrl+pageup" }).hotkey).toBe("Ctrl+PageUp");
    expect(sanitizeCrosshair({ hotkey: "K" }).hotkey).toBe(DEFAULT_CROSSHAIR.hotkey);
    expect(sanitizeCrosshair({ hotkey: "Ctrl+Q+Z" }).hotkey).toBe(DEFAULT_CROSSHAIR.hotkey);
  });
});
