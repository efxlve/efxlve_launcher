import { describe, expect, it } from "vitest";
import { companionToItem, type CompanionGame } from "./companion";

function game(patch: Partial<CompanionGame> = {}): CompanionGame {
  return {
    store: "ea",
    id: "mirror-s-edge",
    name: "Mirror's Edge",
    installPath: "C:\\Games\\EA\\Mirror's Edge",
    installed: true,
    coverUrl: "",
    heroUrl: "",
    storeId: "mirrors_edge_na",
    description: "",
    developer: "",
    downloading: false,
    downloadBytes: 0,
    downloadTotal: 0,
    achievementsUnlocked: 0,
    achievementsTotal: 0,
    achievementsXp: 0,
    achievementsTotalXp: 0,
    isMythic: false,
    productId: "",
    gamePass: false,
    gamePassChecked: false,
    access: "owned",
    ...patch,
  };
}

describe("companionToItem", () => {
  it("carries a launcher-managed EA update into the library row", () => {
    expect(companionToItem(game({ updateAvailable: true })).updateAvailable).toBe(true);
    expect(companionToItem(game()).updateAvailable).toBe(false);
  });
});
