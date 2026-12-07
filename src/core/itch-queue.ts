/**
 * In-memory queue for itch.io installs.
 *
 * butlerd serializes installs in the backend; a second request waits here so
 * the card and the Downloads page can show it as queued instead of appearing
 * to do nothing. The queue is intentionally session-only: a restart drops it,
 * like the unstarted part of any other in-app transfer.
 */

export interface QueuedItchInstall {
  id: number;
  update: boolean;
  /** A repair runs the same butlerd job without the update flag. */
  repair: boolean;
}

const queue: QueuedItchInstall[] = [];

/** Installs waiting behind the active itch.io transfer, oldest first. */
export function itchQueuedInstalls(): readonly QueuedItchInstall[] {
  return queue;
}

export function itchQueuedCount(): number {
  return queue.length;
}

/** True when the same game is already waiting; a second click must not add it twice. */
export function hasItchQueued(id: number): boolean {
  return queue.some((entry) => entry.id === id);
}

export function queueItchInstall(id: number, update: boolean, repair = false): void {
  if (hasItchQueued(id)) return;
  queue.push({ id, update, repair });
}

export function removeItchQueuedId(id: number): boolean {
  const index = queue.findIndex((entry) => entry.id === id);
  if (index < 0) return false;
  queue.splice(index, 1);
  return true;
}

/** Removes and returns the next install to try. */
export function shiftItchQueued(): QueuedItchInstall | undefined {
  return queue.shift();
}

/** Drops every waiting install, e.g. when the account changes. */
export function clearItchQueue(): void {
  queue.length = 0;
}
