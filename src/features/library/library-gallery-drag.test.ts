import { beforeEach, describe, expect, it, vi } from "vitest";

const { reorderCalls, railRefresh } = vi.hoisted(() => ({
  reorderCalls: [] as string[][],
  railRefresh: vi.fn(),
}));

vi.mock("../../epic", () => ({
  EPIC_STORE_URL: "https://store.epicgames.com",
  epicReorderCollections: vi.fn(async (ids: string[]) => {
    reorderCalls.push(ids);
    return ids;
  }),
}));
vi.mock("../collections/collections-rail", () => ({
  refreshCollectionRailInPlace: railRefresh,
}));
vi.mock("../../core/toast", () => ({ toast: vi.fn() }));

import { S } from "../../core/state";
import {
  consumeCollectionDragClick,
  initCollectionTabs,
  persistCollectionOrder,
} from "./library-gallery-drag";

function rect(left: number, top: number, width = 100, height = 100): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

beforeEach(() => {
  document.body.innerHTML = "";
  S.epicCollections = [
    { id: "c1", name: "One", app_names: [] },
    { id: "c2", name: "Two", app_names: [] },
  ];
  S.pinnedCollections = new Set(["c2", "c1"]);
  reorderCalls.length = 0;
  railRefresh.mockClear();
});

describe("collection gallery drag", () => {
  it("keeps concurrent collections and the pinned chip order when saving gallery order", async () => {
    S.epicCollections.push({ id: "c3", name: "Three", app_names: [] });
    await persistCollectionOrder(["c1", "c2"]);
    expect(S.epicCollections.map((col) => col.id)).toEqual(["c1", "c2", "c3"]);
    expect([...S.pinnedCollections]).toEqual(["c2", "c1"]);
    expect(reorderCalls).toEqual([["c1", "c2", "c3"]]);
    expect(railRefresh).toHaveBeenCalled();
  });

  it("reorders gallery cards only for the active pointer and uses cached rects", () => {
    document.body.innerHTML = `<div class="col-gallery-grid">
        <div class="col-gallery-card" data-col-id="c1"><span class="col-card-body">A</span></div>
        <div class="col-gallery-card" data-col-id="c2"><span class="col-card-body">B</span></div>
      </div>`;
    initCollectionTabs();
    const grid = document.querySelector<HTMLElement>(".col-gallery-grid")!;
    const card1 = grid.querySelector<HTMLElement>('[data-col-id="c1"]')!;
    const card2 = grid.querySelector<HTMLElement>('[data-col-id="c2"]')!;
    card1.getBoundingClientRect = () => rect(0, 0);
    card2.getBoundingClientRect = () => rect(120, 0);
    const captured: number[] = [];
    Object.defineProperty(card1, "setPointerCapture", {
      value: (id: number) => captured.push(id),
      configurable: true,
    });
    const pointer = (type: string, clientX: number, pointerId: number) =>
      new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 50, pointerId });
    const handle = card1.firstElementChild!;

    handle.dispatchEvent(pointer("pointerdown", 10, 7));
    expect(captured).toEqual([]);
    handle.dispatchEvent(pointer("pointermove", 190, 8));
    expect(captured).toEqual([]);
    expect(card1.classList.contains("col-card-dragging")).toBe(false);
    expect([...grid.querySelectorAll<HTMLElement>(".col-gallery-card")].map((el) => el.dataset.colId))
      .toEqual(["c1", "c2"]);

    handle.dispatchEvent(pointer("pointermove", 190, 7));
    expect(captured).toEqual([7]);
    expect(card1.classList.contains("col-card-dragging")).toBe(true);
    expect([...grid.querySelectorAll<HTMLElement>(".col-gallery-card")].map((el) => el.dataset.colId))
      .toEqual(["c2", "c1"]);

    document.dispatchEvent(pointer("pointerup", 190, 8));
    expect(card1.classList.contains("col-card-dragging")).toBe(true);
    document.dispatchEvent(pointer("pointerup", 190, 7));
    expect(card1.classList.contains("col-card-dragging")).toBe(false);
    expect(consumeCollectionDragClick()).toBe(true);
    expect(reorderCalls).toEqual([["c2", "c1"]]);
    expect(S.epicCollections.map((col) => col.id)).toEqual(["c2", "c1"]);
    expect([...S.pinnedCollections]).toEqual(["c2", "c1"]);
  });
});
