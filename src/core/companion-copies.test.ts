import { describe, expect, it } from "vitest";
import { companionCopiesOf, type StoreCopy } from "./selectors";

function copy(
  key: string,
  source: StoreCopy["source"],
  title: string,
  installed = false,
): StoreCopy {
  return { key, source, title, installed, version: "", installPath: null };
}

describe("companionCopiesOf", () => {
  it("keeps both copies of a cross-buy title and puts the open one first", () => {
    const rows = companionCopiesOf(
      [
        copy("battlenet::the-outer-worlds-2", "battlenet", "The Outer Worlds 2"),
        copy("xbox::9P8RMKXRML7D", "xbox", "The Outer Worlds 2"),
      ],
      "The Outer Worlds 2",
      "xbox::9P8RMKXRML7D",
    );
    expect(rows.map((row) => row.source)).toEqual(["xbox", "battlenet"]);
  });

  it("does not repeat the same store", () => {
    const rows = companionCopiesOf(
      [
        copy("xbox::A", "xbox", "The Outer Worlds 2"),
        copy("xbox::B", "xbox", "The Outer Worlds 2"),
      ],
      "The Outer Worlds 2",
      "xbox::A",
    );
    expect(rows.map((row) => row.key)).toEqual(["xbox::A"]);
  });

  it("keeps a different product family apart", () => {
    const rows = companionCopiesOf(
      [
        copy("steam::legacy", "steam", "Grand Theft Auto V Legacy"),
        copy("steam::enhanced", "steam", "Grand Theft Auto V Enhanced"),
      ],
      "Grand Theft Auto V Enhanced",
      "steam::enhanced",
    );
    expect(rows.map((row) => row.key)).toEqual(["steam::enhanced"]);
  });

  it("ignores unrelated titles", () => {
    const rows = companionCopiesOf(
      [copy("xbox::A", "xbox", "Another Game")],
      "The Outer Worlds 2",
      "xbox::A",
    );
    expect(rows).toEqual([]);
  });
});
