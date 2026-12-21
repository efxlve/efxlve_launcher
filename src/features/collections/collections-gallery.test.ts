import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));

function epic(appName: string, title: string) {
  return {
    appName,
    title,
    version: "1.0",
    cover: null,
    description: "",
    dlcCount: 0,
    installed: false,
    installPath: null,
    installSize: 0,
    installedVersion: null,
    updateAvailable: false,
  };
}

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '<div id="collection-root"></div>';
});

describe("collections overview dialog", () => {
  it("leads with saved collections and collapses the series list behind Show all", async () => {
    const { setEpicSummaries } = await import("../../core/selectors");
    const { S } = await import("../../core/state");
    const { t } = await import("../../i18n");
    const { openCollectionGallery, GALLERY_SERIES_PREVIEW } = await import("./collections-view");

    const names = [
      "Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel",
      "India", "Juliet", "Kilo", "Lima", "Mike", "November", "Oscar",
    ];
    const summaries = [];
    for (let i = 0; i < GALLERY_SERIES_PREVIEW + 3; i++) {
      const name = names[i];
      for (let g = 0; g < 2; g++) {
        const app = `epic:series-${i}-${g}`;
        summaries.push(epic(app, `${name} ${g + 1}`));
        S.gameSeries.set(app, [`${name} Collection`]);
      }
    }
    setEpicSummaries(summaries);
    S.epicCollections = [{ id: "story", name: "Story", app_names: ["epic:series-0-0"] }];
    S.libraryDataRev++;

    openCollectionGallery();
    const root = document.getElementById("collection-root")!;
    const body = root.querySelector(".col-gallery-body")!;
    const sections = [...body.querySelectorAll<HTMLElement>(":scope > .col-gallery-section")];
    expect(sections.length).toBe(3);
    // Saved collections come first, smart collections second, series last.
    expect(sections[0].querySelector(".col-gallery-card")?.getAttribute("data-col-id")).toBe("story");
    expect(sections[1].querySelector(".col-smart-card")).toBeTruthy();
    expect(sections[2].classList.contains("col-gallery-series-section")).toBe(true);

    // The series wall is capped; the rest waits behind the native disclosure.
    const preview = sections[2].querySelectorAll(".col-gallery-series-grid:not(.col-gallery-series-rest) .col-gallery-series-item");
    const rest = sections[2].querySelectorAll("details.col-gallery-series-all .col-gallery-series-item");
    expect(preview.length).toBe(GALLERY_SERIES_PREVIEW);
    expect(rest.length).toBe(3);
    const totalSeries = GALLERY_SERIES_PREVIEW + 3;
    const toggle = sections[2].querySelector<HTMLElement>("details.col-gallery-series-all > summary");
    expect(toggle?.textContent).toContain(t("col.seriesShowAll", { count: totalSeries }));
    expect(toggle?.textContent).toContain(t("col.seriesShowLess"));
    // Every series row still filters by series and keeps its pin action.
    expect(sections[2].querySelector<HTMLElement>(".col-gallery-series-main")?.dataset.act).toBe("select-col-filter");
    expect(sections[2].querySelector<HTMLElement>(".col-gallery-series-pin")?.dataset.act).toBe("series-pin");
  }, 15_000);

  it("renders a single-game Steam collection with the shared Steam art resolver hook", async () => {
    const { setSteamSummaries } = await import("../../core/selectors");
    const { S } = await import("../../core/state");
    const { openCollectionGallery } = await import("./collections-view");
    setSteamSummaries([
      {
        key: "steam::3717340",
        source: "steam",
        id: "3717340",
        title: "Yakuza Kiwami 2",
        developer: "",
        version: "-",
        installedVersion: null,
        installed: false,
        installPath: null,
        installSize: 0,
        coverUrl: "https://cdn.cloudflare.steamstatic.com/steam/apps/3717340/library_600x900.jpg",
        heroUrl: "https://cdn.cloudflare.steamstatic.com/steam/apps/3717340/library_hero.jpg",
        description: "",
        updateAvailable: false,
        cloudSavesSupported: false,
        dlcCount: 0,
      },
    ]);
    S.epicCollections = [
      { id: "yakuza-series_21", name: "Yakuza Series", app_names: ["steam::3717340"], emoji: "crown", kind: "manual" },
    ];
    S.libraryDataRev++;
    openCollectionGallery();
    const card = document.querySelector<HTMLElement>('.col-gallery-card[data-col-id="yakuza-series_21"]')!;
    expect(card.querySelector(".col-poster-fan.empty")).toBeNull();
    const img = card.querySelector<HTMLImageElement>(".col-poster-single img");
    expect(img).toBeTruthy();
    expect(img?.hasAttribute("data-cover-art")).toBe(true);
    expect(img?.dataset.steamApp).toBe("3717340");
  });

  it("shows both creation actions in the empty state when no collections exist", async () => {
    const { S } = await import("../../core/state");
    const { openCollectionGallery } = await import("./collections-view");
    S.epicCollections = [];
    openCollectionGallery();
    const root = document.getElementById("collection-root")!;
    expect(root.querySelector(".col-gallery-empty")).toBeTruthy();
    expect(root.querySelector('.col-gallery-empty [data-act="open-new-collection-modal"]')).toBeTruthy();
    expect(root.querySelector('.col-gallery-empty [data-act="open-new-smart-collection"]')).toBeTruthy();
    expect(root.querySelector(".col-gallery-add-card")).toBeNull();
  });
});
