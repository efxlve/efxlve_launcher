import { describe, expect, it } from "vitest";
import {
  isCloudEscapeChord,
  isCloudGamingView,
  shouldYieldControllerToCloud,
} from "./cloud-passthrough";

describe("cloud gamepad pass-through", () => {
  it("recognizes GeForce NOW and Xbox Cloud Gaming views", () => {
    expect(isCloudGamingView("geforcenow")).toBe(true);
    expect(isCloudGamingView("xboxcloud")).toBe(true);
    expect(isCloudGamingView("library")).toBe(false);
    expect(isCloudGamingView("twitch")).toBe(false);
  });

  it("yields controller only when no modal, palette or couch menu is open", () => {
    const clean = {
      view: "geforcenow",
      hasTopOverlay: false,
      couchMenuOpen: false,
      couchControlsOpen: false,
      keyboardOpen: false,
      paletteOpen: false,
    };
    expect(shouldYieldControllerToCloud(clean)).toBe(true);
    expect(shouldYieldControllerToCloud({ ...clean, view: "xboxcloud" })).toBe(true);
    expect(shouldYieldControllerToCloud({ ...clean, hasTopOverlay: true })).toBe(false);
    expect(shouldYieldControllerToCloud({ ...clean, couchMenuOpen: true })).toBe(false);
    expect(shouldYieldControllerToCloud({ ...clean, couchControlsOpen: true })).toBe(false);
    expect(shouldYieldControllerToCloud({ ...clean, keyboardOpen: true })).toBe(false);
    expect(shouldYieldControllerToCloud({ ...clean, paletteOpen: true })).toBe(false);
    expect(shouldYieldControllerToCloud({ ...clean, view: "epic" })).toBe(false);
  });

  it("detects Guide or Select+Start escape chord on rising edge only", () => {
    const SEL = 8;
    const START = 9;
    const GUIDE = 16;
    const chord = (1 << SEL) | (1 << START);
    expect(isCloudEscapeChord(1 << GUIDE, 0, SEL, START, GUIDE)).toBe(true);
    expect(isCloudEscapeChord(1 << GUIDE, 1 << GUIDE, SEL, START, GUIDE)).toBe(false);
    expect(isCloudEscapeChord(chord, 1 << SEL, SEL, START, GUIDE)).toBe(true);
    expect(isCloudEscapeChord(chord, chord, SEL, START, GUIDE)).toBe(false);
    expect(isCloudEscapeChord(1 << START, 0, SEL, START, GUIDE)).toBe(false);
  });
});
