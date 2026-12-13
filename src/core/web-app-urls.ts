/**
 * Last-page memory for the embedded web apps.
 *
 * The child webview is destroyed when the launcher reloads (a parked page must
 * not keep playing invisibly), so the next visit reopens the app at home. This
 * module keeps the last same-site page instead: the channel, album or stream
 * the reader left, with the fragment stripped so no auth token is replayed.
 *
 * The Rust host re-validates the host before creating the child; this side is
 * the friendly filter, not the security boundary.
 */

import type { AnyWebAppId, WebAppId } from "./apps";
import { WEB_APP_URLS_KEY } from "./constants";
import { customWebAppAllowsUrl, isCustomWebAppId } from "./custom-web-apps";

/** Any embedded app whose last same-site URL is restored across restarts. */
export type RestorableAppId = AnyWebAppId | "youtube" | "ytmusic";

const matchesDomain = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

const ALLOWED_HOSTS: Record<WebAppId | "youtube" | "ytmusic", (host: string) => boolean> = {
  applemusic: (host) => host === "music.apple.com" || host === "beta.music.apple.com",
  twitch: (host) =>
    host === "twitch.tv" ||
    (host.endsWith(".twitch.tv") && !host.startsWith("passport.") && !host.startsWith("id.")),
  kick: (host) => host === "kick.com" || host === "www.kick.com",
  netflix: (host) => matchesDomain(host, "netflix.com"),
  primevideo: (host) =>
    matchesDomain(host, "primevideo.com") ||
    matchesDomain(host, "amazon.com") ||
    matchesDomain(host, "amazon.com.tr") ||
    matchesDomain(host, "amazon.de") ||
    matchesDomain(host, "amazon.co.uk") ||
    matchesDomain(host, "amazon.fr") ||
    matchesDomain(host, "amazon.it") ||
    matchesDomain(host, "amazon.es") ||
    matchesDomain(host, "amazon.co.jp"),
  disneyplus: (host) =>
    matchesDomain(host, "disneyplus.com") ||
    matchesDomain(host, "disney.com") ||
    matchesDomain(host, "go.com"),
  hbomax: (host) => matchesDomain(host, "hbomax.com") || matchesDomain(host, "max.com"),
  crunchyroll: (host) => matchesDomain(host, "crunchyroll.com"),
  appletv: (host) => host === "tv.apple.com" || host.endsWith(".tv.apple.com"),
  plex: (host) => matchesDomain(host, "plex.tv") || matchesDomain(host, "plex.direct"),
  soundcloud: (host) => matchesDomain(host, "soundcloud.com"),
  tidal: (host) => matchesDomain(host, "tidal.com"),
  deezer: (host) => matchesDomain(host, "deezer.com"),
  whatsapp: (host) => matchesDomain(host, "whatsapp.com"),
  telegram: (host) => matchesDomain(host, "telegram.org") || host === "t.me",
  x: (host) => matchesDomain(host, "x.com") || matchesDomain(host, "twitter.com"),
  reddit: (host) => matchesDomain(host, "reddit.com"),
  geforcenow: (host) =>
    matchesDomain(host, "geforcenow.com") ||
    matchesDomain(host, "nvidia.com") ||
    matchesDomain(host, "gameplus.com.tr") ||
    matchesDomain(host, "abya.com"),
  xboxcloud: (host) => matchesDomain(host, "xbox.com") || matchesDomain(host, "xboxlive.com"),
  steamdb: (host) => matchesDomain(host, "steamdb.info"),
  hltb: (host) => matchesDomain(host, "howlongtobeat.com"),
  pcgamingwiki: (host) => matchesDomain(host, "pcgamingwiki.com"),
  nexusmods: (host) => matchesDomain(host, "nexusmods.com"),
  youtube: (host) => host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com",
  ytmusic: (host) => host === "music.youtube.com",
};

/** True for an http(s) page that belongs to the app's own site. */
export function isRestorableWebAppUrl(app: RestorableAppId, raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (isCustomWebAppId(app)) return customWebAppAllowsUrl(app, raw);
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return ALLOWED_HOSTS[app](url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Drops the fragment and auth code values before storing. */
export function cleanWebAppUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [
      "code",
      "state",
      "access_token",
      "id_token",
      "refresh_token",
      "token",
      "session",
      "auth",
      "key",
      "sig",
      "signature",
      "expires",
      "error",
      "error_description",
    ]) {
      url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return null;
  }
}

function readStore(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(WEB_APP_URLS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** The stored page for an app, or null when it is missing or no longer valid. */
export function savedWebAppUrl(app: RestorableAppId): string | null {
  const value = readStore()[app];
  return typeof value === "string" && isRestorableWebAppUrl(app, value) ? value : null;
}

/** Remembers a same-site page; an auth or external URL leaves the old one in place. */
export function rememberWebAppUrl(app: RestorableAppId, raw: string | null): void {
  const clean = cleanWebAppUrl(raw);
  if (!clean || !isRestorableWebAppUrl(app, clean)) return;
  try {
    const store = readStore();
    // The 15-second page-save poll usually carries the same page; do not
    // rewrite localStorage and fire storage events for it.
    if (store[app] === clean) return;
    store[app] = clean;
    localStorage.setItem(WEB_APP_URLS_KEY, JSON.stringify(store));
  } catch {
    // Storage is best-effort; the next visit falls back to the home page.
  }
}
