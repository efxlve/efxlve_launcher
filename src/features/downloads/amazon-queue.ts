/**
 * In-memory queue for Amazon installs.
 *
 * Nile owns one transfer slot in the backend. A second install requested while
 * another Amazon game is downloading is kept here and started when that
 * transfer ends; the queue survives a restart so a pending game is not lost
 * just because the window closed.
 */

import { nileInstall } from "../../nile";

/** One Amazon install waiting for Nile's single transfer slot. */
export interface QueuedAmazonInstall {
  id: string;
  basePath: string | null;
  workers: number;
}

const STORAGE_KEY = "efxlve-amazon-install-queue";

function loadQueue(): QueuedAmazonInstall[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is QueuedAmazonInstall =>
        Boolean(entry && typeof entry === "object" && typeof (entry as QueuedAmazonInstall).id === "string"))
      .map((entry) => ({
        id: entry.id,
        basePath: typeof entry.basePath === "string" ? entry.basePath : null,
        workers: Number.isFinite(entry.workers) ? entry.workers : 8,
      }))
      .slice(0, 20);
  } catch {
    return [];
  }
}

const queue: QueuedAmazonInstall[] = loadQueue();

function saveQueue(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // Storage is optional; the live transfer still reports its own progress.
  }
}

/** Installs waiting behind the active Amazon transfer, oldest first. */
export function amazonQueuedInstalls(): readonly QueuedAmazonInstall[] {
  return queue;
}

export function removeAmazonQueuedInstall(index: number): void {
  if (index >= 0 && index < queue.length) {
    queue.splice(index, 1);
    saveQueue();
  }
}

/** Drops one game from the queue by id; a direct start owns it now. */
export function removeAmazonQueuedId(id: string): void {
  const index = queue.findIndex((entry) => entry.id === id);
  if (index >= 0) removeAmazonQueuedInstall(index);
}

/** Drops every waiting install, e.g. when the account changes. */
export function clearAmazonQueue(): void {
  queue.length = 0;
  saveQueue();
}

/** Removes and returns the next install to try. */
export function shiftAmazonQueued(): QueuedAmazonInstall | undefined {
  const next = queue.shift();
  if (next) saveQueue();
  return next;
}

/** True when the same game is already waiting; a second click must not add it twice. */
export function hasAmazonQueued(id: string): boolean {
  return queue.some((entry) => entry.id === id);
}

function isBusyDownload(error: unknown): boolean {
  return String(error).includes("anotherActive");
}

/**
 * Starts one install, or parks it when Nile already runs another transfer.
 * Re-throws every other error so the caller can show its normal message.
 */
export async function startAmazonOrQueue(
  id: string,
  basePath: string | null,
  workers: number,
): Promise<"started" | "queued"> {
  try {
    await nileInstall(id, basePath, workers);
    // A direct start of a game that was already waiting must not run twice.
    removeAmazonQueuedId(id);
    return "started";
  } catch (error) {
    if (!isBusyDownload(error)) throw error;
    if (!hasAmazonQueued(id)) {
      queue.push({ id, basePath, workers });
      saveQueue();
    }
    return "queued";
  }
}
