import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { renderCouchHome } from "./couch-home";

describe("couch home", () => {
  beforeEach(() => {
    localStorage.clear();
    S.isFullscreen = true;
    S.view = "home";
    S.epicSummaries = [];
    S.gogSummaries = [];
    S.amazonSummaries = [];
    S.itchSummaries = [];
    S.steamSummaries = [];
    S.companionSummaries = [];
    S.customSummaries = [];
    S.epicSummariesMap = new Map();
  });

  it("renders the console landing page and empty-library guidance", () => {
    const html = renderCouchHome();
    expect(html).toContain("couch-home-page");
    expect(html).toContain("couch-home-empty");
    expect(html).toContain("couch-home-status");
  });
});
