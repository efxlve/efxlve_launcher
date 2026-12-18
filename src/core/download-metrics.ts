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
