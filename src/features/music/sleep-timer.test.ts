import { describe, expect, it } from "vitest";
import { formatSleepBadge, nextSleepTimerMinutes } from "./sleep-timer";

describe("mini-player sleep timer helpers", () => {
  it("cycles through presets and returns to 0 after 60 minutes", () => {
    expect(nextSleepTimerMinutes(0)).toBe(15);
    expect(nextSleepTimerMinutes(15)).toBe(30);
    expect(nextSleepTimerMinutes(14.99)).toBe(30);
    expect(nextSleepTimerMinutes(30)).toBe(45);
    expect(nextSleepTimerMinutes(29.99)).toBe(45);
    expect(nextSleepTimerMinutes(45)).toBe(60);
    expect(nextSleepTimerMinutes(44.99)).toBe(60);
    expect(nextSleepTimerMinutes(60)).toBe(0);
    expect(nextSleepTimerMinutes(59.99)).toBe(0);
    // An active countdown at 12m remaining tops up cleanly to 15m
    expect(nextSleepTimerMinutes(12)).toBe(15);
  });

  it("formats compact minutes above 10m and mm:ss below 10m", () => {
    expect(formatSleepBadge(0)).toBe("");
    expect(formatSleepBadge(15 * 60_000)).toBe("15m");
    expect(formatSleepBadge(9 * 60_000 + 5_000)).toBe("9:05");
    expect(formatSleepBadge(45_000)).toBe("0:45");
  });
});
