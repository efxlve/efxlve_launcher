/**
 * User-defined Custom Web Apps (Crunchyroll, Max, Tidal, Deezer, Telegram Web,
 * Xbox Cloud Gaming, SteamDB, HowLongToBeat, or any HTTPS web app).
 *
 * Stored under `efxlve-custom-web-apps` (automatically included in profile
 * sync) and mirrored to the Rust host via `web_app_sync_custom` so every custom
 * app gets isolated child webview hosting, media detection, miniplayer, overlay
 * and Picture-in-Picture support.
 */

import { invoke } from "@tauri-apps/api/core";
import {
  CUSTOM_WEB_APPS_KEY,
  isTauri,
  PINNED_APPS_KEY,
  WEB_APP_URLS_KEY,
} from "./constants";
import type { IconName } from "./icons";

export type CustomWebAppId = `custom:${string}`;

export const MAX_CUSTOM_WEB_APPS = 16;

export interface CustomWebApp {
  id: CustomWebAppId;
  name: string;
  url: string;
  icon: IconName;
  description?: string;
}

export interface CustomWebAppPreset {
  slug: string;
  name: string;
  url: string;
  icon: IconName;
  descKey: string;
}

export const CUSTOM_WEB_APP_ICONS: readonly IconName[] = [
  "globe",
  "video",
  "clapperboard",
  "music",
  "headphones",
  "gamepad-2",
  "users",
  "twitter",
  "sparkles",
  "monitor",
  "mail",
  "clock",
  "star",
  "rocket",
  "terminal",
  "cloud",
];

const ALLOWED_ICON_SET = new Set<string>(CUSTOM_WEB_APP_ICONS);

/** Apps that were previously quick presets and are now first-class built-in Apps. */
const PROMOTED_BUILTINS: ReadonlyArray<{ customId: CustomWebAppId; builtinId: string; host: string }> = [
  { customId: "custom:netflix", builtinId: "netflix", host: "netflix.com" },
  { customId: "custom:primevideo", builtinId: "primevideo", host: "primevideo.com" },
  { customId: "custom:disneyplus", builtinId: "disneyplus", host: "disneyplus.com" },
  { customId: "custom:max", builtinId: "hbomax", host: "max.com" },
  { customId: "custom:hbomax", builtinId: "hbomax", host: "hbomax.com" },
  { customId: "custom:crunchyroll", builtinId: "crunchyroll", host: "crunchyroll.com" },
  { customId: "custom:appletv", builtinId: "appletv", host: "tv.apple.com" },
  { customId: "custom:plex", builtinId: "plex", host: "app.plex.tv" },
  { customId: "custom:soundcloud", builtinId: "soundcloud", host: "soundcloud.com" },
  { customId: "custom:tidal", builtinId: "tidal", host: "listen.tidal.com" },
  { customId: "custom:deezer", builtinId: "deezer", host: "deezer.com" },
  { customId: "custom:whatsapp", builtinId: "whatsapp", host: "web.whatsapp.com" },
  { customId: "custom:telegram", builtinId: "telegram", host: "web.telegram.org" },
  { customId: "custom:x", builtinId: "x", host: "x.com" },
  { customId: "custom:reddit", builtinId: "reddit", host: "reddit.com" },
  { customId: "custom:geforcenow", builtinId: "geforcenow", host: "play.geforcenow.com" },
  { customId: "custom:xboxcloud", builtinId: "xboxcloud", host: "xbox.com" },
  { customId: "custom:steamdb", builtinId: "steamdb", host: "steamdb.info" },
  { customId: "custom:hltb", builtinId: "hltb", host: "howlongtobeat.com" },
  { customId: "custom:pcgamingwiki", builtinId: "pcgamingwiki", host: "pcgamingwiki.com" },
  { customId: "custom:nexusmods", builtinId: "nexusmods", host: "nexusmods.com" },
];

export const CUSTOM_WEB_APP_PRESETS: readonly CustomWebAppPreset[] = [
  {
    slug: "paramountplus",
    name: "Paramount+",
    url: "https://www.paramountplus.com/",
    icon: "clapperboard",
    descKey: "apps.presetParamountPlus",
  },
  {
    slug: "mubi",
    name: "MUBI",
    url: "https://mubi.com/",
    icon: "video",
    descKey: "apps.presetMubi",
  },
  {
    slug: "protondb",
    name: "ProtonDB",
    url: "https://www.protondb.com/",
    icon: "gamepad-2",
    descKey: "apps.presetProtonDb",
  },
  {
    slug: "itad",
    name: "IsThereAnyDeal",
    url: "https://isthereanydeal.com/",
    icon: "star",
    descKey: "apps.presetItad",
  },
  {
    slug: "backloggd",
    name: "Backloggd",
    url: "https://backloggd.com/",
    icon: "clock",
    descKey: "apps.presetBackloggd",
  },
  {
    slug: "bluesky",
    name: "Bluesky",
    url: "https://bsky.app/",
    icon: "twitter",
    descKey: "apps.presetBluesky",
  },
  {
    slug: "chatgpt",
    name: "ChatGPT",
    url: "https://chatgpt.com/",
    icon: "sparkles",
    descKey: "apps.presetChatGpt",
  },
  {
    slug: "notion",
    name: "Notion",
    url: "https://www.notion.so/",
    icon: "monitor",
    descKey: "apps.presetNotion",
  },
];

const CUSTOM_ID_RE = /^custom:[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;

/** Auth/session query values that must not sit in a synced custom-app URL. */
const SENSITIVE_QUERY_KEYS = [
  "access_token",
  "refresh_token",
  "id_token",
  "token",
  "session",
  "auth",
  "key",
  "sig",
  "signature",
  "expires",
];

export function isCustomWebAppId(id: string | null | undefined): id is CustomWebAppId {
  return typeof id === "string" && CUSTOM_ID_RE.test(id);
}

/** Accepts https:// URLs (or bare domains) and returns a clean normalized URL. */
export function normalizeCustomWebAppUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:") return null;
    // Credentials in a URL would be persisted in localStorage and uploaded by
    // profile sync; a custom app must sign in through its own page instead.
    if (url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    if (!host || !host.includes(".") || host.startsWith(".") || host.endsWith(".")) return null;
    url.hash = "";
    for (const key of SENSITIVE_QUERY_KEYS) url.searchParams.delete(key);
    return url.toString();
  } catch {
    return null;
  }
}

export function customWebAppHost(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return host.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function sanitizeIcon(raw: unknown): IconName {
  return typeof raw === "string" && ALLOWED_ICON_SET.has(raw) ? (raw as IconName) : "globe";
}

/**
 * Migrates any previously added preset custom web app (e.g. `custom:netflix`)
 * to its promoted built-in id (`netflix`), carrying over pins and saved URLs so
 * upgrading users never see duplicate cards on the Apps shelf.
 */
export function migratePromotedCustomApps(): void {
  try {
    const raw = localStorage.getItem(CUSTOM_WEB_APPS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return;

    const migratedIds = new Map<string, string>();
    const kept: unknown[] = [];

    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const url = typeof rec.url === "string" ? rec.url : "";
      const host = customWebAppHost(url);
      const match = PROMOTED_BUILTINS.find(
        (entry) => entry.customId === id || (host && host === entry.host),
      );
      if (match) {
        if (id) migratedIds.set(id, match.builtinId);
      } else {
        kept.push(item);
      }
    }

    if (migratedIds.size === 0) return;
    localStorage.setItem(CUSTOM_WEB_APPS_KEY, JSON.stringify(kept));

    // Migrate pins from `custom:<id>` -> `<builtinId>`.
    const rawPins = localStorage.getItem(PINNED_APPS_KEY);
    if (rawPins) {
      const pins = JSON.parse(rawPins) as unknown;
      if (Array.isArray(pins)) {
        const nextPins = [...new Set(pins.map((p) => (typeof p === "string" ? (migratedIds.get(p) ?? p) : p)))];
        localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(nextPins));
      }
    }

    // Migrate saved URLs from `custom:<id>` -> `<builtinId>`.
    const rawUrls = localStorage.getItem(WEB_APP_URLS_KEY);
    if (rawUrls) {
      const urls = JSON.parse(rawUrls) as Record<string, unknown>;
      if (urls && typeof urls === "object" && !Array.isArray(urls)) {
        for (const [oldId, newId] of migratedIds.entries()) {
          if (typeof urls[oldId] === "string" && !urls[newId]) {
            urls[newId] = urls[oldId];
          }
          delete urls[oldId];
        }
        localStorage.setItem(WEB_APP_URLS_KEY, JSON.stringify(urls));
      }
    }
  } catch {
    // Migration is best-effort.
  }
}

/** Reads every valid custom web app saved by the user. */
export function loadCustomWebApps(): CustomWebApp[] {
  try {
    const raw = localStorage.getItem(CUSTOM_WEB_APPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: CustomWebApp[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 40) : "";
      const url = typeof rec.url === "string" ? normalizeCustomWebAppUrl(rec.url) : null;
      if (!isCustomWebAppId(id) || !name || !url || seen.has(id)) continue;
      seen.add(id);
      const description =
        typeof rec.description === "string" && rec.description.trim()
          ? rec.description.trim().slice(0, 120)
          : undefined;
      out.push({ id, name, url, icon: sanitizeIcon(rec.icon), description });
      if (out.length >= MAX_CUSTOM_WEB_APPS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function customWebAppById(id: string | null | undefined): CustomWebApp | undefined {
  if (!isCustomWebAppId(id)) return undefined;
  return loadCustomWebApps().find((app) => app.id === id);
}

/** True when `rawUrl` belongs to the registered custom app's root host. */
export function customWebAppAllowsUrl(id: CustomWebAppId, rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  const app = customWebAppById(id);
  if (!app) return false;
  const rootHost = customWebAppHost(app.url);
  if (!rootHost) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    return host === rootHost || host.endsWith(`.${rootHost}`);
  } catch {
    return false;
  }
}

function saveCustomWebApps(apps: CustomWebApp[]): void {
  try {
    localStorage.setItem(CUSTOM_WEB_APPS_KEY, JSON.stringify(apps));
  } catch {
    // Storage is best-effort.
  }
  void syncCustomWebAppsToBackend(apps);
}

function makeUniqueCustomId(base: string, existingIds: ReadonlySet<string>): CustomWebAppId {
  let slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 26);
  if (slug.length < 2) slug = `${slug || "web"}app`;
  let candidate: CustomWebAppId = `custom:${slug}`;
  let suffix = 2;
  while (existingIds.has(candidate)) {
    candidate = `custom:${slug.slice(0, 26)}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export type AddCustomWebAppResult =
  | { ok: true; app: CustomWebApp }
  | { ok: false; error: "name" | "url" | "limit" | "duplicate" };

/** Validates and persists a new custom web app, then syncs Rust. */
export function addCustomWebApp(input: {
  name: string;
  url: string;
  icon?: IconName;
  slug?: string;
  description?: string;
}): AddCustomWebAppResult {
  const existing = loadCustomWebApps();
  if (existing.length >= MAX_CUSTOM_WEB_APPS) {
    return { ok: false, error: "limit" };
  }
  const name = input.name.trim().slice(0, 40);
  if (!name) return { ok: false, error: "name" };
  const url = normalizeCustomWebAppUrl(input.url);
  if (!url) return { ok: false, error: "url" };

  const host = customWebAppHost(url);
  const existingIds = new Set<string>(existing.map((item) => item.id));
  if (existing.some((item) => item.url === url)) {
    return { ok: false, error: "duplicate" };
  }
  const baseSlug = input.slug?.trim() || name || host.split(".")[0] || "webapp";
  const id = makeUniqueCustomId(baseSlug, existingIds);
  const app: CustomWebApp = {
    id,
    name,
    url,
    icon: sanitizeIcon(input.icon),
    description: input.description?.trim().slice(0, 120) || undefined,
  };
  saveCustomWebApps([...existing, app]);
  return { ok: true, app };
}

/** Updates the editable fields of an existing custom web app in place. */
export function updateCustomWebApp(
  id: CustomWebAppId,
  input: { name: string; url: string; icon?: IconName; description?: string },
): AddCustomWebAppResult {
  const existing = loadCustomWebApps();
  const index = existing.findIndex((item) => item.id === id);
  if (index < 0) return { ok: false, error: "url" };
  const name = input.name.trim().slice(0, 40);
  if (!name) return { ok: false, error: "name" };
  const url = normalizeCustomWebAppUrl(input.url);
  if (!url) return { ok: false, error: "url" };
  if (existing.some((item) => item.id !== id && item.url === url)) {
    return { ok: false, error: "duplicate" };
  }
  const previous = existing[index];
  const app: CustomWebApp = {
    ...previous,
    name,
    url,
    icon: sanitizeIcon(input.icon),
    description:
      input.description !== undefined
        ? input.description.trim().slice(0, 120) || undefined
        : previous.description,
  };
  existing[index] = app;
  saveCustomWebApps(existing);
  if (previous.url !== url) {
    // The saved last page belongs to the old URL; a same-host edit would
    // otherwise reopen the previous page instead of the new home.
    try {
      const raw = localStorage.getItem(WEB_APP_URLS_KEY);
      const store = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      if (store && typeof store === "object" && !Array.isArray(store)) {
        delete store[id];
        localStorage.setItem(WEB_APP_URLS_KEY, JSON.stringify(store));
      }
    } catch {
      // Best effort; the host validation still rejects a foreign old page.
    }
  }
  return { ok: true, app };
}

/** Removes a custom web app, unpins it if pinned, and tears down its child webview. */
export function removeCustomWebApp(id: CustomWebAppId): boolean {
  const existing = loadCustomWebApps();
  const next = existing.filter((app) => app.id !== id);
  if (next.length === existing.length) return false;
  saveCustomWebApps(next);
  try {
    const rawPins = localStorage.getItem(PINNED_APPS_KEY);
    if (rawPins) {
      const parsed = JSON.parse(rawPins) as unknown;
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((entry) => entry !== id);
        if (filtered.length !== parsed.length) {
          localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(filtered));
        }
      }
    }
  } catch {
    // Pin cleanup is best-effort.
  }
  return true;
}

/** Mirrors the custom web app list into the Rust host registry. */
export function syncCustomWebAppsToBackend(list?: readonly CustomWebApp[]): Promise<void> {
  if (!isTauri) return Promise.resolve();
  const apps = (list ?? loadCustomWebApps()).map((app) => ({ id: app.id, url: app.url }));
  return invoke<void>("web_app_sync_custom", { apps }).catch(() => undefined);
}
