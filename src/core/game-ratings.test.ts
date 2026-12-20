import { beforeEach, describe, expect, it } from "vitest";
import type { IgdbGame } from "../igdb";
import { applyIgdbSummaries, cachedFranchiseOf, cachedSeriesOf, hasIgdbData, recordLiveIgdbGame } from "./game-ratings";
import { S } from "./state";

function igdbGame(partial: Partial<IgdbGame>): IgdbGame {
  return {
    id: 1,
    name: "Yakuza 0",
    summary: "",
    url: "",
    releaseDate: "2018-08-01",
    releaseYear: 2018,
    pcReleaseDate: "2018-08-01",
    pcReleaseYear: 2018,
    rating: 89,
    genres: ["Adventure"],
    themes: ["Action"],
    modes: [],
    developer: "Ryu Ga Gotoku Studio",
    publisher: "SEGA",
    collections: [],
    franchises: [],
    coverId: "",
    screenshots: [],
    artworks: [],
    similar: [],
    website: "",
    links: [],
    ageRatings: [],
    ...partial,
  };
}

beforeEach(() => {
  S.gameSeries = new Map();
  S.gameFranchises = new Map();
  S.igdbEnrichedKeys = new Set();
  S.libraryDataRev = 0;
});

describe("IGDB series index", () => {
  it("stores collections before franchises per app key and canonical title", () => {
    recordLiveIgdbGame("epic:yakuza0", "Yakuza 0", igdbGame({
      collections: ["Yakuza: Like a Dragon"],
      franchises: ["Yakuza: Like a Dragon", "SEGA"],
    }));

    expect(cachedSeriesOf("epic:yakuza0")).toEqual(["Yakuza: Like a Dragon", "SEGA"]);
    expect(cachedFranchiseOf("epic:yakuza0")).toBe("Yakuza: Like a Dragon");
    expect(hasIgdbData("epic:yakuza0")).toBe(true);
    // Candidate keys include the normalized/canonical title, so a sibling store
    // key on the same game finds the data.
    expect(cachedSeriesOf("steam::638970", "Yakuza 0")).toContain("Yakuza: Like a Dragon");
    expect(hasIgdbData("steam::638970", "Yakuza 0")).toBe(true);
  });

  it("falls back to a collection name when IGDB lists no franchise", () => {
    recordLiveIgdbGame("gog:1", "Yakuza Kiwami", igdbGame({
      name: "Yakuza Kiwami",
      collections: ["Yakuza: Like a Dragon"],
      franchises: [],
    }));

    expect(cachedFranchiseOf("gog:1", "Yakuza Kiwami")).toBe("Yakuza: Like a Dragon");
    expect(cachedSeriesOf("gog:1", "Yakuza Kiwami")).toEqual(["Yakuza: Like a Dragon"]);
  });

  it("keeps a legacy cached summary usable while leaving it retryable", () => {
    S.cachedGenres = new Map();
    S.cachedDevelopers = new Map();
    S.cachedReleaseYears = new Map();
    const summary = {
      id: 5,
      name: "Old Game",
      normalizedTitle: "oldgame",
      lookupKeys: ["oldgame"],
      externalKeys: [],
      appKeys: [],
      rating: 81,
      releaseYear: 2004,
      developer: "Old Studio",
      genres: ["Action"],
      themes: [],
      collections: [],
      franchises: ["Legacy Series"],
      schema: 6,
    };
    expect(applyIgdbSummaries([summary])).toBe(true);
    expect(S.cachedReleaseYears.get("meta:oldgame")).toBe(2004);
    expect(S.cachedDevelopers.get("meta:oldgame")).toBe("Old Studio");
    expect(S.cachedGenres.get("meta:oldgame")).toEqual(["Action"]);
    expect(S.gameSeries.get("meta:oldgame")).toEqual(["Legacy Series"]);
    // Not marked enriched, so the background pass refreshes the series fields.
    expect(S.igdbEnrichedKeys.has("meta:oldgame")).toBe(false);
    expect(hasIgdbData("epic:oldgame", "Old Game")).toBe(false);

    applyIgdbSummaries([{ ...summary, collections: ["Legacy Series"], schema: 7 }]);
    expect(S.igdbEnrichedKeys.has("meta:oldgame")).toBe(true);
  });

  it("remembers an answered game even when it belongs to no series", () => {
    recordLiveIgdbGame("epic:portal", "Portal", igdbGame({
      name: "Portal",
      collections: [],
      franchises: [],
    }));

    expect(cachedSeriesOf("epic:portal", "Portal")).toEqual([]);
    expect(hasIgdbData("epic:portal", "Portal")).toBe(true);
  });
});
