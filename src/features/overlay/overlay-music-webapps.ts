/**
 * Overlay quick-launch, live-channel, Apple Music Up Next queue & recent-channel
 * pane for Twitch, Kick, Apple Music and Custom Web Apps.
 *
 * One-way dependency: configured by `overlay-music.ts`; never imports
 * `overlay-music.ts`. Lets a player in a game open any Twitch/Kick channel,
 * live followed stream, Apple Music queue track or custom web app straight into
 * corner PiP without leaving the game.
 */

import { isPipCapableApp, isWebAppId, type AnyWebAppId, type WebAppId } from "../../core/apps";
import { customWebAppById, isCustomWebAppId } from "../../core/custom-web-apps";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import {
  cleanWebAppUrl,
  isRestorableWebAppUrl,
  rememberWebAppUrl,
  savedWebAppUrl,
} from "../../core/web-app-urls";
import { t } from "../../i18n";
import {
  webAppBrowseItems,
  webAppMediaControl,
  webAppNavigate,
  youtubePipOpenUrl,
  type WebAppBrowseItem,
} from "../music/media-client";
import { sourceIcon, sourceLabel } from "./overlay-music-helpers";

const RECENTS_KEY = "efxlve_overlay_stream_recents_v1";
const MAX_RECENTS = 8;
const BROWSE_TTL_MS = 15_000;

const DEFAULT_HOME: Record<WebAppId, string> = {
  applemusic: "https://music.apple.com/",
  twitch: "https://www.twitch.tv/",
  kick: "https://kick.com/",
  netflix: "https://www.netflix.com/",
  primevideo: "https://www.primevideo.com/",
  disneyplus: "https://www.disneyplus.com/",
  hbomax: "https://www.hbomax.com/",
  crunchyroll: "https://www.crunchyroll.com/",
  appletv: "https://tv.apple.com/",
  plex: "https://app.plex.tv/",
  soundcloud: "https://soundcloud.com/",
  tidal: "https://listen.tidal.com/",
  deezer: "https://www.deezer.com/",
  whatsapp: "https://web.whatsapp.com/",
  telegram: "https://web.telegram.org/",
  x: "https://x.com/",
  reddit: "https://www.reddit.com/",
  geforcenow: "https://play.geforcenow.com/",
  xboxcloud: "https://www.xbox.com/play",
  steamdb: "https://steamdb.info/",
  hltb: "https://howlongtobeat.com/",
  pcgamingwiki: "https://www.pcgamingwiki.com/",
  nexusmods: "https://www.nexusmods.com/",
};

const NON_CHANNEL_SEGMENTS = new Set([
  "directory",
  "search",
  "settings",
  "subscriptions",
  "inventory",
  "drops",
  "wallet",
  "downloads",
  "jobs",
  "turbo",
  "following",
  "browse",
  "categories",
  "transactions",
  "dashboard",
  "videos",
  "clips",
]);

export interface StreamRecent {
  label: string;
  url: string;
}

export interface WebAppPaneDeps {
  renderMusicTab: () => void;
  refreshMedia: () => Promise<void>;
}

let deps: WebAppPaneDeps | null = null;
let draftInput = "";
let draftService: WebAppId | null = null;

interface BrowseCacheEntry {
  items: WebAppBrowseItem[];
  fetchedAt: number;
  loading: boolean;
}

const browseCache = new Map<string, BrowseCacheEntry>();

export function configureWebAppPane(next: WebAppPaneDeps): void {
  deps = next;
}

export function isWebAppInputFocused(): boolean {
  return document.activeElement?.id === "ov-webapp-channel-input";
}

export function setWebAppChannelDraft(service: WebAppId, value: string): void {
  draftService = service;
  draftInput = value;
}

export function resetWebAppPaneState(): void {
  draftInput = "";
  draftService = null;
  browseCache.clear();
}

function defaultHomeFor(service: AnyWebAppId): string {
  if (isWebAppId(service)) return DEFAULT_HOME[service];
  return customWebAppById(service)?.url ?? "";
}

/** Fetches live channels (Twitch/Kick) or MusicKit Up Next queue (Apple Music). */
export async function ensureWebAppBrowse(
  service: AnyWebAppId,
  force = false,
): Promise<void> {
  if (service !== "applemusic" && service !== "twitch" && service !== "kick") return;
  const cached = browseCache.get(service);
  if (cached?.loading) return;
  if (!force && cached && Date.now() - cached.fetchedAt < BROWSE_TTL_MS) return;
  browseCache.set(service, {
    items: cached?.items ?? [],
    fetchedAt: cached?.fetchedAt ?? 0,
    loading: true,
  });
  const items = await webAppBrowseItems(service).catch(() => []);
  const clean = Array.isArray(items) ? items : [];
  const prevRaw = JSON.stringify(cached?.items ?? []);
  const nextRaw = JSON.stringify(clean);
  browseCache.set(service, {
    items: clean,
    fetchedAt: Date.now(),
    loading: false,
  });
  if (force || prevRaw !== nextRaw) {
    deps?.renderMusicTab();
  }
}

export function refreshWebAppBrowse(service: AnyWebAppId): void {
  void ensureWebAppBrowse(service, true);
}

export async function playAppleMusicQueueIndex(index: number): Promise<void> {
  if (!Number.isFinite(index) || index < 0) return;
  await webAppMediaControl("applemusic", "queueindex", Math.floor(index)).catch(() => undefined);
  window.setTimeout(() => {
    void deps?.refreshMedia();
    void ensureWebAppBrowse("applemusic", true);
  }, 500);
}

/**
 * Turns a typed channel handle (`elraenn`, `@xqc`) or a full stream/VOD/clip
 * URL into a validated Twitch or Kick URL.
 */
export function normalizeStreamTarget(
  service: "twitch" | "kick",
  raw: string,
): StreamRecent | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const looksLikeUrl =
    /^https?:\/\//i.test(trimmed) ||
    /(?:^|\.)twitch\.tv\//i.test(trimmed) ||
    /(?:^|\.)kick\.com\//i.test(trimmed);

  if (looksLikeUrl) {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const clean = cleanWebAppUrl(withScheme);
    if (!clean || !isRestorableWebAppUrl(service, clean)) return null;
    const label = labelFromStreamUrl(service, clean);
    return { label, url: clean };
  }

  const handle = trimmed.replace(/^@+/, "").replace(/^\/+|\/+$/g, "");
  if (!/^[a-zA-Z0-9_-]{2,40}$/.test(handle)) return null;
  const base = service === "twitch" ? "https://www.twitch.tv/" : "https://kick.com/";
  return { label: handle, url: `${base}${encodeURIComponent(handle)}` };
}

export function labelFromStreamUrl(service: "twitch" | "kick", rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segs = parsed.pathname.split("/").filter(Boolean);
    if (segs.length === 0) return sourceLabel(service);
    if (segs[0].toLowerCase() === "videos" && segs[1]) return `VOD ${segs[1]}`;
    if (parsed.hostname.toLowerCase().startsWith("clips.")) return segs[0];
    return segs[0];
  } catch {
    return sourceLabel(service);
  }
}

/** Allows only public HTTPS artwork URLs inside the privileged overlay DOM. */
export function safeOverlayArtUrl(raw: string | null | undefined): string {
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".local") ||
      host.startsWith("127.") ||
      host === "::1" ||
      host === "[::1]"
    ) {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

/** Builds a clean popout live-chat URL for a Twitch or Kick channel URL. */
export function streamChatUrl(service: "twitch" | "kick", rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase().startsWith("clips.")) return null;
    const segs = parsed.pathname.split("/").filter(Boolean);
    const handle = segs[0] ?? "";
    if (!handle || NON_CHANNEL_SEGMENTS.has(handle.toLowerCase())) return null;
    if (service === "twitch") {
      return `https://www.twitch.tv/popout/${encodeURIComponent(handle)}/chat?darkpopout`;
    }
    return `https://kick.com/${encodeURIComponent(handle)}/chatroom`;
  } catch {
    return null;
  }
}

function readAllRecents(): Record<string, StreamRecent[]> {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, StreamRecent[]>;
  } catch {
    return {};
  }
}

export function loadStreamRecents(service: "twitch" | "kick"): StreamRecent[] {
  const list = readAllRecents()[service];
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (entry): entry is StreamRecent =>
        Boolean(entry) &&
        typeof entry.label === "string" &&
        typeof entry.url === "string" &&
        isRestorableWebAppUrl(service, entry.url),
    )
    .slice(0, MAX_RECENTS);
}

function saveStreamRecents(service: "twitch" | "kick", items: StreamRecent[]): void {
  try {
    const store = readAllRecents();
    store[service] = items.slice(0, MAX_RECENTS);
    localStorage.setItem(RECENTS_KEY, JSON.stringify(store));
  } catch {
    /* best effort */
  }
}

export function rememberStreamRecent(
  service: "twitch" | "kick",
  rawUrl: string,
  customLabel?: string,
): void {
  const clean = cleanWebAppUrl(rawUrl);
  if (!clean || !isRestorableWebAppUrl(service, clean)) return;
  try {
    const parsed = new URL(clean);
    const first = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase() ?? "";
    if (!first || NON_CHANNEL_SEGMENTS.has(first)) return;
  } catch {
    return;
  }
  const label = (customLabel || labelFromStreamUrl(service, clean)).trim();
  if (!label) return;
  const previous = loadStreamRecents(service);
  // The media poll calls this every second while a stream plays. Writing the
  // same head entry again would hit localStorage (and fire storage events)
  // for no visible change.
  const head = previous[0];
  if (head && head.url.toLowerCase() === clean.toLowerCase() && head.label === label) return;
  const existing = previous.filter(
    (item) => item.url.toLowerCase() !== clean.toLowerCase(),
  );
  saveStreamRecents(service, [{ label, url: clean }, ...existing]);
}

export function removeStreamRecent(service: "twitch" | "kick", url: string): void {
  const next = loadStreamRecents(service).filter(
    (item) => item.url.toLowerCase() !== url.toLowerCase(),
  );
  saveStreamRecents(service, next);
  deps?.renderMusicTab();
}

export async function launchWebAppTarget(
  service: AnyWebAppId,
  rawUrl: string,
  inPip: boolean,
): Promise<void> {
  const url = cleanWebAppUrl(rawUrl) || defaultHomeFor(service);
  if (!url || !isRestorableWebAppUrl(service, url)) return;
  rememberWebAppUrl(service, url);
  if (service === "twitch" || service === "kick") {
    rememberStreamRecent(service, url);
  }
  if (inPip) {
    await youtubePipOpenUrl(service, url, 0).catch(() => undefined);
  } else {
    await webAppNavigate(service, url).catch(() => undefined);
  }
  window.setTimeout(() => void deps?.refreshMedia(), 900);
}

export async function submitWebAppChannel(
  service: "twitch" | "kick",
  inPip: boolean,
): Promise<void> {
  const input = document.getElementById("ov-webapp-channel-input") as HTMLInputElement | null;
  const raw = input?.value ?? (draftService === service ? draftInput : "");
  const target = normalizeStreamTarget(service, raw);
  if (!target) return;
  draftInput = "";
  if (input) input.value = "";
  await launchWebAppTarget(service, target.url, inPip);
  deps?.renderMusicTab();
}

/** Renders the interactive Twitch / Kick / Apple Music / Custom Web App pane inside the overlay. */
export function webAppPaneHtml(service: AnyWebAppId, currentUrl = ""): string {
  const home = defaultHomeFor(service);
  const lastUrl = cleanWebAppUrl(currentUrl) || savedWebAppUrl(service) || "";
  const iconName = sourceIcon(service);
  const label = sourceLabel(service);

  if (service !== "applemusic" && service !== "twitch" && service !== "kick") {
    const pipTarget = lastUrl || home;
    const canPip = isPipCapableApp(service);
    return `<div class="ov-sp-library ov-webapp-pane">
      <div class="ov-empty-block">
        <div class="ov-empty-icon">${icon(iconName, 28)}</div>
        <div class="ov-empty-title">${esc(label)}</div>
        <div class="ov-empty-desc">${esc(t("overlay.webAppHint"))}</div>
        <div class="ov-webapp-pane-actions">
          ${canPip && pipTarget ? `<button type="button" class="btn primary small" data-ov="webapp-open-pip" data-service="${esc(service)}" data-url="${esc(pipTarget)}">${icon("monitor", 13)} <span>${esc(t("music.pip"))}</span></button>` : ""}
          <button type="button" class="btn ${canPip && pipTarget ? "ghost" : "primary"} small" data-ov="sp-open">
            ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
          </button>
        </div>
      </div>
    </div>`;
  }

  if (service === "applemusic") {
    const queue = (browseCache.get("applemusic")?.items ?? []).filter((it) => it.kind === "track");
    const queueHtml = queue.length
      ? `<div class="ov-sp-panes">
          <div class="ov-sp-pane">
            <div class="ov-webapp-section-head">
              <span>${esc(t("overlay.upNext"))}</span>
              <button type="button" class="icon-btn small" data-ov="webapp-browse-refresh" data-service="applemusic" title="${esc(t("webapp.reload"))}">${icon("refresh", 11)}</button>
            </div>
            ${queue
              .map(
                (track) => {
                  const art = safeOverlayArtUrl(track.art);
                  return `<button type="button" class="ov-sp-row ov-am-queue-row${track.active ? " is-active" : ""}" data-ov="webapp-am-queue" data-index="${track.index ?? 0}">
                  ${art ? `<img class="ov-sp-row-art" src="${esc(art)}" alt="" />` : `<span class="ov-sp-row-art ov-sp-row-art-empty">${icon("applemusic", 14)}</span>`}
                  <span class="ov-sp-row-meta">
                    <span class="ov-sp-row-name">${esc(track.title)}</span>
                    <span class="ov-sp-row-sub">${esc(track.subtitle || label)}</span>
                  </span>
                  ${track.active ? `<span class="ov-am-queue-dot" aria-hidden="true"></span>` : ""}
                </button>`;
                },
              )
              .join("")}
          </div>
        </div>
        <div class="ov-webapp-footer">
          <button type="button" class="btn ghost small" data-ov="sp-open">
            ${icon("external", 12)} <span>${esc(t("overlay.openPlayer"))}</span>
          </button>
        </div>`
      : `<div class="ov-empty-block">
          <div class="ov-empty-icon">${icon(iconName, 28)}</div>
          <div class="ov-empty-title">${esc(label)}</div>
          <div class="ov-empty-desc">${esc(t("overlay.webAppHint"))}</div>
          <div class="ov-webapp-pane-actions">
            <button type="button" class="btn primary small" data-ov="sp-open">
              ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
            </button>
          </div>
        </div>`;
    return `<div class="ov-sp-library ov-webapp-pane">${queueHtml}</div>`;
  }

  const draft = draftService === service ? draftInput : "";
  const liveChannels = (browseCache.get(service)?.items ?? []).filter(
    (item) => item.kind === "channel" && item.url,
  );
  const liveHtml = liveChannels.length
    ? `<div class="ov-webapp-recents ov-webapp-live-list">
        <div class="ov-webapp-section-head">
          <span>${esc(t("overlay.liveChannels"))}</span>
          <button type="button" class="icon-btn small" data-ov="webapp-browse-refresh" data-service="${service}" title="${esc(t("webapp.reload"))}">${icon("refresh", 11)}</button>
        </div>
        ${liveChannels
          .map(
            (ch) => {
              const art = safeOverlayArtUrl(ch.art);
              return `<div class="ov-sp-row ov-webapp-recent-row">
              <button type="button" class="ov-webapp-recent-main" data-ov="webapp-recent-pip" data-service="${service}" data-url="${esc(ch.url!)}" title="${esc(ch.subtitle || ch.title)}">
                ${art ? `<img class="ov-sp-row-art" src="${esc(art)}" alt="" />` : `<span class="ov-sp-row-art ov-sp-row-art-empty">${icon(iconName, 14)}</span>`}
                <span class="ov-sp-row-meta">
                  <span class="ov-sp-row-name">${esc(ch.title)}</span>
                  <span class="ov-sp-row-sub">${esc(ch.subtitle || label)}</span>
                </span>
                ${ch.viewers ? `<span class="ov-webapp-viewers tabular-nums"><span class="ov-webapp-live-dot"></span>${esc(ch.viewers)}</span>` : ""}
              </button>
              <button type="button" class="icon-btn small ov-sp-row-pip" data-ov="webapp-recent-pip" data-service="${service}" data-url="${esc(ch.url!)}" title="${esc(t("music.pip"))}">${icon("monitor", 12)}</button>
              ${streamChatUrl(service, ch.url!) ? `<button type="button" class="icon-btn small" data-ov="webapp-chat" data-url="${esc(streamChatUrl(service, ch.url!)!)}" title="${esc(t("overlay.streamChat"))}">${icon("users", 12)}</button>` : ""}
              <button type="button" class="icon-btn small" data-ov="webapp-recent-play" data-service="${service}" data-url="${esc(ch.url!)}" title="${esc(t("music.playPause"))}">${icon("play", 12)}</button>
            </div>`;
            },
          )
          .join("")}
      </div>`
    : "";

  const recents = loadStreamRecents(service);
  const recentsHtml = recents.length
    ? `<div class="ov-webapp-recents">
        <div class="ov-webapp-recents-head">${esc(t("overlay.recentChannels"))}</div>
        ${recents
          .map(
            (item) => `<div class="ov-sp-row ov-webapp-recent-row">
              <button type="button" class="ov-webapp-recent-main" data-ov="webapp-recent-pip" data-service="${service}" data-url="${esc(item.url)}" title="${esc(item.url)}">
                <span class="ov-sp-row-art ov-sp-row-art-empty">${icon(iconName, 14)}</span>
                <span class="ov-sp-row-meta">
                  <span class="ov-sp-row-name">${esc(item.label)}</span>
                  <span class="ov-sp-row-sub">${esc(label)}</span>
                </span>
              </button>
              <button type="button" class="icon-btn small ov-sp-row-pip" data-ov="webapp-recent-pip" data-service="${service}" data-url="${esc(item.url)}" title="${esc(t("music.pip"))}">${icon("monitor", 12)}</button>
              ${streamChatUrl(service, item.url) ? `<button type="button" class="icon-btn small" data-ov="webapp-chat" data-url="${esc(streamChatUrl(service, item.url)!)}" title="${esc(t("overlay.streamChat"))}">${icon("users", 12)}</button>` : ""}
              <button type="button" class="icon-btn small" data-ov="webapp-recent-play" data-service="${service}" data-url="${esc(item.url)}" title="${esc(t("music.playPause"))}">${icon("play", 12)}</button>
              <button type="button" class="icon-btn small" data-ov="webapp-recent-del" data-service="${service}" data-url="${esc(item.url)}" title="${esc(t("common.clear"))}">${icon("x", 11)}</button>
            </div>`,
          )
          .join("")}
      </div>`
    : !liveHtml
      ? `<div class="ov-empty-block ov-webapp-empty">
          <div class="ov-empty-icon">${icon(iconName, 24)}</div>
          <div class="ov-empty-title">${esc(label)}</div>
          <div class="ov-empty-desc">${esc(t("overlay.webAppHint"))}</div>
        </div>`
      : "";

  const resumeBtn = lastUrl && lastUrl !== DEFAULT_HOME[service]
    ? `<button type="button" class="btn ghost small" data-ov="webapp-open-pip" data-service="${service}" data-url="${esc(lastUrl)}">
        ${icon("monitor", 12)} <span>${esc(labelFromStreamUrl(service, lastUrl))} · ${esc(t("music.pip"))}</span>
      </button>`
    : "";

  const activeChatUrl = lastUrl ? streamChatUrl(service, lastUrl) : null;
  const chatBtn = activeChatUrl
    ? `<button type="button" class="btn ghost small" data-ov="webapp-chat" data-url="${esc(activeChatUrl)}" title="${esc(t("overlay.streamChat"))}">
        ${icon("users", 12)} <span>${esc(t("overlay.streamChat"))}</span>
      </button>`
    : "";

  return `<div class="ov-sp-library ov-webapp-pane">
    <div class="ov-webapp-quick">
      <div class="ov-sp-search-box ov-webapp-input-box">
        ${icon(iconName, 13)}
        <input
          type="text"
          id="ov-webapp-channel-input"
          data-service="${service}"
          autocomplete="off"
          spellcheck="false"
          placeholder="${esc(t("overlay.channelPlaceholder"))}"
          value="${esc(draft)}"
        />
      </div>
      <button type="button" class="btn primary small" data-ov="webapp-go-pip" data-service="${service}" title="${esc(t("overlay.watchInPip"))}">
        ${icon("monitor", 12)} <span>${esc(t("music.pip"))}</span>
      </button>
      <button type="button" class="btn ghost small" data-ov="webapp-go" data-service="${service}" title="${esc(t("music.playPause"))}">
        ${icon("play", 12)}
      </button>
    </div>
    <div class="ov-sp-panes">
      <div class="ov-sp-pane">
        ${liveHtml}
        ${recentsHtml}
      </div>
    </div>
    <div class="ov-webapp-footer">
      ${resumeBtn}
      ${chatBtn}
      <button type="button" class="btn ghost small" data-ov="sp-open">
        ${icon("external", 12)} <span>${esc(t("overlay.openPlayer"))}</span>
      </button>
    </div>
  </div>`;
}
