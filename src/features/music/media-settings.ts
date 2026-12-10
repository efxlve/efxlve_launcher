/**
 * Player page manager: service order, visibility and the default service.
 *
 * The popover is opened from the gear button next to the header search. The
 * first enabled service in the saved order is the tab the page opens on; the
 * sidebar row collapses to that service's own name and mark when it is the
 * only one left.
 */

import {
  SHOW_SPOTIFY_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
} from "../../core/constants";
import { icon } from "../../core/icons";
import { updatePageHeader } from "../../core/nav";
import {
  applySidebarPageVisibility,
  mediaOrder,
  mediaPageVisible,
  moveMediaOrder,
  visibleMediaSources,
  type MediaSource,
} from "../../core/page-visibility";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { paintMediaSidebar, refreshMediaShell, stopMediaService } from "./music-view";

const VISIBILITY_KEYS: Record<MediaSource, string> = {
  spotify: SHOW_SPOTIFY_KEY,
  ytmusic: SHOW_YTMUSIC_KEY,
  youtube: SHOW_YOUTUBE_KEY,
};

const LABEL_KEYS: Record<MediaSource, string> = {
  spotify: "overlay.tabSpotify",
  ytmusic: "music.youtubeMusic",
  youtube: "music.youtube",
};

const ICONS: Record<MediaSource, "spotify" | "youtube-music" | "youtube"> = {
  spotify: "spotify",
  ytmusic: "youtube-music",
  youtube: "youtube",
};

function root(): HTMLElement | null {
  return document.getElementById("media-settings-root");
}

export function isMediaSettingsOpen(): boolean {
  return Boolean(root()?.firstElementChild);
}

export function openMediaSettings(): void {
  const host = root();
  if (!host) return;
  renderMediaSettings();
  document.getElementById("media-settings-btn")?.setAttribute("aria-expanded", "true");
  window.setTimeout(() => host.querySelector<HTMLElement>(".modal-close-btn")?.focus(), 30);
}

export function closeMediaSettings(): void {
  const host = root();
  if (host) host.innerHTML = "";
  document.getElementById("media-settings-btn")?.setAttribute("aria-expanded", "false");
}

/** Shows/hides one service. The only enabled service cannot be turned off here. */
export function toggleMediaService(source: MediaSource, enabled: boolean): void {
  if (!enabled && visibleMediaSources().length === 1 && mediaPageVisible(source)) {
    renderMediaSettings();
    return;
  }
  try {
    localStorage.setItem(VISIBILITY_KEYS[source], String(enabled));
  } catch {
    // The session value still applies when storage is unavailable.
  }
  if (!enabled) stopMediaService(source);
  applySidebarPageVisibility();
  paintMediaSidebar();
  refreshMediaShell();
  updatePageHeader();
  renderMediaSettings();
}

/** Moves a service one step; the first enabled service is the opening tab. */
export function moveMediaService(source: MediaSource, direction: -1 | 1): void {
  moveMediaOrder(source, direction);
  refreshMediaShell(true);
  updatePageHeader();
  renderMediaSettings();
}

function rowHtml(source: MediaSource, index: number, order: MediaSource[], firstEnabled: MediaSource | null): string {
  const visible = mediaPageVisible(source);
  const lastOne = visible && visibleMediaSources().length === 1;
  const label = t(LABEL_KEYS[source]);
  const first = visible && source === firstEnabled;
  return `
    <div class="media-settings-row${visible ? "" : " is-off"}">
      <span class="media-settings-icon">${icon(ICONS[source], 20)}</span>
      <span class="media-settings-main">
        <span class="media-settings-name">${esc(label)}${first ? `<span class="media-settings-first">${esc(t("music.opensFirst"))}</span>` : ""}</span>
      </span>
      <span class="media-settings-order">
        <button type="button" class="icon-btn small" data-act="media-settings-move" data-media="${source}" data-dir="-1" ${index === 0 ? "disabled" : ""} title="${esc(t("music.moveUp"))}" aria-label="${esc(t("music.moveUp"))}">${icon("chevron-up", 14)}</button>
        <button type="button" class="icon-btn small" data-act="media-settings-move" data-media="${source}" data-dir="1" ${index === order.length - 1 ? "disabled" : ""} title="${esc(t("music.moveDown"))}" aria-label="${esc(t("music.moveDown"))}">${icon("chevron-down", 14)}</button>
      </span>
      <label class="switch" title="${esc(t("music.enabled"))}">
        <input type="checkbox" data-act="media-settings-toggle" data-media="${source}" aria-label="${esc(`${t("music.enabled")}: ${label}`)}" ${visible ? "checked" : ""} ${lastOne ? "disabled" : ""} />
        <span class="track"></span>
      </label>
    </div>`;
}

function renderMediaSettings(): void {
  const host = root();
  if (!host) return;
  const order = mediaOrder();
  const firstEnabled = order.find((source) => mediaPageVisible(source)) ?? null;
  host.innerHTML = `
    <div class="modal-backdrop media-settings-layer" data-act="media-settings-close">
      <div class="modal media-settings-modal" role="dialog" aria-modal="true" aria-labelledby="media-settings-title" data-act="prevent-modal-close">
        <div class="modal-head">
          <div>
            <h3 class="modal-title" id="media-settings-title">${esc(t("music.manageTitle"))}</h3>
            <p class="media-settings-desc">${esc(t("music.manageDesc"))}</p>
          </div>
          <button type="button" class="modal-close-btn" data-act="media-settings-close" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">${icon("x", 16)}</button>
        </div>
        <div class="media-settings-list">${order.map((source, index) => rowHtml(source, index, order, firstEnabled)).join("")}</div>
        <p class="media-settings-hint">${esc(t("music.manageHint"))}</p>
        <div class="modal-foot">
          <button type="button" class="btn ghost small" data-act="media-settings-close">${esc(t("common.close"))}</button>
        </div>
      </div>
    </div>`;
}

// The layer sits above the embedded child; Escape closes it before any other
// shell shortcut sees the key.
document.addEventListener(
  "keydown",
  (event) => {
    if (event.key !== "Escape" || !isMediaSettingsOpen()) return;
    event.stopPropagation();
    closeMediaSettings();
  },
  true,
);
