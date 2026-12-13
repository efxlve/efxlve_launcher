import { describe, expect, it } from "vitest";
import { DEFAULT_GAME_AUTOMATION, sanitizeGameAutomation } from "./game-automation";

describe("sanitizeGameAutomation", () => {
  it("returns safe defaults for null or invalid inputs", () => {
    expect(sanitizeGameAutomation(null)).toEqual(DEFAULT_GAME_AUTOMATION);
    expect(sanitizeGameAutomation("bad")).toEqual(DEFAULT_GAME_AUTOMATION);
  });

  it("clamps duck volume percent into 10..80 and preserves booleans", () => {
    expect(
      sanitizeGameAutomation({
        pauseVideoOnGame: true,
        duckMusicOnGame: true,
        duckVolumePercent: 2,
        unloadIdleOnGame: false,
      }),
    ).toEqual({
      pauseVideoOnGame: true,
      duckMusicOnGame: true,
      duckVolumePercent: 10,
      unloadIdleOnGame: false,
    });

    expect(
      sanitizeGameAutomation({
        duckVolumePercent: 150,
      }).duckVolumePercent,
    ).toBe(80);
  });
});
