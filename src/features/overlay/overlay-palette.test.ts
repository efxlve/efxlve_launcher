import { describe, expect, it } from "vitest";
import { filterOverlayCommands, type OverlayPaletteCommand } from "./overlay-palette";

const noop = () => undefined;

const SAMPLE: OverlayPaletteCommand[] = [
  { id: "hud", label: "Toggle Performance HUD", group: "Quick", icon: "activity", keywords: "fps overlay", run: noop },
  { id: "wiki", label: "PCGamingWiki", group: "Tools", icon: "pcgamingwiki", keywords: "fixes guide", run: noop },
  { id: "pip", label: "Toggle Picture-in-Picture", group: "Media", icon: "monitor", keywords: "video float", run: noop },
  { id: "play", label: "Play / Pause", group: "Media", icon: "play", keywords: "music spotify", run: noop },
];

describe("filterOverlayCommands", () => {
  it("returns all commands when query is empty", () => {
    expect(filterOverlayCommands(SAMPLE, "")).toHaveLength(4);
    expect(filterOverlayCommands(SAMPLE, "   ")).toHaveLength(4);
  });

  it("ranks prefix matches above substring and keyword matches", () => {
    const res = filterOverlayCommands(SAMPLE, "pcgaming");
    expect(res.map((c) => c.id)).toEqual(["wiki"]);

    const media = filterOverlayCommands(SAMPLE, "play");
    expect(media[0]?.id).toBe("play");
  });

  it("matches multi-token queries across label, group and keywords", () => {
    const res = filterOverlayCommands(SAMPLE, "fps quick");
    expect(res.map((c) => c.id)).toEqual(["hud"]);
  });
});
