import { describe, expect, it } from "vitest";
import { resolveOverlayAccent } from "./overlay-accent";

describe("resolveOverlayAccent", () => {
  it("adopts bright launcher theme accents with dark ink on-accent", () => {
    const res = resolveOverlayAccent(
      JSON.stringify({ tokens: { "--accent": "#e5c100" } }),
      true,
    );
    expect(res.accent).toBe("#e5c100");
    expect(res.onAccent).toBe("#090a0d");
    expect(res.synced).toBe(true);
    expect(res.accentTint).toContain("229, 193, 0");
  });

  it("picks white ink for medium-dark saturated accents that still pass contrast", () => {
    const res = resolveOverlayAccent(
      JSON.stringify({ accent: "#6d7cff" }),
      true,
    );
    expect(res.accent).toBe("#6d7cff");
    expect(res.onAccent).toBe("#ffffff");
    expect(res.synced).toBe(true);
  });

  it("rejects low-contrast dark accents (e.g. light theme black accent) and falls back to white", () => {
    const res = resolveOverlayAccent(
      JSON.stringify({ tokens: { "--accent": "#111111" } }),
      true,
    );
    expect(res.accent).toBe("#ffffff");
    expect(res.onAccent).toBe("#090a0d");
    expect(res.synced).toBe(false);
  });

  it("returns neutral white when sync is disabled or JSON is invalid", () => {
    expect(
      resolveOverlayAccent(JSON.stringify({ accent: "#e5c100" }), false).accent,
    ).toBe("#ffffff");
    expect(resolveOverlayAccent("not-json", true).accent).toBe("#ffffff");
    expect(resolveOverlayAccent(null, true).accent).toBe("#ffffff");
  });
});
