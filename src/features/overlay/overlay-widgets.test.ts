// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  configureWidgets,
  cycleGhostOpacity,
  ghostOpacity,
  isWidgetPinned,
  resetWidgetLayout,
  setGhostOpacity,
  setWidgetPinned,
  snapWidgetPosition,
  toggleWidgetShaded,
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
  document.body.innerHTML = "";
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

  it("unshades a shaded widget on pin and syncs header opacity text from setGhostOpacity", () => {
    document.body.innerHTML = `
      <section class="ov-widget" id="ov-widget-perf" style="display:flex;height:400px">
        <button data-ov-widget-opacity="perf">100%</button>
        <button data-ov-widget-pin="perf"></button>
      </section>`;
    toggleWidgetShaded("perf");
    const el = document.getElementById("ov-widget-perf")!;
    expect(el.classList.contains("is-shaded")).toBe(true);

    setWidgetPinned("perf", true);
    expect(el.classList.contains("is-shaded")).toBe(false);

    setGhostOpacity("perf", 0.6);
    expect(document.querySelector('[data-ov-widget-opacity="perf"]')?.textContent).toBe("60%");
  });

  it("scoped resetWidgetLayout preserves unrelated widget positions", () => {
    localStorage.setItem("efxlve-ov-pos-perf", JSON.stringify({ x: 50, y: 80 }));
    localStorage.setItem("efxlve-ov-pos-notes", JSON.stringify({ x: 400, y: 200 }));
    resetWidgetLayout(["perf"]);
    expect(localStorage.getItem("efxlve-ov-pos-perf")).toBeNull();
    expect(localStorage.getItem("efxlve-ov-pos-notes")).toBe(JSON.stringify({ x: 400, y: 200 }));
  });
});
