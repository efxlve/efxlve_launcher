/**
 * Last media listing, kept so the Media Studio paints from disk before the
 * scanner walks the screenshot folders again.
 *
 * Only metadata is stored: preview data URLs are large and can be rebuilt from
 * the file, so they are stripped on save. A stale file is ignored; the page
 * refreshes in the background and replaces the listing.
 */

import type { ClipItem, GameScreenshotItem } from "../epic-commands";

export const MEDIA_CACHE_KEY = "efxlve-media-cache-v1";
/** The listing is a hint, not a source of truth: drop it after a week. */
export const MEDIA_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Paint from the listing and rescan in the background after this. */
export const MEDIA_CACHE_FRESH_MS = 5 * 60 * 1000;

interface StoredMedia {
  savedAt: number;
  shots: GameScreenshotItem[];
  clips: ClipItem[];
}

export interface MediaCache {
  savedAt: number;
  shots: GameScreenshotItem[];
  clips: ClipItem[];
}

function isShot(value: unknown): value is GameScreenshotItem {
  if (!value || typeof value !== "object") return false;
  const shot = value as Partial<GameScreenshotItem>;
  return (
    typeof shot.id === "string" &&
    typeof shot.file_path === "string" &&
    typeof shot.file_name === "string" &&
    typeof shot.date_str === "string" &&
    typeof shot.timestamp === "number" &&
    typeof shot.size_bytes === "number" &&
    typeof shot.size_str === "string"
  );
}

function isClip(value: unknown): value is ClipItem {
  if (!value || typeof value !== "object") return false;
  const clip = value as Partial<ClipItem>;
  return (
    typeof clip.path === "string" &&
    typeof clip.name === "string" &&
    typeof clip.sizeBytes === "number" &&
    typeof clip.dateStr === "string" &&
    typeof clip.seconds === "number"
  );
}

export function clearMediaCache(): void {
  try {
    localStorage.removeItem(MEDIA_CACHE_KEY);
  } catch {
    // Storage is optional.
  }
}

/** Reads the last listing; null when absent, stale or malformed. */
export function loadMediaCache(now = Date.now()): MediaCache | null {
  try {
    const raw = localStorage.getItem(MEDIA_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredMedia>;
    if (
      typeof parsed.savedAt !== "number" ||
      now - parsed.savedAt > MEDIA_CACHE_MAX_AGE_MS
    ) {
      clearMediaCache();
      return null;
    }
    const shots = Array.isArray(parsed.shots) ? parsed.shots.filter(isShot) : [];
    const clips = Array.isArray(parsed.clips) ? parsed.clips.filter(isClip) : [];
    if (shots.length === 0 && clips.length === 0) return null;
    return { savedAt: parsed.savedAt, shots, clips };
  } catch {
    return null;
  }
}

/** Persists the listing without the preview payloads. */
export function saveMediaCache(
  shots: GameScreenshotItem[],
  clips: ClipItem[],
  now = Date.now(),
): void {
  try {
    const slim = shots.map((shot) => ({
      ...shot,
      data_url: "",
      full_data_url: "",
    }));
    localStorage.setItem(
      MEDIA_CACHE_KEY,
      JSON.stringify({ savedAt: now, shots: slim, clips } satisfies StoredMedia),
    );
  } catch {
    // Quota or private storage: the disk scan still fills the page.
  }
}
