import { afterEach, describe, expect, it, vi } from "vitest";
import { animateFlip, cancelFlip } from "./library-flip";

describe("FLIP transition helper", () => {
  let frames: FrameRequestCallback[] = [];
  let nextId = 1;

  const installFrames = (): void => {
    frames = [];
    nextId = 1;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = nextId++;
      frames.push(callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      // Frames are only flushed manually; removing by id keeps the queue small.
      const index = id - 1;
      if (index >= 0 && index < frames.length) frames[index] = () => {};
    });
  };

  const flushFrames = (): void => {
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(0);
  };

  const transitionEnd = (): Event => {
    const event = new Event("transitionend");
    Object.defineProperty(event, "propertyName", { value: "transform" });
    return event;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("cancels a pending frame and the previous listener before a second swap", () => {
    installFrames();
    const el = document.createElement("div");
    document.body.appendChild(el);

    animateFlip(el, 10, 0, 150);
    expect(el.style.transform).toBe("translate(10px)");
    animateFlip(el, 20, 0, 150);
    expect(el.style.transform).toBe("translate(20px)");

    // Only the latest swap's frame survives the second animateFlip.
    flushFrames();
    expect(frames).toHaveLength(0);
    expect(el.style.transition).toContain("transform 150ms");
    expect(el.style.transform).toBe("");

    // A second swap interrupts the running transition and drops its listener;
    // the old transitionend must not clear the new swap's transition.
    animateFlip(el, 5, 0, 150);
    el.dispatchEvent(transitionEnd());
    expect(el.style.transition).toBe("none");
    expect(el.style.transform).toBe("translate(5px)");

    flushFrames();
    el.dispatchEvent(transitionEnd());
    expect(el.style.transition).toBe("");
  });

  it("cancels the pending frame and clears inline styles", () => {
    installFrames();
    const el = document.createElement("div");
    document.body.appendChild(el);
    animateFlip(el, 8, 4, 160);
    cancelFlip(el);
    flushFrames();
    expect(el.style.transition).toBe("");
    expect(el.style.transform).toBe("");
  });

  it("removes the previous transitionend listener when a swap is interrupted", () => {
    installFrames();
    const el = document.createElement("div");
    document.body.appendChild(el);
    animateFlip(el, 10, 0, 150);
    flushFrames();
    const remove = vi.spyOn(el, "removeEventListener");
    animateFlip(el, 20, 0, 150);
    expect(remove).toHaveBeenCalledWith("transitionend", expect.any(Function));
    remove.mockRestore();
  });
});
