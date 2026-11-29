import { describe, expect, it } from "vitest";
import { PAD_REPEAT_DEFAULTS, PadDirectionInput, type PadDirectionSample } from "./pad-direction";

const D = PAD_REPEAT_DEFAULTS;

function sample(overrides: Partial<PadDirectionSample> = {}): PadDirectionSample {
  return {
    up: false,
    down: false,
    left: false,
    right: false,
    lx: 0,
    ly: 0,
    ...overrides,
  };
}

describe("PadDirectionInput", () => {
  it("gives a normal D-pad tap exactly one step", () => {
    // A controller tap lasts 100–300 ms; the repeat must not start inside it.
    expect(D.firstDelayMs).toBeGreaterThanOrEqual(350);
    const input = new PadDirectionInput();
    expect(input.update(sample({ right: true }), 0)).toEqual({
      step: "right",
      activeDir: "right",
      isInitial: true,
    });
    for (let t = 16; t < 300; t += 16) {
      expect(input.update(sample({ right: true }), t)).toEqual({
        step: null,
        activeDir: "right",
        isInitial: false,
      });
    }
    expect(input.update(sample(), 320)).toEqual({
      step: null,
      activeDir: null,
      isInitial: false,
    });
  });

  it("starts repeating only after the hold delay, then accelerates", () => {
    const input = new PadDirectionInput();
    const steps: number[] = [];
    const hold = sample({ down: true });
    for (let t = 0; t <= D.accel2AfterMs + D.accel2Ms * 4; t++) {
      if (input.update(hold, t).step) steps.push(t);
    }

    // The press itself is the first step, and nothing repeats during the delay.
    expect(steps[0]).toBe(0);
    expect(steps[1]).toBe(D.firstDelayMs);

    const gaps = steps.slice(2).map((t, i) => t - steps[i + 1]);
    // The first repeats keep the base interval, then each tier shortens it.
    expect(gaps[0]).toBe(D.repeatMs);
    expect(gaps[1]).toBe(D.repeatMs);
    expect(gaps[gaps.length - 1]).toBe(D.accel2Ms);
    for (let i = 1; i < gaps.length; i++) {
      expect(gaps[i]).toBeLessThanOrEqual(gaps[i - 1]);
    }
  });

  it("uses hysteresis on the analog stick to prevent threshold chatter", () => {
    const input = new PadDirectionInput();
    // Below engage (0.50): ignored.
    expect(input.update(sample({ lx: 0.44 }), 0).step).toBeNull();
    // Crosses engage: fires once.
    expect(input.update(sample({ lx: 0.52 }), 16).step).toBe("right");
    // Drops to 0.36 (above release 0.30) and rises again: must NOT fire a second press.
    expect(input.update(sample({ lx: 0.36 }), 32)).toEqual({
      step: null,
      activeDir: "right",
      isInitial: false,
    });
    expect(input.update(sample({ lx: 0.58 }), 48)).toEqual({
      step: null,
      activeDir: "right",
      isInitial: false,
    });
  });

  it("picks the dominant stick axis and ignores diagonal drift", () => {
    const input = new PadDirectionInput();
    expect(input.update(sample({ lx: 0.85, ly: -0.52 }), 0).step).toBe("right");
    // Fluctuating diagonal Y must not bounce right -> up -> right.
    expect(input.update(sample({ lx: 0.80, ly: -0.60 }), 16).step).toBeNull();
    expect(input.update(sample({ lx: 0.85, ly: -0.20 }), 32).step).toBeNull();
  });

  it("suppresses opposite-axis stick snapback right after a firm flick", () => {
    const input = new PadDirectionInput();
    expect(input.update(sample({ lx: 0.95 }), 0).step).toBe("right");
    // Release across center and overshoot to -0.60 within 40 ms.
    expect(input.update(sample({ lx: 0.10 }), 32).step).toBeNull();
    expect(input.update(sample({ lx: -0.60 }), 48).step).toBeNull();
    expect(input.update(sample({ lx: 0.0 }), 70).step).toBeNull();

    // A deliberate push held past the snapback window (110 ms after release at 32) works.
    expect(input.update(sample({ lx: -0.65 }), 150).step).toBe("left");
  });

  it("latches D-pad direction so adjacent graze does not double-fire", () => {
    const input = new PadDirectionInput();
    expect(input.update(sample({ right: true }), 0).step).toBe("right");
    // Thumb grazes Up while Right remains held, then releases Up.
    expect(input.update(sample({ right: true, up: true }), 20)).toEqual({
      step: null,
      activeDir: "right",
      isInitial: false,
    });
    expect(input.update(sample({ right: true }), 40)).toEqual({
      step: null,
      activeDir: "right",
      isInitial: false,
    });
    // Rolling cleanly from Right into Down fires Down once Right lets go.
    expect(input.update(sample({ right: true, down: true }), 60).step).toBeNull();
    expect(input.update(sample({ down: true }), 80).step).toBe("down");
  });

  it("suppresses an already-held direction when synced on focus regain", () => {
    const input = new PadDirectionInput();
    input.syncHeld(sample({ left: true }), 100);
    expect(input.update(sample({ left: true }), 116).step).toBeNull();
    expect(input.update(sample({ left: true }), 100 + D.firstDelayMs - 1).step).toBeNull();
    expect(input.update(sample({ left: true }), 100 + D.firstDelayMs).step).toBe("left");
  });
});
