import { describe, expect, it } from "vitest";
import { clientDietNames } from "./client-diet";

describe("clientDietNames", () => {
  it("uses the brand name for a known store", () => {
    expect(clientDietNames(["ubisoft"])).toEqual({ shown: "Ubisoft Connect", rest: 0 });
  });

  it("keeps two names and counts the rest", () => {
    expect(clientDietNames(["ubisoft", "ea", "gog"])).toEqual({
      shown: "Ubisoft Connect, EA App",
      rest: 1,
    });
  });

  it("falls back to the raw key for a store with no label", () => {
    expect(clientDietNames(["itch"])).toEqual({ shown: "itch", rest: 0 });
    expect(clientDietNames([])).toEqual({ shown: "", rest: 0 });
  });
});
