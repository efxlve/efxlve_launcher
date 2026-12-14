/**
 * App page visibility.
 *
 * Both the launcher shell and the in-game overlay read these flags, so turning
 * an app off hides it everywhere. Discord Rich Presence is a separate feature
 * and is not affected.
 */

import { gameTitleKey } from "../epic-model";
import {
  OVERLAY_ANTI_CHEAT_OVERRIDE_KEY,
  OVERLAY_DISABLED_KEY,
  OVERLAY_ENABLED_KEY,
  OVERLAY_HOTKEY_KEY,
  SHOW_APPLE_MUSIC_KEY,
  SHOW_APPLE_TV_KEY,
  SHOW_CRUNCHYROLL_KEY,
  SHOW_DEEZER_KEY,
  SHOW_DISCORD_KEY,
  SHOW_DISNEY_PLUS_KEY,
  SHOW_GEFORCE_NOW_KEY,
  SHOW_HBO_MAX_KEY,
  SHOW_HLTB_KEY,
  SHOW_KICK_KEY,
  SHOW_MINI_PLAYER_KEY,
  SHOW_NETFLIX_KEY,
  SHOW_NEXUSMODS_KEY,
  SHOW_NOTES_SIDEBAR_KEY,
  SHOW_PCGAMINGWIKI_KEY,
  SHOW_PLEX_KEY,
  SHOW_PRIME_VIDEO_KEY,
  SHOW_REDDIT_KEY,
  SHOW_SCREENSHOTS_SIDEBAR_KEY,
  SHOW_SOUNDCLOUD_KEY,
  SHOW_SPOTIFY_KEY,
  SHOW_STEAMDB_KEY,
  SHOW_TELEGRAM_KEY,
  SHOW_TIDAL_KEY,
  SHOW_TWITCH_KEY,
  SHOW_WHATSAPP_KEY,
  SHOW_XBOX_CLOUD_KEY,
  SHOW_X_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
} from "./constants";
import type { WebAppId } from "./apps";
import { customWebAppById, isCustomWebAppId, loadCustomWebApps } from "./custom-web-apps";
import type { View } from "./types";

/** Player sources, in the default tab order. */
export type MediaSource = "spotify" | "ytmusic" | "youtube";

export const MEDIA_SOURCES: readonly MediaSource[] = ["spotify", "ytmusic", "youtube"];

/** The source a media page shows, or null on every other page. */
export function mediaSourceOfView(view: View): MediaSource | null {
  if (view === "spotify" || view === "ytmusic" || view === "youtube") return view;
  return null;
}

const WEB_APP_VISIBILITY_KEYS: Record<WebAppId, string> = {
  applemusic: SHOW_APPLE_MUSIC_KEY,
  twitch: SHOW_TWITCH_KEY,
  kick: SHOW_KICK_KEY,
  netflix: SHOW_NETFLIX_KEY,
  primevideo: SHOW_PRIME_VIDEO_KEY,
  disneyplus: SHOW_DISNEY_PLUS_KEY,
  hbomax: SHOW_HBO_MAX_KEY,
  crunchyroll: SHOW_CRUNCHYROLL_KEY,
  appletv: SHOW_APPLE_TV_KEY,
  plex: SHOW_PLEX_KEY,
  soundcloud: SHOW_SOUNDCLOUD_KEY,
  tidal: SHOW_TIDAL_KEY,
  deezer: SHOW_DEEZER_KEY,
  whatsapp: SHOW_WHATSAPP_KEY,
  telegram: SHOW_TELEGRAM_KEY,
  x: SHOW_X_KEY,
  reddit: SHOW_REDDIT_KEY,
  geforcenow: SHOW_GEFORCE_NOW_KEY,
  xboxcloud: SHOW_XBOX_CLOUD_KEY,
  steamdb: SHOW_STEAMDB_KEY,
  hltb: SHOW_HLTB_KEY,
  pcgamingwiki: SHOW_PCGAMINGWIKI_KEY,
  nexusmods: SHOW_NEXUSMODS_KEY,
};

export function webAppVisibilityKey(app: WebAppId): string {
  return WEB_APP_VISIBILITY_KEYS[app];
}

/** True on one of the built-in or custom embedded web app pages. */
export function isWebAppView(view: View): boolean {
  return (
    view in WEB_APP_VISIBILITY_KEYS ||
    (isCustomWebAppId(view) && Boolean(customWebAppById(view)))
  );
}

/** True when the view is painted by a native child webview rather than the main DOM. */
export function isEmbeddedChildView(view: View): boolean {
  return (
    view === "store" ||
    view === "discord" ||
    mediaSourceOfView(view) !== null ||
    isWebAppView(view)
  );
}

/** Whether an embedded web app still has a tile in the shelf. */
export function webAppPageVisible(app: WebAppId): boolean {
  return localStorage.getItem(WEB_APP_VISIBILITY_KEYS[app]) !== "false";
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

/** True when the source still has a page in the app shelf. */
export function mediaPageVisible(source: MediaSource): boolean {
  if (source === "spotify") return spotifyPageVisible();
  if (source === "ytmusic") return youtubeMusicPageVisible();
  return youtubePageVisible();
}

/** At least one media or embedded web app is on. */
export function anyMediaPageVisible(): boolean {
  return (
    spotifyPageVisible() ||
    youtubeMusicPageVisible() ||
    youtubePageVisible() ||
    Object.values(WEB_APP_VISIBILITY_KEYS).some(
      (key) => localStorage.getItem(key) !== "false",
    ) ||
    loadCustomWebApps().length > 0
  );
}

/** Enabled services in the fixed tab order. */
export function visibleMediaSources(): MediaSource[] {
  return MEDIA_SOURCES.filter(mediaPageVisible);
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

/** True for one key name in the shared hotkey vocabulary. */
export function isValidHotkeyKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    HOTKEY_KEYS.has(normalized) ||
    /^[a-z0-9]$/.test(normalized) ||
    /^f([1-9]|1[0-9]|2[0-4])$/.test(normalized)
  );
}

/** True for a spec the backend also accepts: a modifier plus one key. */
export function isValidHotkey(spec: string): boolean {
  const parts = spec.toLowerCase().split("+").filter(Boolean);
  if (parts.length < 2) return false;
  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);
  if (!modifiers.length || modifiers.some((mod) => !(HOTKEY_MODIFIERS as readonly string[]).includes(mod))) return false;
  return isValidHotkeyKey(key);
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

/** Notes is an opt-in app; off unless the user asked for it. The page itself
 * stays reachable from Settings > Notes either way. */
export function notesSidebarVisible(): boolean {
  return localStorage.getItem(SHOW_NOTES_SIDEBAR_KEY) === "true";
}

/** Screenshots is an opt-in app, like Notes. */
export function screenshotsSidebarVisible(): boolean {
  return localStorage.getItem(SHOW_SCREENSHOTS_SIDEBAR_KEY) === "true";
}
