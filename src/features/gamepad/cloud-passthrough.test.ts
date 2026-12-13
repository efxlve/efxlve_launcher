import { describe, expect, it } from "vitest";
import { isCloudGamingView, shouldYieldControllerToCloud } from "./cloud-passthrough";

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
});
