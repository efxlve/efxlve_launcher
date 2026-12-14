/**
 * The app shelf.
 *
 * A place (Stores, Library, Downloads, Apps, Settings) is navigation; an app
 * is a destination the player chooses to keep close. `APPS` is the one list of
 * destinations, `page-visibility` decides which of them are switched on, and
 * the pin list is the only state this module stores.
 */

import { PINNED_APPS_KEY } from "./constants";
import {
  customWebAppHost,
  isCustomWebAppId,
  loadCustomWebApps,
  type CustomWebAppId,
} from "./custom-web-apps";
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

/** A built-in generic embedded web app; also the key the Rust host takes. */
export type WebAppId =
  | "applemusic"
  | "twitch"
  | "kick"
  | "netflix"
  | "primevideo"
  | "disneyplus"
  | "hbomax"
  | "crunchyroll"
  | "appletv"
  | "plex"
  | "soundcloud"
  | "tidal"
  | "deezer"
  | "whatsapp"
  | "telegram"
  | "x"
  | "reddit"
  | "geforcenow"
  | "xboxcloud"
  | "steamdb"
  | "hltb"
  | "pcgamingwiki"
  | "nexusmods";

export const BUILTIN_WEB_APP_IDS: readonly WebAppId[] = [
  "applemusic",
  "twitch",
  "kick",
  "netflix",
  "primevideo",
  "disneyplus",
  "hbomax",
  "crunchyroll",
  "appletv",
  "plex",
  "soundcloud",
  "tidal",
  "deezer",
  "whatsapp",
  "telegram",
  "x",
  "reddit",
  "geforcenow",
  "xboxcloud",
  "steamdb",
  "hltb",
  "pcgamingwiki",
  "nexusmods",
];

/** Built-in web apps that appear permanently in the in-game Overlay media source bar. */
export const OVERLAY_MEDIA_WEB_APPS: readonly WebAppId[] = [
  "applemusic",
  "soundcloud",
  "tidal",
  "deezer",
  "twitch",
  "kick",
  "netflix",
  "primevideo",
  "disneyplus",
  "hbomax",
  "crunchyroll",
  "appletv",
  "plex",
];

/** Any embedded web app hosted by `web_apps.rs`: built-in or user-added custom. */
export type AnyWebAppId = WebAppId | CustomWebAppId;

const WEB_APP_IDS: ReadonlySet<string> = new Set<WebAppId>(BUILTIN_WEB_APP_IDS);

export function isWebAppId(id: string | null | undefined): id is WebAppId {
  return typeof id === "string" && WEB_APP_IDS.has(id);
}

export function isAnyWebAppId(id: string | null | undefined): id is AnyWebAppId {
  return isWebAppId(id) || isCustomWebAppId(id);
}

const PIP_CAPABLE_BUILTINS: ReadonlySet<string> = new Set<string>([
  "youtube",
  "twitch",
  "kick",
  "netflix",
  "primevideo",
  "disneyplus",
  "hbomax",
  "crunchyroll",
  "appletv",
  "plex",
]);

/** True when the app is a video/streaming destination that supports floating PiP. */
export function isPipCapableApp(id: string | null | undefined): boolean {
  if (!id) return false;
  return PIP_CAPABLE_BUILTINS.has(id) || isCustomWebAppId(id);
}

/** Every destination that can sit on the shelf. The id is the view name. */
export type AppId =
  | MediaSource
  | AnyWebAppId
  | "discord"
  | "notes"
  | "screenshots";

export type AppGroup = "music" | "media" | "streaming" | "social" | "custom" | "tools";

export interface AppDef {
  id: AppId;
  view: View;
  icon: IconName;
  labelKey: string;
  descKey: string;
  group: AppGroup;
  /** Palette search terms; the brand name is Latin script in every locale. */
  keywords: string;
  /** User-added custom web app fields (absent for built-in apps). */
  custom?: boolean;
  customName?: string;
  customUrl?: string;
  customDesc?: string;
}

export const APPS: readonly AppDef[] = [
  {
    id: "spotify",
    view: "spotify",
    icon: "spotify",
    labelKey: "overlay.tabSpotify",
    descKey: "apps.descSpotify",
    group: "music",
    keywords: "spotify music muzik podcast",
  },
  {
    id: "applemusic",
    view: "applemusic",
    icon: "applemusic",
    labelKey: "apps.appleMusic",
    descKey: "apps.descAppleMusic",
    group: "music",
    keywords: "apple music applemusic muzik music kitaplik library",
  },
  {
    id: "ytmusic",
    view: "ytmusic",
    icon: "youtube-music",
    labelKey: "music.youtubeMusic",
    descKey: "apps.descYtMusic",
    group: "music",
    keywords: "youtube music yt muzik playlist calma listesi",
  },
  {
    id: "soundcloud",
    view: "soundcloud",
    icon: "soundcloud",
    labelKey: "apps.soundcloud",
    descKey: "apps.presetSoundCloud",
    group: "music",
    keywords: "soundcloud music muzik indie mix remix",
  },
  {
    id: "tidal",
    view: "tidal",
    icon: "tidal",
    labelKey: "apps.tidal",
    descKey: "apps.presetTidal",
    group: "music",
    keywords: "tidal hifi lossless flac music muzik",
  },
  {
    id: "deezer",
    view: "deezer",
    icon: "deezer",
    labelKey: "apps.deezer",
    descKey: "apps.presetDeezer",
    group: "music",
    keywords: "deezer music muzik podcast playlist flow",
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
    id: "netflix",
    view: "netflix",
    icon: "netflix",
    labelKey: "apps.netflix",
    descKey: "apps.presetNetflix",
    group: "media",
    keywords: "netflix film dizi movie series stream",
  },
  {
    id: "primevideo",
    view: "primevideo",
    icon: "primevideo",
    labelKey: "apps.primeVideo",
    descKey: "apps.presetPrimeVideo",
    group: "media",
    keywords: "prime video amazon film dizi movie series",
  },
  {
    id: "disneyplus",
    view: "disneyplus",
    icon: "disneyplus",
    labelKey: "apps.disneyPlus",
    descKey: "apps.presetDisneyPlus",
    group: "media",
    keywords: "disney plus marvel pixar star wars film dizi",
  },
  {
    id: "hbomax",
    view: "hbomax",
    icon: "hbomax",
    labelKey: "apps.hboMax",
    descKey: "apps.presetMax",
    group: "media",
    keywords: "hbo max warner blutv film dizi movie series stream",
  },
  {
    id: "crunchyroll",
    view: "crunchyroll",
    icon: "crunchyroll",
    labelKey: "apps.crunchyroll",
    descKey: "apps.presetCrunchyroll",
    group: "media",
    keywords: "crunchyroll anime manga stream dizi video",
  },
  {
    id: "appletv",
    view: "appletv",
    icon: "appletv",
    labelKey: "apps.appleTv",
    descKey: "apps.presetAppleTv",
    group: "media",
    keywords: "apple tv plus originals film dizi movie series",
  },
  {
    id: "plex",
    view: "plex",
    icon: "plex",
    labelKey: "apps.plex",
    descKey: "apps.presetPlex",
    group: "media",
    keywords: "plex media server film dizi movie library stream",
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
    id: "geforcenow",
    view: "geforcenow",
    icon: "geforcenow",
    labelKey: "apps.geforceNow",
    descKey: "apps.presetGeForceNow",
    group: "streaming",
    keywords: "geforce now nvidia gfn cloud gaming bulut oyun gameplus",
  },
  {
    id: "xboxcloud",
    view: "xboxcloud",
    icon: "xboxcloud",
    labelKey: "apps.xboxCloud",
    descKey: "apps.presetXboxCloud",
    group: "streaming",
    keywords: "xbox cloud gaming xcloud game pass bulut oyun",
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
    id: "whatsapp",
    view: "whatsapp",
    icon: "whatsapp",
    labelKey: "apps.whatsapp",
    descKey: "apps.presetWhatsApp",
    group: "social",
    keywords: "whatsapp web chat mesaj sohbet",
  },
  {
    id: "telegram",
    view: "telegram",
    icon: "telegram",
    labelKey: "apps.telegram",
    descKey: "apps.presetTelegram",
    group: "social",
    keywords: "telegram web chat mesaj sohbet kanal channel",
  },
  {
    id: "x",
    view: "x",
    icon: "twitter",
    labelKey: "apps.x",
    descKey: "apps.presetX",
    group: "social",
    keywords: "x twitter timeline haber post sosyal",
  },
  {
    id: "reddit",
    view: "reddit",
    icon: "reddit",
    labelKey: "apps.reddit",
    descKey: "apps.presetReddit",
    group: "social",
    keywords: "reddit forum community topluluk rehber guide",
  },
  {
    id: "steamdb",
    view: "steamdb",
    icon: "steamdb",
    labelKey: "apps.steamDb",
    descKey: "apps.presetSteamDb",
    group: "tools",
    keywords: "steamdb steam price fiyat charts patch notes stats",
  },
  {
    id: "hltb",
    view: "hltb",
    icon: "hltb",
    labelKey: "apps.hltb",
    descKey: "apps.presetHltb",
    group: "tools",
    keywords: "howlongtobeat hltb sure playtime backlog completion",
  },
  {
    id: "pcgamingwiki",
    view: "pcgamingwiki",
    icon: "pcgamingwiki",
    labelKey: "apps.pcGamingWiki",
    descKey: "apps.presetPcGamingWiki",
    group: "tools",
    keywords: "pcgamingwiki pcgw fix wiki save location ultrawide fov",
  },
  {
    id: "nexusmods",
    view: "nexusmods",
    icon: "nexusmods",
    labelKey: "apps.nexusMods",
    descKey: "apps.presetNexusMods",
    group: "tools",
    keywords: "nexus mods modding mod indir download",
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

function customAppDefs(): AppDef[] {
  return loadCustomWebApps().map((item) => {
    const host = customWebAppHost(item.url);
    return {
      id: item.id,
      view: item.id,
      icon: item.icon,
      labelKey: "",
      descKey: "",
      group: "custom",
      keywords: `${item.name.toLowerCase()} ${host} web app`,
      custom: true,
      customName: item.name,
      customUrl: item.url,
      customDesc: item.description || host || item.url,
    };
  });
}

/** Built-in shelf plus every user-added Custom Web App. */
export function allApps(): AppDef[] {
  return [...APPS, ...customAppDefs()];
}

/** Display title for any built-in or custom app. */
export function appLabel(app: AppDef): string {
  return app.custom && app.customName ? app.customName : t(app.labelKey);
}

/** Display description for any built-in or custom app. */
export function appDesc(app: AppDef): string {
  return app.custom ? (app.customDesc || app.customUrl || "") : t(app.descKey);
}

export function appFor(id: string | null | undefined): AppDef | undefined {
  if (!id) return undefined;
  return APPS.find((app) => app.id === id) ?? customAppDefs().find((app) => app.id === id);
}

export function appForView(view: View): AppDef | undefined {
  return APPS.find((app) => app.view === view) ?? customAppDefs().find((app) => app.view === view);
}

/** Whether Settings leaves this app switched on. */
export function appAvailable(app: AppDef): boolean {
  if (app.custom || isCustomWebAppId(app.id)) return true;
  if (app.id === "discord") return discordPageVisible();
  if (app.id === "notes") return notesSidebarVisible();
  if (app.id === "screenshots") return screenshotsSidebarVisible();
  // Embedded web apps carry the same switch as every other page.
  if (isWebAppId(app.id)) {
    return webAppPageVisible(app.id);
  }
  return mediaPageVisible(app.id);
}

export function availableApps(): AppDef[] {
  return allApps().filter(appAvailable);
}

/* ---------- Pins ---------- */

/** Maximum pinned apps in the sidebar strip (two clean rows of five icons). */
export const MAX_PINNED_APPS = 10;

function validAppIds(): Set<string> {
  const ids = new Set<string>(APP_IDS);
  for (const app of loadCustomWebApps()) ids.add(app.id);
  return ids;
}

/** Pinned app ids in the order they were pinned, repaired and capped to the sidebar limit. */
export function pinnedApps(): AppId[] {
  try {
    const raw = localStorage.getItem(PINNED_APPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const known = validAppIds();
    const valid = parsed.filter(
      (entry): entry is AppId => typeof entry === "string" && known.has(entry),
    );
    return [...new Set(valid)].slice(0, MAX_PINNED_APPS);
  } catch {
    return [];
  }
}

export function isAppPinned(id: AppId): boolean {
  return pinnedApps().includes(id);
}

function savePinnedApps(next: AppId[]): void {
  try {
    localStorage.setItem(PINNED_APPS_KEY, JSON.stringify(next.slice(0, MAX_PINNED_APPS)));
  } catch {
    // Storage is best-effort; the session list still applies.
  }
}

export type PinToggleResult = "pinned" | "unpinned" | "limit";

/** Adds or removes one pin, refusing additions past `MAX_PINNED_APPS` active pins. */
export function toggleAppPin(id: AppId): PinToggleResult {
  const current = pinnedApps();
  if (current.includes(id)) {
    savePinnedApps(current.filter((entry) => entry !== id));
    return "unpinned";
  }
  const available = new Set(availableApps().map((app) => app.id));
  const activeCount = current.filter((entry) => available.has(entry)).length;
  if (activeCount >= MAX_PINNED_APPS) {
    return "limit";
  }
  let next = [...current, id];
  if (next.length > MAX_PINNED_APPS) {
    // Switched-off apps stay pinned while there is room, but a new pin must
    // not be blocked by a hidden one that cannot be unpinned from the strip.
    next = next.filter((entry) => entry === id || available.has(entry));
  }
  savePinnedApps(next);
  return "pinned";
}

/** Moves a pinned app before/after another pinned app in the sidebar strip. */
export function reorderPinnedApps(fromId: AppId, toId: AppId): boolean {
  if (fromId === toId) return false;
  const current = pinnedApps();
  const fromIdx = current.indexOf(fromId);
  const toIdx = current.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return false;
  const next = [...current];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  savePinnedApps(next);
  return true;
}

/**
 * Repaints the icon strip under the places. Pins whose app is switched off
 * stay stored but leave the strip while there is room for them; switching the
 * app back on brings the pin back without asking again. A new pin may reclaim
 * a slot from those hidden pins so it can never be blocked by them.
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
      const label = esc(appLabel(app));
      const i18nAttrs = app.custom
        ? ""
        : ` data-i18n-title="${app.labelKey}" data-i18n-aria-label="${app.labelKey}"`;
      const badge =
        app.id === "discord"
          ? `<span class="sb-call-icon hidden" id="dc-call" aria-hidden="true"></span><span id="dc-badge" class="sb-count hidden"></span>`
          : app.id === "whatsapp" || app.id === "telegram"
            ? `<span class="sb-count hidden tabular-nums" data-app-unread="${esc(app.id)}"></span>`
            : "";
      return `<button type="button" class="sb-app" draggable="true" data-view="${esc(app.view)}" data-app="${esc(app.id)}"${i18nAttrs} title="${label}" aria-label="${label}">${icon(app.icon, 19)}${badge}<span class="sb-app-dot hidden" aria-hidden="true"></span></button>`;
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
