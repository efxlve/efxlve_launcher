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
    // The empty Home store button must run openStore(), not a bare view switch
    // that leaves the loading placeholder without a webview.
    expect(html).toContain('data-act="open-store"');
    expect(html).not.toContain('data-view="store"');
  });

  it("shows one recent card per game title in combined mode and keeps copies separate on request", () => {
    const make = (appName: string, title: string) => ({
      appName,
      title,
      installed: true,
    });
    S.epicSummaries = [
      make("epic-1", "Same Game") as never,
      make("epic-2", "Same Game") as never,
    ] as never;
    S.epicSummariesMap = new Map();
    S.epicGamesRawMap = new Map();
    S.playtimeMap = new Map();
    S.separateCopies = false;
    const combined = renderCouchHome();
    expect(combined).toContain("home:game:epic-1");
    expect(combined).not.toContain("home:game:epic-2");

    S.separateCopies = true;
    const separate = renderCouchHome();
    expect(separate).toContain("home:game:epic-1");
    expect(separate).toContain("home:game:epic-2");
  });

  it("prefers an installed copy over a newer uninstalled one with the same title", () => {
    S.epicSummaries = [
      { appName: "epic-1", title: "Same Game", installed: false } as never,
      { appName: "epic-2", title: "Same Game", installed: true } as never,
    ] as never;
    S.epicSummariesMap = new Map();
    S.epicGamesRawMap = new Map();
    S.playtimeMap = new Map();
    S.separateCopies = false;
    const html = renderCouchHome();
    expect(html).toContain("home:game:epic-2");
    expect(html).not.toContain("home:game:epic-1");
  });
});
