/**
 * Launcher media center: Spotify, YouTube Music and YouTube in one page.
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
import { isTauri, MEDIA_LAST_SOURCE_KEY } from "../../core/constants";
import { viewEl } from "../../core/dom";
import { icon } from "../../core/icons";
import { mediaPageVisible, type MediaSource } from "../../core/page-visibility";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { t } from "../../i18n";
import { esc } from "../../core/utils";
import { COVERING_ROOT_IDS, setView } from "../store/store-view";
import {
  mediaPlayerBack,
  mediaPlayerHide,
  mediaPlayerReload,
  mediaPlayerShow,
  type MediaService,
} from "./media-client";
import {
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type SpotifyPlaybackStatus,
} from "./spotify-client";

const SOURCES: MediaSource[] = ["spotify", "ytmusic", "youtube"];

let playback: SpotifyPlaybackStatus = { paired: false, running: false, deviceName: "Efxlve Launcher" };
let engineBusy = false;
let pollTimer: number | null = null;
/** The source whose child webview is on screen right now. */
let playerVisible: MediaSource | null = null;

function visibleSources(): MediaSource[] {
  return SOURCES.filter((source) => mediaPageVisible(source));
}

function storedSource(): MediaSource {
  const raw = localStorage.getItem(MEDIA_LAST_SOURCE_KEY);
  return raw === "ytmusic" || raw === "youtube" || raw === "spotify" ? raw : "spotify";
}

/** The active tab, always one that still has a visible tab. */
export function activeMediaSource(): MediaSource {
  const stored = storedSource();
  if (mediaPageVisible(stored)) return stored;
  const first = visibleSources()[0] ?? "spotify";
  if (first !== stored) {
    try {
      localStorage.setItem(MEDIA_LAST_SOURCE_KEY, first);
    } catch {
      // Storage is best-effort; the session value still drives the page.
    }
  }
  return first;
}

/** Switches the media center tab, swapping the native child webview. */
export function setMediaSource(next: MediaSource): void {
  if (!mediaPageVisible(next) || next === activeMediaSource()) return;
  try {
    localStorage.setItem(MEDIA_LAST_SOURCE_KEY, next);
  } catch {
    // The page still switches for this session.
  }
  if (playerVisible) hideSource(playerVisible);
  playerVisible = null;
  document.querySelector<HTMLElement>(".music")?.setAttribute("data-media", next);
  document.querySelectorAll<HTMLElement>(".media-tab").forEach((tab) => {
    const active = tab.dataset.media === next;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-current", active ? "page" : "false");
  });
  paintHeaderActions();
  syncPlayer();
}

/** The overlay asked to open a Spotify link here: show the page. */
if (isTauri) {
  void listen("spotify-open", () => {
    setMediaSource("spotify");
    if (S.view === "music") return;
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

function tabIcon(source: MediaSource): string {
  if (source === "spotify") return icon("spotify", 15);
  if (source === "youtube") return icon("youtube", 15);
  return icon("music", 15);
}

function tabLabel(source: MediaSource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "youtube") return t("music.youtube");
  return t("music.youtubeMusic");
}

function renderTabs(): string {
  const sources = visibleSources();
  // One service: the tab strip would only repeat the sidebar row.
  if (sources.length < 2) return "";
  const active = activeMediaSource();
  return `
    <nav class="media-tabs" aria-label="${esc(t("music.servicesLabel"))}">
      ${sources
        .map(
          (source) => `
        <button type="button" class="media-tab${source === active ? " active" : ""}" data-act="media-tab" data-media="${source}" aria-current="${source === active ? "page" : "false"}">
          ${tabIcon(source)}
          <span>${esc(tabLabel(source))}</span>
        </button>`,
        )
        .join("")}
    </nav>`;
}

export function renderMusic(): string {
  if (!isTauri) {
    return `<div class="music music-embedded"><div class="card music-connect"><h2>${esc(t("music.title"))}</h2><p class="music-note">${esc(t("music.desktopOnly"))}</p></div></div>`;
  }
  const active = activeMediaSource();
  return `
    <div class="music music-embedded" data-media="${active}">
      ${renderTabs()}
      <div class="music-webview-slot" id="music-webview-slot"></div>
    </div>`;
}

/** Header row: Spotify's Back/Reload/pairing hints only when Spotify is open. */
function paintHeaderActions(): void {
  const host = document.getElementById("page-header-actions");
  if (!host) return;
  if (!onMusicView() || activeMediaSource() !== "spotify") {
    if (host.childElementCount > 0) host.innerHTML = "";
    host.classList.remove("has-actions");
    host.dataset.ready = "";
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
  if (!playerVisible) return;
  hideSource(playerVisible);
  playerVisible = null;
}

function hideSource(source: MediaSource): void {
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
    return;
  }
  const rect = slot.getBoundingClientRect();
  if (rect.width < 50 || rect.height < 50) return;
  const source = activeMediaSource();
  if (playerVisible && playerVisible !== source) {
    hideSource(playerVisible);
    playerVisible = null;
  }
  playerVisible = source;
  const bounds = childBounds(rect);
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
      .catch(() => undefined);
    return;
  }
  void mediaPlayerShow(source as MediaService, bounds.x, bounds.y, bounds.width, bounds.height)
    .then(() => {
      // The user may have switched tabs while the page was being created; a
      // late child must not paint over the new tab.
      if (!onMusicView() || activeMediaSource() !== source) hideSource(source);
      else scheduleSync();
    })
    .catch(() => undefined);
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
  engineBusy = true;
  try {
    playback = await spotifyPlaybackStart();
    paintHeaderActions();
  } catch (error) {
    toast(String(error).replace(/^Error: /, ""), "err");
  }
  engineBusy = false;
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
