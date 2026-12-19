/**
 * Download badge arithmetic shared by the sidebar and the Full Screen top bar.
 *
 * Downloads and waiting game updates are different things: a count of one on
 * the Downloads entry should not look like a transfer when nothing is moving.
 */

import { pendingGameUpdates } from "./selectors";
import { S } from "./state";
import { amazonQueuedInstalls } from "./amazon-queue";
import { gogQueuedInstalls } from "./gog-queue";
import { itchQueuedCount } from "./itch-queue";

export interface DownloadBadgeCounts {
  /** Downloads currently moving. */
  active: number;
  /** Games waiting behind the active download. */
  queued: number;
  /** Steam client downloads in progress. */
  steam: number;
  /** Installed games with a newer build waiting. */
  updates: number;
  /** Active + queued + Steam; the number the sidebar badge shows as downloads. */
  downloads: number;
  /** Downloads plus updates. */
  total: number;
}

/** Last pending-update total. Byte progress does not rescan the library. */
let lastPendingUpdates = -1;

export function downloadBadgeCounts(scope: "full" | "progress" = "full"): DownloadBadgeCounts {
  let active = 0;
  // `S.downloads` holds queued installs too; the queue length is added below,
  // so counting those here showed two badges for one queued game.
  const queuedIds = new Set(S.dlQueueStatus.queue);
  for (const [id, d] of S.downloads) {
    if (!d.done && !queuedIds.has(id)) active++;
  }
  let steam = 0;
  for (const g of S.steamGames) if (g.downloading) steam++;
  let itch = 0;
  for (const progress of S.itchProgress.values()) if (!progress.done) itch++;
  const ubisoft = S.ubiDirectInstalling.size;
  const steamDirect = S.steamDirectInstalling.size;
  // EA content installs run in the launcher but never enter `S.downloads`.
  const eaContent = S.eaContentInstalling.size;
  // Rockstar, Battle.net and Xbox direct CDN jobs also stream in the launcher.
  const companionDirect = S.companionDirectActive.size;
  if (scope === "full" || lastPendingUpdates < 0) lastPendingUpdates = pendingGameUpdates().length;
  // Every store's waiting queue counts beside the active transfers.
  const queued = S.dlQueueStatus.queue.length + gogQueuedInstalls().length + amazonQueuedInstalls().length;
  const downloads = active + queued + steam + itch + itchQueuedCount() + ubisoft + steamDirect + eaContent + companionDirect;
  return {
    active,
    queued,
    steam,
    updates: lastPendingUpdates,
    downloads,
    total: downloads + lastPendingUpdates,
  };
}
