/**
 * Live Christmas Theme Atmosphere (`data-surface="christmas"`).
 *
 * Mounts only when the active theme's CSS surface is `christmas` (including
 * cloned/customized Christmas themes and Theme Designer previews), and tears
 * down cleanly when switching away so other themes pay zero CPU/memory cost.
 *
 * Layers (all `pointer-events: none` so every UI control remains clickable):
 *  1. Multi-depth canvas snowfall & twinkling starlight glints.
 *  2. Responsive pine-swag garland with twinkling faceted fairy lights along the
 *     window header seam.
 */

import { isWebAppView, mediaSourceOfView } from "../../core/page-visibility";
import { S } from "../../core/state";
import { SURFACE_APPLIED_EVENT } from "../../core/themes";

const STAGE_ID = "xmas-stage";
const CANVAS_ID = "xmas-snow-canvas";
const CHRISTMAS_SURFACE = "christmas";
const MIN_VIEWPORT_WIDTH = 200;
const MIN_VIEWPORT_HEIGHT = 120;

const BULB_PALETTE = [
  { core: "#ffd166", halo: "#ffd166" }, // Warm candle gold
  { core: "#ff4764", halo: "#ff4764" }, // Holly ruby
  { core: "#34e89e", halo: "#34e89e" }, // Pine emerald
  { core: "#72efdd", halo: "#72efdd" }, // Frost sapphire
  { core: "#fff3c4", halo: "#ffe08a" }, // Champagne ivory
] as const;

interface SnowParticle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vxBias: number;
  phase: number;
  freq: number;
  amp: number;
  color: string;
  tier: 0 | 1 | 2;
  rot: number;
  vRot: number;
}

interface SparkleGlint {
  x: number;
  y: number;
  size: number;
  phase: number;
  speed: number;
  gold: boolean;
}

let stageEl: HTMLElement | null = null;
let garlandEl: HTMLElement | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

let rafId = 0;
let lastTs = 0;
let windClock = 0;
let viewWidth = 0;
let viewHeight = 0;
let garlandWidth = 0;
let resizeTimer = 0;
/** A fast wheel burst needs the raster budget for new scroll tiles. */
let scrollUntil = 0;
let scrollIdleTimer = 0;

let particles: SnowParticle[] = [];
let sparkles: SparkleGlint[] = [];

let initialized = false;
let observer: MutationObserver | null = null;

/* ------------------------------------------------------------------ */
/* State queries                                                       */
/* ------------------------------------------------------------------ */

function isChristmasActive(): boolean {
  return document.documentElement.dataset.surface === CHRISTMAS_SURFACE;
}

function isReducedEffects(): boolean {
  return document.documentElement.classList.contains("reduce-effects");
}

function isNativeWebviewCovering(): boolean {
  return (
    S.view === "store" ||
    mediaSourceOfView(S.view) !== null ||
    isWebAppView(S.view) ||
    S.view === "discord"
  );
}

function isViewportMinimized(): boolean {
  return window.innerWidth < MIN_VIEWPORT_WIDTH || window.innerHeight < MIN_VIEWPORT_HEIGHT;
}

function shouldAnimate(): boolean {
  return (
    stageEl !== null &&
    isChristmasActive() &&
    !isReducedEffects() &&
    !isNativeWebviewCovering() &&
    !isViewportMinimized() &&
    document.visibilityState === "visible"
  );
}

/* ------------------------------------------------------------------ */
/* Top Pine Garland & Fairy Lights SVG                                 */
/* ------------------------------------------------------------------ */

function bulbGlowDefs(prefix: string): string {
  return BULB_PALETTE.map(
    (p, idx) => `
      <radialGradient id="${prefix}${idx}" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${p.halo}" stop-opacity="0.82"/>
        <stop offset="45%" stop-color="${p.halo}" stop-opacity="0.32"/>
        <stop offset="100%" stop-color="${p.halo}" stop-opacity="0"/>
      </radialGradient>`,
  ).join("");
}

function buildGarlandSvg(width: number): string {
  const safeW = Math.max(360, Math.round(width));
  const arcCount = Math.max(4, Math.min(10, Math.round(safeW / 210)));
  const segW = safeW / arcCount;
  const sagY = 15;
  const topY = 2;

  const cables: string[] = [];
  const needles: string[] = [];
  const berries: string[] = [];
  const bulbs: string[] = [];
  let bulbIdx = 0;

  for (let i = 0; i < arcCount; i += 1) {
    const x0 = i * segW;
    const x2 = (i + 1) * segW;
    const cx = (x0 + x2) / 2;

    cables.push(
      `<path d="M ${x0.toFixed(1)} ${topY} Q ${cx.toFixed(1)} ${sagY} ${x2.toFixed(1)} ${topY}" fill="none" stroke="#0d3521" stroke-width="4" stroke-linecap="round"/>`,
      `<path d="M ${x0.toFixed(1)} ${topY} Q ${cx.toFixed(1)} ${sagY} ${x2.toFixed(1)} ${topY}" fill="none" stroke="#1b5e3b" stroke-width="1.8" stroke-linecap="round" opacity="0.85"/>`,
    );

    for (let s = 1; s <= 7; s += 1) {
      const t = s / 8;
      const omt = 1 - t;
      const px = omt * omt * x0 + 2 * omt * t * cx + t * t * x2;
      const py = omt * omt * topY + 2 * omt * t * sagY + t * t * topY;
      const tilt = (s % 2 === 0 ? 1 : -1) * 3.5;
      needles.push(
        `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${(px + tilt).toFixed(1)}" y2="${(py + 4).toFixed(1)}" stroke="#164e31" stroke-width="1.3" stroke-linecap="round"/>`,
      );
    }

    if (i > 0) {
      berries.push(
        `<g transform="translate(${x0.toFixed(1)}, ${topY + 2})">`,
        `  <path d="M0,0 C-4,-2 -7,1 -6,4 C-3,3 -1,2 0,0 Z" fill="#1d6f44"/>`,
        `  <path d="M0,0 C4,-2 7,1 6,4 C3,3 1,2 0,0 Z" fill="#238451"/>`,
        `  <circle cx="-1.5" cy="2.4" r="1.6" fill="#d92638"/>`,
        `  <circle cx="1.5" cy="2.4" r="1.6" fill="#c92232"/>`,
        `  <circle cx="0" cy="0.8" r="1.6" fill="#ef4454"/>`,
        `</g>`,
      );
    }

    const stops = [0.14, 0.32, 0.5, 0.68, 0.86];
    for (const t of stops) {
      const omt = 1 - t;
      const bx = omt * omt * x0 + 2 * omt * t * cx + t * t * x2;
      const by = omt * omt * topY + 2 * omt * t * sagY + t * t * topY;
      const palIdx = bulbIdx % BULB_PALETTE.length;
      const palette = BULB_PALETTE[palIdx];
      const phase = bulbIdx % 5;
      bulbIdx += 1;

      bulbs.push(
        `<g class="xmas-bulb" data-phase="${phase}" transform="translate(${bx.toFixed(1)}, ${by.toFixed(1)})">`,
        `  <circle class="xmas-bulb-glow" cx="0" cy="7.5" r="8" fill="url(#xmGarlandGlow${palIdx})"/>`,
        `  <rect x="-1.7" y="0" width="3.4" height="2.8" rx="0.7" fill="#d4a238"/>`,
        `  <path class="xmas-bulb-core" d="M-2.2,2.7 C-2.9,5 -2.2,9.2 0,10 C2.2,9.2 2.9,5 2.2,2.7 Z" fill="${palette.core}"/>`,
        `  <circle cx="-0.5" cy="5" r="0.7" fill="#ffffff" opacity="0.75"/>`,
        `</g>`,
      );
    }
  }

  return `<svg class="xmas-garland-svg" viewBox="0 0 ${safeW} 25" width="100%" height="25" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>${bulbGlowDefs("xmGarlandGlow")}</defs>
    ${needles.join("")}
    ${cables.join("")}
    ${berries.join("")}
    ${bulbs.join("")}
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Canvas Snowfall Seeding & Drawing                                   */
/* ------------------------------------------------------------------ */

function seedParticles(width: number, height: number): void {
  const scale = Math.max(0.65, Math.min(1.2, (width * height) / (1280 * 800)));
  const farCount = Math.round(34 * scale);
  const midCount = Math.round(38 * scale);
  const crystalCount = Math.round(16 * scale);
  const next: SnowParticle[] = [];

  const pushTier = (count: number, tier: 0 | 1 | 2) => {
    for (let i = 0; i < count; i += 1) {
      const alpha =
        tier === 0
          ? 0.22 + Math.random() * 0.24
          : tier === 1
            ? 0.42 + Math.random() * 0.34
            : 0.56 + Math.random() * 0.32;
      next.push({
        x: Math.random() * width,
        y: Math.random() * height,
        r:
          tier === 0
            ? 1.1 + Math.random() * 1.3
            : tier === 1
              ? 2.0 + Math.random() * 1.7
              : 4.8 + Math.random() * 4.0,
        vy:
          tier === 0
            ? 14 + Math.random() * 14
            : tier === 1
              ? 28 + Math.random() * 20
              : 38 + Math.random() * 24,
        vxBias: -4 + Math.random() * 8,
        phase: Math.random() * Math.PI * 2,
        freq: 0.6 + Math.random() * 0.9,
        amp: tier === 0 ? 6 + Math.random() * 8 : 12 + Math.random() * 16,
        // Alpha never changes; building the colour string here keeps the
        // per-frame loop free of ~100 template strings and colour parses.
        color: `rgba(${tier < 2 ? "240, 249, 255" : "228, 246, 255"}, ${alpha.toFixed(3)})`,
        tier,
        rot: Math.random() * Math.PI * 2,
        vRot: (-0.4 + Math.random() * 0.8) * 0.7,
      });
    }
  };

  pushTier(farCount, 0);
  pushTier(midCount, 1);
  pushTier(crystalCount, 2);
  particles = next;

  const sparkleCount = Math.round(12 * scale);
  sparkles = Array.from({ length: sparkleCount }, (_, idx) => ({
    x: Math.random() * width,
    y: 44 + Math.random() * Math.max(120, height * 0.52),
    size: 2.5 + Math.random() * 2.5,
    phase: Math.random() * Math.PI * 2,
    speed: 1.2 + Math.random() * 1.4,
    gold: idx % 3 !== 0,
  }));
}

function drawCrystal(context: CanvasRenderingContext2D, r: number): void {
  const branch = r * 0.52;
  const side = r * 0.34;
  context.beginPath();
  for (let arm = 0; arm < 6; arm += 1) {
    const a = (arm * Math.PI) / 3;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    context.moveTo(0, 0);
    context.lineTo(cos * r, sin * r);

    const bx = cos * branch;
    const by = sin * branch;
    const aLeft = a - Math.PI / 4;
    const aRight = a + Math.PI / 4;
    context.moveTo(bx, by);
    context.lineTo(bx + Math.cos(aLeft) * side, by + Math.sin(aLeft) * side);
    context.moveTo(bx, by);
    context.lineTo(bx + Math.cos(aRight) * side, by + Math.sin(aRight) * side);
  }
  context.stroke();
}

function drawSparkle(context: CanvasRenderingContext2D, s: SparkleGlint, alpha: number): void {
  const r = s.size;
  const inner = r * 0.24;
  context.fillStyle = s.gold
    ? `rgba(255, 224, 138, ${alpha.toFixed(3)})`
    : `rgba(224, 244, 255, ${alpha.toFixed(3)})`;
  context.beginPath();
  context.moveTo(s.x, s.y - r);
  context.lineTo(s.x + inner, s.y - inner);
  context.lineTo(s.x + r, s.y);
  context.lineTo(s.x + inner, s.y + inner);
  context.lineTo(s.x, s.y + r);
  context.lineTo(s.x - inner, s.y + inner);
  context.lineTo(s.x - r, s.y);
  context.lineTo(s.x - inner, s.y - inner);
  context.closePath();
  context.fill();
}

/**
 * Keeps the canvas backing buffer 1:1 with the current viewport so restoring
 * from the Windows taskbar or snapping windows never stretches a tiny stale
 * buffer across `width: 100%; height: 100%` into vertical blur streaks.
 */
function syncCanvasResolution(forceReseed = false): boolean {
  if (!stageEl || !canvasEl || !garlandEl) return false;
  if (isViewportMinimized()) {
    stageEl.classList.add("is-minimized");
    stopSnowLoop();
    return false;
  }

  stageEl.classList.remove("is-minimized");

  const width = window.innerWidth;
  const height = window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const backingW = Math.round(width * dpr);
  const backingH = Math.round(height * dpr);
  const sizeJump = Math.abs(width - viewWidth) > 40 || Math.abs(height - viewHeight) > 40;
  const bitmapChanged = canvasEl.width !== backingW || canvasEl.height !== backingH;

  if (bitmapChanged || viewWidth !== width || viewHeight !== height) {
    viewWidth = width;
    viewHeight = height;
    canvasEl.width = backingW;
    canvasEl.height = backingH;
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  const garlandStale = garlandWidth === 0 || Math.abs(width - garlandWidth) > 32;
  if (forceReseed || garlandStale) {
    garlandWidth = width;
    garlandEl.innerHTML = buildGarlandSvg(width);
  }

  if (forceReseed || sizeJump || particles.length === 0) {
    seedParticles(width, height);
  }

  return true;
}

function paintSnowFrame(dt: number): void {
  if (!syncCanvasResolution()) return;
  if (!ctx || !canvasEl) return;
  const context = ctx;
  const width = viewWidth;
  const height = viewHeight;
  if (width <= 0 || height <= 0) return;

  windClock += dt;
  const gust = Math.sin(windClock * 0.36) * 14 + Math.sin(windClock * 0.14) * 8;

  context.clearRect(0, 0, width, height);

  for (const sp of sparkles) {
    sp.phase += dt * sp.speed;
    const pulse = 0.08 + 0.36 * (0.5 + 0.5 * Math.sin(sp.phase));
    drawSparkle(context, sp, pulse);
  }

  for (const p of particles) {
    if (dt > 0) {
      p.phase += dt * p.freq;
      p.y += p.vy * dt;
      p.x += (p.vxBias + gust * (p.tier === 0 ? 0.35 : 0.75) + Math.sin(p.phase) * p.amp) * dt;
      p.rot += p.vRot * dt;

      if (p.y > height + 16) {
        p.y = -14;
        p.x = Math.random() * width;
      }
      if (p.x > width + 18) p.x = -16;
      else if (p.x < -18) p.x = width + 16;
    }

    if (p.tier < 2) {
      context.fillStyle = p.color;
      context.beginPath();
      context.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      context.fill();
    } else {
      context.save();
      context.translate(p.x, p.y);
      context.rotate(p.rot);
      context.strokeStyle = p.color;
      context.lineWidth = 1.05;
      context.lineCap = "round";
      drawCrystal(context, p.r);
      context.restore();
    }
  }
}

function tickSnow(now: number): void {
  rafId = 0;
  if (!shouldAnimate()) return;
  // A sudden scroll queues a viewport of tiles. Painting the full-window
  // canvas in the same frames starves that raster queue, so pause canvas
  // draws while scrolling and resume once it settles.
  if (now < scrollUntil) {
    lastTs = 0;
    rafId = window.requestAnimationFrame(tickSnow);
    return;
  }
  const dt = lastTs > 0 ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 0.016;
  lastTs = now;
  paintSnowFrame(dt);
  rafId = window.requestAnimationFrame(tickSnow);
}

function startSnowLoop(): void {
  if (rafId || !shouldAnimate()) return;
  lastTs = performance.now();
  rafId = window.requestAnimationFrame(tickSnow);
}

function stopSnowLoop(): void {
  if (rafId) {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
  }
  lastTs = 0;
}

/* ------------------------------------------------------------------ */
/* Resize, Restore, Scroll Budget & Lifecycle                          */
/* ------------------------------------------------------------------ */

function refreshStageSurface(forceReseed = false): void {
  if (!syncCanvasResolution(forceReseed)) return;
  paintSnowFrame(0);
  if (shouldAnimate()) startSnowLoop();
}

function handleResize(): void {
  window.clearTimeout(resizeTimer);
  if (isViewportMinimized()) {
    stageEl?.classList.add("is-minimized");
    stopSnowLoop();
    return;
  }
  const wasMinimized = stageEl?.classList.contains("is-minimized") ?? false;
  const largeDelta =
    Math.abs(window.innerWidth - viewWidth) > 40 || Math.abs(window.innerHeight - viewHeight) > 40;
  refreshStageSurface(wasMinimized);
  if (!wasMinimized && !largeDelta) {
    resizeTimer = window.setTimeout(() => refreshStageSurface(true), 120);
  }
}

function handleWindowStateChange(): void {
  if (isViewportMinimized() || document.visibilityState !== "visible") {
    if (isViewportMinimized()) stageEl?.classList.add("is-minimized");
    stopSnowLoop();
    return;
  }
  refreshStageSurface(stageEl?.classList.contains("is-minimized") ?? false);
}

/** Wheel fires before the scroll commits, so the stage is already holding on
 *  the first frame of a sudden flick; scroll also covers keyboard and touch. */
function markScrollActivity(): void {
  if (!stageEl) return;
  scrollUntil = performance.now() + 180;
  stageEl.classList.add("is-scrolling");
  window.clearTimeout(scrollIdleTimer);
  scrollIdleTimer = window.setTimeout(() => {
    scrollUntil = 0;
    stageEl?.classList.remove("is-scrolling");
  }, 200);
}

function mountStage(): void {
  if (stageEl || !document.body) return;

  const stage = document.createElement("div");
  stage.id = STAGE_ID;
  stage.setAttribute("aria-hidden", "true");

  const canvas = document.createElement("canvas");
  canvas.id = CANVAS_ID;

  const garland = document.createElement("div");
  garland.className = "xmas-garland";

  stage.append(canvas, garland);
  document.body.appendChild(stage);

  stageEl = stage;
  garlandEl = garland;
  canvasEl = canvas;

  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }

  refreshStageSurface(true);

  window.addEventListener("resize", handleResize, { passive: true });
  window.addEventListener("focus", handleWindowStateChange, { passive: true });
  window.addEventListener("wheel", markScrollActivity, { passive: true, capture: true });
  document.addEventListener("scroll", markScrollActivity, { passive: true, capture: true });
  document.addEventListener("visibilitychange", handleWindowStateChange);
}

function unmountStage(): void {
  stopSnowLoop();
  window.clearTimeout(resizeTimer);
  window.clearTimeout(scrollIdleTimer);
  scrollUntil = 0;
  viewWidth = 0;
  viewHeight = 0;
  garlandWidth = 0;
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("focus", handleWindowStateChange);
  window.removeEventListener("wheel", markScrollActivity, { capture: true });
  document.removeEventListener("scroll", markScrollActivity, { capture: true });
  document.removeEventListener("visibilitychange", handleWindowStateChange);
  stageEl?.remove();
  stageEl = null;
  garlandEl = null;
  canvasEl = null;
  ctx = null;
  particles = [];
  sparkles = [];
}

/** Syncs the Christmas stage with the active `data-surface`, view, and motion settings. */
export function syncChristmasTheme(): void {
  if (!isChristmasActive()) {
    unmountStage();
    return;
  }

  mountStage();
  if (!stageEl) return;

  stageEl.classList.toggle("is-native-webview", isNativeWebviewCovering());

  if (shouldAnimate()) {
    refreshStageSurface(false);
  } else {
    stopSnowLoop();
    if (!isNativeWebviewCovering() && !isViewportMinimized()) paintSnowFrame(0);
  }
}

/**
 * Initializes the Christmas atmosphere watchers once at startup.
 * Watching `data-surface` and `class` keeps Theme Gallery, Theme Designer
 * live previews, clones, and `reduce-effects` automatically synchronized.
 */
export function initChristmasTheme(): void {
  if (initialized) {
    syncChristmasTheme();
    return;
  }
  initialized = true;

  window.addEventListener(SURFACE_APPLIED_EVENT, syncChristmasTheme);
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(syncChristmasTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-surface", "class"],
    });
  }
  syncChristmasTheme();
}
