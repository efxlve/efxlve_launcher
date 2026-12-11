import { describe, expect, it } from "vitest";
import { nextLibraryHeadState } from "./library-head";

describe("nextLibraryHeadState", () => {
  it("keeps the bar in flow at the top", () => {
    expect(nextLibraryHeadState(0, 60, true)).toEqual({ hidden: false, pinned: false });
    expect(nextLibraryHeadState(20, 80, true)).toEqual({ hidden: false, pinned: false });
  });

  it("hides on a downward scroll past the first screen", () => {
    expect(nextLibraryHeadState(200, 150, false)).toEqual({ hidden: true, pinned: true });
  });

  it("does not hide within the first screen", () => {
    expect(nextLibraryHeadState(80, 70, false)).toEqual({ hidden: false, pinned: true });
  });

  it("returns on a small upward pull", () => {
    expect(nextLibraryHeadState(300, 320, true)).toEqual({ hidden: false, pinned: true });
  });

  it("stays hidden while the grid keeps scrolling down", () => {
    expect(nextLibraryHeadState(500, 450, true)).toEqual({ hidden: true, pinned: true });
  });

  it("ignores scroll jitter", () => {
    expect(nextLibraryHeadState(400, 402, true)).toEqual({ hidden: true, pinned: true });
    expect(nextLibraryHeadState(400, 398, false)).toEqual({ hidden: false, pinned: true });
  });
});
