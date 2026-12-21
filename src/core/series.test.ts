import { describe, expect, it } from "vitest";
import {
  groupLibrarySeries,
  isSeriesCollectionId,
  seriesCollectionId,
  seriesKeyFromCollectionId,
  seriesPrefixOfTitle,
  seriesSlug,
  seriesTitleCase,
  titleSortKey,
  trailingOfSeriesName,
  type SeriesEntry,
} from "./series";

describe("series ids and names", () => {
  it("round-trips virtual collection ids", () => {
    const id = seriesCollectionId("yakuza-like-a-dragon");
    expect(id).toBe("series:yakuza-like-a-dragon");
    expect(isSeriesCollectionId(id)).toBe(true);
    expect(seriesKeyFromCollectionId(id)).toBe("yakuza-like-a-dragon");
    expect(isSeriesCollectionId("smart:not-played")).toBe(false);
    expect(isSeriesCollectionId(null)).toBe(false);
    expect(seriesKeyFromCollectionId("fav")).toBe("");
  });

  it("slugs series names and title-cases heuristic prefixes", () => {
    expect(seriesSlug("Yakuza: Like a Dragon")).toBe("yakuza-like-a-dragon");
    expect(seriesSlug("Pokémon")).toBe("pokemon");
    expect(seriesTitleCase("call of duty")).toBe("Call of Duty");
    expect(seriesTitleCase("tomb raider")).toBe("Tomb Raider");
  });
});

describe("series title heuristics", () => {
  it("extracts franchise prefixes and trailing series names", () => {
    expect(seriesPrefixOfTitle("Yakuza 0")).toBe("yakuza");
    expect(seriesPrefixOfTitle("Yakuza Kiwami 2")).toBe("yakuza kiwami");
    expect(seriesPrefixOfTitle("Call of Duty: Modern Warfare")).toBe("call of duty");
    expect(trailingOfSeriesName("Rise of the Tomb Raider")).toBe("tomb raider");
    expect(trailingOfSeriesName("Shadow of the Tomb Raider")).toBe("tomb raider");
    expect(trailingOfSeriesName("Portal 2")).toBe("");
  });

  it("folds Turkish dotted and dotless I like English for series detection", () => {
    expect(seriesPrefixOfTitle("HITMAN 2")).toBe("hitman");
    expect(seriesPrefixOfTitle("Hitman 2")).toBe("hitman");
    expect(seriesPrefixOfTitle("FINAL FANTASY VII")).toBe("final fantasy");
    expect(trailingOfSeriesName("Rise of the HITMAN")).toBe("hitman");
    expect(seriesTitleCase("infinite")).toBe("Infinite");
  });

  it("folds Roman numerals while keeping pronouns intact", () => {
    expect(titleSortKey("Final Fantasy VII Remake")).toBe("Final Fantasy 7 Remake");
    expect(titleSortKey("I Am Alive")).toBe("I Am Alive");
  });
});

describe("groupLibrarySeries", () => {
  it("groups a Yakuza library under the IGDB series name and absorbs heuristic members", () => {
    const entries: SeriesEntry[] = [
      { appName: "epic:y0", title: "Yakuza 0", series: ["Yakuza: Like a Dragon"], releaseYear: 2018 },
      { appName: "steam:y7", title: "Yakuza: Like a Dragon", series: ["Yakuza: Like a Dragon"], releaseYear: 2020 },
      { appName: "epic:lad8", title: "Like a Dragon: Infinite Wealth", series: [], releaseYear: 2024 },
      { appName: "epic:kiwami2", title: "Yakuza Kiwami 2", releaseYear: 2017 },
      { appName: "epic:judgment", title: "Judgment", series: ["Yakuza: Like a Dragon"], releaseYear: 2019 },
      { appName: "epic:portal2", title: "Portal 2", series: [], releaseYear: 2011 },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      key: "yakuza-like-a-dragon",
      name: "Yakuza: Like a Dragon",
      source: "igdb",
    });
    expect(groups[0].games).toEqual([
      "epic:kiwami2",
      "epic:y0",
      "epic:judgment",
      "steam:y7",
      "epic:lad8",
    ]);
  });

  it("uses franchise names when IGDB lists no collection", () => {
    const entries: SeriesEntry[] = [
      { appName: "a", title: "Alpha", series: ["", "  ", "Ys"] },
      { appName: "b", title: "Beta", series: ["Ys"] },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups.map((g) => [g.name, g.games])).toEqual([["Ys", ["a", "b"]]]);
  });

  it("keeps heuristic series without IGDB and joins trailing 'of the' entries", () => {
    const entries: SeriesEntry[] = [
      { appName: "tr1", title: "Tomb Raider", releaseYear: 2013 },
      { appName: "tr2", title: "Rise of the Tomb Raider", releaseYear: 2015 },
      { appName: "tr3", title: "Shadow of the Tomb Raider", releaseYear: 2018 },
      { appName: "p1", title: "Portal", releaseYear: 2007 },
      { appName: "p2", title: "Portal 2", releaseYear: 2011 },
      { appName: "solo", title: "Hades", releaseYear: 2020 },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups.map((g) => ({ name: g.name, source: g.source, games: g.games }))).toEqual([
      { name: "Tomb Raider", source: "heuristic", games: ["tr1", "tr2", "tr3"] },
      { name: "Portal", source: "heuristic", games: ["p1", "p2"] },
    ]);
  });

  it("joins a trailing 'of the' title to its IGDB series when only the series has IGDB data", () => {
    const entries: SeriesEntry[] = [
      { appName: "tr1", title: "Tomb Raider", series: ["Tomb Raider"], releaseYear: 2013 },
      { appName: "tr2", title: "Rise of the Tomb Raider", releaseYear: 2015 },
      { appName: "tr3", title: "Shadow of the Tomb Raider", releaseYear: 2018 },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: "tomb-raider", name: "Tomb Raider", source: "igdb" });
    expect(groups[0].games).toEqual(["tr1", "tr2", "tr3"]);
  });

  it("matches heuristic prefixes against the IGDB name tokens", () => {
    const entries: SeriesEntry[] = [
      { appName: "w3", title: "The Witcher 3: Wild Hunt", series: ["The Witcher"], releaseYear: 2015 },
      { appName: "w2", title: "The Witcher 2: Assassins of Kings", releaseYear: 2011 },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ name: "The Witcher", source: "igdb" });
    expect(groups[0].games).toEqual(["w2", "w3"]);
  });

  it("lets a custom sort title override IGDB and joins matching heuristic games", () => {
    const entries: SeriesEntry[] = [
      { appName: "a", title: "Alpha One", series: ["Shared Universe"], customSort: "Zeta 1", releaseYear: 2019 },
      { appName: "b", title: "Zeta 2", series: [], releaseYear: 2020 },
      { appName: "c", title: "Beta", series: ["Shared Universe"] },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ key: "zeta", name: "Zeta", source: "custom" });
    expect(groups[0].games).toEqual(["a", "b"]);
  });

  it("does not merge an unrelated comma-less IGDB franchise by first word alone", () => {
    const entries: SeriesEntry[] = [
      { appName: "dq", title: "Dragon Quest XI", series: ["Dragon Quest"], releaseYear: 2017 },
      { appName: "dq2", title: "Dragon Quest III", series: ["Dragon Quest"], releaseYear: 1988 },
      { appName: "db1", title: "Dragon Ball FighterZ", releaseYear: 2018 },
      { appName: "db2", title: "Dragon Ball Xenoverse 2", releaseYear: 2016 },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups.map((g) => g.name).sort()).toEqual(["Dragon Ball", "Dragon Quest"]);
    expect(groups.find((g) => g.name === "Dragon Quest")?.games).toEqual(["dq2", "dq"]);
    expect(groups.find((g) => g.name === "Dragon Ball")?.source).toBe("heuristic");
  });

  it("keeps only series with at least two owned games and dedupes entries", () => {
    const entries: SeriesEntry[] = [
      { appName: "a", title: "Half-Life", series: ["Half-Life"] },
      { appName: "a", title: "Half-Life", series: ["Half-Life"] },
      { appName: "b", title: "Portal", series: ["Portal"] },
      { appName: "c", title: "Portal 2", series: ["Portal"] },
    ];
    const groups = groupLibrarySeries(entries);
    expect(groups.map((g) => [g.name, g.games])).toEqual([["Portal", ["b", "c"]]]);
  });
});
