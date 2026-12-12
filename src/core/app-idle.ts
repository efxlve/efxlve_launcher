/**
 * Idle auto-discard setting shared by Settings, the Apps Hub and the Rust
 * reaper. It lives in `core` so Settings does not have to import the Apps
 * action module (which imports the navigation module that imports Settings).
 */

import { APP_IDLE_DISCARD_KEY } from "./constants";

/** Allowed auto-unload durations (minutes); 0 disables automatic unloading. */
export const APP_IDLE_DISCARD_OPTIONS = [0, 10, 20, 45, 60] as const;

export const DEFAULT_APP_IDLE_DISCARD_MINS = 20;

/** Stored timeout, repaired to the Rust-side limit (240 minutes). */
export function savedAppIdleDiscardMins(): number {
  try {
    const raw = localStorage.getItem(APP_IDLE_DISCARD_KEY);
    if (raw === null) return DEFAULT_APP_IDLE_DISCARD_MINS;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 240) {
      return Math.round(parsed);
    }
  } catch {
    // Fall back to the default.
  }
  return DEFAULT_APP_IDLE_DISCARD_MINS;
}

export function saveAppIdleDiscardMins(mins: number): number {
  const clamped = Math.max(0, Math.min(240, Math.round(mins)));
  try {
    localStorage.setItem(APP_IDLE_DISCARD_KEY, String(clamped));
  } catch {
    // Storage is best-effort; the Rust reaper still receives the value.
  }
  return clamped;
}
