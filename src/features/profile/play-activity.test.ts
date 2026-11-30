import { beforeEach, describe, expect, it } from "vitest";
import { S } from "../../core/state";
import { playActivityFor } from "./play-activity";

beforeEach(() => {
  S.playtimeMap.clear();
  S.hiddenGames.clear();
  S.libraryDataRev = 0;
});

describe("profile play activity", () => {
  it("reuses the rollup until the library revision changes", () => {
    const first = playActivityFor("all");

    expect(playActivityFor("all")).toBe(first);

    S.libraryDataRev += 1;
    const next = playActivityFor("all");
    expect(next).not.toBe(first);
  });

  it("keeps the store scopes apart", () => {
    const all = playActivityFor("all");
    const epic = playActivityFor("epic");
    expect(epic).not.toBe(all);
    expect(playActivityFor("epic")).toBe(epic);
  });
});
