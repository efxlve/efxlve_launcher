import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { setLanguage, t } from "../../i18n";
import * as loader from "./library-split-loader";

beforeEach(() => {
  document.body.innerHTML = "";
  S.view = "library";
  S.epicViewMode = "split";
  S.activeCollectionId = null;
  S.epicFilter = "all";
  S.epicFav = new Set();
  S.epicCollections = [];
  S.pinnedCollections = new Set();
  S.runningGames = new Set();
  S.downloads = new Map();
  S.splitSelectedAppName = null;
  S.splitSearchQuery = "";
  S.splitInstalledOnly = false;
  S.splitCollapsedGroups = new Set();
  S.splitExpandedLimits = new Map();
});

function game(appName: string, title: string, installed: boolean) {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "",
    dlcCount: 0,
    installed,
    installPath: installed ? `C:\\Games\\${appName}` : null,
    installSize: installed ? 4_000_000_000 : 0,
    installedVersion: installed ? "1.0" : null,
    updateAvailable: false,
  };
}

describe("Split lazy loader", () => {
  it("keeps the active language label and typed query in the first frame", async () => {
    await setLanguage("tr");
    try {
      S.view = "library";
      S.epicViewMode = "split";
      S.splitSearchQuery = "";
      loader.queueSplitTreeFilter("yakuza");
      expect(S.splitSearchQuery).toBe("yakuza");
      loader.syncSplitTreeFilter("");
      expect(S.splitSearchQuery).toBe("");
      const html = loader.renderSplitLibrary([], "");
      expect(html).toContain(`aria-label="${t("nav.library")}"`);
      expect(html).toContain('aria-label="Kütüphane"');
    } finally {
      await setLanguage("en");
    }
  });

  it("keeps the last tree data when refresh runs without an explicit list", async () => {
    await loader.preloadSplitView();
    const { setEpicSummaries } = await import("../../core/selectors");
    const games = [game("epic:a", "Alpha", true), game("epic:b", "Beta", false)];
    setEpicSummaries(games);
    document.body.innerHTML = `<section id="view">${loader.renderSplitLibrary(games)}</section>`;
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);
    loader.refreshSplitTreeInPlace();
    expect(document.querySelectorAll(".lib-split-row").length).toBe(2);
  }, 15_000);
});
