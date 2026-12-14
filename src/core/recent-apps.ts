/**
 * Recently opened app destinations for the console shelves.
 *
 * Stored as app ids, newest first. Unknown or switched-off apps are filtered
 * at read time, so the shelf never points at a removed custom app.
 */

import { appFor, appAvailable, type AppId, type AppDef } from "./apps";
import { RECENT_APPS_KEY } from "./constants";

const MAX_RECENT_APPS = 8;

function readRaw(): AppId[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_APPS_KEY) || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: AppId[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string" || seen.has(entry)) continue;
      if (!appFor(entry)) continue;
      seen.add(entry);
      out.push(entry as AppId);
      if (out.length >= MAX_RECENT_APPS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** Recently opened apps that are still available, newest first. */
export function recentApps(): AppDef[] {
  const out: AppDef[] = [];
  for (const id of readRaw()) {
    const app = appFor(id);
    if (!app || !appAvailable(app)) continue;
    out.push(app);
  }
  return out;
}

/** Moves an app to the front of the recent shelf. */
export function rememberRecentApp(id: AppId): void {
  const next = [id, ...readRaw().filter((entry) => entry !== id)].slice(0, MAX_RECENT_APPS);
  try {
    localStorage.setItem(RECENT_APPS_KEY, JSON.stringify(next));
  } catch {
    // Storage is best-effort; the live session still navigates.
  }
}
