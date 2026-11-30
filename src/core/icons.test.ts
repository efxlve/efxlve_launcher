import { describe, expect, it } from "vitest";
import { epicPlatinumIcon, PLATINUM_GRADIENT_ID } from "./icons";

describe("platinum cup artwork", () => {
  it("renders byte-identical markup for the same size", () => {
    // A fresh gradient id per icon made every repaint produce new HTML, which
    // defeated the unchanged-page cache and rebuilt the profile for no change.
    expect(epicPlatinumIcon(14)).toBe(epicPlatinumIcon(14));
  });

  it("references the document-level gradient instead of embedding defs", () => {
    const svg = epicPlatinumIcon();
    expect(svg).toContain(`url(#${PLATINUM_GRADIENT_ID})`);
    expect(svg).not.toContain("<linearGradient");
    expect(svg).not.toContain("<defs>");
  });
});
