import { describe, expect, it } from "vitest";
import { removeNoteImageAt } from "./note-image";

describe("removeNoteImageAt", () => {
  it("drops the marker and renumbers the images after it", () => {
    const body = [
      "first",
      "![keep](note-image:0)",
      "![removed](note-image:1)",
      "![last](note-image:2)",
    ].join("\n");
    const next = removeNoteImageAt(body, ["a.png", "b.png", "c.png"], 1);
    expect(next.images).toEqual(["a.png", "c.png"]);
    expect(next.body).not.toContain("![removed]");
    expect(next.body).toContain("![keep](note-image:0)");
    expect(next.body).toContain("![last](note-image:1)");
    expect(next.body).not.toMatch(/note-image:2/);
  });

  it("removes every reference to the dropped image", () => {
    const body = "![one](note-image:0)\n![two](note-image:0)\n![three](note-image:1)";
    const next = removeNoteImageAt(body, ["a.png", "b.png"], 0);
    expect(next.images).toEqual(["b.png"]);
    expect(next.body).not.toContain("![one]");
    expect(next.body).not.toContain("![two]");
    expect(next.body).toContain("![three](note-image:0)");
    expect(next.body.match(/note-image:/g)).toHaveLength(1);
  });

  it("leaves the draft untouched for an out-of-range index", () => {
    const body = "![one](note-image:0)";
    const images = ["a.png"];
    const next = removeNoteImageAt(body, images, 2);
    expect(next.body).toBe(body);
    expect(next.images).toEqual(images);
    expect(next.images).not.toBe(images);
  });
});
