/**
 * Launcher media apps: Spotify, YouTube Music and YouTube each get their own
 * page (`spotify`, `ytmusic`, `youtube`).
 *
 * Spotify keeps the embedded `open.spotify.com` interface plus the librespot
 * Connect receiver described in `spotify_host.rs`. YouTube Music and YouTube
 * need no server-side player: their normal pages decode audio/video in the
 * webview itself, so the page is the player.
 *
 * A page shows its native child through the same slot. Leaving the page parks
 * a playing child off-screen instead of suspending it, so music and videos keep
 * playing in the background.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { childBounds } from "../../core/child-bounds";
import { isTauri } from "../../core/constants";
import { viewEl } from "../../core/dom";
import { icon } from "../../core/icons";
import {
  mediaPageVisible,
  mediaSourceOfView,
  visibleMediaSources,
  type MediaSource,
} from "../../core/page-visibility";
import { pushNavHistory } from "../../core/nav";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { t } from "../../i18n";
import { esc } from "../../core/utils";
import { rememberWebAppUrl, savedWebAppUrl } from "../../core/web-app-urls";
import { COVERING_ROOT_IDS, setView } from "../store/store-view";
import {
  localizePipError,
  mediaCurrentUrl,
  mediaPlayerBack,
  mediaPlayerDestroy,
  mediaPlayerHide,
  mediaPlayerReload,
  mediaPlayerShow,
  youtubePipCurrent,
  type MediaService,
} from "./media-client";
import {
  spotifyPlaybackControl,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type SpotifyPlaybackStatus,
} from "./spotify-client";

let playback: SpotifyPlaybackStatus = { paired: false, running: false, deviceName: "Efxlve Launcher" };
let engineBusy = false;
let pollTimer: number | null = null;
/** The source whose child webview is on screen right now. */
let playerVisible: MediaSource | null = null;
/** Last applied `source|x|y|width|height` sent to Rust, to avoid redundant show IPCs. */
let lastAppliedBounds = "";

/** The source the open page shows; each service is its own page. */
export function activeMediaSource(): MediaSource {
  return mediaSourceOfView(S.view) ?? visibleMediaSources()[0] ?? "spotify";
}

/**
 * Turning a service off must also stop it: a playing child is parked
 * off-screen and would otherwise keep making sound with no page left to reach.
 */
export function stopMediaService(source: MediaSource): void {
  if (playerVisible === source) {
    playerVisible = null;
    lastAppliedBounds = "";
  }
  if (source === "spotify") {
    void invoke("spotify_player_destroy").catch(() => undefined);
    void spotifyPlaybackControl("pause").catch(() => undefined);
    return;
  }
  void mediaPlayerDestroy(source as MediaService).catch(() => undefined);
}

/** The overlay asked to open a Spotify link here: show that app page. */
if (isTauri) {
  void listen("spotify-open", () => {
    if (!mediaPageVisible("spotify")) return;
    if (S.view === "spotify") {
      lastAppliedBounds = "";
      scheduleSync();
      return;
    }
    setView("spotify");
    pushNavHistory({ view: "spotify" });
    render();
  });
  // The overlay's "Open app" hands over a YouTube source.
  void listen<string>("media-open", (event) => {
    const service = event.payload;
    if ((service !== "ytmusic" && service !== "youtube") || !mediaPageVisible(service)) return;
    if (S.view === service) {
      // The overlay's library page parks the child webview even when this view
      // was already open behind it. Force a fresh show instead of leaving a black slot.
      lastAppliedBounds = "";
      scheduleSync();
      return;
    }
    setView(service);
    pushNavHistory({ view: service });
    render();
  });
  window.addEventListener("pagehide", () => {
    const active = playerVisible;
    if (active === "youtube" || active === "ytmusic") {
      void mediaCurrentUrl(active)
        .then((url) => rememberWebAppUrl(active, url))
        .catch(() => undefined);
    }
  });
}

function onMediaView(): boolean {
  // The view host can still hold the page markup after the view changed (the
  // store page renders into its child webview), so the page state decides:
  // only the current view may bring an embedded player back.
  return mediaSourceOfView(S.view) !== null && Boolean(viewEl?.querySelector(".music"));
}

function coversOpen(): boolean {
  if (COVERING_ROOT_IDS.some((id) => document.getElementById(id)?.firstElementChild)) return true;
  // The couch sheets and the palette are HTML above the native child. They are
  // not store-covering roots, but they still need the child parked underneath.
  return Boolean(document.querySelector("#palette-root .palette, #couch-root .couch-layer, #couch-root .couch-keyboard-layer"));
}

/* ---------- Rendering ---------- */

export function renderMusic(): string {
  if (!isTauri) {
    return `<div class="music music-embedded"><div class="card music-connect"><h2>${esc(t("music.title"))}</h2><p class="music-note">${esc(t("music.desktopOnly"))}</p></div></div>`;
  }
  const active = activeMediaSource();
  return `
    <div class="music music-embedded" data-media="${active}">
      <div class="music-webview-slot" id="music-webview-slot"></div>
    </div>`;
}

/** Header row: Spotify's engine actions, or a reload for the embedded pages. */
function paintHeaderActions(): void {
  const host = document.getElementById("page-header-actions");
  if (!host) return;
  if (!onMediaView()) {
    if (host.childElementCount > 0) host.innerHTML = "";
    host.classList.remove("has-actions");
    host.dataset.ready = "";
    return;
  }
  const source = activeMediaSource();
  if (source !== "spotify") {
    // The YouTube pages have no browser chrome; Back, PiP and Reload live in
    // the launcher header alongside the web app controls.
    host.innerHTML = `<button type="button" class="btn ghost small" data-music="player-back" title="${esc(t("music.back"))}">${icon("arrow-left", 14)}</button><button type="button" class="btn ghost small" data-music="player-pip" title="${esc(t("music.pip"))}">${icon("monitor", 14)} ${esc(t("music.pip"))}</button><button type="button" class="btn ghost small" data-music="player-reload" title="${esc(t("music.reload"))}">${icon("refresh", 14)} ${esc(t("music.reload"))}</button>`;
    host.classList.add("has-actions");
    host.dataset.ready = "1";
    return;
  }
  const pairBtn = !playback.paired
    ? `<button class="btn ghost small" data-music="player-pair" title="${esc(t("music.playbackPairingToast"))}">${icon("music", 14)} ${esc(t("accounts.openMusic"))}</button>`
    : "";
  const startBtn = playback.paired && !playback.running
    ? `<button class="btn ghost small" data-music="player-start">${icon("play", 14)} ${esc(t("music.startEngine"))}</button>`
    : "";
  // Back and Reload live in the player's own bar now (spotify_extension.js
  // injects them there); only the pairing hint stays in the launcher header.
  host.innerHTML = pairBtn + startBtn;
  host.classList.toggle("has-actions", Boolean(pairBtn || startBtn));
}

/* ---------- Embedded player placement ---------- */

/** False while the page-enter animation still moves the slot. */
let pageSettled = false;
let pageSettleTimer: number | null = null;

/** Places the child after the page-enter animation, not during it. */
function settlePage(): void {
  if (pageSettleTimer !== null) {
    window.clearTimeout(pageSettleTimer);
    pageSettleTimer = null;
  }
  pageSettled = true;
  if (onMediaView()) syncPlayer();
}

/** Wires the media page once it is on screen. */
export function hydrateMusic(): void {
  ensurePolling();
  observeSlot();
  void refreshStatus();
  paintHeaderActions();
  // The Spotify receiver is started only when the user asks for it. Starting
  // librespot while the page paints could take the whole launcher down on
  // machines where its audio backend fails before any interaction happened.
  //
  // The page-enter animation translates the slot for 180 ms. A native child
  // webview does not inherit that transform, so placing it during the
  // animation leaves it a few pixels low until the next sync. Wait for the
  // animation (or the short fallback) before showing it.
  pageSettled = false;
  if (pageSettleTimer !== null) window.clearTimeout(pageSettleTimer);
  const music = viewEl?.querySelector(".music");
  if (music) music.addEventListener("animationend", settlePage, { once: true });
  pageSettleTimer = window.setTimeout(settlePage, 240);
}

/**
 * Hides every embedded player when another page takes over. A web app owns the
 * header actions itself, so it asks the media shell not to clear them on the
 * way in.
 */
export function hideMediaPlayers(keepHeaderActions = false): void {
  if (!keepHeaderActions) paintHeaderActions();
  lastAppliedBounds = "";
  if (!playerVisible) return;
  hideSource(playerVisible);
  playerVisible = null;
}

function hideSource(source: MediaSource): void {
  if (playerVisible === source) lastAppliedBounds = "";
  if (source === "spotify") {
    void invoke("spotify_player_hide").catch(() => undefined);
    return;
  }
  const ytService = source as MediaService;
  void mediaCurrentUrl(ytService)
    .then((url) => rememberWebAppUrl(ytService, url))
    .catch(() => undefined);
  void mediaPlayerHide(ytService).catch(() => undefined);
}

function syncPlayer(): void {
  if (!pageSettled) return;
  const slot = document.getElementById("music-webview-slot");
  if (!slot || !onMediaView() || coversOpen()) {
    if (playerVisible) {
      hideSource(playerVisible);
      playerVisible = null;
    }
    lastAppliedBounds = "";
    return;
  }
  const rect = slot.getBoundingClientRect();
  if (rect.width < 50 || rect.height < 50) return;
  const source = activeMediaSource();
  if (playerVisible && playerVisible !== source) {
    hideSource(playerVisible);
    playerVisible = null;
    lastAppliedBounds = "";
  }
  const bounds = childBounds(rect);
  const boundsKey = `${source}|${bounds.x}|${bounds.y}|${bounds.width}|${bounds.height}`;
  if (playerVisible === source && boundsKey === lastAppliedBounds) return;
  playerVisible = source;
  lastAppliedBounds = boundsKey;
  if (source === "spotify") {
    void invoke("spotify_player_show", {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    })
      .then(() => {
        if (!onMediaView() || activeMediaSource() !== "spotify") hideSource("spotify");
      })
      .catch(() => {
        if (lastAppliedBounds === boundsKey) lastAppliedBounds = "";
      });
    return;
  }
  const ytService = source as MediaService;
  void mediaPlayerShow(ytService, bounds.x, bounds.y, bounds.width, bounds.height, savedWebAppUrl(ytService))
    .then(() => {
      // The user may have switched tabs while the page was being created; a
      // late child must not paint over the new tab.
      if (!onMediaView() || activeMediaSource() !== source) {
        hideSource(source);
        return;
      }
      // If the slot moved while the async child creation ran, schedule one
      // catch-up pass — never loop unconditionally when bounds already match.
      const currentSlot = document.getElementById("music-webview-slot");
      if (!currentSlot) return;
      const curRect = currentSlot.getBoundingClientRect();
      if (curRect.width < 50 || curRect.height < 50) return;
      const curBounds = childBounds(curRect);
      const curKey = `${source}|${curBounds.x}|${curBounds.y}|${curBounds.width}|${curBounds.height}`;
      if (curKey !== lastAppliedBounds) scheduleSync();
    })
    .catch(() => {
      if (lastAppliedBounds === boundsKey) lastAppliedBounds = "";
    });
}

/** rAF-throttled reposition: the sidebar drag/drawer moves the slot each frame. */
function scheduleSync(): void {
  if (syncRaf !== null) return;
  syncRaf = window.requestAnimationFrame(() => {
    syncRaf = null;
    syncPlayer();
  });
  // A trailing pass lands on the final rectangle once the transition ends.
  if (settleTimer !== null) window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    settleTimer = null;
    if (playerVisible) syncPlayer();
  }, 340);
}

/**
 * The slot's rectangle changes when the sidebar resizes or drawers open/close
 * (no window resize event fires for those), so follow its size directly.
 */
function observeSlot(): void {
  const slot = document.getElementById("music-webview-slot");
  if (!slot || typeof ResizeObserver === "undefined") return;
  slotObserver?.disconnect();
  slotObserver = new ResizeObserver(() => {
    if (onMediaView()) scheduleSync();
  });
  slotObserver.observe(slot);
}

let slotObserver: ResizeObserver | null = null;
let syncRaf: number | null = null;
let settleTimer: number | null = null;

function ensurePolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => {
    if (document.hidden || !onMediaView()) return;
    void refreshStatus();
  }, 2500);
  window.addEventListener("resize", () => {
    if (playerVisible) syncPlayer();
  });
  // Any covering surface (the changelog, a dialog, the palette) parks the child.
  const observer = new MutationObserver(() => {
    if (onMediaView()) syncPlayer();
  });
  for (const id of COVERING_ROOT_IDS) {
    const el = document.getElementById(id);
    if (el) observer.observe(el, { childList: true });
  }
  for (const id of ["palette-root", "couch-root"]) {
    const el = document.getElementById(id);
    if (el) observer.observe(el, { childList: true, subtree: true });
  }
}

/* ---------- Playback engine (automatic) ---------- */

async function refreshStatus(): Promise<void> {
  const status = await spotifyPlaybackStatus().catch(() => null);
  if (!status) return;
  const wasPaired = playback.paired;
  const wasRunning = playback.running;
  playback = status;
  if (wasPaired !== status.paired || wasRunning !== status.running) paintHeaderActions();
}

/* ---------- Playback engine (explicit) ---------- */

async function startEngine(): Promise<void> {
  if (engineBusy) return;
  engineBusy = true;
  try {
    playback = await spotifyPlaybackStart();
    paintHeaderActions();
  } catch (error) {
    toast(String(error).replace(/^Error: /, ""), "err");
  } finally {
    engineBusy = false;
  }
}

/* ---------- Actions ---------- */

document.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const action = target.closest<HTMLElement>("[data-music]")?.dataset.music;
  if (!action) return;

  if (action === "player-back") {
    const source = activeMediaSource();
    if (source === "spotify") void invoke("spotify_player_back").catch(() => undefined);
    else void mediaPlayerBack(source as MediaService).catch(() => undefined);
    return;
  }
  if (action === "player-pip") {
    const source = activeMediaSource();
    if (source !== "spotify") {
      void youtubePipCurrent(source as MediaService).catch((error) => {
        toast(localizePipError(error), "err");
      });
    }
    return;
  }
  if (action === "player-reload") {
    const source = activeMediaSource();
    if (source === "spotify") void invoke("spotify_player_reload").catch(() => undefined);
    else void mediaPlayerReload(source as MediaService).catch(() => undefined);
    return;
  }
  if (action === "player-pair") {
    toast(t("music.playbackPairingToast"), "");
    void startEngine();
    return;
  }
  if (action === "player-start") {
    void startEngine();
  }
});
