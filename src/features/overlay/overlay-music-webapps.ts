/**
 * Overlay quick-launch & recent-channel pane for Twitch, Kick and Apple Music.
 *
 * One-way dependency: configured by `overlay-music.ts`; never imports
 * `overlay-music.ts`. Lets a player in a game open any Twitch/Kick channel or
 * stream URL straight into corner PiP without leaving the game.
 */

import type { WebAppId } from "../../core/apps";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import {
  cleanWebAppUrl,
  isRestorableWebAppUrl,
  rememberWebAppUrl,
  savedWebAppUrl,
} from "../../core/web-app-urls";
import { t } from "../../i18n";
import { webAppNavigate, youtubePipOpenUrl } from "../music/media-client";
import { sourceIcon, sourceLabel } from "./overlay-music-helpers";

const RECENTS_KEY = "efxlve_overlay_stream_recents_v1";
const MAX_RECENTS = 8;

const DEFAULT_HOME: Record<WebAppId, string> = {
  applemusic: "https://music.apple.com/",
  twitch: "https://www.twitch.tv/",
  kick: "https://kick.com/",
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
  const existing = loadStreamRecents(service).filter(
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
  service: WebAppId,
  rawUrl: string,
  inPip: boolean,
): Promise<void> {
  const url = cleanWebAppUrl(rawUrl) || DEFAULT_HOME[service];
  if (!isRestorableWebAppUrl(service, url)) return;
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

/** Renders the interactive Twitch / Kick / Apple Music pane inside the overlay. */
export function webAppPaneHtml(service: WebAppId, currentUrl = ""): string {
  const lastUrl = cleanWebAppUrl(currentUrl) || savedWebAppUrl(service) || "";
  const iconName = sourceIcon(service);
  const label = sourceLabel(service);

  if (service === "applemusic") {
    const pipTarget = lastUrl || DEFAULT_HOME.applemusic;
    return `<div class="ov-sp-library ov-webapp-pane">
      <div class="ov-empty-block">
        <div class="ov-empty-icon">${icon(iconName, 28)}</div>
        <div class="ov-empty-title">${esc(label)}</div>
        <div class="ov-empty-desc">${esc(t("overlay.webAppHint"))}</div>
        <div class="ov-webapp-pane-actions">
          <button type="button" class="btn primary small" data-ov="webapp-open-pip" data-service="applemusic" data-url="${esc(pipTarget)}">
            ${icon("monitor", 13)} <span>${esc(t("music.pip"))}</span>
          </button>
          <button type="button" class="btn ghost small" data-ov="sp-open">
            ${icon("external", 13)} <span>${esc(t("overlay.openPlayer"))}</span>
          </button>
        </div>
      </div>
    </div>`;
  }

  const draft = draftService === service ? draftInput : "";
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
              <button type="button" class="icon-btn small" data-ov="webapp-recent-play" data-service="${service}" data-url="${esc(item.url)}" title="${esc(t("music.playPause"))}">${icon("play", 12)}</button>
              <button type="button" class="icon-btn small" data-ov="webapp-recent-del" data-service="${service}" data-url="${esc(item.url)}" title="${esc(t("common.clear"))}">${icon("x", 11)}</button>
            </div>`,
          )
          .join("")}
      </div>`
    : `<div class="ov-empty-block ov-webapp-empty">
        <div class="ov-empty-icon">${icon(iconName, 24)}</div>
        <div class="ov-empty-title">${esc(label)}</div>
        <div class="ov-empty-desc">${esc(t("overlay.webAppHint"))}</div>
      </div>`;

  const resumeBtn = lastUrl && lastUrl !== DEFAULT_HOME[service]
    ? `<button type="button" class="btn ghost small" data-ov="webapp-open-pip" data-service="${service}" data-url="${esc(lastUrl)}">
        ${icon("monitor", 12)} <span>${esc(labelFromStreamUrl(service, lastUrl))} · ${esc(t("music.pip"))}</span>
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
        ${recentsHtml}
      </div>
    </div>
    <div class="ov-webapp-footer">
      ${resumeBtn}
      <button type="button" class="btn ghost small" data-ov="sp-open">
        ${icon("external", 12)} <span>${esc(t("overlay.openPlayer"))}</span>
      </button>
    </div>
  </div>`;
}
