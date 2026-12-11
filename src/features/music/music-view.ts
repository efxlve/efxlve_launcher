/**
 * Launcher Player page: Spotify, YouTube Music and YouTube in one page.
 *
 * Spotify keeps the embedded `open.spotify.com` interface plus the librespot
 * Connect receiver described in `spotify_host.rs`. YouTube Music and YouTube
 * need no server-side player: their normal pages decode audio/video in the
 * webview itself, so the tab is the player.
 *
 * The page shows one native child at a time through the same slot. Leaving the
 * page or switching tabs parks a playing child off-screen instead of suspending
 * it, so music and videos keep playing in the background.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { childBounds } from "../../core/child-bounds";
import { isTauri } from "../../core/constants";
import { viewEl } from "../../core/dom";
import { icon } from "../../core/icons";
import {
  mediaPageVisible,
  singleMediaSource,
  visibleMediaSources,
  type MediaSource,
} from "../../core/page-visibility";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { t } from "../../i18n";
import { esc } from "../../core/utils";
import { COVERING_ROOT_IDS, setView } from "../store/store-view";
import {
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
/**
 * The tab the user picked in this visit. Cleared on leaving the page, so the
 * next visit starts on the first enabled service in the saved order.
 */
let currentSource: MediaSource | null = null;

/** The active tab: the picked one, else the first enabled in the saved order. */
export function activeMediaSource(): MediaSource {
  if (currentSource && mediaPageVisible(currentSource)) return currentSource;
  return visibleMediaSources()[0] ?? "spotify";
}

/** Switches the media center tab, swapping the native child webview. */
export function setMediaSource(next: MediaSource): void {
  if (!mediaPageVisible(next)) return;
  if (next === activeMediaSource()) {
    currentSource = next;
    return;
  }
  currentSource = next;
  lastAppliedBounds = "";
  if (playerVisible) hideSource(playerVisible);
  playerVisible = null;
  document.querySelector<HTMLElement>(".music")?.setAttribute("data-media", next);
  paintHeaderTabs();
  paintHeaderActions();
  syncPlayer();
}

/** Re-applies the header, the sidebar row and the child after a settings change. */
export function refreshMediaShell(reset = false): void {
  if (reset || (currentSource && !mediaPageVisible(currentSource))) currentSource = null;
  document
    .querySelector<HTMLElement>(".music")
    ?.setAttribute("data-media", activeMediaSource());
  paintHeaderTabs();
  paintHeaderActions();
  if (onMusicView()) syncPlayer();
}

/**
 * Turning a service off must also stop it: a playing child is parked
 * off-screen and would otherwise keep making sound with no tab left to reach.
 */
export function stopMediaService(source: MediaSource): void {
  if (playerVisible === source) {
    playerVisible = null;
    lastAppliedBounds = "";
  }
  if (currentSource === source) currentSource = null;
  if (source === "spotify") {
    void invoke("spotify_player_destroy").catch(() => undefined);
    void spotifyPlaybackControl("pause").catch(() => undefined);
    return;
  }
  void mediaPlayerDestroy(source as MediaService).catch(() => undefined);
}

const MEDIA_LABEL_KEYS: Record<MediaSource, string> = {
  spotify: "overlay.tabSpotify",
  ytmusic: "music.youtubeMusic",
  youtube: "music.youtube",
};

const MEDIA_ICONS: Record<MediaSource, "spotify" | "youtube-music" | "youtube"> = {
  spotify: "spotify",
  ytmusic: "youtube-music",
  youtube: "youtube",
};

/** The sidebar row follows the only enabled service, or stays generic. */
export function paintMediaSidebar(): void {
  const row = document.getElementById("sb-media");
  const iconHost = document.getElementById("sb-media-icon");
  const label = document.getElementById("sb-media-label");
  if (!row || !iconHost || !label) return;
  const single = singleMediaSource();
  const key = single ? MEDIA_LABEL_KEYS[single] : "nav.media";
  iconHost.innerHTML = icon(single ? MEDIA_ICONS[single] : "music", 18);
  label.dataset.i18n = key;
  label.textContent = t(key);
  row.setAttribute("data-i18n-title", key);
  row.title = t(key);
}

/** The overlay asked to open a Spotify link here: show the page. */
if (isTauri) {
  void listen("spotify-open", () => {
    setMediaSource("spotify");
    if (S.view === "music") return;
    setView("music");
    render();
  });
  // The overlay's "Open Player" hands over a YouTube source.
  void listen<string>("media-open", (event) => {
    const service = event.payload;
    if (service !== "ytmusic" && service !== "youtube") return;
    setMediaSource(service);
    if (S.view === "music") {
      // The overlay's library page parks the child webview even when this view
      // was already open behind it. Force a fresh show instead of leaving a black slot.
      lastAppliedBounds = "";
      scheduleSync();
      return;
    }
    setView("music");
    render();
  });
}

function onMusicView(): boolean {
  // The view host can still hold the page markup after the view changed (the
  // store page renders into its child webview), so the page state decides:
  // only the current view may bring an embedded player back.
  return S.view === "music" && Boolean(viewEl?.querySelector(".music"));
}

function coversOpen(): boolean {
  if (COVERING_ROOT_IDS.some((id) => document.getElementById(id)?.firstElementChild)) return true;
  // The couch sheets and the palette are HTML above the native child. They are
  // not store-covering roots, but they still need the child parked underneath.
  return Boolean(document.querySelector("#palette-root .palette, #couch-root .couch-layer, #couch-root .couch-keyboard-layer"));
}

/* ---------- Rendering ---------- */

/** Header tabs: one segmented control, the same one the stores use. */
function paintHeaderTabs(): void {
  const nav = document.getElementById("media-tabs");
  if (!nav) return;
  const active = activeMediaSource();
  const visible = visibleMediaSources();
  // The saved order is the tab order; appending in order moves the buttons.
  for (const source of visible) {
    const tab = nav.querySelector<HTMLElement>(`.tab[data-media="${source}"]`);
    if (tab) nav.append(tab);
  }
  nav.querySelectorAll<HTMLElement>(".tab[data-media]").forEach((tab) => {
    const source = tab.dataset.media as MediaSource;
    const shown = mediaPageVisible(source);
    const isActive = shown && source === active;
    tab.hidden = !shown;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-current", isActive ? "page" : "false");
  });
}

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
  if (!onMusicView()) {
    if (host.childElementCount > 0) host.innerHTML = "";
    host.classList.remove("has-actions");
    host.dataset.ready = "";
    return;
  }
  const source = activeMediaSource();
  if (source !== "spotify") {
    // The YouTube pages have no browser chrome; a stuck consent or error page
    // needs a reload without closing the child from the task manager.
    host.innerHTML = `<button class="btn ghost small" data-music="player-pip" title="${esc(t("music.pip"))}">${icon("monitor", 14)} ${esc(t("music.pip"))}</button><button class="btn ghost small" data-music="player-reload" title="${esc(t("music.reload"))}">${icon("refresh", 14)} ${esc(t("music.reload"))}</button>`;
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
  if (onMusicView()) syncPlayer();
}

/** Wires the media page once it is on screen. */
export function hydrateMusic(): void {
  ensurePolling();
  observeSlot();
  void refreshStatus();
  paintHeaderTabs();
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

/** Hides every embedded player when another page takes over. */
export function hideMediaPlayers(): void {
  paintHeaderActions();
  currentSource = null;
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
  void mediaPlayerHide(source as MediaService).catch(() => undefined);
}

function syncPlayer(): void {
  if (!pageSettled) return;
  const slot = document.getElementById("music-webview-slot");
  if (!slot || !onMusicView() || coversOpen()) {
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
        if (!onMusicView() || activeMediaSource() !== "spotify") hideSource("spotify");
      })
      .catch(() => {
        if (lastAppliedBounds === boundsKey) lastAppliedBounds = "";
      });
    return;
  }
  void mediaPlayerShow(source as MediaService, bounds.x, bounds.y, bounds.width, bounds.height)
    .then(() => {
      // The user may have switched tabs while the page was being created; a
      // late child must not paint over the new tab.
      if (!onMusicView() || activeMediaSource() !== source) {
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
    if (onMusicView()) scheduleSync();
  });
  slotObserver.observe(slot);
}

let slotObserver: ResizeObserver | null = null;
let syncRaf: number | null = null;
let settleTimer: number | null = null;

function ensurePolling(): void {
  if (pollTimer !== null) return;
  pollTimer = window.setInterval(() => {
    if (document.hidden || !onMusicView()) return;
    void refreshStatus();
  }, 2500);
  window.addEventListener("resize", () => {
    if (playerVisible) syncPlayer();
  });
  // Any covering surface (the changelog, a dialog, the palette) parks the child.
  const observer = new MutationObserver(() => {
    if (onMusicView()) syncPlayer();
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
        toast(String(error).replace(/^Error: /, ""), "err");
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
