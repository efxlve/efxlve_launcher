import { describe, expect, it } from "vitest";
import { couchHintIds } from "./couch-hints";

describe("couchHintIds", () => {
  it("keeps the desktop controller strip unchanged", () => {
    expect(couchHintIds({ view: "library", fullscreen: false })).toEqual([
      "select",
      "back",
      "favorite",
      "search",
      "tabs",
      "menu",
    ]);
  });

  it("shows only real Apps actions and swaps pin/unpin with focus", () => {
    expect(couchHintIds({ view: "apps", fullscreen: true, focusedKind: "app" })).toEqual([
      "select",
      "back",
      "pin",
      "search",
      "pages",
      "menu",
    ]);
    expect(couchHintIds({ view: "apps", fullscreen: true, focusedKind: "app-pinned" })).toContain(
      "unpin",
    );
    const toolbar = couchHintIds({ view: "apps", fullscreen: true, focusedKind: "other" });
    expect(toolbar).not.toContain("pin");
    expect(toolbar).not.toContain("favorite");
    expect(toolbar).not.toContain("tabs");
  });

  it("replaces page hints with pointer controls inside embedded apps", () => {
    const web = couchHintIds({ view: "spotify", fullscreen: true, embedded: true });
    expect(web).toEqual(["select", "pointer", "scroll", "back", "search", "menu"]);
    expect(web).not.toContain("favorite");
    expect(couchHintIds({ view: "geforcenow", fullscreen: true, embedded: true, cloud: true })).toEqual([
      "guide",
    ]);
  });

  it("advertises store switching and Home navigation", () => {
    expect(couchHintIds({ view: "store", fullscreen: true, embedded: true })).toContain("stores");
    expect(couchHintIds({ view: "home", fullscreen: true })).toEqual([
      "select",
      "search",
      "pages",
      "menu",
    ]);
  });
});
