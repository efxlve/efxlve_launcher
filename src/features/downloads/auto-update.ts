/**
 * Scheduled automatic updates.
 *
 * Uses a single precisely-timed `setTimeout` for the next occurrence of the
 * configured time (no idle polling). When it fires, every pending update is
 * queued and the timer is rescheduled for the following day. Runs only while
 * the launcher is open (the tray keeps it alive in the background).
 */

import { epicInstall } from "../../core/epic-actions";
import { delegateClientAction, delegateEnabled } from "../../core/client-delegation";
import { epicAutoUpdateDisabled } from "../../epic";
import { gogInstallOrQueue } from "../../core/gog-queue";
import { installAmazonGame } from "../auth/amazon-auth-actions";
import { installItchGame } from "../auth/itch-auth-actions";
import { updateBadge } from "../../core/nav";
import { S } from "../../core/state";
import { t } from "../../i18n";
import { launcherTransfersBusy } from "./finish-action";
import { pushNotification } from "../notifications/notifications";

let timer: number | null = null;

/** Milliseconds until the next HH:MM occurrence, or -1 when the time is invalid. */
function msUntilNext(time: string): number {
  const [hRaw, mRaw] = time.split(":");
  const h = parseInt(hRaw, 10);
  const m = parseInt(mRaw, 10);
  if (Number.isNaN(h) || Number.isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return -1;
  const now = new Date();
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** (Re)schedules the next automatic update run. */
export function scheduleAutoUpdate(): void {
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  if (!S.autoUpdateEnabled) return;
  const ms = msUntilNext(S.autoUpdateTime);
  if (ms < 0) return;
  timer = window.setTimeout(() => {
    void runAutoUpdate();
    scheduleAutoUpdate();
  }, ms);
}

/** Queues every pending update (skips while a download is already running). */
async function runAutoUpdate(): Promise<void> {
  // An offline pass would only fail every store CLI and toast once per game.
  if (S.offlineMode) return;
  // Every store, queue and launcher-owned copy counts: starting a second pass
  // while another store still downloads would share the line and race slots.
  if (launcherTransfersBusy()) return;
  // Manage > Automatic Updates is per game. The backend keeps the switch for
  // every store, so one read covers Epic, GOG, Amazon and itch.io.
  const disabled = new Set(await epicAutoUpdateDisabled().catch(() => [] as string[]));
  // A cleared update indicator is the user's "not this one": the scheduled
  // pass must respect it, or the bell button does nothing at 03:00.
  const epicUpdates = [...S.availableUpdates.values()].filter(
    (u) => !S.ignoredUpdates.has(u.appName) && !disabled.has(u.appName),
  );
  const gogUpdates = S.gogSummaries.filter(
    (g) => g.installed && g.updateAvailable && !S.ignoredUpdates.has(g.key) && !disabled.has(g.key),
  );
  const amazonUpdates = S.amazonSummaries.filter(
    (g) => g.installed && g.updateAvailable && !S.ignoredUpdates.has(g.key) && !disabled.has(g.key),
  );
  const itchUpdates = S.itchSummaries.filter(
    (g) => g.installed && g.updateAvailable && !S.ignoredUpdates.has(g.key) && !disabled.has(g.key),
  );
  const n = epicUpdates.length + gogUpdates.length + amazonUpdates.length + itchUpdates.length;
  if (n === 0) return;
  pushNotification({ kind: "info", title: t("sched.starting", { n }) });
  for (const u of epicUpdates) {
    try {
      await epicInstall(u.appName, undefined, { auto: true });
    } catch {
      // Queue conflicts (another active download) are expected and harmless.
    }
  }
  for (const g of gogUpdates) {
    try {
      // A Galaxy-owned copy updates through Galaxy; do not start a second
      // download behind its back.
      if (delegateEnabled("gog") && (await delegateClientAction("gog", g.id, "check"))) {
        continue;
      }
      // Reuse the recorded folder: without it gogdl falls back to the default
      // root and overwrites the install record with a second copy.
      await gogInstallOrQueue(`gog::${g.id}`, g.installPath ?? undefined);
      updateBadge("progress");
    } catch {
      /* same: another active download is expected */
    }
  }
  for (const g of amazonUpdates) {
    try {
      // An Amazon Games App copy updates through the app.
      if (delegateEnabled("amazon") && (await delegateClientAction("amazon", g.id, "check"))) {
        continue;
      }
      await installAmazonGame(g.id);
    } catch {
      /* same: another active download is expected */
    }
  }
  for (const g of itchUpdates) {
    try {
      await installItchGame(Number(g.id), true);
    } catch {
      /* same: another active download is expected */
    }
  }
}

/** Called once at startup. */
export function initAutoUpdate(): void {
  scheduleAutoUpdate();
}
