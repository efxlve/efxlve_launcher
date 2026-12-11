/**
 * The app shelf.
 *
 * A place (Stores, Library, Downloads, Apps, Settings) is navigation; an app
 * is a destination the player chooses to keep close. `APPS` is the one list of
 * destinations, `page-visibility` decides which of them are switched on, and
 * the pin list is the only state this module stores.
 */

import { PINNED_APPS_KEY } from "./constants";
import { icon, type IconName } from "./icons";
import {
  discordPageVisible,
  mediaPageVisible,
  notesSidebarVisible,
  screenshotsSidebarVisible,
  webAppPageVisible,
  type MediaSource,
} from "./page-visibility";
import { esc } from "./utils";
import { t } from "../i18n";
import type { View } from "./types";

/** A generic embedded web app; also the key the Rust host takes. */
export type WebAppId = "applemusic" | "twitch" | "kick";

const WEB_APP_IDS: ReadonlySet<string> = new Set<WebAppId>(["applemusic", "twitch", "kick"]);

export function isWebAppId(id: string | null | undefined): id is WebAppId {
  return typeof id === "string" && WEB_APP_IDS.has(id);
}

/** Every destination that can sit on the shelf. The id is the view name. */
export type AppId =
  | MediaSource
  | WebAppId
  | "discord"
  | "notes"
  | "screenshots";

export type AppGroup = "media" | "streaming" | "social" | "tools";

export interface AppDef {
  id: AppId;
  view: View;
  icon: IconName;
  labelKey: string;
  descKey: string;
  group: AppGroup;
  /** Palette search terms; the brand name is Latin script in every locale. */
  keywords: string;
}

export const APPS: readonly AppDef[] = [
  {
    id: "spotify",
    view: "spotify",
    icon: "spotify",
    labelKey: "overlay.tabSpotify",
    descKey: "apps.descSpotify",
    group: "media",
    keywords: "spotify music muzik podcast",
  },
  {
    id: "applemusic",
    view: "applemusic",
    icon: "applemusic",
    labelKey: "apps.appleMusic",
    descKey: "apps.descAppleMusic",
    group: "media",
    keywords: "apple music applemusic muzik music kitaplik library",
  },
  {
    id: "ytmusic",
    view: "ytmusic",
    icon: "youtube-music",
    labelKey: "music.youtubeMusic",
    descKey: "apps.descYtMusic",
    group: "media",
    keywords: "youtube music yt muzik playlist calma listesi",
  },
  {
    id: "youtube",
    view: "youtube",
    icon: "youtube",
    labelKey: "music.youtube",
    descKey: "apps.descYoutube",
    group: "media",
    keywords: "youtube video video izleme",
  },
  {
    id: "twitch",
    view: "twitch",
    icon: "twitch",
    labelKey: "apps.twitch",
    descKey: "apps.descTwitch",
    group: "streaming",
    keywords: "twitch yayin stream canli live",
  },
  {
    id: "kick",
    view: "kick",
    icon: "kick",
    labelKey: "apps.kick",
    descKey: "apps.descKick",
    group: "streaming",
    keywords: "kick yayin stream canli live",
  },
  {
    id: "discord",
    view: "discord",
    icon: "discord",
    labelKey: "discord.title",
    descKey: "apps.descDiscord",
    group: "social",
    keywords: "discord chat sohbet voice sesli",
  },
  {
    id: "notes",
    view: "notes",
    icon: "edit",
    labelKey: "notes.title",
    descKey: "apps.descNotes",
    group: "tools",
    keywords: "notes notlar not defteri",
  },
  {
    id: "screenshots",
    view: "screenshots",
    icon: "clapperboard",
    labelKey: "ss.title",
    descKey: "apps.descScreenshots",
    group: "tools",
    keywords: "media screenshots gallery medya ekran goruntuleri klip",
  },
];

const APP_IDS = new Set<string>(APPS.map((app) => app.id));

export function appFor(id: string | null | undefined): AppDef | undefined {
  return id ? APPS.find((app) => app.id === id) : undefined;
}

export function appForView(view: View): AppDef | undefined {
  return APPS.find((app) => app.view === view);
}

/** Whether Settings leaves this app switched on. */
export function appAvailable(app: AppDef): boolean {
  if (app.id === "discord") return discordPageVisible();
  if (app.id === "notes") return notesSidebarVisible();
  if (app.id === "screenshots") return screenshotsSidebarVisible();
  // Embedded web apps carry the same switch as every other page.
  if (app.id === "applemusic" || app.id === "twitch" || app.id === "kick") {
    return webAppPageVisible(app.id);
  }
  return mediaPageVisible(app.id);
}

export function availableApps(): AppDef[] {
  return APPS.filter(appAvailable);
}

/* ---------- Pins ---------- */

/** Pinned app ids in the order they were pinned, repaired against the shelf. */
export function pinnedApps(): AppId[] {
  try {
    const raw = localStorage.getItem(PINNED_APPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(
      (entry): entry is AppId => typeof entry === "string" && APP_IDS.has(entry),
    );
    return [...new Set(valid)];
  } catch {
    return [];
  }
}

export function isAppPinned(id: AppId): boolean {
  return pinnedApps().includes(id);
}

/** Adds or removes one pin and returns the new state. */
export function toggleAppPin(id: AppId): boolean {
  const current = pinnedApps();
  const next = current.includes(id)
    ? current.filter((entry) => entry !== id)
    : [...current, id];
  try {
    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(next));
  } catch {
    // Storage is best-effort; the session list still applies.
  }
  return next.includes(id);
}

/**
 * Repaints the icon strip under the places. Pins whose app is switched off
 * stay stored but leave the strip; switching the app back on brings the pin
 * back without asking again.
 */
export function paintPinnedApps(): void {
  const host = document.getElementById("sb-pinned");
  const block = document.getElementById("sb-pinned-block");
  if (!host) return;
  const available = new Set(availableApps().map((app) => app.id));
  const pins = pinnedApps().filter((id) => available.has(id));
  host.innerHTML = pins
    .map((id) => {
      const app = appFor(id);
      if (!app) return "";
      const label = esc(t(app.labelKey));
      const badge =
        app.id === "discord"
          ? `<span class="sb-call-icon hidden" id="dc-call" aria-hidden="true"></span><span id="dc-badge" class="sb-count hidden"></span>`
          : "";
      return `<button type="button" class="sb-app" data-view="${app.view}" data-app="${app.id}" data-i18n-title="${app.labelKey}" data-i18n-aria-label="${app.labelKey}" title="${label}" aria-label="${label}">${icon(app.icon, 19)}${badge}</button>`;
    })
    .join("");
  if (block) block.hidden = pins.length === 0;
  // The rebuilt Discord tile starts with an empty badge; the nav module owns
  // the unread/call state and repaints it on this signal.
  try {
    window.dispatchEvent(new CustomEvent("discord-badge-refresh"));
  } catch {
    // A non-window host (unit tests) has no event bus.
  }
}
