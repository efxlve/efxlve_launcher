import { beforeEach, describe, expect, it } from "vitest";
import { recentApps, rememberRecentApp } from "./recent-apps";
import { SHOW_NOTES_SIDEBAR_KEY } from "./constants";

describe("recent apps shelf", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("keeps newest first, deduplicates and drops switched-off apps", () => {
    rememberRecentApp("spotify");
    rememberRecentApp("twitch");
    rememberRecentApp("spotify");
    expect(recentApps().map((app) => app.id)).toEqual(["spotify", "twitch"]);

    localStorage.setItem(SHOW_NOTES_SIDEBAR_KEY, "true");
    rememberRecentApp("notes");
    expect(recentApps().map((app) => app.id)).toContain("notes");
    localStorage.setItem(SHOW_NOTES_SIDEBAR_KEY, "false");
    expect(recentApps().map((app) => app.id)).not.toContain("notes");
  });
});
