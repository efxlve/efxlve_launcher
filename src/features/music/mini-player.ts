/**
 * Sidebar mini player and the playing equalizer next to the Spotify row.
 *
 * Both follow the launcher's own Connect receiver, and the page's own engine
 * while that is the one making sound — nothing else on Windows shows up here.
 * The collapsed rail keeps just the transport buttons (CSS handles the layout
 * via `html.sb-narrow`).
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../core/constants";
import { miniPlayerVisible } from "../../core/page-visibility";
import { icon } from "../../core/icons";
import { render } from "../../core/render";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { setView } from "../store/store-view";
import { closeChangelogModal } from "../changelog/changelog-view";
import { closeNotifPanel } from "../notifications/notifications";
import { setPresenceMedia } from "../presence/presence";
import {
  formatTime,
  spotifyPageNow,
  spotifyPageSeek,
  spotifyPageVolume,
  spotifyPlaybackControl,
  spotifyPlaybackNow,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  spotifySignedIn,
  type NowPlaying,
  type SpotifyPageNow,
} from "./spotify-client";

let current: NowPlaying | null = null;
let signedIn = false;
let baseMs = 0;
let baseAt = 0;

/** The page's position at the last poll, so its label keeps ticking too. */
let pageBaseMs = 0;
let pageBaseAt = 0;

/** Keep an in-flight seek from being overwritten by the next poll. */
let pageSeekHoldUntil = 0;
let receiverSeekHoldUntil = 0;

/** What the page reports through its Media Session (its own engine). */
let pageNow: SpotifyPageNow | null = null;

/** The last page track with a title, kept through the track-change gap. */
let lastPage: SpotifyPageNow | null = null;

/** When the page last reported actual sound; the card survives a short gap. */
let lastPageLiveAt = 0;
const PAGE_GAP_MS = 3000;

/** Last page volume (0–100); the slider shows it when the page is the source. */
let lastPageVolume = 100;

/** The page track to paint: the current one, or the last one during a gap. */
function pageForDisplay(): SpotifyPageNow | null {
  return pageNow?.title ? pageNow : lastPage;
}

/** True while the page itself is actually producing sound. */
function pageIsLive(): boolean {
  // Spotify's web player can keep Media Session paused while its protected
  // playback runs; `audio` is the renderer's own state from WebView2.
  const live = Boolean(pageNow?.playing || pageNow?.audio);
  if (live) lastPageLiveAt = Date.now();
  return live;
}

/** True while the page, not the Connect receiver, is the card's source. */
function pageIsPlaying(): boolean {
  if (pageIsLive()) return true;
  // A loaded page track is still worth showing while it buffers or is paused,
  // as long as the receiver is not the one playing.
  if (pageNow?.title && !current?.isPlaying) return true;
  // A track change briefly reports no sound (and sometimes no fragment at
  // all). Keep the card for a moment instead of hiding and re-showing it.
  return Date.now() - lastPageLiveAt < PAGE_GAP_MS;
}

/** Runs a press from the page bar once; the id makes repeats idempotent. */
let lastCommandId = 0;

function runPageCommand(command: { name: string; id: number } | null | undefined): void {
  if (!command || !command.id || command.id === lastCommandId) return;
  lastCommandId = command.id;
  if (command.name === "music-back") void invoke("spotify_player_back").catch(() => undefined);
  else if (command.name === "music-reload") void invoke("spotify_player_reload").catch(() => undefined);
  else if (command.name === "notif-close") {
    closeNotifPanel();
    closeChangelogModal();
  }
}

/** Wires the sidebar player once; safe to call on every boot. */
export function initMiniPlayer(): void {
  if (!isTauri) return;
  const mini = document.getElementById("sb-mini");
  if (!mini || mini.dataset.ready === "1") return;
  mini.dataset.ready = "1";
  // Stays hidden until a track plays (paint decides).

  const prev = mini.querySelector<HTMLElement>('[data-mini="prev"]');
  const toggle = mini.querySelector<HTMLElement>('[data-mini="toggle"]');
  const next = mini.querySelector<HTMLElement>('[data-mini="next"]');
  const volumeIcon = mini.querySelector<HTMLElement>(".sb-mini-volume-icon");
  const volume = document.getElementById("sb-mini-volume") as HTMLInputElement | null;
  // The tooltips and labels live as `data-i18n-*` attributes on the static
  // markup, so a language change refreshes them; nothing here sets them once.
  if (prev) prev.innerHTML = icon("skip-back", 16);
  if (toggle) toggle.innerHTML = icon("play", 16);
  if (next) next.innerHTML = icon("skip-forward", 16);
  if (volumeIcon) volumeIcon.innerHTML = icon("volume-2", 13);

  document.addEventListener("click", (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>("[data-mini]")?.dataset.mini;
    if (!action) return;
    if (action === "toggle") {
      if (current || pageIsPlaying()) void control(current?.isPlaying ? "pause" : "play");
      else void startAndPlay();
    } else if (action === "prev") {
      if (current || pageIsPlaying()) void control("previous");
    } else if (action === "next") {
      if (current || pageIsPlaying()) void control("next");
    } else if (action === "open") {
      openCurrent();
    }
  });

  volume?.addEventListener("change", () => {
    const value = Number(volume.value);
    if (pageIsPlaying()) {
      lastPageVolume = value;
      void spotifyPageVolume(value).catch(() => undefined);
      // Read the page's media volume back once the change lands.
      window.setTimeout(() => void quickRefresh(), 300);
      return;
    }
    void spotifyPlaybackControl("volume", value).catch(() => undefined);
  });

  // Scrub the timeline: click or drag, then one seek on release.
  const progress = mini.querySelector<HTMLElement>(".sb-mini-progress");
  progress?.addEventListener("pointerdown", (event) => {
    const page = pageForDisplay();
    const pageMode = pageIsPlaying();
    const duration = pageMode ? (page?.durationMs ?? 0) : (current?.durationMs ?? 0);
    if (duration <= 0) return;
    const rect = progress.getBoundingClientRect();
    // The collapsed rail hides the bar; nothing to scrub then.
    if (rect.width < 8) return;
    event.preventDefault();
    const seek = (clientX: number): number => {
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      if (pageMode) {
        pageBaseMs = ratio * duration;
        pageBaseAt = Date.now();
      } else {
        baseMs = ratio * duration;
        baseAt = Date.now();
      }
      paintProgress();
      return ratio;
    };
    seek(event.clientX);
    const move = (ev: PointerEvent) => seek(ev.clientX);
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const ratio = seek(ev.clientX);
      if (pageMode) {
        pageSeekHoldUntil = Date.now() + 1200;
        void spotifyPageSeek(ratio).catch(() => undefined);
        window.setTimeout(() => void quickRefresh(), 700);
      } else {
        receiverSeekHoldUntil = Date.now() + 1200;
        void spotifyPlaybackControl("seek", Math.round(ratio * duration)).catch(() => undefined);
        window.setTimeout(() => void refresh(), 700);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });

  window.setInterval(() => {
    if (document.hidden) return;
    void refresh();
  }, 10000);
  void refresh();
  // Catch up at once when the launcher comes back instead of waiting for the
  // next slow tick.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
}

/* The fast loop only runs while something is playing.
 *
 * It used to poll the receiver three times a second, forever: an idle launcher
 * kept a WebView2 process busy (measured ~16% of a core) for nothing. Now the
 * one-second loop exists only during playback; while signed in but idle a slow
 * poll still notices the user pressing play, and when signed out nothing runs
 * (the ten-second refresh above keeps looking for a sign-in). */
let fastTimer = 0;
let idleTimer = 0;

function setPolling(playing: boolean): void {
  if (playing && !fastTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
    fastTimer = window.setInterval(() => {
      if (document.hidden) return;
      void quickRefresh();
      paintProgress();
    }, 1000);
    return;
  }
  if (!playing && fastTimer) {
    window.clearInterval(fastTimer);
    fastTimer = 0;
  }
  if (!playing && signedIn && !idleTimer) {
    idleTimer = window.setInterval(() => {
      if (!document.hidden) void quickRefresh();
    }, 3000);
  }
  if (!signedIn && idleTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
  }
}

/** The sidebar card is a shortcut to the Spotify page, nothing else. */
function openCurrent(): void {
  setView("music");
  render();
}

/** Nothing loaded: make sure the receiver runs, then start its last context. */
async function startAndPlay(): Promise<void> {
  const status = await spotifyPlaybackStatus().catch(() => null);
  if (!status?.running) {
    await spotifyPlaybackStart().catch(() => undefined);
  }
  await spotifyPlaybackControl("play").catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 900);
}

/** Key of what the card shows; the Discord presence only fires on change. */
let lastShownKey = "";

function shownKey(): string {
  const page = pageForDisplay();
  if (pageIsPlaying() && page) return `page|${page.title}|${page.artist}|${pageIsLive()}`;
  if (current) return `recv|${current.title}|${current.artist}|${current.isPlaying}`;
  return "";
}

/** Discord follows whichever engine is actually playing: the page first. */
function syncPresence(): void {
  const key = shownKey();
  if (key === lastShownKey) return;
  lastShownKey = key;
  const page = pageForDisplay();
  if (pageIsPlaying() && page) {
    setPresenceMedia({
      title: page.title,
      artist: page.artist,
      album: page.album,
      artUrl: page.art,
      isPlaying: pageIsLive(),
      positionMs: page.positionMs,
      durationMs: page.durationMs,
    });
  } else if (current) {
    setPresenceMedia({
      title: current.title,
      artist: current.artist,
      album: current.album,
      artUrl: current.artUrl,
      isPlaying: current.isPlaying,
      positionMs: current.progressMs,
      durationMs: current.durationMs,
    });
  } else {
    setPresenceMedia(null);
  }
}

/**
 * Cheap pass, every second: only the playback state the card shows. The
 * session check is expensive and stays on the slow pass.
 */
async function quickRefresh(): Promise<void> {
  if (!signedIn) return;
  const status = await spotifyPlaybackStatus().catch(() => null);
  const engineOn = status?.running === true;
  const now = engineOn ? await spotifyPlaybackNow().catch(() => null) : null;
  if (now && Date.now() > receiverSeekHoldUntil) {
    baseMs = now.progressMs;
    baseAt = Date.now();
  }
  current = now;
  // The page publishes its own playback in its URL fragment (no navigation).
  pageNow = await spotifyPageNow().catch(() => null);
  if (pageNow?.title) lastPage = pageNow;
  if (
    (pageNow?.title || pageNow?.audio || pageNow?.playing) &&
    Date.now() > pageSeekHoldUntil
  ) {
    pageBaseMs = pageNow.positionMs;
    pageBaseAt = Date.now();
  }
  runPageCommand(pageNow?.command);
  paint();
  syncPresence();
}

/** Slow pass: the session check that gates the player, plus a safety refresh. */
async function refresh(): Promise<void> {
  // The player only exists for a signed-in Spotify account, and it stays out
  // of the way (recently played keeps the room) until something plays.
  signedIn = await spotifySignedIn().catch(() => false);
  if (!signedIn) {
    current = null;
    pageNow = null;
    lastPage = null;
    lastPageLiveAt = 0;
    lastShownKey = "";
    paint();
    setPresenceMedia(null);
    return;
  }
  await quickRefresh();
}

async function control(action: "play" | "pause" | "next" | "previous"): Promise<void> {
  // While the page plays through its own engine, the transport belongs to it.
  if (pageIsPlaying()) {
    const pageAction = action === "next" ? "next" : action === "previous" ? "previous" : "playpause";
    await invoke("spotify_page_control", { action: pageAction }).catch(() => undefined);
    window.setTimeout(() => void quickRefresh(), 500);
    return;
  }
  if ((action === "play" || action === "pause") && current) {
    current = { ...current, isPlaying: action === "play" };
    paint();
  }
  try {
    await spotifyPlaybackControl(action);
  } catch {
    // The next poll re-syncs.
  }
  window.setTimeout(() => void quickRefresh(), 400);
}

function paint(): void {
  const pageMode = pageIsPlaying();
  const pageLive = pageIsLive();
  const receiverLive = Boolean(current?.isPlaying);
  const live = pageLive || receiverLive;
  const page = pageForDisplay();
  const mini = document.getElementById("sb-mini");
  // Hidden until something actually plays: the recently played list is the
  // sidebar's priority, Spotify is secondary. Settings can turn it off.
  if (mini) mini.hidden = !signedIn || !miniPlayerVisible() || (!current && !pageMode);

  const eq = document.getElementById("sb-eq");
  if (eq) {
    eq.classList.toggle("playing", live);
    eq.classList.toggle("paused", !live && (pageMode || Boolean(current)));
  }
  setPolling(live);

  const title = document.getElementById("sb-mini-title");
  const artist = document.getElementById("sb-mini-artist");
  const art = document.getElementById("sb-mini-art");
  const toggle = document.querySelector<HTMLElement>('[data-mini="toggle"]');
  const volumeRow = document.querySelector<HTMLElement>(".sb-mini-volume");
  if (!title || !artist || !art || !toggle) return;

  if (pageMode && page) {
    // The page is the source: its track and its transport, no receiver timeline.
    title.textContent = page.title || t("mini.nothing");
    artist.textContent = page.artist;
    art.innerHTML = page.art ? `<img src="${esc(page.art)}" alt="" />` : icon("spotify", 18);
    toggle.innerHTML = icon(pageLive ? "pause" : "play", 16);
  } else if (!current) {
    title.textContent = t("mini.nothing");
    artist.textContent = "";
    art.innerHTML = icon("spotify", 18);
    toggle.innerHTML = icon("play", 16);
  } else {
    title.textContent = current.title || t("mini.nothing");
    artist.textContent = current.artist;
    art.innerHTML = current.artUrl ? `<img src="${esc(current.artUrl)}" alt="" />` : icon("spotify", 18);
    toggle.innerHTML = icon(current.isPlaying ? "pause" : "play", 16);
  }

  // The volume slider follows whichever engine is the source: the page's own
  // media element or the Connect receiver.
  const pageVolume = pageMode ? (page?.volume ?? lastPageVolume) : null;
  const receiverVolume = current?.volumePercent ?? null;
  const shownVolume = pageMode ? pageVolume : receiverVolume;
  if (volumeRow) volumeRow.hidden = shownVolume == null;
  const volumeIcon = document.querySelector<HTMLElement>(".sb-mini-volume-icon");
  if (volumeIcon) volumeIcon.innerHTML = icon(shownVolume === 0 ? "volume-x" : "volume-2", 13);
  const volume = document.getElementById("sb-mini-volume") as HTMLInputElement | null;
  if (volume && shownVolume != null && document.activeElement !== volume) {
    volume.value = String(shownVolume);
  }
  paintProgress();
}

/** Elapsed / total under the bar; `--:--` until a duration is known. */
function paintTimes(elapsedMs: number, totalMs: number): void {
  const elapsed = document.getElementById("sb-mini-elapsed");
  const total = document.getElementById("sb-mini-total");
  if (elapsed) elapsed.textContent = formatTime(Math.max(0, elapsedMs));
  if (total) total.textContent = totalMs > 0 ? formatTime(totalMs) : "--:--";
}

function paintProgress(): void {
  const fill = document.getElementById("sb-mini-fill");
  if (!fill) return;
  const page = pageForDisplay();
  if (pageIsPlaying() && page) {
    // The page publishes its own position; keep it ticking between polls.
    const total = page.durationMs;
    let elapsed = pageBaseMs;
    if (pageIsLive()) elapsed += Date.now() - pageBaseAt;
    elapsed = Math.min(elapsed, total > 0 ? total : Number.MAX_SAFE_INTEGER);
    fill.style.width = total > 0 ? `${Math.min(100, (elapsed / total) * 100)}%` : "0%";
    paintTimes(elapsed, total);
    return;
  }
  const duration = current?.durationMs ?? 0;
  let elapsed = baseMs;
  if (current?.isPlaying) elapsed += Date.now() - baseAt;
  elapsed = Math.max(0, Math.min(elapsed, duration || elapsed));
  fill.style.width = duration > 0 ? `${Math.min(100, (elapsed / duration) * 100)}%` : "0%";
  paintTimes(current ? elapsed : 0, duration);
}
