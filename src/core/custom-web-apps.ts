/**
 * User-defined Custom Web Apps (Netflix, Prime Video, SoundCloud, WhatsApp Web,
 * or any HTTPS web app).
 *
 * Stored under `efxlve-custom-web-apps` (automatically included in profile
 * sync) and mirrored to the Rust host via `web_app_sync_custom` so every custom
 * app gets isolated child webview hosting, media detection, miniplayer, overlay
 * and Picture-in-Picture support.
 */

import { invoke } from "@tauri-apps/api/core";
import { CUSTOM_WEB_APPS_KEY, isTauri, PINNED_APPS_KEY } from "./constants";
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
  "edit",
  "star",
  "rocket",
  "terminal",
  "cloud",
];

const ALLOWED_ICON_SET = new Set<string>(CUSTOM_WEB_APP_ICONS);

export const CUSTOM_WEB_APP_PRESETS: readonly CustomWebAppPreset[] = [
  {
    slug: "netflix",
    name: "Netflix",
    url: "https://www.netflix.com/",
    icon: "clapperboard",
    descKey: "apps.presetNetflix",
  },
  {
    slug: "primevideo",
    name: "Prime Video",
    url: "https://www.primevideo.com/",
    icon: "video",
    descKey: "apps.presetPrimeVideo",
  },
  {
    slug: "disneyplus",
    name: "Disney+",
    url: "https://www.disneyplus.com/",
    icon: "sparkles",
    descKey: "apps.presetDisneyPlus",
  },
  {
    slug: "soundcloud",
    name: "SoundCloud",
    url: "https://soundcloud.com/",
    icon: "music",
    descKey: "apps.presetSoundCloud",
  },
  {
    slug: "whatsapp",
    name: "WhatsApp Web",
    url: "https://web.whatsapp.com/",
    icon: "users",
    descKey: "apps.presetWhatsApp",
  },
  {
    slug: "x",
    name: "X",
    url: "https://x.com/",
    icon: "twitter",
    descKey: "apps.presetX",
  },
  {
    slug: "reddit",
    name: "Reddit",
    url: "https://www.reddit.com/",
    icon: "globe",
    descKey: "apps.presetReddit",
  },
  {
    slug: "geforcenow",
    name: "GeForce NOW",
    url: "https://play.geforcenow.com/",
    icon: "gamepad-2",
    descKey: "apps.presetGeForceNow",
  },
];

const CUSTOM_ID_RE = /^custom:[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;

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
    const host = url.hostname.toLowerCase();
    if (!host || !host.includes(".") || host.startsWith(".") || host.endsWith(".")) return null;
    url.hash = "";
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
