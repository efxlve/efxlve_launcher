/**
 * Live metrics for launcher-owned downloads (Epic, GOG and Amazon).
 *
 * Every store owns its own backend transfer slot, so two stores can download
 * at the same time. Metrics therefore live in a map keyed by the composite
 * game id instead of one shared slot. `S.activeDlMetrics` remains the featured
 * transfer shown in the big Downloads card; the other live transfers render as
 * rows and must never replace the featured transfer's numbers.
 */

import { S } from "./state";
import type { DlMetrics } from "./types";

/** True when the metrics belong to a transfer that is still running. */
export function dlTransferLive(metrics: DlMetrics | null | undefined): metrics is DlMetrics {
  return Boolean(metrics && !metrics.done);
}

/** Live metrics for one launcher-owned transfer, or undefined when idle. */
export function dlMetricsOf(id: string): DlMetrics | undefined {
  return S.dlMetrics.get(id);
}

/** Every live launcher-owned transfer, in the order they were started. */
export function liveDlTransfers(): DlMetrics[] {
  return [...S.dlMetrics.values()].filter((metrics) => !metrics.done);
}

/** True when this transfer's store slot is currently paused. */
export function dlTransferPaused(id: string): boolean {
  // Nile has no pause control.
  if (id.startsWith("amazon::")) return false;
  return id.startsWith("gog::") ? S.gogDlPaused : S.dlQueueStatus.isPaused;
}

/**
 * Registers a transfer that is starting. The first live transfer owns the
 * featured card; a transfer started from another store while one is already
 * running waits as a row and never replaces the featured metrics.
 */
export function beginDlTransfer(metrics: DlMetrics): DlMetrics {
  S.dlMetrics.set(metrics.id, metrics);
  const featured = S.activeDlMetrics;
  if (!dlTransferLive(featured) || featured.id === metrics.id || !S.dlMetrics.has(featured.id)) {
    if (featured !== metrics) {
      S.activeDlMetrics = metrics;
      S.peakNetSpeedBytes = 0;
      S.speedHistory.fill(0);
      S.diskHistory.fill(0);
    }
  }
  return metrics;
}

/**
 * Drops live Epic rows whose transfer the backend no longer runs. Legendary
 * owns one slot, so after a reorder-now or a new install the game that used to
 * own the featured card keeps no live metrics even though its last progress
 * line is still stored. Store-prefixed transfers (`gog::`, `amazon::`) belong
 * to other slots and are never touched. Returns released raw Epic ids missing
 * from the queue snapshot: their resume records may still exist on disk.
 *
 * With no active slot, a paused frontend hero is kept so a plain pause still
 * shows its Resume card; only a waiting queue entry or an unpaused stale row
 * is dropped.
 */
export function reconcileEpicActiveDl(
  active: string | null,
  queue: readonly string[],
  paused = false,
): string[] {
  const stale = new Set<string>();
  for (const [id, metrics] of S.dlMetrics) {
    if (!metrics.done && !id.includes("::") && id !== active) stale.add(id);
  }
  for (const [id, dl] of S.downloads) {
    if (!dl.done && !id.includes("::") && id !== active) stale.add(id);
  }
  const released: string[] = [];
  for (const id of stale) {
    const queued = queue.includes(id);
    if (active === null && paused && !queued) continue;
    S.downloads.delete(id);
    endDlTransfer(id);
    if (!queued) released.push(id);
  }
  return released;
}

/**
 * Drops a finished, failed or cancelled transfer. When it owned the featured
 * card, the next live transfer takes over and the chart restarts for it; the
 * histories of a still-running featured transfer stay untouched.
 */
export function endDlTransfer(id: string): DlMetrics | undefined {
  const removed = S.dlMetrics.get(id);
  S.dlMetrics.delete(id);
  if (S.activeDlMetrics?.id === id) {
    const next = liveDlTransfers()[0] ?? null;
    S.activeDlMetrics = next;
    S.peakNetSpeedBytes = 0;
    S.speedHistory.fill(0);
    S.diskHistory.fill(0);
  }
  return removed;
}
