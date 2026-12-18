import { beforeEach, describe, expect, it } from "vitest";
import {
  beginDlTransfer,
  dlMetricsOf,
  dlTransferLive,
  dlTransferPaused,
  endDlTransfer,
  liveDlTransfers,
} from "./download-metrics";
import { S } from "./state";
import type { DlMetrics } from "./types";

function metrics(id: string, over: Partial<DlMetrics> = {}): DlMetrics {
  return {
    id,
    title: id,
    progress: 0,
    done: false,
    speed: "0 B/s",
    speedBytes: 0,
    diskSpeed: "0 B/s",
    diskBytes: 0,
    eta: "Calculating…",
    downloadedBytes: 0,
    totalBytes: 0,
    phase: "starting",
    ...over,
  };
}

beforeEach(() => {
  S.dlMetrics = new Map();
  S.activeDlMetrics = null;
  S.dlQueueStatus = { isPaused: false, queue: [] };
  S.gogDlPaused = false;
  S.speedHistory = new Array(60).fill(0);
  S.diskHistory = new Array(60).fill(0);
  S.peakNetSpeedBytes = 0;
});

describe("launcher download metrics across stores", () => {
  it("keeps the first live transfer featured when another store starts", () => {
    const wolf = beginDlTransfer(
      metrics("9169", { title: "The Wolf Among Us Remastered", progress: 12, totalBytes: 3_735_069_655 }),
    );
    S.speedHistory[3] = 120;
    S.peakNetSpeedBytes = 999;

    const dogs = beginDlTransfer(
      metrics("gog::1741843789", { title: "Sleeping Dogs", totalBytes: 17_000_000_000 }),
    );

    expect(S.activeDlMetrics).toBe(wolf);
    expect(dlMetricsOf("gog::1741843789")).toBe(dogs);
    expect(liveDlTransfers().map((m) => m.id)).toEqual(["9169", "gog::1741843789"]);
    // Starting a second store must not wipe the featured transfer's chart.
    expect(S.peakNetSpeedBytes).toBe(999);
    expect(S.speedHistory[3]).toBe(120);
  });

  it("promotes the next live transfer when the featured one ends", () => {
    beginDlTransfer(metrics("9169"));
    const dogs = beginDlTransfer(metrics("gog::1741843789"));
    S.speedHistory.fill(5);
    S.diskHistory.fill(4);
    S.peakNetSpeedBytes = 500;

    endDlTransfer("9169");

    expect(S.activeDlMetrics).toBe(dogs);
    expect(S.speedHistory.every((value) => value === 0)).toBe(true);
    expect(S.diskHistory.every((value) => value === 0)).toBe(true);
    expect(S.peakNetSpeedBytes).toBe(0);
    expect(dlMetricsOf("9169")).toBeUndefined();

    endDlTransfer("gog::1741843789");
    expect(S.activeDlMetrics).toBeNull();
    expect(liveDlTransfers()).toHaveLength(0);
  });

  it("ending a secondary transfer leaves the featured transfer and its chart alone", () => {
    const wolf = beginDlTransfer(metrics("9169"));
    beginDlTransfer(metrics("gog::1741843789"));
    S.peakNetSpeedBytes = 321;
    S.speedHistory[10] = 42;

    endDlTransfer("gog::1741843789");

    expect(S.activeDlMetrics).toBe(wolf);
    expect(S.peakNetSpeedBytes).toBe(321);
    expect(S.speedHistory[10]).toBe(42);
    expect(liveDlTransfers().map((m) => m.id)).toEqual(["9169"]);
  });

  it("replacing the featured transfer points the card at the new metrics", () => {
    const first = beginDlTransfer(metrics("9169", { progress: 40 }));
    const retry = beginDlTransfer(metrics("9169", { progress: 0 }));
    expect(S.activeDlMetrics).toBe(retry);
    expect(S.activeDlMetrics).not.toBe(first);
    expect(liveDlTransfers()).toHaveLength(1);
  });

  it("reads the paused state from each transfer's own store slot", () => {
    S.dlQueueStatus.isPaused = true;
    expect(dlTransferPaused("9169")).toBe(true);
    expect(dlTransferPaused("gog::1741843789")).toBe(false);
    expect(dlTransferPaused("amazon::abc")).toBe(false);

    S.dlQueueStatus.isPaused = false;
    S.gogDlPaused = true;
    expect(dlTransferPaused("9169")).toBe(false);
    expect(dlTransferPaused("gog::1741843789")).toBe(true);
  });

  it("treats finished metrics as not live", () => {
    expect(dlTransferLive(null)).toBe(false);
    expect(dlTransferLive(metrics("9169", { done: true }))).toBe(false);
    expect(dlTransferLive(metrics("9169"))).toBe(true);
  });
});
