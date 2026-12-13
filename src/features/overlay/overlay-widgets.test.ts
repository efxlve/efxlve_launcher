// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  configureWidgets,
  cycleGhostOpacity,
  ghostOpacity,
  isWidgetPinned,
  snapWidgetPosition,
} from "./overlay-widgets";

const TABS = ["perf", "shots", "clip", "music", "audio", "ach", "notes"];

function configure(): void {
  configureWidgets({
    isWidgetOpen: () => true,
    bringToFront: () => undefined,
    tabIds: () => TABS,
  });
}

beforeEach(() => {
  localStorage.clear();
  configure();
});

describe("overlay widget pins", () => {
  it("keeps saved pins once the tab list is configured", () => {
    localStorage.setItem("efxlve-overlay-pins", JSON.stringify(["perf", "music"]));
    configure();
    expect(isWidgetPinned("perf")).toBe(true);
    expect(isWidgetPinned("music")).toBe(true);
    expect(isWidgetPinned("ach")).toBe(false);
  });

  it("drops a pin that no longer names a tab", () => {
    localStorage.setItem("efxlve-overlay-pins", JSON.stringify(["perf", "gone"]));
    configure();
    expect(isWidgetPinned("perf")).toBe(true);
    expect(isWidgetPinned("gone")).toBe(false);
  });

  it("snaps dragged widgets magnetically to viewport edges and sibling edges", () => {
    const edgeSnap = snapWidgetPosition(14, 70, 340, 300, [], { w: 1920, h: 1080 });
    expect(edgeSnap.x).toBe(8);
    expect(edgeSnap.y).toBe(64);
    expect(edgeSnap.guideX).toBe(8);
    expect(edgeSnap.guideY).toBe(64);

    const siblingSnap = snapWidgetPosition(
      366,
      78,
      340,
      300,
      [{ x: 20, y: 72, w: 340, h: 300 }],
      { w: 1920, h: 1080 },
    );
    expect(siblingSnap.x).toBe(372); // 20 + 340 + 12px clean gap
    expect(siblingSnap.y).toBe(72); // aligned top with sibling
  });

  it("cycles pinned ghost HUD opacity cleanly through 100 -> 80 -> 60 -> 40 -> 100", () => {
    expect(ghostOpacity("perf")).toBe(1);
    expect(cycleGhostOpacity("perf")).toBe(0.8);
    expect(cycleGhostOpacity("perf")).toBe(0.6);
    expect(cycleGhostOpacity("perf")).toBe(0.4);
    expect(cycleGhostOpacity("perf")).toBe(1);
  });
});
