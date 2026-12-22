/**
 * Downloads page renderer and live speed chart.
 *
 * Renders the active download card (with the speed chart), the queue, pending
 * updates and recent installs as plain list rows. It reads shared state (S)
 * and never re-renders the whole page from progress events; live values are
 * patched by id from the IPC listener.
 */

import { IGNORED_UPDATES_KEY } from "../../core/constants";
import { dlTransferLive, dlTransferPaused, liveDlTransfers } from "../../core/download-metrics";
import { coverThumb, epicActionButtons } from "../../core/game-view";
import { emptyState, icon } from "../../core/icons";
import { cachedImage, IMAGE_HERO_WIDTH } from "../../core/picture-cache";
import { updateBadge } from "../../core/nav";
import { epicWideArt, gogToEpicSummary, libraryItemToSummary, sourceOfKey, summaryOf } from "../../core/selectors";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import type { DlMetrics, GameSource } from "../../core/types";
import { esc, fmtBytes, fmtPlaytime, fmtSpeed } from "../../core/utils";
import { currentLanguage, localizeMessage, formatSyncStamp, t } from "../../i18n";
import { storeName } from "../profile/profile-view";
import { storeLogo } from "../store/store-logos";
import { getRecentDownloads, type RecentDownload } from "../../core/recent";
import type { EpicSummary } from "../../epic";
import type { SteamDirectProgress, SteamGame } from "../../steam";
import { steamDownloadLabel, steamDownloadWaiting } from "../library/steam-library";
import { gogQueuedInstalls } from "../../core/gog-queue";
import { amazonQueuedInstalls } from "../../core/amazon-queue";
import { itchQueuedInstalls } from "../../core/itch-queue";
import type { ItchProgressEvent } from "../../itch";
import { ubiClientDownloads, type UbiDirectProgress } from "../../companion";
import { companionStoreId } from "../library/companion-library";
import { scheduleRender } from "../../core/render";
import { contextHintHtml, tipHintSeen } from "../tips/contextual-hints";
import { persistSteamDirectPaused } from "../steam-direct/steam-direct-actions";

const ubiClientKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
const percentFormatters = new Map<string, Intl.NumberFormat>();

/** Locale-correct percent label (tr `%50`, en `50%`). */
export function fmtPercent(value: number): string {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  try {
    const language = currentLanguage();
    let formatter = percentFormatters.get(language);
    if (!formatter) {
      formatter = new Intl.NumberFormat(language, {
        style: "percent",
        maximumFractionDigits: 0,
      });
      percentFormatters.set(language, formatter);
    }
    return formatter.format(clamped / 100);
  } catch {
    return `${Math.round(clamped)}%`;
  }
}

/** Hero image markup that stays on the cached-image pipeline and repaints on
 * connectivity changes instead of pinning a raw network URL. */
function heroArtImg(art: string | null | undefined): string {
  if (!art) return "";
  const attrs = art.startsWith("http")
    ? ` data-img-url="${esc(art)}" data-img-width="${IMAGE_HERO_WIDTH}"`
    : "";
  return `<img src="${esc(cachedImage(art, IMAGE_HERO_WIDTH))}"${attrs} data-cover-art alt="" decoding="async" />`;
}

/** Compact remaining time for a launcher-owned transfer. */
export function fmtEta(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${rest}s`;
  return `${rest}s`;
}

/** Live meta line for one itch.io transfer row. */
function itchRowMeta(progress: ItchProgressEvent): string {
  const speed = progress.speed > 0 ? fmtSpeed(progress.speed, S.speedInBits) : "";
  const eta = progress.eta && progress.eta > 0 ? fmtEta(progress.eta) : "";
  return [fmtPercent(progress.percent), speed, eta ? `${t("dl.etaShort")} ${eta}` : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Patches the mounted Downloads row; never rebuilds the page on a tick. */
export function patchItchDownloadRow(progress: ItchProgressEvent): void {
  const node = document.querySelector<HTMLElement>(`[data-dl-meta="${progress.id}"]`);
  if (node) node.textContent = itchRowMeta(progress);
}

/** Live meta line for one launcher-owned transfer row beside the hero card. */
export function dlActiveRowMeta(m: DlMetrics): string {
  const paused = dlTransferPaused(m.id);
  const bytes = m.totalBytes > 0
    ? `${fmtBytes(m.downloadedBytes)} / ${fmtBytes(m.totalBytes)}`
    : "";
  const speed = !paused && m.speedBytes > 0 ? fmtSpeed(m.speedBytes, S.speedInBits) : "";
  // Skip the placeholder ETA a starting transfer carries ("00:00:00", "--").
  const eta = !paused && m.phase === "downloading" && m.eta
    ? `${t("dl.etaShort")} ${localizeMessage(m.eta)}`
    : "";
  const status = paused
    ? t("dl.statusPaused")
    : m.phase === "starting"
      ? t("dl.starting")
      : m.phase === "finishing"
        ? t("dl.finishing")
        : "";
  return [status, fmtPercent(m.progress), bytes, speed, eta].filter(Boolean).join(" · ");
}
let ubiClientPoll: number | null = null;

/** Formats the live meta line for a Ubisoft CDN download row. */
export function ubiDirectRowMeta(job: UbiDirectProgress): string {
  const speed = job.bytesPerSecond > 0 ? fmtSpeed(job.bytesPerSecond, S.speedInBits) : "";
  const eta = job.etaSeconds > 0 ? t("move.eta", { eta: fmtEta(job.etaSeconds) }) : "";
  const files = job.totalFiles > 0 ? `${job.filesDone}/${job.totalFiles}` : "";
  return [
    `${fmtBytes(job.doneBytes)} / ${fmtBytes(job.totalBytes)}`,
    speed,
    eta,
    files,
    job.file,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Live meta line for one Steam direct-download row. */
export function steamDirectRowMeta(job: SteamDirectProgress): string {
  const speed = job.bytesPerSec > 0 ? fmtSpeed(job.bytesPerSec, S.speedInBits) : "";
  const files = job.totalFiles > 0 ? `${job.filesDone}/${job.totalFiles}` : "";
  const pct = job.totalBytes > 0
    ? fmtPercent((job.doneBytes / job.totalBytes) * 100)
    : "";
  const total = job.totalBytes > 0 ? fmtBytes(job.totalBytes) : t("common.calculating");
  const phase = job.phase === "repair"
    ? t("steamDirect.phaseRepair")
    : job.phase === "verify"
      ? t("steamDirect.phaseVerify")
      : job.phase === "finalizing"
        ? t("steamDirect.phaseFinalizing")
        : "";
  return [
    phase,
    pct,
    `${fmtBytes(job.doneBytes)} / ${total}`,
    speed,
    files,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** True when this Ubisoft library item is currently downloading via our CDN path. */
function isUbiCdnDownloading(game: { key: string; id: string; title: string }): boolean {
  if (S.ubiDirectInstalling.size === 0) return false;
  const storeId = companionStoreId(game.key);
  const titleKey = ubiClientKey(game.title);
  for (const productId of S.ubiDirectInstalling) {
    const tracked = S.ubiDirectApps[productId];
    if (tracked && tracked.appName === game.key) return true;
    const pid = String(productId);
    if (game.id === pid || storeId === pid) return true;
    const probeName = S.ubiDirect?.games.find((item) => item.productId === productId)?.name;
    if (probeName && ubiClientKey(probeName) === titleKey) return true;
  }
  return false;
}

/** Patch the library's Ubisoft rows from the live client download folders. */
function patchUbiClientDownloads(rows: { name: string; bytes: number }[]): void {
  let changed = false;
  for (const game of S.companionSummaries) {
    if (game.source !== "ubisoft") continue;
    // Leave launcher-owned CDN downloads alone; they do not write under Connect's `uplay_download`.
    if (isUbiCdnDownloading(game)) continue;
    const hit = rows.find((row) => ubiClientKey(row.name) === ubiClientKey(game.title));
    if (hit) {
      if (game.bytesDownloaded !== hit.bytes || !game.downloading) {
        game.bytesDownloaded = hit.bytes;
        game.downloading = true;
        changed = true;
      }
    } else if (game.downloading) {
      game.downloading = false;
      changed = true;
    }
  }
  if (changed && S.view === "downloads") scheduleRender();
}

/**
 * One probe of the Ubisoft client's download folders. The page calls this on
 * entry and a short interval keeps it live while something is transferring.
 * Rendering must never start it: `ubi_client_downloads` sizes every folder.
 */
function pollUbiClientDownloads(): void {
  if (S.view !== "downloads") {
    stopUbiClientPoll();
    return;
  }
  void ubiClientDownloads()
    .then((rows) => {
      patchUbiClientDownloads(rows);
      if (rows.length > 0) startUbiClientPoll();
      else stopUbiClientPoll();
    })
    .catch(() => undefined);
}

function startUbiClientPoll(): void {
  if (ubiClientPoll !== null) return;
  ubiClientPoll = window.setInterval(pollUbiClientDownloads, 3000);
}

function stopUbiClientPoll(): void {
  if (ubiClientPoll === null) return;
  window.clearInterval(ubiClientPoll);
  ubiClientPoll = null;
}

/** Probes the client once; called when the Downloads view is entered. */
export function probeUbisoftClientDownloads(): void {
  pollUbiClientDownloads();
}
export function pushSpeedData(netBytes: number, diskBytes: number): void {
  S.speedHistory.shift();
  S.speedHistory.push(netBytes);
  S.diskHistory.shift();
  S.diskHistory.push(diskBytes);
  if (netBytes > S.peakNetSpeedBytes) {
    S.peakNetSpeedBytes = netBytes;
  }
}

/** Coalesces chart redraws to at most one per animation frame. */
let speedCanvasRaf = 0;
export function scheduleDrawSpeedCanvas(): void {
  if (speedCanvasRaf) return;
  speedCanvasRaf = requestAnimationFrame(() => {
    speedCanvasRaf = 0;
    drawSpeedCanvas();
  });
}

export function drawSpeedCanvas(): void {
  // One chart element is on screen at a time: the Epic-style card for the
  // launcher's own transfers, the Steam card that mirrors it, or the generic
  // store card used by direct/itch/Ubisoft/EA transfers.
  const genericCanvas = document.getElementById("dl-generic-canvas") as HTMLCanvasElement | null;
  const steamCanvas = genericCanvas
    ? null
    : (document.getElementById("dl-steam-canvas") as HTMLCanvasElement | null);
  const canvas = genericCanvas
    ?? steamCanvas
    ?? (document.getElementById("dl-speed-canvas") as HTMLCanvasElement | null);
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = rect.width || canvas.clientWidth || 600;
  const height = rect.height || canvas.clientHeight || 120;

  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.resetTransform?.();
  ctx.scale(dpr, dpr);

  ctx.clearRect(0, 0, width, height);

  const netSeries = genericCanvas
    ? S.genericSpeedHistory
    : steamCanvas
      ? S.steamSpeedHistory
      : S.speedHistory;
  const diskSeries = genericCanvas || steamCanvas ? null : S.diskHistory;

  // Determine scale (max speed in bytes)
  const maxData = Math.max(...netSeries, ...(diskSeries ?? []), 1024 * 1024);
  const scaleMax = Math.max(maxData * 1.15, 1024 * 1024);

  // Draw horizontal grid lines (4 lines: 25%, 50%, 75%, 100%)
  ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (let i = 1; i <= 3; i++) {
    const y = height - height * (i * 0.25);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();

    const speedVal = scaleMax * (i * 0.25);
    ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
    ctx.font = "10px system-ui, sans-serif";
    ctx.setLineDash([]);
    ctx.fillText(`${fmtBytes(speedVal)}/s`, 8, y - 4);
    ctx.setLineDash([4, 4]);
  }
  ctx.setLineDash([]);

  const len = netSeries.length;
  const step = width / (len - 1);

  const drawSeries = (data: number[], strokeColor: string, fillColor: string) => {
    if (data.length < 2) return;

    const points: { x: number; y: number }[] = [];
    for (let i = 0; i < len; i++) {
      const val = data[i] ?? 0;
      const x = i * step;
      const y = height - (val / scaleMax) * (height - 12) - 6;
      points.push({ x, y: Math.max(6, Math.min(height - 6, y)) });
    }

    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const mx = (p0.x + p1.x) / 2;
      ctx.quadraticCurveTo(p0.x, p0.y, mx, (p0.y + p1.y) / 2);
    }
    const lastP = points[points.length - 1];
    ctx.lineTo(lastP.x, lastP.y);

    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();
  };

  // Colors mirror --ok (disk) and --accent (network) in tokens.css. Steam has
  // no disk counter, so its card draws the network line alone.
  if (diskSeries) drawSeries(diskSeries, "#2fb36d", "rgba(47, 179, 109, 0.08)");
  drawSeries(netSeries, "#f2f2f2", "rgba(255, 255, 255, 0.08)");
}

/** Stops the speed chart sampler (called when it is no longer needed). */
export function stopSpeedChartTimer(): void {
  if (S.speedChartTimer !== null) {
    window.clearInterval(S.speedChartTimer);
    S.speedChartTimer = null;
  }
}

/**
 * Samples download speed once per second while it is useful (active download, or
 * the downloads page showing history) and then stops itself entirely so the
 * launcher has zero idle background load.
 */
export function startSpeedChartTimer(): void {
  if (S.speedChartTimer !== null) return;
  S.speedChartTimer = window.setInterval(() => {
    // A minimized launcher does not draw the chart: skipping the sample keeps
    // the renderer out of the per-second paint/canvas loop while hidden.
    if (document.hidden) return;
    const featured = dlTransferLive(S.activeDlMetrics) ? S.activeDlMetrics : null;
    // The chart follows the featured card only: another store's paused slot
    // must not freeze a featured transfer that is still moving.
    const active = Boolean(featured && !dlTransferPaused(featured.id));
    const onDownloads = S.view === "downloads";
    // Steam's card rides the same clock: the pulse keeps S.steamSpeedBytes
    // fresh and this sampler pushes it into the chart.
    const steamCard = onDownloads && document.getElementById("dl-steam-card") !== null;
    const genericCard = onDownloads && document.getElementById("dl-generic-card") !== null;
    const hasData = S.speedHistory.some((v) => v > 0) || S.diskHistory.some((v) => v > 0);
    if (!active && !steamCard && !genericCard && !(onDownloads && hasData)) {
      stopSpeedChartTimer();
      return;
    }
    if (steamCard) {
      S.steamSpeedHistory.shift();
      S.steamSpeedHistory.push(S.steamSpeedBytes);
      if (S.steamSpeedBytes > S.steamPeakSpeedBytes) S.steamPeakSpeedBytes = S.steamSpeedBytes;
      paintSteamActiveCard();
      drawSpeedCanvas();
      return;
    }
    if (genericCard) {
      let job = genericActiveJob();
      if (job) {
        if (S.genericChartKey !== job.key) {
          S.genericChartKey = job.key;
          S.genericSpeedHistory.fill(0);
          S.genericPeakSpeedBytes = 0;
          genericRateSample = null;
        }
        const now = performance.now();
        if (job.speedBytes <= 0 && job.deriveSpeed !== false) {
          if (
            genericRateSample &&
            genericRateSample.key === job.key &&
            job.doneBytes > genericRateSample.done
          ) {
            const elapsed = (now - genericRateSample.at) / 1000;
            if (elapsed >= 0.25) {
              const derived = Math.round((job.doneBytes - genericRateSample.done) / elapsed);
              if (derived > 0) {
                job = { ...job, speedBytes: derived };
                if (job.totalBytes > job.doneBytes) {
                  job.etaText = fmtEta((job.totalBytes - job.doneBytes) / derived);
                }
              }
            }
          }
        }
        genericRateSample = { key: job.key, at: now, done: job.doneBytes };
        S.genericSpeedHistory.shift();
        S.genericSpeedHistory.push(job.speedBytes);
        if (job.speedBytes > S.genericPeakSpeedBytes) S.genericPeakSpeedBytes = job.speedBytes;
        paintGenericActiveCard(job);
        drawSpeedCanvas();
      }
      return;
    }
    pushSpeedData(active && featured ? featured.speedBytes || 0 : 0, active && featured ? featured.diskBytes || 0 : 0);
    if (onDownloads) drawSpeedCanvas();
  }, 1000);
}

// Hiding the window stops the sampler completely instead of waking it every
// second to do nothing; a visible window restarts the chart where it left off.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopSpeedChartTimer();
    return;
  }
  if (S.view === "downloads" || dlTransferLive(S.activeDlMetrics)) {
    startSpeedChartTimer();
  }
});

function thumbOf(s: EpicSummary | undefined): string {
  if (!s) return `<span class="row-thumb dl-thumb-ph">${icon("gamepad-2", 16)}</span>`;
  // Reuse the library card's cover chain. A flat Steam capsule that 404s is
  // repaired by the shared art fallback, and a missing cover becomes a tile
  // instead of an empty box.
  return coverThumb(s, "row-thumb");
}

/** Storefront identity plate: the mark plus its brand name, never a state colour. */
function storePlate(source: GameSource): string {
  return `<span class="dl-store">${storeLogo(source, 12, "dl-store-logo")}<span>${esc(storeName(source))}</span></span>`;
}

function section(title: string, count: number | null, body: string, action = ""): string {
  return `
    <section class="dl-section">
      <div class="dl-section-head"><h2 class="section-title">${title}${count !== null ? ` <span class="count">${count}</span>` : ""}</h2>${action}</div>
      <div class="list">${body}</div>
    </section>`;
}

function gameRow(s: EpicSummary | undefined, id: string, meta: string, actions: string, lead = ""): string {
  const title = esc(s?.title || id);
  return `
    <div class="row">
      ${lead}
      <div class="dl-row-open" role="button" tabindex="0" data-act="epic-detail" data-id="${esc(id)}" title="${title}">
        ${thumbOf(s)}
        <div class="row-main"><div class="row-title">${title}</div><div class="row-meta dl-row-meta">${storePlate(sourceOfKey(id))}<span class="dl-row-note" data-dl-meta="${esc(id)}">${meta}</span></div></div>
      </div>
      <div class="row-actions">${actions}</div>
    </div>`;
}

/** The currently downloading item: resolves live metrics, falling back to the progress map. */
function activeDownload(): DlMetrics | null {
  if (dlTransferLive(S.activeDlMetrics)) return S.activeDlMetrics;
  // Invariant: every live transfer is registered in `S.dlMetrics`. The lookups
  // below only cover a backend-named Epic job whose first event is in flight.
  const registered = liveDlTransfers();
  if (registered.length > 0) return registered[0];
  // The backend names the Epic job it is running. Using it avoids promoting a
  // queued entry in `S.downloads` to the hero card before its turn.
  const candidates = S.dlQueueStatus.active
    ? [S.dlQueueStatus.active]
    : [...S.downloads.keys()].filter((id) => !S.downloads.get(id)?.done && !S.dlQueueStatus.queue.includes(id));
  for (const id of candidates) {
    const d = S.downloads.get(id);
    if (d && !d.done) {
      return { id, title: d.title, progress: d.progress, done: false, speed: "—", speedBytes: 0, diskSpeed: "—", diskBytes: 0, eta: t("common.calculating"), downloadedBytes: 0, totalBytes: 0 };
    }
    // The backend says this transfer is active but its first progress event has
    // not reached the page yet. Show a starting card instead of an empty page
    // while legendary analyses the install.
    if (S.dlQueueStatus.active === id) {
      return {
        id,
        title: summaryOf(id)?.title || id,
        progress: 0,
        done: false,
        speed: t("dl.starting"),
        speedBytes: 0,
        diskSpeed: "—",
        diskBytes: 0,
        eta: t("common.calculating"),
        downloadedBytes: 0,
        totalBytes: 0,
        phase: "starting",
      };
    }
  }
  return null;
}

function renderActiveCard(dl: DlMetrics): string {
  const s = summaryOf(dl.id);
  const title = esc(s?.title || dl.title || dl.id);
  const art = s ? epicWideArt(s) || s.cover : null;
  // The cover and the title open the same game page as a library click, so a
  // downloading game is never a dead end.
  const detail = `role="button" tabindex="0" data-act="epic-detail" data-id="${esc(dl.id)}" title="${title}"`;
  const isAmazon = dl.id.startsWith("amazon::");
  // Nile has no pause and the launcher does not cancel an install, so the
  // Amazon card carries no queue controls.
  const paused = dlTransferPaused(dl.id);
  const phaseLabel = paused
    ? t("dl.statusPaused")
    : dl.phase === "starting"
      ? t("dl.starting")
      : dl.phase === "finishing"
        ? t("dl.finishing")
        : t("dl.statusActive");
  const pct = Math.round(dl.progress);
  const metric = (label: string, id: string, value: string): string =>
    `<div class="dl-metric"><span class="dl-metric-label">${label}</span><span class="dl-metric-value" id="${id}">${value}</span></div>`;
  return `
    <section class="card dl-active" data-dl-hero-id="${esc(dl.id)}">
      <div class="dl-active-art dl-active-open" ${detail}>${art ? `${heroArtImg(art)}` : ""}</div>
      <div class="dl-active-body">
        <div class="dl-active-head">
          <div class="dl-active-text dl-active-open" ${detail}>
            <div class="dl-active-title" title="${title}">${title}</div>
            ${storePlate(sourceOfKey(dl.id))}
            <span class="chip ${paused ? "warn" : "accent"}">${phaseLabel}</span>
          </div>
          <div class="row-actions">
            ${isAmazon
              ? `<button class="icon-btn" data-act="manage-game" data-id="${dl.id}" title="${t("common.manage")}">${icon("settings", 16)}</button>
            <button class="icon-btn danger" data-act="epic-cancel" data-id="${dl.id}" title="${t("common.cancel")}">${icon("x", 16)}</button>`
              : `${paused
                  ? `<button class="btn primary" data-act="dl-resume" data-id="${dl.id}">${icon("play", 13)} ${t("downloads.resume")}</button>`
                  : `<button class="btn" data-act="dl-pause" data-id="${dl.id}">${icon("pause", 13)} ${t("downloads.pause")}</button>`}
            <button class="icon-btn" data-act="manage-game" data-id="${dl.id}" title="${t("common.manage")}">${icon("settings", 16)}</button>
            <button class="icon-btn danger" data-act="epic-cancel" data-id="${dl.id}" title="${t("common.cancel")}">${icon("x", 16)}</button>`}
          </div>
        </div>
        <div class="dl-active-progress">
          <div class="progress${paused ? " warn" : ""}"><span id="dl-hero-fill" style="width:${pct}%"></span></div>
          <span class="dl-progress-pct" id="dl-hero-pct">${fmtPercent(pct)}</span>
        </div>
        <div class="dl-metrics-row">
          ${metric(t("dl.speed"), "dl-stat-speed", fmtSpeed(dl.speedBytes, S.speedInBits))}
          ${metric(t("dl.peak"), "dl-stat-peak", fmtSpeed(S.peakNetSpeedBytes, S.speedInBits))}
          ${metric(t("dl.disk"), "dl-stat-disk", fmtSpeed(dl.diskBytes, S.speedInBits))}
          ${metric(t("dl.eta"), "dl-stat-eta", localizeMessage(dl.eta) || t("dl.calculating"))}
          ${metric(t("dl.totalSize"), "dl-stat-bytes", dl.totalBytes > 0 ? `${fmtBytes(dl.downloadedBytes)} / ${fmtBytes(dl.totalBytes)}` : "—")}
        </div>
        <div class="dl-chart">
          <div class="dl-chart-legend">
            <span class="dl-legend-item"><span class="dl-legend-dot net"></span>${t("dl.legendNet")} <strong id="dl-legend-net-val">${esc(fmtSpeed(dl.speedBytes, S.speedInBits))}</strong></span>
            <span class="dl-legend-item"><span class="dl-legend-dot disk"></span>${t("dl.legendDisk")} <strong id="dl-legend-disk-val">${esc(fmtSpeed(dl.diskBytes, S.speedInBits))}</strong></span>
          </div>
          <canvas id="dl-speed-canvas"></canvas>
        </div>
      </div>
    </section>`;
}

/**
 * The non-Epic, non-Steam active transfer in the same card frame. Steam
 * direct, itch, native Ubisoft and native EA expose different progress types;
 * this normalizes them so every store gets the same download card.
 */
type GenericHeroKind = "steamDirect" | "itch" | "ubi" | "ea";

interface GenericHeroJob {
  kind: GenericHeroKind;
  key: string;
  title: string;
  source: GameSource;
  art: string | null;
  status: string;
  pct: number;
  speedBytes: number;
  diskBytes: number;
  etaText: string;
  doneBytes: number;
  totalBytes: number;
  detail: string;
  actions: string;
  barAttr: string;
  metaAttr: string;
  /** False while hashing/verifying so done-byte deltas are not shown as speed. */
  deriveSpeed?: boolean;
}

function heroSummary(key: string, fallback = ""): { title: string; art: string | null } {
  const s = summaryOf(key);
  return { title: s?.title || fallback || key, art: s ? epicWideArt(s) || s.cover : null };
}

function ubiDirectAppName(productId: number): string {
  const tracked = S.ubiDirectApps[productId]?.appName;
  if (tracked) return tracked;
  const game = S.companionSummaries.find(
    (row) =>
      row.source === "ubisoft" &&
      (row.id === String(productId) || companionStoreId(row.key) === String(productId)),
  );
  return game?.key || `ubisoft::${productId}`;
}

export function genericActiveJob(): GenericHeroJob | null {
  const direct = Object.values(S.steamDirectProgress)
    .filter((job) => S.steamDirectInstalling.has(job.appId))
    .sort((left, right) => left.appId.localeCompare(right.appId))[0];
  if (direct) {
    const appName = `steam::${direct.appId}`;
    const { title, art } = heroSummary(appName, direct.name);
    const pct = direct.totalBytes > 0
      ? Math.min(100, Math.round((direct.doneBytes / direct.totalBytes) * 100))
      : 0;
    const eta = direct.bytesPerSec > 0 && direct.totalBytes > direct.doneBytes
      ? fmtEta((direct.totalBytes - direct.doneBytes) / direct.bytesPerSec)
      : direct.phase === "finalizing"
        ? t("dl.finishing")
        : t("common.calculating");
    const pauseRequested = S.steamDirectPauseRequested.has(direct.appId);
    const pause = S.steamDirectVerifying.has(direct.appId)
      ? ""
      : `<button class="btn" data-act="steam-direct-pause" data-id="${esc(direct.appId)}" ${pauseRequested ? "disabled" : ""}>${icon("pause", 13)} ${t("steamDirect.pause")}</button>`;
    return {
      kind: "steamDirect",
      key: appName,
      title,
      source: "steam",
      art,
      status: direct.phase === "repair"
        ? t("steamDirect.phaseRepair")
        : direct.phase === "verify"
          ? t("steamDirect.phaseVerify")
          : direct.phase === "finalizing"
            ? t("steamDirect.phaseFinalizing")
            : t("dl.statusActive"),
      pct,
      speedBytes: direct.bytesPerSec,
      diskBytes: 0,
      etaText: eta,
      doneBytes: direct.doneBytes,
      totalBytes: direct.totalBytes,
      detail: direct.file || (direct.totalFiles > 0 ? `${direct.filesDone}/${direct.totalFiles}` : ""),
      actions: `${pause}<button class="icon-btn" data-act="manage-game" data-id="${esc(appName)}" title="${t("common.manage")}">${icon("settings", 16)}</button><button class="icon-btn danger" data-act="steam-direct-cancel" data-id="${esc(direct.appId)}" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      barAttr: `data-steam-direct-page-bar="${esc(direct.appId)}"`,
      metaAttr: `data-steam-direct-meta="${esc(direct.appId)}"`,
      deriveSpeed: direct.phase === "downloading",
    };
  }

  const itch = [...S.itchProgress.values()]
    .filter((job) => !job.done)
    .sort((left, right) => left.id.localeCompare(right.id))[0];
  if (itch) {
    const { title, art } = heroSummary(itch.id);
    return {
      kind: "itch",
      key: itch.id,
      title,
      source: "itch",
      art,
      status: t("dl.statusActive"),
      pct: Math.round(itch.percent),
      speedBytes: itch.speed,
      diskBytes: 0,
      etaText: itch.eta && itch.eta > 0 ? fmtEta(itch.eta) : t("common.calculating"),
      doneBytes: itch.downloaded,
      totalBytes: itch.total,
      detail: "",
      actions: `<button class="icon-btn" data-act="manage-game" data-id="${esc(itch.id)}" title="${t("common.manage")}">${icon("settings", 16)}</button><button class="icon-btn danger" data-act="itch-cancel" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      barAttr: "",
      metaAttr: `data-dl-meta="${esc(itch.id)}"`,
    };
  }

  const productId = [...S.ubiDirectInstalling].sort((left, right) => left - right)[0];
  const ubi = productId !== undefined ? S.ubiDirectProgress[productId] : undefined;
  if (ubi) {
    const key = ubiDirectAppName(productId);
    const { title, art } = heroSummary(
      key,
      S.ubiDirectApps[productId]?.title ||
        S.ubiDirect?.games.find((game) => game.productId === productId)?.name,
    );
    const pct = ubi.totalBytes > 0
      ? Math.min(100, Math.round((ubi.doneBytes / ubi.totalBytes) * 100))
      : 0;
    return {
      kind: "ubi",
      key,
      title,
      source: "ubisoft",
      art,
      status: t("dl.statusActive"),
      pct,
      speedBytes: ubi.bytesPerSecond,
      diskBytes: 0,
      etaText: ubi.etaSeconds > 0 ? fmtEta(ubi.etaSeconds) : t("common.calculating"),
      doneBytes: ubi.doneBytes,
      totalBytes: ubi.totalBytes,
      detail: ubi.file,
      actions: `<button class="icon-btn" data-act="manage-game" data-id="${esc(key)}" title="${t("common.manage")}">${icon("settings", 16)}</button><button class="icon-btn danger" data-act="ubi-direct-cancel" data-id="${esc(String(productId))}" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      barAttr: `data-ubi-direct-bar="${esc(String(productId))}" data-ubi-direct-page-bar="${esc(String(productId))}"`,
      metaAttr: `data-ubi-direct-meta="${esc(String(productId))}"`,
    };
  }

  const eaId = [...S.eaContentInstalling].sort()[0];
  const ea = eaId ? S.eaContentProgress[eaId] : undefined;
  if (ea) {
    const key = `ea::${ea.id}`;
    const { title, art } = heroSummary(key, ea.name);
    const pct = ea.phase === "touchup" || ea.phase === "done"
      ? 100
      : ea.totalBytes > 0
        ? Math.min(100, Math.round((ea.doneBytes / ea.totalBytes) * 100))
        : 0;
    return {
      kind: "ea",
      key,
      title,
      source: "ea",
      art,
      status: ea.phase === "planning"
        ? t("dl.starting")
        : ea.phase === "touchup"
          ? t("ea.installing")
          : t("dl.statusActive"),
      pct,
      speedBytes: 0,
      diskBytes: 0,
      etaText: t("common.calculating"),
      doneBytes: ea.doneBytes,
      totalBytes: ea.totalBytes,
      detail: ea.totalFiles > 0 ? `${ea.files}/${ea.totalFiles}` : "",
      actions: `<button class="icon-btn" data-act="manage-game" data-id="${esc(key)}" title="${t("common.manage")}">${icon("settings", 16)}</button><button class="icon-btn danger" data-act="ea-content-cancel" data-id="${esc(ea.id)}" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      barAttr: `data-ea-content-page-bar="${esc(ea.id)}"`,
      metaAttr: `data-ea-content-meta="${esc(ea.id)}"`,
    };
  }

  return null;
}

function renderGenericActiveCard(job: GenericHeroJob): string {
  if (S.genericChartKey !== job.key) {
    S.genericChartKey = job.key;
    S.genericSpeedHistory.fill(0);
    S.genericPeakSpeedBytes = 0;
  }
  const title = esc(job.title);
  const detail = `role="button" tabindex="0" data-act="epic-detail" data-id="${esc(job.key)}" title="${title}"`;
  const pct = Math.max(0, Math.min(100, Math.round(job.pct)));
  const speed = job.speedBytes > 0 ? fmtSpeed(job.speedBytes, S.speedInBits) : "—";
  const peak = S.genericPeakSpeedBytes > 0 ? fmtSpeed(S.genericPeakSpeedBytes, S.speedInBits) : "—";
  const disk = job.diskBytes > 0 ? fmtSpeed(job.diskBytes, S.speedInBits) : "—";
  const size = job.totalBytes > 0
    ? `${fmtBytes(job.doneBytes)} / ${fmtBytes(job.totalBytes)}`
    : t("common.calculating");
  const metric = (label: string, id: string, value: string): string =>
    `<div class="dl-metric"><span class="dl-metric-label">${label}</span><span class="dl-metric-value" id="${id}">${value}</span></div>`;
  return `
    <section class="card dl-active" id="dl-generic-card" data-hero-kind="${job.kind}" data-hero-key="${esc(job.key)}">
      <div class="dl-active-art dl-active-open" ${detail}>${heroArtImg(job.art)}</div>
      <div class="dl-active-body">
        <div class="dl-active-head">
          <div class="dl-active-text dl-active-open" ${detail}>
            <div class="dl-active-title" title="${title}">${title}</div>
            ${storePlate(job.source)}
            <span class="chip accent" id="dl-generic-status">${esc(job.status)}</span>
          </div>
          <div class="row-actions">${job.actions}</div>
        </div>
        <div class="dl-active-progress">
          <div class="progress"><span id="dl-generic-fill" ${job.barAttr} style="width:${pct}%"></span></div>
          <span class="dl-progress-pct" id="dl-generic-pct">${fmtPercent(pct)}</span>
        </div>
        <div class="dl-metrics-row">
          ${metric(t("dl.speed"), "dl-generic-speed", speed)}
          ${metric(t("dl.peak"), "dl-generic-peak", peak)}
          ${metric(t("dl.disk"), "dl-generic-disk", disk)}
          ${metric(t("dl.eta"), "dl-generic-eta", esc(job.etaText))}
          ${metric(t("dl.totalSize"), "dl-generic-bytes", size)}
        </div>
        <div class="dl-chart">
          <div class="dl-chart-legend">
            <span class="dl-legend-item"><span class="dl-legend-dot net"></span>${t("dl.legendNet")} <strong id="dl-generic-legend-net-val">${esc(speed)}</strong></span>
            <span class="dl-chart-detail" data-generic-detail title="${esc(job.detail)}">${esc(job.detail)}</span>
          </div>
          <canvas id="dl-generic-canvas"></canvas>
        </div>
        ${job.metaAttr ? `<span hidden ${job.metaAttr}></span>` : ""}
      </div>
    </section>`;
}

function paintGenericActiveCard(job: GenericHeroJob): void {
  const card = document.getElementById("dl-generic-card");
  if (!card || card.dataset.heroKey !== job.key) return;
  const pct = Math.max(0, Math.min(100, Math.round(job.pct)));
  const set = (id: string, text: string): void => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const fill = document.getElementById("dl-generic-fill");
  if (fill) fill.style.width = `${pct}%`;
  set("dl-generic-pct", fmtPercent(pct));
  set("dl-generic-status", job.status);
  set("dl-generic-speed", job.speedBytes > 0 ? fmtSpeed(job.speedBytes, S.speedInBits) : "—");
  set("dl-generic-peak", S.genericPeakSpeedBytes > 0 ? fmtSpeed(S.genericPeakSpeedBytes, S.speedInBits) : "—");
  set("dl-generic-disk", job.diskBytes > 0 ? fmtSpeed(job.diskBytes, S.speedInBits) : "—");
  set("dl-generic-eta", job.etaText);
  set("dl-generic-bytes", job.totalBytes > 0 ? `${fmtBytes(job.doneBytes)} / ${fmtBytes(job.totalBytes)}` : t("common.calculating"));
  set("dl-generic-legend-net-val", job.speedBytes > 0 ? fmtSpeed(job.speedBytes, S.speedInBits) : "—");
  const detail = document.querySelector<HTMLElement>("[data-generic-detail]");
  if (detail) {
    detail.textContent = job.detail;
    detail.title = job.detail;
  }
}

/** EA reports bytes but no speed; derive it from two one-second samples. */
let genericRateSample: { key: string; at: number; done: number } | null = null;

/** Seconds until a Steam transfer completes; null when speed or totals are unknown. */
function steamEtaSeconds(g: SteamGame): number | null {
  const total = g.bytesToDownload;
  const got = g.bytesDownloaded;
  if (S.steamSpeedBytes <= 0 || total <= 0 || got >= total) return null;
  return (total - got) / S.steamSpeedBytes;
}

function steamEtaText(g: SteamGame, waiting: boolean): string {
  if (waiting) return t("common.calculating");
  const secs = steamEtaSeconds(g);
  return secs === null ? "—" : fmtPlaytime(secs);
}

/**
 * The Steam transfer in the Epic-style active card: same frame, progress bar,
 * metrics and speed chart, fed by the one-second Steam pulse.
 */
function renderSteamActiveCard(g: SteamGame): string {
  const s = summaryOf(`steam::${g.appId}`);
  const title = esc(s?.title || g.name || g.appId);
  const art = s ? epicWideArt(s) || s.cover : null;
  const detail = `role="button" tabindex="0" data-act="epic-detail" data-id="${esc(`steam::${g.appId}`)}" title="${title}"`;
  const waiting = steamDownloadWaiting(g.appId);
  const total = g.bytesToDownload;
  const got = total > 0 ? Math.min(g.bytesDownloaded, total) : 0;
  const pct = total > 0 ? Math.round((got / total) * 100) : 0;
  const speedText = waiting || S.steamSpeedBytes <= 0 ? "—" : fmtSpeed(S.steamSpeedBytes, S.speedInBits);
  const metric = (label: string, id: string, value: string): string =>
    `<div class="dl-metric"><span class="dl-metric-label">${label}</span><span class="dl-metric-value" id="${id}">${value}</span></div>`;
  return `
    <section class="card dl-active" id="dl-steam-card" data-app-id="${esc(g.appId)}">
      <div class="dl-active-art dl-active-open" ${detail}>${art ? `${heroArtImg(art)}` : ""}</div>
      <div class="dl-active-body">
        <div class="dl-active-head">
          <div class="dl-active-text dl-active-open" ${detail}>
            <div class="dl-active-title" title="${title}">${title}</div>
            ${storePlate(sourceOfKey(`steam::${g.appId}`))}
            <span class="chip accent">${t("steam.downloading")}</span>
          </div>
          <div class="row-actions">
            <button class="btn ghost" data-act="steam-open-downloads">${icon("download", 13)} ${t("steam.openDownloads")}</button>
            <button class="btn ghost" data-act="steam-open-client">${icon("external", 13)} ${t("steam.openClient")}</button>
            <button class="icon-btn" data-act="manage-game" data-id="steam::${esc(g.appId)}" title="${t("common.manage")}">${icon("settings", 16)}</button>
          </div>
        </div>
        <div class="dl-active-progress">
          <div class="progress"><span id="dl-steam-hero-fill" style="width:${pct}%"></span></div>
          <span class="dl-progress-pct" id="dl-steam-hero-pct">${fmtPercent(pct)}</span>
        </div>
        <div class="dl-metrics-row">
          ${metric(t("dl.speed"), "dl-steam-stat-speed", speedText)}
          ${metric(t("dl.peak"), "dl-steam-stat-peak", fmtSpeed(S.steamPeakSpeedBytes, S.speedInBits))}
          ${metric(t("dl.disk"), "dl-steam-stat-disk", "—")}
          ${metric(t("dl.eta"), "dl-steam-stat-eta", steamEtaText(g, waiting))}
          ${metric(t("dl.totalSize"), "dl-steam-stat-bytes", total > 0 ? `${fmtBytes(got)} / ${fmtBytes(total)}` : t("common.calculating"))}
        </div>
        <div class="dl-chart">
          <div class="dl-chart-legend">
            <span class="dl-legend-item"><span class="dl-legend-dot net"></span>${t("dl.legendNet")} <strong id="dl-steam-legend-net-val">${esc(speedText)}</strong></span>
          </div>
          <canvas id="dl-steam-canvas"></canvas>
        </div>
      </div>
    </section>`;
}

/** Patches the visible Steam active card in place; called once a second. */
function paintSteamActiveCard(): void {
  const appId = document.getElementById("dl-steam-card")?.dataset.appId;
  if (!appId) return;
  const g = S.steamGames.find((x) => x.appId === appId);
  if (!g) return;
  const waiting = steamDownloadWaiting(appId);
  const total = g.bytesToDownload;
  const got = total > 0 ? Math.min(g.bytesDownloaded, total) : 0;
  const pct = total > 0 ? Math.round((got / total) * 100) : 0;
  const set = (id: string, text: string): void => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const fill = document.getElementById("dl-steam-hero-fill");
  if (fill) fill.style.width = `${pct}%`;
  set("dl-steam-hero-pct", fmtPercent(pct));
  const speedText = waiting || S.steamSpeedBytes <= 0 ? "—" : fmtSpeed(S.steamSpeedBytes, S.speedInBits);
  set("dl-steam-stat-speed", speedText);
  set("dl-steam-stat-peak", fmtSpeed(S.steamPeakSpeedBytes, S.speedInBits));
  set("dl-steam-stat-eta", steamEtaText(g, waiting));
  set("dl-steam-stat-bytes", total > 0 ? `${fmtBytes(got)} / ${fmtBytes(total)}` : t("common.calculating"));
  set("dl-steam-legend-net-val", speedText);
}

/** Toggle whether a game's pending update indicator is cleared/ignored. */
export function toggleIgnoreUpdate(appName: string): boolean {
  const isIgnored = S.ignoredUpdates.has(appName);
  if (isIgnored) {
    S.ignoredUpdates.delete(appName);
  } else {
    S.ignoredUpdates.add(appName);
  }
  localStorage.setItem(IGNORED_UPDATES_KEY, JSON.stringify([...S.ignoredUpdates]));
  updateBadge();
  const title = summaryOf(appName)?.title || appName;
  if (!isIgnored) {
    toast(t("dl.indicatorIgnoredToast", { title }));
  } else {
    toast(t("dl.indicatorRestoredToast", { title }));
  }
  return !isIgnored;
}

export function renderDownloads(): string {
  const active = activeDownload();
  // Transfers from other stores keep running beside the featured card; they
  // are listed as rows with their own progress and controls.
  const secondaryActive = liveDlTransfers().filter(
    (m) => m.id !== active?.id && !S.dlQueueStatus.queue.includes(m.id),
  );
  const steamDownloading = S.steamGames.filter((g) => g.downloading);
  // The first Steam transfer moves into the active card; extra simultaneous
  // transfers stay as rows under the section.
  const steamCardGame = !active ? steamDownloading[0] : undefined;
  // One provider-neutral card is used when Epic/Steam are not the active card.
  const genericHero = !active && !steamCardGame ? genericActiveJob() : null;
  const queueApps = S.dlQueueStatus.queue.filter((id) => !active || id !== active.id);

  // GOG games with a newer public build join the same updates list. Any title
  // that is already transferring or queued must not be offered again below it,
  // including a transfer from another store that is not the featured card.
  const itchActive = [...S.itchProgress.values()].filter((progress) => !progress.done);
  const itchQueued = itchQueuedInstalls();
  const busyIds = new Set<string>([
    ...(active ? [active.id] : []),
    ...S.dlMetrics.keys(),
    ...[...S.downloads.entries()].filter(([, d]) => !d.done).map(([id]) => id),
    ...S.dlQueueStatus.queue,
    ...gogQueuedInstalls().map((entry) => entry.appName),
    ...amazonQueuedInstalls().map((entry) => `amazon::${entry.id}`),
    ...itchActive.map((progress) => progress.id),
    ...itchQueued.map((entry) => `itch::${entry.id}`),
  ]);
  // Unfinished installs read from disk after a restart. They are not running,
  // so they get their own rows instead of the active card. A GOG update keeps
  // an installed game in the library too; the backend only returns records
  // that still need resuming.
  const resumable = [...S.epicResumable.values()].filter(
    (row) =>
      !busyIds.has(row.appName)
      && (row.appName.startsWith("gog::") || !summaryOf(row.appName)?.installed),
  );
  const resumableRows = resumable
    .map((row) => {
      const size =
        row.totalBytes > 0
          ? `${fmtBytes(row.downloadedBytes)} / ${fmtBytes(row.totalBytes)}`
          : "";
      const meta = [t("dl.statusPaused"), row.progress > 0 ? fmtPercent(row.progress) : "", size]
        .filter(Boolean)
        .join(" · ");
      // A saved row has no live process to cancel; forget the saved arguments.
      const cancelAct = row.appName.startsWith("gog::")
        ? "gog-clear-resumable"
        : row.appName.startsWith("amazon::")
          ? "amazon-clear-resumable"
          : "epic-cancel";
      return gameRow(
        summaryOf(row.appName),
        row.appName,
        meta,
        `<button class="btn primary small" data-act="dl-resume" data-id="${esc(row.appName)}">${icon("play", 13)} ${t("downloads.resume")}</button>
         <button class="icon-btn danger" data-act="${cancelAct}" data-id="${esc(row.appName)}" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      );
    })
    .join("");
  const gogUpdates = S.gogSummaries
    .filter((g) => g.installed && g.updateAvailable && !g.downloading)
    .map(gogToEpicSummary);
  const steamUpdates = S.steamSummaries
    .filter(
      (g) =>
        g.installed &&
        g.updateAvailable &&
        !g.downloading &&
        !S.steamDirectInstalling.has(g.id),
    )
    .map((g) => libraryItemToSummary(g));
  // Launcher-managed EA and Ubisoft installs only; client-owned copies report
  // updates inside their own client.
  const companionUpdates = S.companionSummaries
    .filter((g) => {
      if ((g.source !== "ea" && g.source !== "ubisoft") || !g.installed || !g.updateAvailable || g.downloading) {
        return false;
      }
      if (g.source === "ea" && S.eaContentInstalling.has(g.id)) return false;
      if (g.source === "ubisoft") {
        const pid = Number(g.id);
        if (pid > 0 && S.ubiDirectInstalling.has(pid)) return false;
        const pathLow = (g.installPath || "").toLowerCase();
        const pending = Object.values(S.ubiDirectUpdates).find(
          (u) =>
            (pathLow && u.installDir.toLowerCase() === pathLow) ||
            String(u.productId) === g.id ||
            (u.uplayId > 0 && String(u.uplayId) === g.id),
        );
        if (pending && S.ubiDirectInstalling.has(pending.productId)) return false;
      }
      return true;
    })
    .map(libraryItemToSummary);
  const updates = [
    ...S.epicSummaries.filter(
      (s) =>
        s.installed &&
        (s.updateAvailable || S.availableUpdates.has(s.appName)) &&
        !busyIds.has(s.appName),
    ),
    ...gogUpdates.filter((s) => !busyIds.has(s.appName)),
    ...S.amazonSummaries
      .filter((g) => g.installed && g.updateAvailable && !g.downloading)
      .map(libraryItemToSummary)
      .filter((s) => !busyIds.has(s.appName)),
    ...S.itchSummaries
      .filter((g) => g.installed && g.updateAvailable)
      .map(libraryItemToSummary)
      .filter((s) => !busyIds.has(s.appName)),
    ...steamUpdates,
    ...companionUpdates.filter((s) => !busyIds.has(s.appName)),
  ].filter((s) => !S.epicResumable.has(s.appName));
  const manageBtn = (id: string): string => `<button class="icon-btn" data-act="manage-game" data-id="${id}" title="${t("common.manage")}">${icon("settings", 16)}</button>`;

  const secondaryActiveRows = secondaryActive
    .map((m) => {
      const summary = summaryOf(m.id);
      const title = summary?.title || m.title || m.id;
      const paused = dlTransferPaused(m.id);
      const pct = Math.max(0, Math.min(100, Math.round(m.progress)));
      const pauseBtn = m.id.startsWith("amazon::")
        ? ""
        : paused
          ? `<button class="btn primary small" data-act="dl-resume" data-id="${esc(m.id)}">${icon("play", 13)} ${t("downloads.resume")}</button>`
          : `<button class="btn small" data-act="dl-pause" data-id="${esc(m.id)}">${icon("pause", 13)} ${t("downloads.pause")}</button>`;
      return `<div class="row" data-dl-active-row="${esc(m.id)}">
        <div class="dl-row-open" role="button" tabindex="0" data-act="epic-detail" data-id="${esc(m.id)}" title="${esc(title)}">
          ${thumbOf(summary)}
          <div class="row-main">
            <div class="row-title">${esc(title)}</div>
            <div class="row-meta dl-row-meta">${storePlate(sourceOfKey(m.id))}<span class="dl-row-note tabular-nums" data-dl-row-meta="${esc(m.id)}">${esc(dlActiveRowMeta(m))}</span></div>
            <div class="progress dl-row-progress"><span data-dlbar="${esc(m.id)}" style="width:${pct}%"></span></div>
          </div>
        </div>
        <div class="row-actions">${pauseBtn}${manageBtn(m.id)}<button class="icon-btn danger" data-act="epic-cancel" data-id="${esc(m.id)}" title="${t("common.cancel")}">${icon("x", 16)}</button></div>
      </div>`;
    })
    .join("");

  const queueRows = queueApps.map((id, idx) => {
    const s = S.epicSummariesMap.get(id);
    // A queued transfer has no total yet: legendary reports the real download
    // size with its first progress line. The installed size on disk is not it.
    return gameRow(s, id, t("dl.queued"), `
      <button class="icon-btn" data-act="dl-reorder-up" data-id="${id}" title="${t("dl.moveUp")}" ${idx === 0 ? "disabled" : ""}>${icon("chevron-up", 16)}</button>
      <button class="icon-btn" data-act="dl-reorder-down" data-id="${id}" title="${t("dl.moveDown")}" ${idx === queueApps.length - 1 ? "disabled" : ""}>${icon("chevron-down", 16)}</button>
      <button class="btn small" data-act="dl-reorder-now" data-id="${id}">${t("dl.downloadNow")}</button>
      <button class="icon-btn danger" data-act="dl-reorder-remove" data-id="${id}" title="${t("dl.removeFromQueue")}">${icon("x", 16)}</button>`,
      `<span class="dl-order">${idx + 1}</span>`);
  }).join("");

  // GOG holds a second request in the frontend because the backend owns one
  // gogdl slot. It shares the queue section with Epic.
  const gogQueue = gogQueuedInstalls();
  const gogQueueRows = gogQueue
    .map((row, idx) =>
      gameRow(
        summaryOf(row.appName),
        row.appName,
        t("dl.queued"),
        `<button class="icon-btn danger" data-act="gog-queue-remove" data-idx="${idx}" title="${t("dl.removeFromQueue")}">${icon("x", 16)}</button>`,
        `<span class="dl-order">${queueApps.length + idx + 1}</span>`,
      ),
    )
    .join("");
  // Amazon owns one Nile slot too; a second install waits in its own queue.
  const amazonQueue = amazonQueuedInstalls();
  const amazonQueueRows = amazonQueue
    .map((row, idx) => {
      const key = `amazon::${row.id}`;
      return gameRow(
        summaryOf(key),
        key,
        t("dl.queued"),
        `<button class="btn small" data-act="amazon-queue-start" data-idx="${idx}">${t("dl.downloadNow")}</button>
         <button class="icon-btn danger" data-act="amazon-queue-remove" data-idx="${idx}" title="${t("dl.removeFromQueue")}">${icon("x", 16)}</button>`,
        `<span class="dl-order">${queueApps.length + gogQueue.length + idx + 1}</span>`,
      );
    })
    .join("");
  const allQueueRows = queueRows + gogQueueRows + amazonQueueRows;
  const queueCount = queueApps.length + gogQueue.length + amazonQueue.length;

  // itch.io progress comes from butlerd, not the Epic-style active card.
  const itchActiveRows = itchActive.filter((progress) => progress.id !== genericHero?.key);
  const itchRows = itchActiveRows
    .map((progress) =>
      gameRow(
        summaryOf(progress.id),
        progress.id,
        itchRowMeta(progress),
        `<button class="icon-btn danger" data-act="itch-cancel" title="${t("common.cancel")}">${icon("x", 16)}</button>`,
      ),
    )
    .join("");
  const itchQueuedRows = itchQueued
    .map((entry) => {
      const key = `itch::${entry.id}`;
      return gameRow(
        summaryOf(key),
        key,
        t("dl.queued"),
        `<button class="icon-btn danger" data-act="itch-queue-remove" data-id="${entry.id}" title="${t("dl.removeFromQueue")}">${icon("x", 16)}</button>`,
      );
    })
    .join("");

  const updateRows = updates.map((s) => {
    const isIgnored = S.ignoredUpdates.has(s.appName);
    const info = S.availableUpdates.get(s.appName);
    const gInfo = S.gogUpdates.get(s.appName);
    const latestVersion = info?.latestVersion || gInfo?.latestVersion || "";
    const installedVersion = info?.installedVersion || gInfo?.installedBuildId || "";
    const ver = latestVersion ? `${installedVersion ? `${esc(installedVersion)} → ` : ""}${esc(latestVersion)}` : "";
    // Stores do not publish a pending update's download size. Steam's manifest
    // keeps the counters of a started job, so a paused transfer can show its
    // real total; the installed size must never stand in as the update size.
    const pendingDownload = (s.bytesToDownload ?? 0) > (s.bytesDownloaded ?? 0) ? (s.bytesToDownload ?? 0) : 0;
    const metaParts = [ver, pendingDownload > 0 ? fmtBytes(pendingDownload) : ""].filter(Boolean);
    if (isIgnored) metaParts.push(`<span class="dl-ignored-badge">${esc(t("dl.indicatorIgnored"))}</span>`);
    const meta = metaParts.join(" · ");
    const ignoreTip = isIgnored ? t("dl.restoreIndicatorTip") : t("dl.ignoreIndicatorTip");
    const ignoreBtn = `<button class="icon-btn${isIgnored ? " active" : ""}" data-act="toggle-ignore-update" data-id="${esc(s.appName)}" title="${esc(ignoreTip)}">${icon(isIgnored ? "bell" : "bell-off", 15)}</button>`;
    const updateAct = s.appName.startsWith("steam::")
      ? `<button class="btn update small" data-act="steam-action" data-id="${s.appName.slice(7)}" data-mode="update">${icon("download", 13)} ${t("common.update")}</button>`
      : s.appName.startsWith("amazon::")
        ? `<button class="btn update small" data-act="amazon-install" data-id="${s.appName.slice(8)}">${icon("download", 13)} ${t("common.update")}</button>`
        : s.appName.startsWith("itch::")
          ? `<button class="btn update small" data-act="itch-update" data-id="${s.appName.slice(6)}">${icon("download", 13)} ${t("common.update")}</button>`
          : s.appName.startsWith("ea::")
            ? `<button class="btn update small" data-act="companion-install" data-id="${s.appName}" data-store="ea">${icon("download", 13)} ${t("common.update")}</button>`
            : `<button class="btn update small" data-act="epic-install" data-id="${s.appName}">${icon("download", 13)} ${t("common.update")}</button>`;
    return gameRow(s, s.appName, meta || t("drawer.updateAvailable"),
      `${updateAct}${ignoreBtn}${manageBtn(s.appName)}`);
  }).join("");

  // Steam-like completed list: the most recent finished transfers, any store.
  // An id the library cannot resolve yet (its store list is still loading or
  // stale) is skipped instead of printing the raw app name.
  const completed = getRecentDownloads()
    .map((entry) => ({ ...entry, summary: summaryOf(entry.id) }))
    .filter((entry): entry is RecentDownload & { summary: EpicSummary } => Boolean(entry.summary))
    .slice(0, 6);
  const completedRows = completed.map(({ id, at, bytes, summary }) => {
    const metaParts: string[] = [];
    // The size of the transfer itself: an update downloads a fraction of the
    // install, so the game folder size is never shown here.
    if (bytes > 0) metaParts.push(fmtBytes(bytes));
    if (at > 0) metaParts.push(esc(formatSyncStamp(String(at))));
    const removeBtn = `<button class="icon-btn" data-act="dl-completed-remove" data-id="${esc(id)}" title="${esc(t("downloads.completedRemove"))}">${icon("x", 15)}</button>`;
    // The library's own action: "Play" for a finished game, "Update" when a newer
    // build is out — the same button the game page shows.
    return gameRow(
      summary,
      id,
      metaParts.join(" · "),
      `${epicActionButtons(summary, "small", { primaryOnly: true })}${manageBtn(id)}${removeBtn}`,
    );
  }).join("");

  const steamRows = steamDownloading
    .filter((g) => g !== steamCardGame)
    .map((g) => {
      const waiting = steamDownloadWaiting(g.appId);
      const { pct, text } = steamDownloadLabel(g);
      const meta = waiting ? t("common.calculating") : text;
      // The pulse grows this bar every second under the live text.
      const bar = !waiting && pct !== null
        ? `<div class="progress dl-steam-progress"><span data-steam-dlbar="${esc(g.appId)}" style="width:${pct}%"></span></div>`
        : "";
      return gameRow(
        summaryOf(`steam::${g.appId}`),
        `steam::${g.appId}`,
        `<span class="tabular-nums${waiting ? " is-wait" : ""}" data-steam-dl="${esc(g.appId)}">${esc(meta)}</span>${bar}`,
        `<button class="btn ghost small" data-act="steam-open-downloads">${icon("download", 13)} ${t("steam.openDownloads")}</button>
         <button class="btn ghost small" data-act="steam-open-client">${icon("external", 13)} ${t("steam.openClient")}</button>`,
      );
    }).join("");

  // Ubisoft Connect downloads happen inside the client, not our CDN queue.
  // The client does not expose a total, so show the bytes it has written and
  // send the user to the client for the exact percentage. The probe runs when
  // the view is entered (`probeUbisoftClientDownloads`), never from a render.
  const ubiClientDownloading = S.companionSummaries.filter(
    (game) => game.source === "ubisoft" && game.downloading && !isUbiCdnDownloading(game),
  );
  const ubiClientRows = ubiClientDownloading
    .map((game) => {
      // Connect does not persist its compressed progress locally; the number in
      // its own Download Manager is authoritative. Show the live state and
      // hand the exact percentage to the client instead of a stale byte count.
      return gameRow(
        summaryOf(game.key),
        game.key,
        t("common.downloadingNow"),
        `<button class="btn ghost small" data-act="companion-open" data-id="ubisoft">${icon("external", 13)} ${t("accounts.openClient")}</button>${manageBtn(game.key)}`,
      );
    })
    .join("");

  // Native Ubisoft jobs, with the same cancel action as the game page.
  const ubiJobs = Object.values(S.ubiDirectProgress)
    .filter((job) => S.ubiDirectInstalling.has(job.productId))
    .sort((left, right) => left.productId - right.productId);
  const ubiRowsJobs = ubiJobs.filter(
    (job) => genericHero?.kind !== "ubi" || ubiDirectAppName(job.productId) !== genericHero.key,
  );
  const ubiRows = ubiRowsJobs
    .map((job) => {
      const key = ubiDirectAppName(job.productId);
      const summary = summaryOf(key);
      const name =
        S.ubiDirectApps[job.productId]?.title ||
        summary?.title ||
        S.ubiDirect?.games.find((game) => game.productId === job.productId)?.name ||
        `#${job.productId}`;
      const pct = job.totalBytes > 0 ? Math.min(100, Math.round((job.doneBytes / job.totalBytes) * 100)) : 0;
      const meta = ubiDirectRowMeta(job);
      return `<div class="row">
        <div class="dl-row-open" role="button" tabindex="0" data-act="epic-detail" data-id="${esc(key)}" title="${esc(name)}">
          ${thumbOf(summary)}
          <div class="row-main">
            <div class="row-title">${esc(name)}</div>
            <div class="row-meta dl-row-meta">${storePlate("ubisoft")}<span class="dl-row-note tabular-nums" data-ubi-direct-meta="${job.productId}">${esc(meta)}</span></div>
            <div class="progress dl-row-progress"><span data-ubi-direct-bar="${job.productId}" data-ubi-direct-page-bar="${job.productId}" style="width:${pct}%"></span></div>
          </div>
        </div>
        <div class="row-actions">
          <button class="icon-btn" data-act="manage-game" data-id="${esc(key)}" title="${t("common.manage")}">${icon("settings", 16)}</button>
          <button class="icon-btn danger" data-act="ubi-direct-cancel" data-id="${job.productId}" title="${t("common.cancel")}">${icon("x", 16)}</button>
        </div>
      </div>`;
    })
    .join("");

  // EA content installs run in the launcher. Bytes count uncompressed files,
  // including the ones a resume reused, so the percentage covers the install.
  const eaJobs = Object.values(S.eaContentProgress).filter((job) =>
    S.eaContentInstalling.has(job.id),
  );
  const eaRowsJobs = eaJobs.filter(
    (job) => genericHero?.kind !== "ea" || genericHero.key !== `ea::${job.id}`,
  );
  const eaRows = eaRowsJobs
    .map((job) => {
      const key = `ea::${job.id}`;
      const summary = summaryOf(key);
      const name = job.name || summary?.title || job.id;
      const pct = job.phase === "touchup" || job.phase === "done"
        ? 100
        : job.totalBytes > 0
          ? Math.min(100, Math.round((job.doneBytes / job.totalBytes) * 100))
          : 0;
      const meta = job.phase === "touchup"
        ? t("ea.installing")
        : `${fmtBytes(job.doneBytes)} / ${fmtBytes(job.totalBytes)}`;
      return `<div class="row">
        <div class="dl-row-open" role="button" tabindex="0" data-act="epic-detail" data-id="${esc(key)}" title="${esc(name)}">
          ${thumbOf(summary)}
          <div class="row-main">
            <div class="row-title">${esc(name)}</div>
            <div class="row-meta dl-row-meta">${storePlate("ea")}<span class="dl-row-note tabular-nums" data-ea-content-meta="${esc(job.id)}">${meta}</span></div>
            <div class="progress dl-row-progress"><span data-ea-content-bar="${esc(job.id)}" data-ea-content-page-bar="${esc(job.id)}" style="width:${pct}%"></span></div>
          </div>
        </div>
        <div class="row-actions">
          <button class="icon-btn" data-act="manage-game" data-id="${esc(key)}" title="${t("common.manage")}">${icon("settings", 16)}</button>
          <button class="icon-btn danger" data-act="ea-content-cancel" data-id="${esc(job.id)}" title="${t("common.cancel")}">${icon("x", 16)}</button>
        </div>
      </div>`;
    })
    .join("");

  // Steam direct jobs (experimental): own CDN transfer with cancel.
  const steamDirectJobs = Object.values(S.steamDirectProgress)
    .filter((job) => S.steamDirectInstalling.has(job.appId))
    .sort((left, right) => left.appId.localeCompare(right.appId));
  const steamDirectJobsRows = steamDirectJobs.filter(
    (job) => genericHero?.kind !== "steamDirect" || genericHero.key !== `steam::${job.appId}`,
  );
  const steamDirectRows = steamDirectJobsRows
    .map((job) => {
      const appName = S.steamDirectApps[job.appId]?.appName || `steam::${job.appId}`;
      const summary = summaryOf(appName);
      const name = S.steamDirectApps[job.appId]?.title || summary?.title || job.name || `Steam App ${job.appId}`;
      const pct = job.totalBytes > 0
        ? Math.min(100, Math.round((job.doneBytes / job.totalBytes) * 100))
        : 0;
      const meta = steamDirectRowMeta(job);
      const pauseRequested = S.steamDirectPauseRequested.has(job.appId);
      const pauseBtn = S.steamDirectVerifying.has(job.appId)
        ? ""
        : `<button class="btn ghost small" data-act="steam-direct-pause" data-id="${esc(job.appId)}" ${pauseRequested ? "disabled" : ""}>${icon("pause", 13)} ${t("steamDirect.pause")}</button>`;
      return `<div class="row">
        <div class="dl-row-open" role="button" tabindex="0" data-act="epic-detail" data-id="${esc(appName)}" title="${esc(name)}">
          ${thumbOf(summary)}
          <div class="row-main">
            <div class="row-title">${esc(name)}</div>
            <div class="row-meta dl-row-meta">${storePlate(sourceOfKey(appName))}<span class="dl-row-note tabular-nums" data-steam-direct-meta="${esc(job.appId)}" title="${esc(job.file || "")}">${esc(meta)}</span></div>
            <div class="progress dl-steam-progress"><span data-steam-direct-page-bar="${esc(job.appId)}" style="width:${pct}%"></span></div>
          </div>
        </div>
        <div class="row-actions">
          ${pauseBtn}
          <button class="icon-btn danger" data-act="steam-direct-cancel" data-id="${esc(job.appId)}" title="${t("common.cancel")}">${icon("x", 16)}</button>
        </div>
      </div>`;
    })
    .join("");

  // Drop paused fresh-install entries once another path installed the game;
  // hiding them alone would resurrect the dead row if the game is later removed.
  let pausedPruned = false;
  for (const entry of Object.values(S.steamDirectPaused)) {
    if (S.steamDirectInstalling.has(entry.appId)) continue;
    const game = S.steamGames.find((row) => row.appId === entry.appId);
    if (
      game &&
      !game.downloading &&
      (game.stateFlags & 4) !== 0 &&
      entry.plan &&
      !entry.plan.installed
    ) {
      delete S.steamDirectPaused[entry.appId];
      pausedPruned = true;
    }
  }
  if (pausedPruned) persistSteamDirectPaused();
  const steamAccountId = S.steamDirectStatus?.auth.steamId || S.steamAuth?.steamId || "";
  const steamDirectPaused = Object.values(S.steamDirectPaused)
    .filter((entry) => {
      if (!S.steamDirectEnabled) return false;
      if (!steamAccountId || entry.steamId !== steamAccountId) return false;
      if (S.steamDirectInstalling.has(entry.appId)) return false;
      return true;
    })
    .sort((left, right) => left.appId.localeCompare(right.appId));
  const steamDirectPausedRows = steamDirectPaused
    .map((entry) => {
      const appName = entry.appName || `steam::${entry.appId}`;
      const summary = summaryOf(appName);
      const size = entry.totalBytes > 0
        ? `${fmtBytes(entry.doneBytes)} / ${fmtBytes(entry.totalBytes)}`
        : "";
      const meta = [t("dl.statusPaused"), size].filter(Boolean).join(" · ");
      return gameRow(
        summary,
        appName,
        esc(meta),
        `<button class="btn primary small" data-act="steam-direct-resume" data-id="${esc(entry.appId)}">${icon("play", 13)} ${t("downloads.resume")}</button>
         <button class="icon-btn danger" data-act="steam-direct-paused-remove" data-id="${esc(entry.appId)}" title="${t("steamDirect.removePaused")}">${icon("x", 16)}</button>`,
      );
    })
    .join("");

  // Xbox installs run inside the Microsoft Store. The app only watches for the
  // package to register, so the Downloads page lists the hand-off with a way to
  // stop watching instead of pretending it owns the transfer.
  const xboxWaiting = [...S.xboxWaiting]
    .map((family) => ({ family, summary: summaryOf(`xbox::${family}`) }))
    .filter((entry): entry is { family: string; summary: EpicSummary } => Boolean(entry.summary));
  const xboxRows = xboxWaiting
    .map(({ family, summary }) => {
      return gameRow(
        summary,
        `xbox::${family}`,
        `<span class="is-wait">${esc(t("xbox.installWaiting"))}</span>`,
        `<button class="btn ghost small" data-act="companion-open" data-id="xbox">${icon("external", 13)} ${t("accounts.openClient")}</button>
         <button class="icon-btn danger" data-act="xbox-install-cancel" data-id="${esc(family)}" title="${esc(t("xbox.installWaitingHint"))}">${icon("x", 16)}</button>${manageBtn(`xbox::${family}`)}`,
      );
    })
    .join("");

  const managedTransfer =
    Boolean(active) ||
    queueApps.length > 0 ||
    resumable.length > 0 ||
    itchActive.length > 0 ||
    itchQueued.length > 0 ||
    ubiJobs.length > 0 ||
    ubiClientDownloading.length > 0 ||
    eaJobs.length > 0 ||
    steamDirectJobs.length > 0 ||
    steamDirectPaused.length > 0 ||
    updates.length > 0;
  const showQueueHint =
    !tipHintSeen("downloads-queue") &&
    !active &&
    !steamCardGame &&
    !genericHero &&
    !managedTransfer;
  const idle = !active && !genericHero && itchActiveRows.length === 0 && itchQueued.length === 0 && resumable.length === 0 && queueApps.length === 0 && updates.length === 0 && steamDownloading.length === 0 && ubiRowsJobs.length === 0 && ubiClientDownloading.length === 0 && eaRowsJobs.length === 0 && steamDirectJobsRows.length === 0 && steamDirectPaused.length === 0 && xboxWaiting.length === 0
    ? emptyState("download", t("downloads.emptyTitle"), t("downloads.emptyDesc"), `<button class="btn" data-act="goto-library">${t("downloads.goLibrary")}</button>`)
    : "";

  return `
    <div class="page dl-page">
      <div class="page-head dl-head">
        <div class="page-actions">
          <button class="btn ghost" data-act="open-download-settings">${icon("settings", 14)} ${t("downloads.settingsTitle")}</button>
          <button class="btn ghost" data-act="open-storage-manager">${icon("hard-drive", 14)} ${t("storage.open")}</button>
        </div>
      </div>
      ${showQueueHint ? contextHintHtml("downloads-queue", t("tips.hint.downloads")) : ""}
      ${active ? renderActiveCard(active) : steamCardGame ? renderSteamActiveCard(steamCardGame) : genericHero ? renderGenericActiveCard(genericHero) : idle}
      ${secondaryActiveRows ? section(t("dl.activeTitle"), secondaryActive.length, secondaryActiveRows) : ""}
      ${resumableRows ? section(t("downloads.resumableTitle"), resumable.length, resumableRows) : ""}
      ${itchRows || itchQueuedRows ? section(t("itch.downloadsTitle"), itchActiveRows.length + itchQueued.length, itchRows + itchQueuedRows) : ""}
      ${allQueueRows ? section(t("dl.queueTitle"), queueCount, allQueueRows) : ""}
      ${steamRows ? section(t("steam.downloading"), steamDownloading.length - (steamCardGame ? 1 : 0), steamRows) : ""}
      ${ubiRows ? section(t("external.ubisoftTitle"), ubiRowsJobs.length, ubiRows) : ""}
      ${ubiClientRows ? section(t("external.ubisoftTitle"), ubiClientDownloading.length, ubiClientRows) : ""}
      ${eaRows ? section(t("downloads.eaDirectTitle"), eaRowsJobs.length, eaRows) : ""}
      ${steamDirectRows ? section(t("steamDirect.downloadsTitle"), steamDirectJobsRows.length, steamDirectRows) : ""}
      ${steamDirectPausedRows ? section(t("steamDirect.pausedTitle"), steamDirectPaused.length, steamDirectPausedRows) : ""}
      ${xboxRows ? section(t("external.xboxTitle"), xboxWaiting.length, xboxRows) : ""}
      ${updateRows ? section(t("lib.updates"), updates.length, updateRows) : ""}
      ${completedRows ? section(t("downloads.completedTitle"), completed.length, completedRows, `<button class="btn ghost small" data-act="dl-completed-clear">${icon("trash", 13)} ${t("downloads.completedClear")}</button>`) : ""}
    </div>`;
}

