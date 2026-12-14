import { describe, expect, it } from "vitest";
import { COUCH_PAGES, stepCouchPage } from "./couch-pages";

describe("stepCouchPage", () => {
  it("walks the pages including Home and Apps in both directions", () => {
    expect(stepCouchPage("home", 1)).toBe("store");
    expect(stepCouchPage("store", 1)).toBe("library");
    expect(stepCouchPage("library", 1)).toBe("downloads");
    expect(stepCouchPage("downloads", 1)).toBe("apps");
    expect(stepCouchPage("apps", 1)).toBe("profile");
    expect(stepCouchPage("profile", 1)).toBe("settings");
    expect(stepCouchPage("settings", 1)).toBe("home");
    expect(stepCouchPage("settings", -1)).toBe("profile");
    expect(stepCouchPage("apps", -1)).toBe("downloads");
    expect(stepCouchPage("library", -1)).toBe("store");
    expect(stepCouchPage("home", -1)).toBe("settings");
  });

  it("admits every page exactly once", () => {
    expect(new Set(COUCH_PAGES).size).toBe(COUCH_PAGES.length);
  });

  it("starts from a known edge when another view is open", () => {
    expect(stepCouchPage("notes", 1)).toBe("home");
    expect(stepCouchPage("notes", -1)).toBe("settings");
  });
});
