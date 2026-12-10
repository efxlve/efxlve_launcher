/**
 * Sidebar mini player and the playing equalizer next to the media row.
 *
 * The card follows whichever media source is actually making sound: the
 * Spotify Connect receiver, Spotify's embedded page, YouTube Music or YouTube.
 * YouTube works signed out, so the card is not gated by a Spotify session.
 *
 * A source that starts playing takes the card and (unless another source is
 * already the fresh winner) pauses the others; the card's transport controls
 * always address the source on screen.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../../core/constants";
import { mediaPageVisible, miniPlayerVisible, type MediaSource } from "../../core/page-visibility";
import { icon } from "../../core/icons";
import { render } from "../../core/render";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { setView } from "../store/store-view";
import { closeChangelogModal } from "../changelog/changelog-view";
import { closeNotifPanel } from "../notifications/notifications";
import { setPresenceMedia } from "../presence/presence";
import { mediaPageControl, mediaPageNow, mediaPageSeek, type MediaPageAction, type MediaPageNow, type MediaService } from "./media-client";
import { setMediaSource } from "./music-view";
import {
  formatTime,
  spotifyPageNow,
  spotifyPageSeek,
  spotifyPlaybackControl,
  spotifyPlaybackNow,
  spotifyPlaybackStart,
  spotifyPlaybackStatus,
  type NowPlaying,
  type SpotifyPageNow,
} from "./spotify-client";

const SOURCES: MediaSource[] = ["spotify", "ytmusic", "youtube"];
const SERVICES: MediaService[] = ["ytmusic", "youtube"];

/** What the sidebar card shows, normalized across the four engines. */
interface MediaCard {
  source: MediaSource;
  /** Spotify only: which engine the card came from. */
  engine?: "page" | "receiver";
  title: string;
  artist: string;
  album: string;
  art: string;
  live: boolean;
  positionMs: number;
  durationMs: number;
  isAd: boolean;
  canSkipAd: boolean;
  isLive: boolean;
  seekable: boolean;
}

let card: MediaCard | null = null;
/** Interpolation reference for the card's progress bar. */
let baseMs = 0;
let baseAt = 0;
/** Keep an in-flight seek from being overwritten by the next poll. */
let seekHoldUntil = 0;

/** Raw source state from the last poll. */
let spotifyRunning = false;
let spotifyReceiver: NowPlaying | null = null;
let spotifyPage: SpotifyPageNow | null = null;
let yt: Record<MediaService, MediaPageNow | null> = { ytmusic: null, youtube: null };

/** Per-source audio state from the previous poll (a press is a transition). */
let liveBefore: Record<MediaSource, boolean> = { spotify: false, ytmusic: false, youtube: false };
let autoPauseAt = 0;

/* ---------- Building cards ---------- */

function ytCard(service: MediaService): MediaCard | null {
  const now = yt[service];
  if (!now || !mediaPageVisible(service) || (!now.title && !now.audio)) return null;
  return {
    source: service,
    title: now.title || t("mini.nothing"),
    artist: now.artist || (now.isLive ? t("music.live") : ""),
    album: now.album,
    art: now.art,
    live: Boolean(now.audio || now.playing),
    positionMs: now.positionMs,
    durationMs: now.durationMs,
    isAd: now.isAd,
    canSkipAd: now.canSkipAd,
    isLive: now.isLive,
    seekable: !now.isLive && now.durationMs > 0,
  };
}

function spotifyPageLive(): boolean {
  return Boolean(spotifyPage?.audio || spotifyPage?.playing);
}

function spotifyPageCard(): MediaCard | null {
  if (!mediaPageVisible("spotify") || !spotifyPage || (!spotifyPage.title && !spotifyPage.audio)) {
    return null;
  }
  return {
    source: "spotify",
    engine: "page",
    title: spotifyPage.title || t("mini.nothing"),
    artist: spotifyPage.artist,
    album: spotifyPage.album,
    art: spotifyPage.art,
    live: spotifyPageLive(),
    positionMs: spotifyPage.positionMs,
    durationMs: spotifyPage.durationMs,
    isAd: false,
    canSkipAd: false,
    isLive: false,
    seekable: spotifyPage.durationMs > 0,
  };
}

function spotifyReceiverCard(): MediaCard | null {
  if (!mediaPageVisible("spotify") || !spotifyRunning || !spotifyReceiver?.title) return null;
  return {
    source: "spotify",
    engine: "receiver",
    title: spotifyReceiver.title,
    artist: spotifyReceiver.artist,
    album: spotifyReceiver.album,
    art: spotifyReceiver.artUrl,
    live: spotifyReceiver.isPlaying,
    positionMs: spotifyReceiver.progressMs,
    durationMs: spotifyReceiver.durationMs,
    isAd: false,
    canSkipAd: false,
    isLive: false,
    seekable: spotifyReceiver.durationMs > 0,
  };
}

/* ---------- Source selection ---------- */

/**
 * Picks the card. A source that just became audible wins, so starting a video
 * takes over from the track that was playing; otherwise the current card keeps
 * its place while it still plays.
 */
function pickCard(all: MediaCard[]): MediaCard | null {
  let next: MediaCard | null = null;
  const live = all.filter((entry) => entry.live);
  const newly = live.filter((entry) => !liveBefore[entry.source]);
  for (const source of SOURCES) liveBefore[source] = live.some((entry) => entry.source === source);

  if (newly.length) {
    next = (card && newly.find((entry) => entry.source === card?.source)) || newly[0];
  } else if (live.length) {
    next = (card && live.find((entry) => entry.source === card?.source)) || live[0];
  } else if (card) {
    next = all.find((entry) => entry.source === card?.source && entry.title) ?? null;
  }
  if (!next) next = all.find((entry) => entry.title) ?? null;
  return next;
}

/** Pauses every other source that is still audible after a switch. */
async function pauseOtherSources(winner: MediaSource): Promise<void> {
  if (Date.now() - autoPauseAt < 4000) return;
  const tasks: Promise<unknown>[] = [];
  if (winner === "spotify") {
    for (const service of SERVICES) {
      const now = yt[service];
      if (now && (now.audio || now.playing)) tasks.push(mediaPageControl(service, "pause"));
    }
  } else {
    if (spotifyPageLive()) {
      tasks.push(invoke("spotify_page_control", { action: "playpause" }));
    }
    if (spotifyReceiver?.isPlaying) tasks.push(spotifyPlaybackControl("pause"));
  }
  // The embedded Spotify page and the receiver playing together would double
  // the audio even inside one source.
  if (spotifyPageLive() && spotifyReceiver?.isPlaying) {
    tasks.push(spotifyPlaybackControl("pause"));
  }
  if (!tasks.length) return;
  autoPauseAt = Date.now();
  await Promise.allSettled(tasks);
  window.setTimeout(() => void quickRefresh(), 600);
}

/* ---------- Boot & polling ---------- */

/** Wires the sidebar player once; safe to call on every boot. */
export function initMiniPlayer(): void {
  if (!isTauri) return;
  const mini = document.getElementById("sb-mini");
  if (!mini || mini.dataset.ready === "1") return;
  mini.dataset.ready = "1";
  // Stays hidden until a media source reports a track (paint decides).

  const prev = mini.querySelector<HTMLElement>('[data-mini="prev"]');
  const toggle = mini.querySelector<HTMLElement>('[data-mini="toggle"]');
  const next = mini.querySelector<HTMLElement>('[data-mini="next"]');
  // The tooltips and labels live as `data-i18n-*` attributes on the static
  // markup, so a language change refreshes them; nothing here sets them once.
  if (prev) prev.innerHTML = icon("skip-back", 16);
  if (toggle) toggle.innerHTML = icon("play", 16);
  if (next) next.innerHTML = icon("skip-forward", 16);

  document.addEventListener("click", (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>("[data-mini]")?.dataset.mini;
    if (!action) return;
    if (action === "toggle") {
      if (card) void control(card.live ? "pause" : "play");
      else openCurrent();
    } else if (action === "prev") {
      if (card) void control("previous");
    } else if (action === "next") {
      if (card?.isAd && card.canSkipAd) void skipAd();
      else if (card) void control("next");
    } else if (action === "open") {
      openCurrent();
    }
  });

  // Scrub the timeline: click or drag, then one seek on release.
  const progress = mini.querySelector<HTMLElement>(".sb-mini-progress");
  progress?.addEventListener("pointerdown", (event) => {
    const shown = card;
    if (!shown || !shown.seekable || shown.durationMs <= 0) return;
    const rect = progress.getBoundingClientRect();
    // The collapsed rail hides the bar; nothing to scrub then.
    if (rect.width < 8) return;
    event.preventDefault();
    const seek = (clientX: number): number => {
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      baseMs = ratio * shown.durationMs;
      baseAt = Date.now();
      paintProgress();
      return ratio;
    };
    seek(event.clientX);
    const move = (ev: PointerEvent) => seek(ev.clientX);
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const ratio = seek(ev.clientX);
      seekHoldUntil = Date.now() + 1200;
      void seekCard(shown, ratio).catch(() => undefined);
      window.setTimeout(() => void quickRefresh(), 700);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });

  window.setInterval(() => {
    if (document.hidden) return;
    void refresh();
  }, 8000);
  void refresh();
  // Catch up at once when the launcher comes back instead of waiting for the
  // next slow tick.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
}

/* The fast loop only runs while a source is making sound. */
let fastTimer = 0;
let idleTimer = 0;

function setPolling(live: boolean): void {
  if (live && !fastTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
    fastTimer = window.setInterval(() => {
      if (document.hidden) return;
      void quickRefresh();
      paintProgress();
    }, 1000);
    return;
  }
  if (!live && fastTimer) {
    window.clearInterval(fastTimer);
    fastTimer = 0;
  }
  const pageExists =
    spotifyRunning || Boolean(spotifyPage) || Boolean(yt.ytmusic) || Boolean(yt.youtube);
  if (!live && pageExists && !idleTimer) {
    idleTimer = window.setInterval(() => {
      if (!document.hidden) void quickRefresh();
    }, 4000);
  }
  if (!live && !pageExists && idleTimer) {
    window.clearInterval(idleTimer);
    idleTimer = 0;
  }
}

/** The sidebar card is a shortcut to the source's tab. */
function openCurrent(): void {
  if (card) setMediaSource(card.source);
  if (S.view === "music") return;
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

/* ---------- Presence ---------- */

/** Key of what the card shows; the Discord presence only fires on change. */
let lastShownKey = "";

function shownKey(): string {
  if (!card) return "";
  return `${card.source}|${card.title}|${card.artist}|${card.live}|${card.isLive}`;
}

/** Discord follows whichever source is actually playing; ads are skipped. */
function syncPresence(): void {
  if (!card || card.isAd) return;
  const key = shownKey();
  if (key === lastShownKey) return;
  lastShownKey = key;
  setPresenceMedia({
    title: card.title,
    artist: card.artist,
    album: card.album,
    artUrl: card.art,
    isPlaying: card.live,
    positionMs: card.positionMs,
    durationMs: card.durationMs,
    isLive: card.isLive,
    kind: card.source === "youtube" ? "watching" : "listening",
  });
}

/* ---------- Polling ---------- */

/**
 * Cheap pass: reads every source's published state, picks the card and feeds
 * the sidebar and Discord. Runs once a second only while something plays.
 */
async function quickRefresh(): Promise<void> {
  const status = await spotifyPlaybackStatus().catch(() => null);
  spotifyRunning = status?.running === true;
  const [receiver, page, ytmusic, youtube] = await Promise.all([
    spotifyRunning ? spotifyPlaybackNow().catch(() => null) : Promise.resolve(null),
    spotifyPageNow().catch(() => null),
    mediaPageNow("ytmusic").catch(() => null),
    mediaPageNow("youtube").catch(() => null),
  ]);
  spotifyReceiver = receiver;
  spotifyPage = page;
  yt = { ytmusic, youtube };

  // A page command from Spotify's own bar runs once; the id dedupes it.
  runPageCommand(page?.command);

  const all = [ytCard("ytmusic"), ytCard("youtube"), spotifyPageCard(), spotifyReceiverCard()].filter(
    (entry): entry is MediaCard => Boolean(entry),
  );
  const liveCount = all.filter((entry) => entry.live).length;
  const next = pickCard(all);
  const changed =
    next?.source !== card?.source || next?.engine !== card?.engine || next?.title !== card?.title;
  card = next;
  if (card && (changed || Date.now() > seekHoldUntil)) {
    baseMs = card.positionMs;
    baseAt = Date.now();
  }

  if (liveCount > 1 || (spotifyPageLive() && spotifyReceiver?.isPlaying)) {
    if (card) void pauseOtherSources(card.source);
  }

  paint();
  syncPresence();
}

/** Slow pass: catches a source starting while nothing was audible. */
async function refresh(): Promise<void> {
  await quickRefresh();
}

/* ---------- Transport ---------- */

function pageAction(action: "play" | "pause" | "next" | "previous"): string {
  if (action === "next") return "next";
  if (action === "previous") return "previous";
  return "playpause";
}

async function control(action: "play" | "pause" | "next" | "previous"): Promise<void> {
  const shown = card;
  if (!shown) {
    openCurrent();
    return;
  }
  if (shown.source === "spotify") {
    // While the page plays through its own engine, the transport belongs to it.
    if (shown.engine === "page") {
      await invoke("spotify_page_control", { action: pageAction(action) }).catch(() => undefined);
    } else if (spotifyReceiver) {
      if ((action === "play" || action === "pause") && card) {
        card = { ...card, live: action === "play" };
        paint();
      }
      await spotifyPlaybackControl(action).catch(() => undefined);
    } else {
      await startAndPlay();
    }
    window.setTimeout(() => void quickRefresh(), 400);
    return;
  }
  const message: MediaPageAction =
    action === "play" || action === "pause" ? "playpause" : action;
  await mediaPageControl(shown.source as MediaService, message).catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 400);
}

/** Presses the page's own "skip ad" while a skippable ad is running. */
async function skipAd(): Promise<void> {
  if (!card || card.source === "spotify") return;
  await mediaPageControl(card.source as MediaService, "skipad").catch(() => undefined);
  window.setTimeout(() => void quickRefresh(), 500);
}

async function seekCard(shown: MediaCard, ratio: number): Promise<void> {
  if (shown.source === "spotify") {
    if (shown.engine === "page") {
      await spotifyPageSeek(ratio).catch(() => undefined);
    } else {
      await spotifyPlaybackControl("seek", Math.round(ratio * shown.durationMs)).catch(() => undefined);
    }
    return;
  }
  await mediaPageSeek(shown.source as MediaService, ratio).catch(() => undefined);
}

/* ---------- Painting ---------- */

function sourceLabel(source: MediaSource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "ytmusic") return t("music.youtubeMusic");
  return t("music.youtube");
}

function sourceIcon(source: MediaSource): "spotify" | "youtube-music" | "youtube" {
  if (source === "spotify") return "spotify";
  if (source === "ytmusic") return "youtube-music";
  return "youtube";
}

function paint(): void {
  const live = Boolean(card?.live);
  const mini = document.getElementById("sb-mini");
  // Hidden until something actually plays: the recently played list is the
  // sidebar's priority. Settings can turn it off.
  if (mini) mini.hidden = !card || !miniPlayerVisible();

  const eq = document.getElementById("sb-eq");
  if (eq) {
    eq.classList.toggle("playing", live);
    eq.classList.toggle("paused", Boolean(card) && !live);
  }
  setPolling(live);

  const title = document.getElementById("sb-mini-title");
  const artist = document.getElementById("sb-mini-artist");
  const art = document.getElementById("sb-mini-art");
  const badge = document.getElementById("sb-mini-source");
  const toggle = document.querySelector<HTMLElement>('[data-mini="toggle"]');
  const next = document.querySelector<HTMLElement>('[data-mini="next"]');
  if (!title || !artist || !art || !toggle) return;

  if (!card) {
    title.textContent = t("mini.nothing");
    artist.textContent = "";
    art.innerHTML = icon("music", 18);
    if (badge) badge.hidden = true;
    toggle.innerHTML = icon("play", 16);
    if (next) {
      next.innerHTML = icon("skip-forward", 16);
      next.title = t("music.next");
      next.setAttribute("aria-label", t("music.next"));
      next.classList.remove("sb-mini-skip-ad");
    }
  } else {
    title.textContent = card.title;
    artist.textContent = card.artist;
    art.innerHTML = card.art ? `<img src="${esc(card.art)}" alt="" />` : icon(sourceIcon(card.source), 18);
    if (badge) {
      badge.hidden = false;
      const state = card.isAd ? t("music.ad") : card.isLive ? t("music.live") : "";
      badge.innerHTML = `${icon(sourceIcon(card.source), 10)}<span>${esc(
        state ? `${sourceLabel(card.source)} · ${state}` : sourceLabel(card.source),
      )}</span>`;
    }
    toggle.innerHTML = icon(card.live ? "pause" : "play", 16);
    if (next) {
      // While a skippable ad runs, the next slot belongs to the skip action;
      // YouTube's own player does the same.
      const skipping = card.isAd && card.canSkipAd;
      next.innerHTML = icon(skipping ? "x" : "skip-forward", 16);
      next.title = skipping ? t("music.skipAd") : t("music.next");
      next.setAttribute("aria-label", next.title);
      next.classList.toggle("sb-mini-skip-ad", skipping);
    }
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
  if (!card) {
    fill.style.width = "0%";
    paintTimes(0, 0);
    return;
  }
  if (card.isLive) {
    let elapsed = baseMs;
    if (card.live) elapsed += Date.now() - baseAt;
    fill.style.width = "0%";
    paintTimes(elapsed, 0);
    const total = document.getElementById("sb-mini-total");
    if (total) total.textContent = t("music.live");
    return;
  }
  const duration = card.durationMs;
  let elapsed = baseMs;
  if (card.live) elapsed += Date.now() - baseAt;
  elapsed = Math.max(0, Math.min(elapsed, duration || elapsed));
  fill.style.width = duration > 0 ? `${Math.min(100, (elapsed / duration) * 100)}%` : "0%";
  paintTimes(elapsed, duration);
}

/** Runs a press from Spotify's page bar once; the id makes repeats idempotent. */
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
