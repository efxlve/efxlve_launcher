import { beforeEach, describe, expect, it } from "vitest";
import pointerScript from "../../../src-tauri/src/couch_pointer.js?raw";

interface PointerApi {
  __efxlveCouchPointer?: (action: string, a?: number, b?: number) => void;
}

describe("embedded child pointer script", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete (window as unknown as PointerApi).__efxlveCouchPointer;
  });

  it("draws, moves, clicks and scrolls without launcher IPC", () => {
    window.eval(pointerScript);
    const api = (window as unknown as PointerApi).__efxlveCouchPointer;
    expect(typeof api).toBe("function");
    expect(pointerScript).not.toContain("__TAURI__");
    expect(pointerScript).not.toContain("invoke(");

    api!("show");
    const cursor = document.getElementById("__efxlve-couch-pointer");
    expect(cursor).not.toBeNull();
    const before = cursor!.style.getPropertyValue("transform");
    api!("move", 30, 20);
    const after = cursor!.style.getPropertyValue("transform");
    expect(after).not.toBe(before);

    const target = document.createElement("button");
    target.textContent = "Play";
    document.body.appendChild(target);
    let clicks = 0;
    let mousedown = 0;
    let lastX = 0;
    target.addEventListener("click", (event) => {
      clicks += 1;
      lastX = (event as MouseEvent).clientX;
    });
    target.addEventListener("mousedown", () => {
      mousedown += 1;
    });
    const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => target,
    });
    api!("click");
    expect(clicks).toBe(1);
    expect(mousedown).toBe(1);
    expect(lastX).toBe(542);

    let scrolled: [number, number] | null = null;
    Object.defineProperty(window, "scrollBy", {
      configurable: true,
      value: (x: number, y: number) => {
        scrolled = [x, y];
      },
    });
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => document.body,
    });
    api!("scroll", 12, 48);
    expect(scrolled).toEqual([12, 48]);
    if (originalElementFromPoint) {
      Object.defineProperty(document, "elementFromPoint", originalElementFromPoint);
    } else {
      delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
    }

    api!("hide");
    expect(cursor!.style.getPropertyValue("opacity")).toBe("0");
  });
});
