/**
 * Grid previews the WebView built for formats the backend cannot read, kept so
 * a restart can paint the Media Studio without asking the backend for every
 * original again.
 *
 * Only data URLs are stored; the listing itself keeps file metadata and local
 * preview paths. The cache is capped below the localStorage quota and dropped
 * after a week. A page that never generated previews simply has no entry.
 */

import { S } from "./state";

export const SHOT_PREVIEW_CACHE_KEY = "efxlve-shot-previews-v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Leave room for the profile, summaries and settings snapshots. */
const MAX_BYTES = 3_800_000;
const SAVE_DELAY_MS = 1500;

interface StoredPreviews {
  savedAt: number;
  previews: Array<[string, string]>;
}

let saveTimer = 0;

export function loadShotPreviewCache(now = Date.now()): void {
  try {
    const raw = localStorage.getItem(SHOT_PREVIEW_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<StoredPreviews>;
    if (
      typeof parsed.savedAt !== "number" ||
      now - parsed.savedAt > MAX_AGE_MS ||
      !Array.isArray(parsed.previews)
    ) {
      localStorage.removeItem(SHOT_PREVIEW_CACHE_KEY);
      return;
    }
    for (const entry of parsed.previews) {
      if (
        Array.isArray(entry) &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        entry[1].startsWith("data:image/")
      ) {
        S.screenshotPreviewSrc.set(entry[0], entry[1]);
      }
    }
  } catch {
    try {
      localStorage.removeItem(SHOT_PREVIEW_CACHE_KEY);
    } catch {
      // Storage is optional.
    }
  }
}

export function saveShotPreviewCache(now = Date.now()): void {
  if (S.screenshotPreviewSrc.size === 0) {
    try {
      localStorage.removeItem(SHOT_PREVIEW_CACHE_KEY);
    } catch {
      // Storage is optional.
    }
    return;
  }
  try {
    const previews: Array<[string, string]> = [];
    let bytes = 0;
    for (const entry of S.screenshotPreviewSrc) {
      const [path, dataUrl] = entry;
      if (!dataUrl.startsWith("data:image/")) continue;
      // A single huge preview can exceed the budget on its own.
      if (dataUrl.length > MAX_BYTES / 4) continue;
      if (bytes + dataUrl.length + path.length > MAX_BYTES) break;
      previews.push(entry);
      bytes += dataUrl.length + path.length;
    }
    if (previews.length === 0) return;
    localStorage.setItem(
      SHOT_PREVIEW_CACHE_KEY,
      JSON.stringify({ savedAt: now, previews } satisfies StoredPreviews),
    );
  } catch {
    // Quota: the next scan still produces previews, they just are not persisted.
  }
}

/** Debounced save after a hydration pass writes several previews. */
export function scheduleShotPreviewCacheSave(): void {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = 0;
    saveShotPreviewCache();
  }, SAVE_DELAY_MS);
}

export function forgetShotPreview(filePath: string): void {
  if (!S.screenshotPreviewSrc.delete(filePath)) return;
  scheduleShotPreviewCacheSave();
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    saveShotPreviewCache();
  });
}
