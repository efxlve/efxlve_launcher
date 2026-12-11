/**
 * Media app visibility.
 *
 * The popover is opened from the gear on a media app page. Every service is
 * its own page now, so this only switches pages on or off; the order is the
 * overlay's fallback source order and has no launcher UI.
 */

import {
  SHOW_SPOTIFY_KEY,
  SHOW_YOUTUBE_KEY,
  SHOW_YTMUSIC_KEY,
} from "../../core/constants";
import { appFor, paintPinnedApps } from "../../core/apps";
import { icon } from "../../core/icons";
import { replaceNavHistory, updatePageHeader } from "../../core/nav";
import {
  mediaPageVisible,
  mediaOrder,
  visibleMediaSources,
  type MediaSource,
} from "../../core/page-visibility";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { setView } from "../store/store-view";
import { stopMediaService } from "./music-view";

const VISIBILITY_KEYS: Record<MediaSource, string> = {
  spotify: SHOW_SPOTIFY_KEY,
  ytmusic: SHOW_YTMUSIC_KEY,
  youtube: SHOW_YOUTUBE_KEY,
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
  const leftPage = !enabled && S.view === source;
  if (leftPage) closeMediaSettings();
  paintPinnedApps();
  if (leftPage) {
    // The page just vanished; the app shelf is the honest place to stand, and
    // the history cursor must follow or Back would reopen the disabled app.
    setView("apps");
    replaceNavHistory({ view: "apps" });
    render();
    return;
  }
  updatePageHeader();
  renderMediaSettings();
}

function rowHtml(source: MediaSource, visible: boolean, lastOne: boolean): string {
  const app = appFor(source);
  const label = app ? t(app.labelKey) : source;
  return `
    <div class="media-settings-row${visible ? "" : " is-off"}">
      <span class="media-settings-icon">${icon(app?.icon ?? "music", 20)}</span>
      <span class="media-settings-main">
        <span class="media-settings-name">${esc(label)}</span>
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
  const visible = visibleMediaSources();
  host.innerHTML = `
    <div class="modal-backdrop media-settings-layer" data-act="media-settings-close">
      <div class="modal media-settings-modal" role="dialog" aria-modal="true" aria-labelledby="media-settings-title" data-act="prevent-modal-close">
        <div class="modal-head">
          <div>
            <h3 class="modal-title" id="media-settings-title">${esc(t("music.servicesLabel"))}</h3>
            <p class="media-settings-desc">${esc(t("music.servicesDesc"))}</p>
          </div>
          <button type="button" class="modal-close-btn" data-act="media-settings-close" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">${icon("x", 16)}</button>
        </div>
        <div class="media-settings-list">${order.map((source) => rowHtml(source, mediaPageVisible(source), visible.length === 1 && mediaPageVisible(source))).join("")}</div>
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
