/**
 * Pure presets and formatting for the sidebar mini-player sleep timer.
 */

export const SLEEP_TIMER_STEPS = [0, 15, 30, 45, 60] as const;

export type SleepTimerMinutes = (typeof SLEEP_TIMER_STEPS)[number];

/** Cycles Off -> 15m -> 30m -> 45m -> 60m -> Off. */
export function nextSleepTimerMinutes(currentMins: number): SleepTimerMinutes {
  const effective = currentMins > 0 ? Math.ceil(currentMins) : 0;
  for (const step of SLEEP_TIMER_STEPS) {
    if (step > effective) return step;
  }
  return 0;
}

/** Compact tabular countdown label (`15m`, `4:32`, `0:45`). */
export function formatSleepBadge(remainingMs: number): string {
  const secs = Math.max(0, Math.ceil(remainingMs / 1000));
  if (secs <= 0) return "";
  if (secs >= 600) {
    return `${Math.ceil(secs / 60)}m`;
  }
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
