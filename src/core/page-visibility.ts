/**
 * Spotify / Discord page visibility.
 *
 * Both the launcher sidebar and the in-game overlay read these flags, so
 * turning a page off hides it everywhere. Discord Rich Presence is a separate
 * feature and is not affected.
 */

import { gameTitleKey } from "../epic-model";
import {
  OVERLAY_ANTI_CHEAT_OVERRIDE_KEY,
  OVERLAY_DISABLED_KEY,
  OVERLAY_ENABLED_KEY,
  OVERLAY_HOTKEY_KEY,
  SHOW_DISCORD_KEY,
  SHOW_MINI_PLAYER_KEY,
  SHOW_NOTES_SIDEBAR_KEY,
  SHOW_SCREENSHOTS_SIDEBAR_KEY,
  SHOW_SPOTIFY_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
  MEDIA_ORDER_KEY,
} from "./constants";

/** Media-center sources, in the default tab order. */
export type MediaSource = "spotify" | "ytmusic" | "youtube";

export const MEDIA_SOURCES: readonly MediaSource[] = ["spotify", "ytmusic", "youtube"];

/** The user's tab order, with missing or unknown entries repaired. */
export function mediaOrder(): MediaSource[] {
  const fallback = [...MEDIA_SOURCES];
  try {
    const raw = localStorage.getItem(MEDIA_ORDER_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return fallback;
    const valid = parsed.filter(
      (entry): entry is MediaSource =>
        typeof entry === "string" && (MEDIA_SOURCES as readonly string[]).includes(entry),
    );
    const unique = [...new Set(valid)];
    return [...unique, ...fallback.filter((source) => !unique.includes(source))];
  } catch {
    return fallback;
  }
}

export function setMediaOrder(order: readonly MediaSource[]): void {
  const unique = [
    ...new Set(order.filter((source) => (MEDIA_SOURCES as readonly string[]).includes(source))),
  ];
  const next = [...unique, ...MEDIA_SOURCES.filter((source) => !unique.includes(source))];
  try {
    localStorage.setItem(MEDIA_ORDER_KEY, JSON.stringify(next));
  } catch {
    // Storage is best-effort; the session order still applies.
  }
}

/** Moves one service one step in the tab order. */
export function moveMediaOrder(source: MediaSource, direction: -1 | 1): void {
  const order = mediaOrder();
  const index = order.indexOf(source);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= order.length) return;
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  setMediaOrder(next);
}

export function spotifyPageVisible(): boolean {
  return localStorage.getItem(SHOW_SPOTIFY_KEY) !== "false";
}

export function youtubeMusicPageVisible(): boolean {
  return localStorage.getItem(SHOW_YTMUSIC_KEY) !== "false";
}

export function youtubePageVisible(): boolean {
  return localStorage.getItem(SHOW_YOUTUBE_KEY) !== "false";
}

/** True when the source still has a tab in the media center. */
export function mediaPageVisible(source: MediaSource): boolean {
  if (source === "spotify") return spotifyPageVisible();
  if (source === "ytmusic") return youtubeMusicPageVisible();
  return youtubePageVisible();
}

/** The media sidebar row exists while at least one service is enabled. */
export function anyMediaPageVisible(): boolean {
  return spotifyPageVisible() || youtubeMusicPageVisible() || youtubePageVisible();
}

/** Enabled services in the user's tab order. */
export function visibleMediaSources(): MediaSource[] {
  return mediaOrder().filter(mediaPageVisible);
}

/** The only enabled service, or null when two or more are on. */
export function singleMediaSource(): MediaSource | null {
  const sources = visibleMediaSources();
  return sources.length === 1 ? sources[0] : null;
}

/** The in-game overlay is on unless the user switched it off. */
export function overlayEnabled(): boolean {
  return localStorage.getItem(OVERLAY_ENABLED_KEY) !== "false";
}

/**
 * Overlay hotkey, as a lowercase spec joined with `+` ("shift+tab",
 * "ctrl+shift+k"). The backend parses the same vocabulary.
 */
const HOTKEY_MODIFIERS = ["ctrl", "alt", "shift"] as const;

const HOTKEY_KEYS = new Set([
  "tab", "enter", "space", "backspace", "insert", "delete", "home", "end",
  "pageup", "pagedown", "left", "up", "right", "down",
  "-", "=", "[", "]", ";", "'", ",", ".", "/", "\\", "`",
]);

export const DEFAULT_OVERLAY_HOTKEY = "shift+tab";

/** True for a spec the backend also accepts: a modifier plus one key. */
export function isValidHotkey(spec: string): boolean {
  const parts = spec.toLowerCase().split("+").filter(Boolean);
  if (parts.length < 2) return false;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  if (!modifiers.length || modifiers.some((mod) => !(HOTKEY_MODIFIERS as readonly string[]).includes(mod))) return false;
  return HOTKEY_KEYS.has(key) || /^[a-z0-9]$/.test(key) || /^f([1-9]|1[0-9]|2[0-4])$/.test(key);
}

export function overlayHotkey(): string {
  const stored = (localStorage.getItem(OVERLAY_HOTKEY_KEY) ?? "").trim().toLowerCase();
  return isValidHotkey(stored) ? stored : DEFAULT_OVERLAY_HOTKEY;
}

/** "Ctrl + Shift + K", for every hint that names the key. */
export function hotkeyLabel(spec: string): string {
  return spec
    .split("+")
    .filter(Boolean)
    .map((part) => {
      if (part === "ctrl") return "Ctrl";
      if (part === "alt") return "Alt";
      if (part === "shift") return "Shift";
      if (part === "pageup") return "Page Up";
      if (part === "pagedown") return "Page Down";
      if (part.length === 1) return part.toUpperCase();
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" + ");
}

export function overlayHotkeyLabel(): string {
  return hotkeyLabel(overlayHotkey());
}

/** Games kept in the overlay's own blocklist ("Disable for this game").
 *
 * The overlay edits this list, so a launcher-side copy is the way back when a
 * block left someone without the panel to undo it from.
 */
export function overlayBlockedGames(): { key: string; title: string }[] {
  try {
    const raw = localStorage.getItem(OVERLAY_DISABLED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .filter((item) => typeof item.key === "string")
      .map((item) => ({
        key: String(item.key),
        title: typeof item.title === "string" && item.title ? item.title : String(item.key),
      }));
  } catch {
    return [];
  }
}

/** Drop one game from the manual overlay blocklist. */
export function clearOverlayBlock(appName: string): void {
  try {
    const raw = localStorage.getItem(OVERLAY_DISABLED_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return;
    const next = parsed.filter((item) =>
      typeof item === "string" ? item !== appName : (item as { key?: string })?.key !== appName,
    );
    localStorage.setItem(OVERLAY_DISABLED_KEY, JSON.stringify(next));
  } catch {
    /* localStorage can be unavailable; the guard stays in place. */
  }
}

/** One game can sit in two stores (R6 on Ubisoft and Epic): the choice follows
 *  the title, so opting in once covers every copy of the same game. */
function antiCheatTitleKey(title: string): string {
  return gameTitleKey(title);
}

/** True when the user accepted the anti-cheat risk for this game. */
export function overlayAntiCheatOverride(appName: string, title = ""): boolean {
  try {
    const raw = localStorage.getItem(OVERLAY_ANTI_CHEAT_OVERRIDE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return false;
    const titleKey = antiCheatTitleKey(title);
    return parsed.includes(appName) || (Boolean(titleKey) && parsed.includes(titleKey));
  } catch {
    return false;
  }
}

/** Remember the user's opt-in or opt-out for one anti-cheat game. */
export function setOverlayAntiCheatOverride(appName: string, enabled: boolean, title = ""): void {
  try {
    const raw = localStorage.getItem(OVERLAY_ANTI_CHEAT_OVERRIDE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    const keys = [appName, antiCheatTitleKey(title)].filter(Boolean);
    const next = enabled
      ? [...new Set([...list, ...keys])]
      : list.filter((item) => !keys.includes(item));
    localStorage.setItem(OVERLAY_ANTI_CHEAT_OVERRIDE_KEY, JSON.stringify(next));
  } catch {
    /* localStorage can be unavailable; the default stays off. */
  }
}

/** The sidebar mini player can be turned off entirely; shown by default. */
export function miniPlayerVisible(): boolean {
  return localStorage.getItem(SHOW_MINI_PLAYER_KEY) !== "false";
}

export function discordPageVisible(): boolean {
  return localStorage.getItem(SHOW_DISCORD_KEY) !== "false";
}

/** The Notes sidebar entry: off unless the user asked for it. The page itself
 * stays reachable from Settings > Notes either way. */
export function notesSidebarVisible(): boolean {
  return localStorage.getItem(SHOW_NOTES_SIDEBAR_KEY) === "true";
}

/** The Screenshots sidebar entry: opt-in, like Notes. */
export function screenshotsSidebarVisible(): boolean {
  return localStorage.getItem(SHOW_SCREENSHOTS_SIDEBAR_KEY) === "true";
}

/** Shows/hides the sidebar entries (and their shared divider). */
export function applySidebarPageVisibility(): void {
  const media = anyMediaPageVisible();
  const discord = discordPageVisible();
  document
    .querySelector<HTMLElement>('#sidebar .sb-item[data-view="music"]')
    ?.classList.toggle("is-hidden", !media);
  document
    .querySelector<HTMLElement>('#sidebar .sb-item[data-app="discord"]')
    ?.classList.toggle("is-hidden", !discord);
  document
    .querySelector<HTMLElement>("#sidebar .sb-divider")
    ?.classList.toggle("is-hidden", !media && !discord);
  document
    .querySelector<HTMLElement>('#sidebar .sb-item[data-view="notes"]')
    ?.classList.toggle("is-hidden", !notesSidebarVisible());
  document
    .querySelector<HTMLElement>('#sidebar .sb-item[data-view="screenshots"]')
    ?.classList.toggle("is-hidden", !screenshotsSidebarVisible());
}
