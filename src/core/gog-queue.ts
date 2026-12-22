/**
 * In-memory queue for GOG installs.
 *
 * gogdl owns one transfer slot in the backend. A second request made while
 * another GOG game is downloading is kept here and started when that transfer
 * ends; the queue survives a restart (localStorage), while every interrupted
 * transfer keeps its own record on disk.
 */

import { gogInstallGame } from "../gog";
import { scheduleRender } from "./render";
import { toast } from "./toast";
import { t } from "../i18n";

export interface GogQueuedInstall {
  appName: string;
  installPath?: string;
  language?: string;
  withDlcs?: boolean;
  dlcIds?: string[];
}

const STORAGE_KEY = "efxlve-gog-install-queue";

function loadQueue(): GogQueuedInstall[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is GogQueuedInstall => Boolean(entry && typeof entry === "object" && typeof (entry as GogQueuedInstall).appName === "string"))
      .slice(0, 20);
  } catch {
    return [];
  }
}

const queue: GogQueuedInstall[] = loadQueue();
let advancing = false;

function saveQueue(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // Storage is optional; the active transfer still has its own record.
  }
}

/** Drops every waiting install, e.g. when the account changes. */
export function clearGogQueue(): void {
  queue.length = 0;
  saveQueue();
}

export function gogQueuedInstalls(): readonly GogQueuedInstall[] {
  return queue;
}

/** True when this game is already waiting behind the active GOG transfer. */
export function hasGogQueued(appName: string): boolean {
  return queue.some((entry) => entry.appName === appName);
}

export function removeGogQueuedInstall(index: number): void {
  if (index >= 0 && index < queue.length) {
    queue.splice(index, 1);
    saveQueue();
  }
}

function isBusyError(error: unknown): boolean {
  return String(error).includes("anotherActive");
}

/**
 * Starts a GOG install, or holds it when the single slot is taken. Re-throws
 * every other error so the caller can show its normal message.
 */
export async function gogInstallOrQueue(
  appName: string,
  installPath?: string,
  language?: string,
  options?: { withDlcs?: boolean; dlcIds?: string[] },
): Promise<"started" | "queued"> {
  try {
    await gogInstallGame(appName, installPath, language, options);
    return "started";
  } catch (error) {
    if (!isBusyError(error)) throw error;
    if (!queue.some((entry) => entry.appName === appName)) {
      queue.push({
        appName,
        installPath,
        language,
        withDlcs: options?.withDlcs,
        dlcIds: options?.dlcIds,
      });
      saveQueue();
    }
    toast(t("dl.queuedActive"), "");
    scheduleRender();
    // The active transfer may have finished while this request was in flight;
    // the normal done/error event also calls this, and a double call is a no-op.
    window.setTimeout(() => void advanceGogQueue(), 3_000);
    return "queued";
  }
}

/** Starts the next queued game once the backend slot is free. */
export async function advanceGogQueue(): Promise<void> {
  if (advancing || queue.length === 0) return;
  advancing = true;
  try {
    while (queue.length > 0) {
      const next = queue[0];
      try {
        await gogInstallGame(next.appName, next.installPath, next.language, {
          withDlcs: next.withDlcs,
          dlcIds: next.dlcIds,
        });
        queue.shift();
        saveQueue();
        scheduleRender();
        return;
      } catch (error) {
        if (isBusyError(error)) {
          // The active transfer's own done/failed/cancelled event advances the
          // queue; polling here would hammer the command for its whole run.
          return;
        }
        // A broken queued request must not block the rest of the queue.
        queue.shift();
        saveQueue();
        toast(t("dl.downloadFailed", { msg: String(error) }), "err");
        scheduleRender();
      }
    }
  } finally {
    advancing = false;
  }
}
