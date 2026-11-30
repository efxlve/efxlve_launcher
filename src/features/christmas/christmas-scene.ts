/**
 * Live Christmas Theme Atmosphere (`data-surface="christmas"`).
 *
 * Mounts only when the active theme's CSS surface is `christmas` (including
 * cloned/customized Christmas themes and Theme Designer previews), and tears
 * down cleanly when switching away so other themes pay zero CPU/memory cost.
 *
 * Layers (all `pointer-events: none` so every UI control remains clickable):
 *  1. Multi-depth canvas snowfall + fading animal hoof/paw prints & breath puffs.
 *  2. Responsive pine-swag garland with twinkling faceted fairy lights along the
 *     window header seam.
 *  3. Continuous multi-layer snowy ground terrain across the content pane,
 *     anchoring the Christmas tree & gift corner inside real snow drifts along
 *     with an articulated trotting Reindeer (Rudolph) and playful Arctic Fox.
 */

import { S } from "../../core/state";
import { SURFACE_APPLIED_EVENT } from "../../core/themes";

const STAGE_ID = "xmas-stage";
const CANVAS_ID = "xmas-snow-canvas";
const CHRISTMAS_SURFACE = "christmas";
const GROUND_HEIGHT = 84;

interface SnowParticle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vxBias: number;
  phase: number;
  freq: number;
  amp: number;
  alpha: number;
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

interface SnowTrack {
  x: number;
  y: number;
  radiusX: number;
  radiusY: number;
  age: number;
  maxAge: number;
}

interface BreathPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  age: number;
  maxAge: number;
}

interface FlyingSnowball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  flightTime: number;
  targetX: number;
  targetY: number;
  outcome: "dodge" | "hit" | "fort";
  fromSide: 0 | 1;
}

interface SnowBurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  age: number;
  maxAge: number;
}

interface SnowKidActor {
  el: HTMLElement | null;
  bodyEl: SVGElement | null;
  headEl: SVGElement | null;
  armThrowEl: SVGElement | null;
  armFrontEl: SVGElement | null;
  handBallEl: SVGElement | null;
  side: "left" | "right";
  x: number;
}

interface SnowfightState {
  kids: [SnowKidActor, SnowKidActor] | null;
  activeThrower: 0 | 1;
  phase: "scoop" | "windup" | "flight" | "react";
  timer: number;
  duration: number;
  outcome: "dodge" | "hit" | "fort";
  snowball: FlyingSnowball | null;
  trailTimer: number;
}

interface CritterActor {
  el: HTMLElement | null;
  headEl: SVGElement | null;
  legs: SVGElement[];
  pivots: Array<[number, number]>;
  kind: "reindeer" | "fox";
  x: number;
  dir: 1 | -1;
  mode: "walk" | "pause";
  pauseStyle: "sniff" | "admire" | "rest";
  timer: number;
  stride: number;
  speed: number;
  stepTimer: number;
  breathTimer: number;
  width: number;
}

const BULB_PALETTE = [
  { core: "#ffd166", halo: "#ffd166" }, // Warm candle gold
  { core: "#ff4764", halo: "#ff4764" }, // Holly ruby
  { core: "#34e89e", halo: "#34e89e" }, // Pine emerald
  { core: "#72efdd", halo: "#72efdd" }, // Frost sapphire
  { core: "#fff3c4", halo: "#ffe08a" }, // Champagne ivory
] as const;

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

let stageEl: HTMLElement | null = null;
let garlandEl: HTMLElement | null = null;
let groundEl: HTMLElement | null = null;
let snowBackEl: HTMLElement | null = null;
let snowFrontEl: HTMLElement | null = null;
let treeEl: HTMLElement | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

let rafId = 0;
let lastTs = 0;
let windClock = 0;
let viewWidth = 0;
let viewHeight = 0;
let groundLeft = 252;
let groundWidth = 1028;
let resizeTimer = 0;

let particles: SnowParticle[] = [];
let sparkles: SparkleGlint[] = [];
let tracks: SnowTrack[] = [];
let puffs: BreathPuff[] = [];
let burstParticles: SnowBurstParticle[] = [];
let reindeer: CritterActor | null = null;
let fox: CritterActor | null = null;
let snowfight: SnowfightState = {
  kids: null,
  activeThrower: 0,
  phase: "scoop",
  timer: 0,
  duration: 0.85,
  outcome: "dodge",
  snowball: null,
  trailTimer: 0,
};

let initialized = false;
let observer: MutationObserver | null = null;
let groundObserver: ResizeObserver | null = null;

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
  return S.view === "store" || S.view === "music" || S.view === "discord";
}

function shouldAnimate(): boolean {
  return (
    stageEl !== null &&
    isChristmasActive() &&
    !isReducedEffects() &&
    !isNativeWebviewCovering() &&
    document.visibilityState === "visible"
  );
}

/* ------------------------------------------------------------------ */
/* Garland & Fairy Lights SVG builder                                  */
/* ------------------------------------------------------------------ */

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
/* Continuous Multi-Layer Snow Terrain (shared height curve)           */
/* ------------------------------------------------------------------ */

/** Height in pixels above bottom edge where hooves/paws and tree base rest. */
function snowPathBottom(x: number, width: number): number {
  const safeW = Math.max(320, width);
  const base = 18 + Math.sin(x * 0.012) * 3.2 + Math.cos(x * 0.0055) * 2.2;
  // Smooth knoll rising on the right directly underneath the tree & gift boxes
  const distFromTree = Math.max(0, safeW - 110 - x);
  const treeKnoll = 14 * Math.exp(-(distFromTree * distFromTree) / (2 * 115 * 115));
  return base + treeKnoll;
}

/** Foreground snow lip height in pixels above bottom edge (wraps in front of feet/gifts). */
function snowFrontBottom(x: number, width: number): number {
  const safeW = Math.max(320, width);
  const base = 13 + Math.sin(x * 0.015 + 1.1) * 2.5 + Math.cos(x * 0.007) * 1.8;
  const distFromTree = Math.max(0, safeW - 110 - x);
  const treeKnoll = 9 * Math.exp(-(distFromTree * distFromTree) / (2 * 120 * 120));
  return base + treeKnoll;
}

function sampleSvgCurve(width: number, heightFn: (x: number, w: number) => number): string {
  const step = 20;
  const pts: string[] = [];
  for (let x = 0; x <= width + step; x += step) {
    const cx = Math.min(width, x);
    const y = GROUND_HEIGHT - heightFn(cx, width);
    pts.push(`${cx === 0 ? "M" : "L"}${cx.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(" ");
}

function buildSnowBackSvg(width: number): string {
  const safeW = Math.max(320, Math.round(width));
  const backHorizon = sampleSvgCurve(
    safeW,
    (x, w) => snowPathBottom(x, w) + 9 + Math.sin(x * 0.008 + 2.4) * 4,
  );
  const midCurve = sampleSvgCurve(safeW, snowPathBottom);

  const pinePositions = [0.08, 0.12, 0.29, 0.48, 0.66].map((r) => Math.round(safeW * r));
  const distantPines = pinePositions
    .filter((px) => px < safeW - 230)
    .map((px, idx) => {
      const py = GROUND_HEIGHT - (snowPathBottom(px, safeW) + 8);
      const s = 0.72 + (idx % 3) * 0.16;
      return `
      <g transform="translate(${px}, ${py.toFixed(1)}) scale(${s.toFixed(2)})" opacity="0.58">
        <polygon points="0,-24 -10,-6 10,-6" fill="#0d3d24"/>
        <polygon points="0,-16 -12,2 12,2" fill="#092d1b"/>
        <path d="M-7,-12 Q0,-15 7,-12" stroke="#dceefa" stroke-width="1.6" stroke-linecap="round" fill="none" opacity="0.75"/>
        <path d="M-9,-3 Q0,-6 9,-3" stroke="#dceefa" stroke-width="1.6" stroke-linecap="round" fill="none" opacity="0.7"/>
      </g>`;
    })
    .join("");

  return `<svg viewBox="0 0 ${safeW} ${GROUND_HEIGHT}" width="100%" height="${GROUND_HEIGHT}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmBackHill" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#a6d2ec" stop-opacity="0.48"/>
        <stop offset="55%" stop-color="#5d93b8" stop-opacity="0.52"/>
        <stop offset="100%" stop-color="#366282" stop-opacity="0.78"/>
      </linearGradient>
      <linearGradient id="xmMidPath" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#d6eefc" stop-opacity="0.86"/>
        <stop offset="50%" stop-color="#9ccbe6" stop-opacity="0.9"/>
        <stop offset="100%" stop-color="#689ec2" stop-opacity="0.95"/>
      </linearGradient>
    </defs>
    ${distantPines}
    <path d="${backHorizon} L${safeW},${GROUND_HEIGHT} L0,${GROUND_HEIGHT} Z" fill="url(#xmBackHill)"/>
    <path d="${midCurve} L${safeW},${GROUND_HEIGHT} L0,${GROUND_HEIGHT} Z" fill="url(#xmMidPath)"/>
    <path d="${midCurve}" fill="none" stroke="#eff9ff" stroke-width="1.2" opacity="0.7"/>
  </svg>`;
}

function buildSnowFrontSvg(width: number): string {
  const safeW = Math.max(320, Math.round(width));
  const frontCurve = sampleSvgCurve(safeW, snowFrontBottom);

  const frostDots: string[] = [];
  const dotCount = Math.max(12, Math.round(safeW / 55));
  for (let i = 0; i < dotCount; i += 1) {
    const fx = ((i + 0.4) / dotCount) * safeW;
    const fy = GROUND_HEIGHT - snowFrontBottom(fx, safeW) + 5 + (i % 3) * 3;
    frostDots.push(
      `<circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="${i % 2 === 0 ? 1.2 : 0.9}" fill="#ffffff" opacity="${i % 3 === 0 ? 0.65 : 0.35}"/>`,
    );
  }

  return `<svg viewBox="0 0 ${safeW} ${GROUND_HEIGHT}" width="100%" height="${GROUND_HEIGHT}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmFrontSnow" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#f2fafe" stop-opacity="0.96"/>
        <stop offset="45%" stop-color="#cde9fa" stop-opacity="0.96"/>
        <stop offset="100%" stop-color="#96c7e6" stop-opacity="0.98"/>
      </linearGradient>
    </defs>
    <path d="${frontCurve} L${safeW},${GROUND_HEIGHT} L0,${GROUND_HEIGHT} Z" fill="url(#xmFrontSnow)"/>
    <path d="${frontCurve}" fill="none" stroke="#ffffff" stroke-width="1.6" opacity="0.82"/>
    ${frostDots.join("")}
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Handcrafted Christmas Tree & Gifts Corner SVG                       */
/* ------------------------------------------------------------------ */

function buildTreeCornerSvg(): string {
  const ornaments: Array<{ cx: number; cy: number; r: number; kind: "Red" | "Gold" | "Ice" | "Pearl"; phase: number }> = [
    { cx: 108, cy: 56, r: 3.4, kind: "Red", phase: 0 },
    { cx: 121, cy: 62, r: 3.2, kind: "Gold", phase: 1 },
    { cx: 99, cy: 86, r: 3.8, kind: "Ice", phase: 2 },
    { cx: 115, cy: 80, r: 4.0, kind: "Red", phase: 0 },
    { cx: 129, cy: 90, r: 3.6, kind: "Gold", phase: 1 },
    { cx: 88, cy: 120, r: 4.2, kind: "Gold", phase: 1 },
    { cx: 105, cy: 112, r: 4.1, kind: "Red", phase: 2 },
    { cx: 122, cy: 122, r: 4.3, kind: "Pearl", phase: 0 },
    { cx: 140, cy: 118, r: 4.0, kind: "Ice", phase: 1 },
    { cx: 78, cy: 156, r: 4.5, kind: "Red", phase: 0 },
    { cx: 97, cy: 146, r: 4.2, kind: "Gold", phase: 2 },
    { cx: 115, cy: 158, r: 4.6, kind: "Ice", phase: 1 },
    { cx: 133, cy: 148, r: 4.3, kind: "Red", phase: 0 },
    { cx: 150, cy: 160, r: 4.2, kind: "Gold", phase: 2 },
    { cx: 68, cy: 190, r: 4.6, kind: "Gold", phase: 2 },
    { cx: 90, cy: 184, r: 4.7, kind: "Pearl", phase: 0 },
    { cx: 136, cy: 188, r: 4.7, kind: "Red", phase: 1 },
    { cx: 158, cy: 192, r: 4.5, kind: "Ice", phase: 2 },
  ];

  const branchLights: Array<{ x: number; y: number; idx: number }> = [
    { x: 114, y: 44, idx: 0 },
    { x: 103, y: 68, idx: 1 },
    { x: 125, y: 71, idx: 2 },
    { x: 92, y: 97, idx: 3 },
    { x: 114, y: 94, idx: 4 },
    { x: 136, y: 100, idx: 0 },
    { x: 80, y: 132, idx: 2 },
    { x: 100, y: 128, idx: 4 },
    { x: 126, y: 132, idx: 1 },
    { x: 147, y: 134, idx: 3 },
    { x: 70, y: 168, idx: 1 },
    { x: 92, y: 166, idx: 0 },
    { x: 112, y: 174, idx: 3 },
    { x: 132, y: 168, idx: 4 },
    { x: 155, y: 172, idx: 2 },
    { x: 114, y: 198, idx: 0 },
  ];

  const ornamentMarkup = ornaments
    .map(
      (o) => `
      <g class="xmas-tree-bauble" data-phase="${o.phase}">
        <rect x="${o.cx - 1.3}" y="${o.cy - o.r - 1.8}" width="2.6" height="2.2" rx="0.6" fill="#d4a238"/>
        <circle cx="${o.cx}" cy="${o.cy}" r="${o.r}" fill="url(#xmOrb${o.kind})"/>
      </g>`,
    )
    .join("");

  const lightMarkup = branchLights
    .map((pt) => {
      const palIdx = pt.idx % BULB_PALETTE.length;
      const palette = BULB_PALETTE[palIdx];
      return `
      <g class="xmas-bulb" data-phase="${pt.idx % 5}" transform="translate(${pt.x}, ${pt.y})">
        <circle class="xmas-bulb-glow" cx="0" cy="0" r="7" fill="url(#xmTreeGlow${palIdx})"/>
        <circle class="xmas-bulb-core" cx="0" cy="0" r="2.1" fill="${palette.core}"/>
        <circle cx="0" cy="0" r="0.9" fill="#ffffff"/>
      </g>`;
    })
    .join("");

  return `<svg class="xmas-tree-corner-svg" viewBox="0 0 210 248" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      ${bulbGlowDefs("xmTreeGlow")}
      <radialGradient id="xmOrbRed" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9"/>
        <stop offset="28%" stop-color="#ff5c6c"/>
        <stop offset="100%" stop-color="#a81422"/>
      </radialGradient>
      <radialGradient id="xmOrbGold" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9"/>
        <stop offset="28%" stop-color="#ffe082"/>
        <stop offset="100%" stop-color="#c28212"/>
      </radialGradient>
      <radialGradient id="xmOrbIce" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.9"/>
        <stop offset="28%" stop-color="#72efdd"/>
        <stop offset="100%" stop-color="#0e7490"/>
      </radialGradient>
      <radialGradient id="xmOrbPearl" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>
        <stop offset="32%" stop-color="#f1f5f9"/>
        <stop offset="100%" stop-color="#94a3b8"/>
      </radialGradient>
      <radialGradient id="xmTreeAura" cx="54%" cy="54%" r="48%">
        <stop offset="0%" stop-color="#f5be49" stop-opacity="0.22"/>
        <stop offset="55%" stop-color="#2fb86f" stop-opacity="0.08"/>
        <stop offset="100%" stop-color="#07130e" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="xmPineDark" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#1f7646"/>
        <stop offset="55%" stop-color="#135230"/>
        <stop offset="100%" stop-color="#0a331d"/>
      </linearGradient>
      <linearGradient id="xmPineLit" x1="20%" y1="0%" x2="80%" y2="100%">
        <stop offset="0%" stop-color="#299158"/>
        <stop offset="55%" stop-color="#176139"/>
        <stop offset="100%" stop-color="#0c3c22"/>
      </linearGradient>
      <linearGradient id="xmSnowCap" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#f8fcff" stop-opacity="0.9"/>
        <stop offset="100%" stop-color="#bae6fd" stop-opacity="0.55"/>
      </linearGradient>
      <linearGradient id="xmGoldRibbon" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#d49419"/>
        <stop offset="50%" stop-color="#ffe694"/>
        <stop offset="100%" stop-color="#d49419"/>
      </linearGradient>
    </defs>

    <!-- Warm Golden Ambient Aura -->
    <circle cx="114" cy="138" r="96" fill="url(#xmTreeAura)"/>

    <!-- Cedar Trunk & Crimson Tree Skirt (planted behind the foreground snow lip) -->
    <rect x="103" y="200" width="22" height="34" rx="3" fill="#5c3318"/>
    <rect x="106" y="200" width="6" height="34" fill="#7c4724" opacity="0.6"/>
    <path d="M84,228 C96,221 132,221 144,228 L154,236 C130,242 98,242 74,236 Z" fill="#a81422"/>
    <path d="M82,229 C102,233 126,233 146,229" stroke="#f5be49" stroke-width="1.6" stroke-linecap="round"/>

    <!-- Five Sculpted Evergreen Tiers -->
    <path d="M114,146 C92,166 64,184 36,198 C56,208 82,212 114,210 C146,212 172,208 192,198 C164,184 136,166 114,146 Z" fill="url(#xmPineDark)"/>
    <path d="M38,197 C58,191 74,202 94,197 C112,193 124,202 144,197 C162,193 174,200 190,197 C174,206 146,210 114,208 C82,210 54,206 38,197 Z" fill="url(#xmSnowCap)"/>

    <path d="M114,114 C95,134 70,152 46,166 C66,176 90,180 114,178 C138,180 162,176 182,166 C158,152 133,134 114,114 Z" fill="url(#xmPineLit)"/>
    <path d="M48,165 C68,159 82,169 100,165 C116,161 128,169 148,165 C162,161 170,167 180,165 C164,174 140,177 114,175 C88,177 64,174 48,165 Z" fill="url(#xmSnowCap)"/>

    <path d="M114,84 C97,102 77,119 58,133 C76,143 95,146 114,144 C133,146 152,143 170,133 C151,119 131,102 114,84 Z" fill="url(#xmPineDark)"/>
    <path d="M60,132 C78,127 92,136 108,132 C122,129 134,136 150,132 C160,129 164,133 168,132 C154,140 135,143 114,142 C93,143 74,140 60,132 Z" fill="url(#xmSnowCap)"/>

    <path d="M114,56 C100,72 85,88 70,100 C84,108 99,111 114,110 C129,111 144,108 158,100 C143,88 128,72 114,56 Z" fill="url(#xmPineLit)"/>
    <path d="M72,99 C86,95 98,103 114,100 C128,97 140,103 156,99 C144,106 129,109 114,108 C99,109 84,106 72,99 Z" fill="url(#xmSnowCap)"/>

    <path d="M114,28 C104,42 94,56 84,68 C94,75 104,77 114,76 C124,77 134,75 144,68 C134,56 124,42 114,28 Z" fill="url(#xmPineLit)"/>
    <path d="M86,67 C96,63 105,70 114,68 C123,66 132,70 142,67 C133,73 124,75 114,74 C104,75 95,73 86,67 Z" fill="url(#xmSnowCap)"/>

    <!-- Swooping Champagne Gold Garlands -->
    <path d="M92,60 Q114,72 136,62" stroke="url(#xmGoldRibbon)" stroke-width="2" stroke-linecap="round" opacity="0.9"/>
    <path d="M77,92 Q114,108 150,94" stroke="url(#xmGoldRibbon)" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
    <path d="M64,126 Q114,146 164,128" stroke="url(#xmGoldRibbon)" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/>
    <path d="M51,162 Q114,186 177,162" stroke="url(#xmGoldRibbon)" stroke-width="2.6" stroke-linecap="round" opacity="0.9"/>

    ${lightMarkup}
    ${ornamentMarkup}

    <!-- Bethlehem Crown Star (translate kept on outer wrapper so CSS breath transform never overrides it) -->
    <g transform="translate(114, 20)">
      <g class="xmas-star-group">
        <circle cx="0" cy="0" r="15" fill="#ffd166" opacity="0.28"/>
        <path d="M0,-13 L3.2,-4.2 L12.5,-3.8 L5.2,2 L7.8,11.2 L0,5.8 L-7.8,11.2 L-5.2,2 L-12.5,-3.8 L-3.2,-4.2 Z" fill="#ffd166" stroke="#fff4c4" stroke-width="0.9"/>
        <path d="M0,-8 L1.8,-1.8 L8,0 L1.8,1.8 L0,8 L-1.8,1.8 L-8,0 L-1.8,-1.8 Z" fill="#fffaf0"/>
      </g>
    </g>

    <!-- Gift Boxes Planted Inside Snowbank -->
    <g transform="translate(26, 204)">
      <rect x="2" y="7" width="32" height="26" rx="2.5" fill="#b51a28" stroke="#850e19" stroke-width="1"/>
      <rect x="0" y="4" width="36" height="6.5" rx="2" fill="#e03142"/>
      <rect x="15.5" y="4" width="5" height="29" fill="#f5be49"/>
      <rect x="2" y="16" width="32" height="4" fill="#f5be49" opacity="0.9"/>
      <path d="M18,4 C13,-2 7,0 10,4 Z" fill="#ffe08a"/>
      <path d="M18,4 C23,-2 29,0 26,4 Z" fill="#ffe08a"/>
    </g>

    <g transform="translate(55, 214)">
      <rect x="1.5" y="5" width="23" height="20" rx="2" fill="#1d4ed8" stroke="#1e3a8a" stroke-width="1"/>
      <rect x="0" y="2.5" width="26" height="5" rx="1.5" fill="#3b82f6"/>
      <rect x="11" y="2.5" width="4" height="22.5" fill="#e0f2fe"/>
      <path d="M13,2.5 C9,-2 5,0 7.5,2.5 Z" fill="#f8fafc"/>
      <path d="M13,2.5 C17,-2 21,0 18.5,2.5 Z" fill="#f8fafc"/>
    </g>

    <g transform="translate(148, 206)">
      <rect x="2" y="6" width="28" height="24" rx="2.2" fill="#187543" stroke="#0e4a29" stroke-width="1"/>
      <rect x="0" y="3.5" width="32" height="5.5" rx="1.8" fill="#299c5e"/>
      <rect x="14" y="3.5" width="4.5" height="26.5" fill="#ffe08a"/>
      <path d="M16.2,3.5 C12,-1.5 7,0.5 9.5,3.5 Z" fill="#fff2c2"/>
      <path d="M16.2,3.5 C20.5,-1.5 25.5,0.5 23,3.5 Z" fill="#fff2c2"/>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Articulated Winter Animals (Reindeer + Arctic Fox)                  */
/* ------------------------------------------------------------------ */

function buildReindeerSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 68 60" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="xmNoseGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ff3b5c" stop-opacity="0.9"/>
        <stop offset="45%" stop-color="#ff3b5c" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="#ff3b5c" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="xmDeerCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#b56c42"/>
        <stop offset="55%" stop-color="#94502b"/>
        <stop offset="100%" stop-color="#6e381b"/>
      </linearGradient>
    </defs>

    <!-- Back far leg & Front far leg (darker shading) -->
    <g data-leg="br">
      <path d="M21,39 L19,53 L22.5,53 L24.5,39 Z" fill="#6b371b"/>
      <rect x="18.6" y="51.5" width="4.2" height="3.2" rx="1" fill="#2b160a"/>
    </g>
    <g data-leg="fr">
      <path d="M39,39 L40,53 L43.5,53 L42.5,39 Z" fill="#6b371b"/>
      <rect x="39.8" y="51.5" width="4.2" height="3.2" rx="1" fill="#2b160a"/>
    </g>

    <!-- Tail -->
    <path d="M16,32 C12,29 10,32 13,35 C15,36 17,35 17,33 Z" fill="#f3e3cf"/>

    <!-- Torso -->
    <path d="M16,33 C16,27 25,26 36,27 C42,27.5 46,31 45,36 C44,41 37,42 29,42 C21,42 16,38 16,33 Z" fill="url(#xmDeerCoat)"/>
    <path d="M21,39 C27,41.5 36,41.5 41,38.5 C36,40 27,40 21,39 Z" fill="#f0dec7" opacity="0.8"/>

    <!-- Back near leg & Front near leg -->
    <g data-leg="bl">
      <path d="M18,37 L16,54 L20,54 L22,38 Z" fill="#8f4d29"/>
      <rect x="15.6" y="52.4" width="4.6" height="3.4" rx="1" fill="#2b160a"/>
    </g>
    <g data-leg="fl">
      <path d="M37,37 L38,54 L42,54 L41,37 Z" fill="#9b5630"/>
      <rect x="37.8" y="52.4" width="4.6" height="3.4" rx="1" fill="#2b160a"/>
    </g>

    <!-- Fluttering Scarf Tail -->
    <path class="xmas-scarf-tail" d="M38,29 L29,34 L31,38 L40,32 Z" fill="#c92232"/>

    <!-- Head, Neck, Antlers & Glowing Ruby Nose -->
    <g data-part="deer-head">
      <!-- Neck -->
      <path d="M38,31 C40,24 43,19 47,19 L52,22 C50,27 47,32 43,35 Z" fill="url(#xmDeerCoat)"/>
      <path d="M44,23 C46,24 47,27 45,30 C43,29 42,26 44,23 Z" fill="#f3e3cf" opacity="0.85"/>

      <!-- Festive Scarf Collar & Gold Bell -->
      <path d="M38.5,27.5 C42,29.5 46,29 49.5,26.5 L48.5,30.5 C45,32.5 41,32.5 37.8,30.5 Z" fill="#e03142" stroke="#96131f" stroke-width="0.6"/>
      <circle cx="46.5" cy="31.5" r="2.2" fill="#ffd166" stroke="#b97c10" stroke-width="0.6"/>

      <!-- Back Antler -->
      <path d="M46,16 C45,10 42,6 39,4 M44.5,11 C46.5,9 48.5,7.5 49,5.5 M42.5,8 C40.5,8 38.5,8.5 37,7.5" stroke="#c89347" stroke-width="1.6" stroke-linecap="round"/>
      <!-- Near Antler -->
      <path d="M49,16 C50,9.5 53,5 56,3 M50.5,10.5 C48.5,8.5 47,6.5 46.5,4.5 M53,7.5 C55,7.5 57,8 58.5,6.8" stroke="#e4b76b" stroke-width="1.8" stroke-linecap="round"/>

      <!-- Ear -->
      <ellipse cx="45.5" cy="18.2" rx="3" ry="1.6" transform="rotate(-25 45.5 18.2)" fill="#9b5630"/>
      <ellipse cx="45.6" cy="18.3" rx="1.7" ry="0.8" transform="rotate(-25 45.6 18.3)" fill="#e8b8a4"/>

      <!-- Head & Snout -->
      <path d="M45,18 C47,14.5 52,14.5 55.5,17 L61.5,19.2 C63.5,20 63.5,23 61,24 L54,24.5 C50,25 46,23 45,18 Z" fill="#a86038"/>
      <!-- Eye -->
      <circle cx="52.2" cy="18.5" r="1.35" fill="#180d07"/>
      <circle cx="52.6" cy="18.1" r="0.45" fill="#ffffff"/>
      <!-- Rudolph's Glowing Ruby Nose -->
      <circle class="xmas-deer-nose-glow" cx="62.2" cy="20.4" r="6.5" fill="url(#xmNoseGlow)"/>
      <circle cx="62.2" cy="20.4" r="2.2" fill="#ff2e4c"/>
      <circle cx="61.6" cy="19.7" r="0.75" fill="#ffd6dc"/>
    </g>
  </svg>`;
}

function buildFoxSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 56 40" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmFoxCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="65%" stop-color="#e3f1fc"/>
        <stop offset="100%" stop-color="#bdd8ec"/>
      </linearGradient>
    </defs>

    <!-- Fluffy Bushy Tail -->
    <g class="xmas-fox-tail">
      <path d="M16,25 C8,22 3,16 5,12 C8,10 14,13 18,21 Z" fill="url(#xmFoxCoat)" stroke="#b6d2e6" stroke-width="0.6"/>
      <path d="M5.5,12.2 C7.5,11 10,12 11.5,14.5 C8.5,15.2 6.5,14.5 5.5,12.2 Z" fill="#ffffff"/>
    </g>

    <!-- Far legs -->
    <g data-leg="br">
      <path d="M18,26 L17,36 L20,36 L21,26 Z" fill="#bdd8ec"/>
    </g>
    <g data-leg="fr">
      <path d="M32,26 L33,36 L36,36 L35,26 Z" fill="#bdd8ec"/>
    </g>

    <!-- Torso -->
    <path d="M14,24 C14,19 22,18 31,19 C36,19.5 39,22.5 38,26.5 C36,29.5 29,30 22,29.5 C16,29 14,27 14,24 Z" fill="url(#xmFoxCoat)"/>

    <!-- Near legs -->
    <g data-leg="bl">
      <path d="M16,26 L14.5,36.5 L17.8,36.5 L19.2,26.5 Z" fill="#f3f9ff"/>
    </g>
    <g data-leg="fl">
      <path d="M30,26 L30.5,36.5 L33.8,36.5 L33.5,26 Z" fill="#f3f9ff"/>
    </g>

    <!-- Cozy Emerald Scarf -->
    <path class="xmas-scarf-tail" d="M33,21 L26,24.5 L27.5,27.5 L34.5,23.5 Z" fill="#1f8e52"/>

    <!-- Head -->
    <g data-part="fox-head">
      <path d="M31,20 C33,17 37,16.5 40,18 L39,23 C36,25 32,24.5 31,20 Z" fill="url(#xmFoxCoat)"/>
      <path d="M31.5,20 C34,21.5 37,21.5 39.5,20 L39,23 C36.5,24.2 33.5,23.8 31.5,22 Z" fill="#1f8e52" stroke="#f5be49" stroke-width="0.6"/>
      <!-- Ears -->
      <path d="M34,16 L35.5,9.5 L39,14.5 Z" fill="#e6f3fc"/>
      <path d="M35.5,14.8 L36,11.2 L38,14 Z" fill="#f4b6c2"/>
      <path d="M38.5,16 L41,9.5 L43,15.5 Z" fill="#ffffff"/>
      <path d="M39.5,15 L41,11.3 L42.2,14.8 Z" fill="#f4b6c2"/>
      <!-- Snout & Face -->
      <path d="M34,17 C35,13.8 40,13.2 44,15.2 L49.5,17.8 C50.8,18.5 50.6,20.4 48.8,21 L42,21.8 C38,22.2 34.5,20.5 34,17 Z" fill="#ffffff"/>
      <!-- Eye & Nose -->
      <circle cx="41.5" cy="17.2" r="1.15" fill="#18222d"/>
      <circle cx="41.9" cy="16.8" r="0.38" fill="#ffffff"/>
      <circle cx="49.5" cy="18.6" r="1.35" fill="#18222d"/>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Detailed Snowball-Fight Kids SVG (Left Red Parka & Right Teal Parka)*/
/* ------------------------------------------------------------------ */

function buildSnowKidSvg(side: "left" | "right"): string {
  if (side === "left") {
    return `<svg class="xmas-critter-svg" viewBox="0 0 76 72" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="xmKidRedCoat" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#eb3b4b"/>
          <stop offset="55%" stop-color="#c92232"/>
          <stop offset="100%" stop-color="#8f121e"/>
        </linearGradient>
        <radialGradient id="xmSnowballGrad" cx="35%" cy="30%" r="65%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="70%" stop-color="#e3f3fc"/>
          <stop offset="100%" stop-color="#a8d4ee"/>
        </radialGradient>
      </defs>

      <!-- Mini Snow Fort & Stacked Spare Snowballs (in front of Kid A) -->
      <g>
        <path d="M47,68 C50,57 59,53 67,56 C72,58 74,64 74,68 Z" fill="#e6f5fd" stroke="#b6d9ee" stroke-width="0.8"/>
        <path d="M51,58 C57,54.5 64,55.5 69,58" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>
        <circle cx="52" cy="64" r="3.4" fill="url(#xmSnowballGrad)"/>
        <circle cx="58.5" cy="64.5" r="3.3" fill="url(#xmSnowballGrad)"/>
        <circle cx="55.2" cy="59.4" r="3.2" fill="url(#xmSnowballGrad)"/>
      </g>

      <!-- Snow Boots & Navy Snow Pants -->
      <g>
        <path d="M24,51 L23,62 L29.5,62 L30.5,51 Z" fill="#1e3a5f"/>
        <path d="M32.5,51 L33.5,62 L40,62 L39,51 Z" fill="#244773"/>
        <!-- Fleece Boot Cuffs -->
        <rect x="22" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
        <rect x="33" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
        <!-- Sturdy Winter Boots -->
        <path d="M21.5,62 L29.5,62 L31.5,66.5 L21.5,66.5 Z" fill="#542e16"/>
        <path d="M33,62 L41,62 L43,66.5 L33,66.5 Z" fill="#63361a"/>
        <rect x="21" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
        <rect x="32.5" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
      </g>

      <!-- Articulated Upper Body (Leans for scoop, windup, throw & dodge) -->
      <g data-part="body">
        <!-- Far / Front Balance Arm -->
        <g data-part="arm-front">
          <path d="M37,36 L44,44 L41.5,46.5 L34.5,39 Z" fill="#a81927"/>
          <circle cx="43.5" cy="46" r="3.1" fill="#f5be49" stroke="#c28212" stroke-width="0.6"/>
          <circle cx="45" cy="44.8" r="1.3" fill="#f5be49"/>
        </g>

        <!-- Quilted Holly Red Parka -->
        <path d="M22,34 C22,31 41,31 41,34 L43.5,51.5 C43.5,53.5 20.5,53.5 20.5,51.5 Z" fill="url(#xmKidRedCoat)"/>
        <!-- Puffer Seam Lines & Fur Trim Hem -->
        <path d="M22.5,40.5 Q32,42 41.5,40.5" stroke="#850e19" stroke-width="0.9" opacity="0.55"/>
        <path d="M21.5,46 Q32,47.5 42.5,46" stroke="#850e19" stroke-width="0.9" opacity="0.55"/>
        <path d="M20,51.2 Q32,53.2 44,51.2 L44.4,54 Q32,56 19.6,54 Z" fill="#f5efe6"/>
        <!-- Wooden Toggle Buttons -->
        <rect x="34.5" y="38.5" width="3.2" height="1.5" rx="0.7" fill="#d4a238"/>
        <rect x="34.5" y="44" width="3.2" height="1.5" rx="0.7" fill="#d4a238"/>

        <!-- Striped Winter Scarf & Fluttering Tail -->
        <path class="xmas-scarf-tail" d="M25,33 L15,39 L17.5,43 L27,36 Z" fill="#1f8e52"/>
        <path class="xmas-scarf-tail" d="M19,36.5 L21.5,40.5" stroke="#ffd166" stroke-width="1.6"/>
        <path d="M24,31.5 C29,34.5 36,34.5 40,31.5 L39.5,35.5 C35.5,37.5 28.5,37.5 24.5,35.5 Z" fill="#299c5e" stroke="#135c35" stroke-width="0.6"/>
        <path d="M28,33 L28.5,36.2 M34.5,33 L34,36.2" stroke="#ffd166" stroke-width="1.4"/>

        <!-- Head, Face & Knit Pom-Pom Beanie -->
        <g data-part="head">
          <!-- Hood Fur Collar -->
          <ellipse cx="32.5" cy="31" rx="8.5" ry="3.2" fill="#f5efe6"/>
          <!-- Face -->
          <circle cx="33" cy="24.5" r="8.2" fill="#f9d4b8"/>
          <!-- Ear -->
          <circle cx="25.4" cy="25" r="2" fill="#f2c19f"/>
          <!-- Rosy Cheek, Bright Eye & Smile -->
          <ellipse cx="36.2" cy="26.8" rx="2.1" ry="1.3" fill="#ff7d8d" opacity="0.62"/>
          <circle cx="36.8" cy="23.8" r="1.25" fill="#1b1411"/>
          <circle cx="37.2" cy="23.4" r="0.42" fill="#ffffff"/>
          <path d="M35.5,28.4 Q37.8,29.8 39.5,28.1" stroke="#7c382c" stroke-width="1.1" stroke-linecap="round"/>

          <!-- Red Knit Beanie + Gold Ribbed Cuff + Fluffy White Pom-Pom -->
          <path d="M23.5,21.5 C24,14 28.5,11 33,11 C38,11 41.5,14.5 42,21.5 Z" fill="#c92232"/>
          <path d="M23,20 C28,18.2 37.5,18.2 42.5,20 L42.2,23.2 C37.5,21.5 28,21.5 23.3,23.2 Z" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
          <path d="M27,19.4 L27,22.4 M31,19.1 L31,22.1 M35,19.1 L35,22.1 M39,19.4 L39,22.4" stroke="#d49419" stroke-width="0.9"/>
          <!-- Pom-Pom -->
          <circle cx="31.5" cy="10.2" r="3.6" fill="#ffffff"/>
          <circle cx="30.5" cy="9.4" r="2.2" fill="#f0f8ff"/>
        </g>

        <!-- Throwing Arm (points straight down from shoulder (27,36) -> rotated in JS) -->
        <g data-part="arm-throw">
          <path d="M24.2,35.5 L29.8,35.5 L29.5,47.5 L24.5,47.5 Z" fill="#d92638"/>
          <rect x="24" y="45.8" width="6" height="2.4" rx="1" fill="#f5efe6"/>
          <!-- Knit Mitten -->
          <circle cx="27" cy="49.8" r="3.3" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
          <circle cx="29.4" cy="48.8" r="1.35" fill="#f5be49"/>
          <!-- Snowball Held in Hand -->
          <circle data-part="hand-ball" cx="27.8" cy="52" r="4.1" fill="url(#xmSnowballGrad)" stroke="#bfe2f6" stroke-width="0.5"/>
        </g>
      </g>
    </svg>`;
  }

  return `<svg class="xmas-critter-svg" viewBox="0 0 76 72" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmKidTealCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#22a699"/>
        <stop offset="55%" stop-color="#157f74"/>
        <stop offset="100%" stop-color="#0d524b"/>
      </linearGradient>
      <radialGradient id="xmSnowballGradR" cx="35%" cy="30%" r="65%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="70%" stop-color="#e3f3fc"/>
        <stop offset="100%" stop-color="#a8d4ee"/>
      </radialGradient>
    </defs>

    <!-- Mini Snow Fort & Stacked Spare Snowballs (in front of Kid B) -->
    <g>
      <path d="M2,68 C2,62 5,57 10,55.5 C18,53 26,57 29,68 Z" fill="#e6f5fd" stroke="#b6d9ee" stroke-width="0.8"/>
      <path d="M7,58 C12,55.5 19,54.5 25,58" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>
      <circle cx="17.5" cy="64.5" r="3.3" fill="url(#xmSnowballGradR)"/>
      <circle cx="24" cy="64" r="3.4" fill="url(#xmSnowballGradR)"/>
      <circle cx="20.8" cy="59.4" r="3.2" fill="url(#xmSnowballGradR)"/>
    </g>

    <!-- Snow Boots & Charcoal Snow Pants -->
    <g>
      <path d="M37,51 L36,62 L42.5,62 L43.5,51 Z" fill="#2c3d4f"/>
      <path d="M45.5,51 L46.5,62 L53,62 L52,51 Z" fill="#233140"/>
      <!-- Fleece Boot Cuffs -->
      <rect x="35" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
      <rect x="46" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
      <!-- Crimson-Trimmed Winter Boots -->
      <path d="M35,62 L43,62 L43,66.5 L33,66.5 Z" fill="#7c222b"/>
      <path d="M46.5,62 L54.5,62 L54.5,66.5 L44.5,66.5 Z" fill="#631b22"/>
      <rect x="32.5" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
      <rect x="44" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
    </g>

    <!-- Articulated Upper Body -->
    <g data-part="body">
      <!-- Far / Front Balance Arm -->
      <g data-part="arm-front">
        <path d="M39,36 L32,44 L34.5,46.5 L41.5,39 Z" fill="#106158"/>
        <circle cx="32.5" cy="46" r="3.1" fill="#d92638" stroke="#96131f" stroke-width="0.6"/>
        <circle cx="31" cy="44.8" r="1.3" fill="#d92638"/>
      </g>

      <!-- Quilted Nordic Emerald-Teal Parka -->
      <path d="M35,34 C35,31 54,31 54,34 L55.5,51.5 C55.5,53.5 32.5,53.5 32.5,51.5 Z" fill="url(#xmKidTealCoat)"/>
      <path d="M34.5,40.5 Q44,42 53.5,40.5" stroke="#093b36" stroke-width="0.9" opacity="0.55"/>
      <path d="M33.5,46 Q44,47.5 54.5,46" stroke="#093b36" stroke-width="0.9" opacity="0.55"/>
      <path d="M32,51.2 Q44,53.2 56,51.2 L56.4,54 Q44,56 31.6,54 Z" fill="#f5efe6"/>
      <!-- Gold Zipper Pull -->
      <line x1="39.5" y1="35" x2="39.5" y2="51" stroke="#f5be49" stroke-width="1.1"/>

      <!-- Warm Mustard-Gold Scarf & Fluttering Tail -->
      <path class="xmas-scarf-tail" d="M51,33 L61,39 L58.5,43 L49,36 Z" fill="#f5be49"/>
      <path class="xmas-scarf-tail" d="M55,36 L53,40" stroke="#c92232" stroke-width="1.6"/>
      <path d="M36,31.5 C40,34.5 47,34.5 52,31.5 L51.5,35.5 C47.5,37.5 40.5,37.5 36.5,35.5 Z" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
      <path d="M41.5,33 L42,36.2 M47.5,33 L47,36.2" stroke="#c92232" stroke-width="1.4"/>

      <!-- Head, Face & Earflap Knit Hat -->
      <g data-part="head">
        <ellipse cx="43.5" cy="31" rx="8.5" ry="3.2" fill="#f5efe6"/>
        <circle cx="43" cy="24.5" r="8.2" fill="#f6cca9"/>
        <circle cx="50.6" cy="25" r="2" fill="#eab78e"/>
        <!-- Rosy Cheek, Eye & Cheerful Smile -->
        <ellipse cx="39.8" cy="26.8" rx="2.1" ry="1.3" fill="#ff7d8d" opacity="0.62"/>
        <circle cx="39.2" cy="23.8" r="1.25" fill="#1b1411"/>
        <circle cx="38.8" cy="23.4" r="0.42" fill="#ffffff"/>
        <path d="M36.5,28.1 Q38.2,29.8 40.5,28.4" stroke="#7c382c" stroke-width="1.1" stroke-linecap="round"/>

        <!-- Crimson & Cream Striped Knit Hat with Cozy Earflap -->
        <path d="M34,21.5 C34.5,14.5 38,11 43,11 C47.5,11 52,14 52.5,21.5 Z" fill="#c92232"/>
        <path d="M34.8,17.8 Q43,16 51.4,17.8" stroke="#fff7eb" stroke-width="2.2"/>
        <path d="M33.5,20 C38.5,18.2 48,18.2 53,20 L52.7,23.2 C48,21.5 38.5,21.5 33.8,23.2 Z" fill="#f5efe6" stroke="#c9d6df" stroke-width="0.6"/>
        <!-- Earflap -->
        <path d="M48.5,21.5 C51.5,21.5 53,24 52,27.5 C50.5,28.5 48.5,27 48.5,24 Z" fill="#c92232"/>
        <!-- Pom-Pom -->
        <circle cx="44.5" cy="10.2" r="3.6" fill="#ffffff"/>
        <circle cx="45.5" cy="9.4" r="2.2" fill="#f0f8ff"/>
      </g>

      <!-- Throwing Arm (points straight down from shoulder (49,36) -> rotated in JS) -->
      <g data-part="arm-throw">
        <path d="M46.2,35.5 L51.8,35.5 L51.5,47.5 L46.5,47.5 Z" fill="#1b9487"/>
        <rect x="46" y="45.8" width="6" height="2.4" rx="1" fill="#f5efe6"/>
        <!-- Crimson Knit Mitten -->
        <circle cx="49" cy="49.8" r="3.3" fill="#d92638" stroke="#96131f" stroke-width="0.6"/>
        <circle cx="46.6" cy="48.8" r="1.35" fill="#d92638"/>
        <!-- Snowball Held in Hand -->
        <circle data-part="hand-ball" cx="48.2" cy="52" r="4.1" fill="url(#xmSnowballGradR)" stroke="#bfe2f6" stroke-width="0.5"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Canvas Snowfall, Footprints & Breath Mist Simulation                */
/* ------------------------------------------------------------------ */

function seedParticles(width: number, height: number): void {
  const scale = Math.max(0.65, Math.min(1.2, (width * height) / (1280 * 800)));
  const farCount = Math.round(34 * scale);
  const midCount = Math.round(38 * scale);
  const crystalCount = Math.round(16 * scale);
  const next: SnowParticle[] = [];

  const pushTier = (count: number, tier: 0 | 1 | 2) => {
    for (let i = 0; i < count; i += 1) {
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
        alpha:
          tier === 0
            ? 0.22 + Math.random() * 0.24
            : tier === 1
              ? 0.42 + Math.random() * 0.34
              : 0.56 + Math.random() * 0.32,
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

/* ------------------------------------------------------------------ */
/* Critter Kinematics & Behavior                                       */
/* ------------------------------------------------------------------ */

function spawnTrack(actor: CritterActor, footOffsetPx: number): void {
  if (tracks.length >= 26) tracks.shift();
  const footCenter = actor.x + actor.width * 0.5 + footOffsetPx * actor.dir;
  const snowY = snowPathBottom(footCenter, groundWidth);
  tracks.push({
    x: groundLeft + footCenter,
    y: viewHeight - snowY + 2,
    radiusX: actor.kind === "reindeer" ? 3.2 : 2.3,
    radiusY: actor.kind === "reindeer" ? 1.3 : 1.0,
    age: 0,
    maxAge: 2.8,
  });
}

function spawnBreathPuff(actor: CritterActor): void {
  if (puffs.length >= 16) puffs.shift();
  const muzzleX =
    actor.kind === "reindeer"
      ? actor.x + (actor.dir === 1 ? 61 : actor.width - 61)
      : actor.x + (actor.dir === 1 ? 49 : actor.width - 49);
  const snowY = snowPathBottom(actor.x + actor.width * 0.5, groundWidth);
  const muzzleY = viewHeight - snowY - (actor.kind === "reindeer" ? 34 : 21);
  puffs.push({
    x: groundLeft + muzzleX,
    y: muzzleY,
    vx: actor.dir * (8 + Math.random() * 6),
    vy: -11 - Math.random() * 6,
    r: actor.kind === "reindeer" ? 2.6 : 2.0,
    age: 0,
    maxAge: 1.25,
  });
}

function applyActorPose(actor: CritterActor): void {
  if (!actor.el) return;
  const centerX = actor.x + actor.width * 0.5;
  const yBottom = snowPathBottom(centerX, groundWidth) - 5;
  const bounce = actor.mode === "walk" ? Math.abs(Math.sin(actor.stride)) * (actor.kind === "reindeer" ? 2.4 : 3.2) : 0;

  actor.el.style.transform = `translate3d(${actor.x.toFixed(1)}px, ${(-yBottom - bounce + 18).toFixed(1)}px, 0) scaleX(${actor.dir})`;

  // Leg swing angles
  const swingAmp = actor.mode === "walk" ? (actor.kind === "reindeer" ? 22 : 26) : 0;
  const s1 = Math.sin(actor.stride) * swingAmp;
  const s2 = Math.sin(actor.stride + Math.PI) * swingAmp;
  const angles = [s1, s2, s2 * 0.9, s1 * 0.9]; // [bl, br, fl, fr]
  for (let i = 0; i < actor.legs.length; i += 1) {
    const [px, py] = actor.pivots[i];
    const deg = angles[i] ?? 0;
    actor.legs[i].setAttribute("transform", `rotate(${deg.toFixed(1)}, ${px}, ${py})`);
  }

  // Head attitude (gentle walk bob, sniff snow, or admire Christmas tree)
  if (actor.headEl) {
    const headPivot = actor.kind === "reindeer" ? "43, 30" : "36, 20";
    let headDeg = 0;
    if (actor.mode === "walk") {
      headDeg = Math.sin(actor.stride * 2) * 2.5;
    } else if (actor.pauseStyle === "sniff") {
      headDeg = 14 + Math.sin(windClock * 3.5) * 3;
    } else if (actor.pauseStyle === "admire") {
      headDeg = -10 + Math.sin(windClock * 1.8) * 2;
    }
    actor.headEl.setAttribute("transform", `rotate(${headDeg.toFixed(1)}, ${headPivot})`);
  }
}

function stepCritter(actor: CritterActor, dt: number, minX: number, maxX: number): void {
  if (!actor.el) return;
  if (maxX <= minX + 20) {
    actor.el.style.display = "none";
    return;
  }
  actor.el.style.display = "";
  actor.timer -= dt;

  if (actor.mode === "walk") {
    actor.x += actor.dir * actor.speed * dt;
    actor.stride += dt * (actor.kind === "reindeer" ? 9.5 : 12.5);
    actor.stepTimer -= dt;
    if (actor.stepTimer <= 0) {
      actor.stepTimer = actor.kind === "reindeer" ? 0.34 : 0.28;
      spawnTrack(actor, actor.kind === "reindeer" ? -10 : -7);
    }

    if (actor.x <= minX) {
      actor.x = minX;
      actor.dir = 1;
      actor.mode = "pause";
      actor.pauseStyle = "sniff";
      actor.timer = 1.8 + Math.random() * 2.2;
      actor.breathTimer = 0.25;
    } else if (actor.x >= maxX) {
      actor.x = maxX;
      actor.dir = -1;
      actor.mode = "pause";
      actor.pauseStyle = "admire";
      actor.timer = 2.4 + Math.random() * 2.6;
      actor.breathTimer = 0.25;
    } else if (actor.timer <= 0) {
      actor.mode = "pause";
      actor.pauseStyle = Math.random() > 0.45 ? "sniff" : "rest";
      actor.timer = 1.6 + Math.random() * 2.4;
      actor.breathTimer = 0.25;
    }
  } else {
    actor.breathTimer -= dt;
    if (actor.breathTimer <= 0) {
      actor.breathTimer = 1.3 + Math.random() * 0.9;
      spawnBreathPuff(actor);
    }
    if (actor.timer <= 0) {
      actor.mode = "walk";
      if (actor.x < minX + 35) actor.dir = 1;
      else if (actor.x > maxX - 35) actor.dir = -1;
      else if (Math.random() < 0.35) actor.dir = actor.dir === 1 ? -1 : 1;
      actor.timer = 2.8 + Math.random() * 4.2;
    }
  }

  applyActorPose(actor);
}

/* ------------------------------------------------------------------ */
/* Snowball Fight Choreography & Physics                               */
/* ------------------------------------------------------------------ */

function kidBaseY(kid: SnowKidActor): number {
  return snowPathBottom(kid.x + 38, groundWidth) - 5;
}

function setKidPose(
  kid: SnowKidActor,
  opts: {
    bodyDeg?: number;
    bodyDuckY?: number;
    headDeg?: number;
    armThrowDeg?: number;
    armFrontDeg?: number;
    showBall?: boolean;
    hopY?: number;
  },
): void {
  if (!kid.el) return;
  const yBottom = kidBaseY(kid);
  const hop = opts.hopY ?? 0;
  kid.el.style.transform = `translate3d(${kid.x.toFixed(1)}px, ${(-yBottom - hop + 18).toFixed(1)}px, 0)`;

  const dir = kid.side === "left" ? 1 : -1;
  if (kid.bodyEl) {
    const bodyDeg = (opts.bodyDeg ?? 0) * dir;
    const duckY = opts.bodyDuckY ?? 0;
    const pivotX = kid.side === "left" ? 32 : 44;
    kid.bodyEl.setAttribute(
      "transform",
      `translate(0, ${duckY.toFixed(1)}) rotate(${bodyDeg.toFixed(1)}, ${pivotX}, 54)`,
    );
  }
  if (kid.headEl) {
    const headDeg = (opts.headDeg ?? 0) * dir;
    const pivotX = kid.side === "left" ? 33 : 43;
    kid.headEl.setAttribute("transform", `rotate(${headDeg.toFixed(1)}, ${pivotX}, 32)`);
  }
  if (kid.armThrowEl) {
    // Unrotated arm points straight down; negative deg swings forward for Left kid.
    const armDeg = (opts.armThrowDeg ?? 0) * dir;
    const pivotX = kid.side === "left" ? 27 : 49;
    kid.armThrowEl.setAttribute("transform", `rotate(${armDeg.toFixed(1)}, ${pivotX}, 36)`);
  }
  if (kid.armFrontEl) {
    const frontDeg = (opts.armFrontDeg ?? 0) * dir;
    const pivotX = kid.side === "left" ? 38 : 38;
    kid.armFrontEl.setAttribute("transform", `rotate(${frontDeg.toFixed(1)}, ${pivotX}, 37)`);
  }
  if (kid.handBallEl) {
    kid.handBallEl.style.opacity = opts.showBall ? "1" : "0";
  }
}

function spawnSnowBurst(x: number, y: number, count = 14): void {
  for (let i = 0; i < count; i += 1) {
    if (burstParticles.length >= 64) burstParticles.shift();
    const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
    const speed = 42 + Math.random() * 88;
    burstParticles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 35,
      r: 1.4 + Math.random() * 2.1,
      age: 0,
      maxAge: 0.48 + Math.random() * 0.24,
    });
  }
  if (puffs.length < 16) {
    puffs.push({
      x,
      y,
      vx: (Math.random() - 0.5) * 14,
      vy: -16,
      r: 5.5,
      age: 0,
      maxAge: 0.55,
    });
  }
}

function spawnKidBreath(kid: SnowKidActor): void {
  if (puffs.length >= 16) puffs.shift();
  const yBottom = kidBaseY(kid);
  const mouthX = groundLeft + kid.x + (kid.side === "left" ? 41 : 35);
  const mouthY = viewHeight - yBottom - 72 + 28;
  puffs.push({
    x: mouthX,
    y: mouthY,
    vx: (kid.side === "left" ? 1 : -1) * (9 + Math.random() * 5),
    vy: -10 - Math.random() * 4,
    r: 2.1,
    age: 0,
    maxAge: 1.1,
  });
}

function launchSnowball(thrower: SnowKidActor, target: SnowKidActor, outcome: "dodge" | "hit" | "fort"): void {
  const syBottom = kidBaseY(thrower);
  const tyBottom = kidBaseY(target);
  const sx = groundLeft + thrower.x + (thrower.side === "left" ? 40 : 36);
  const sy = viewHeight - syBottom - 72 + 32;

  let tx = groundLeft + target.x + (target.side === "left" ? 34 : 42);
  let ty = viewHeight - tyBottom - 72 + (outcome === "hit" ? 34 : 23);

  if (outcome === "fort") {
    tx = groundLeft + target.x + (target.side === "left" ? 56 : 20);
    ty = viewHeight - tyBottom - 72 + 56;
  } else if (outcome === "dodge") {
    // Whistles just past head height as the target kid ducks underneath
    tx += target.side === "left" ? -10 : 10;
  }

  const flightTime = 0.62;
  const gravity = 360;
  const vx = (tx - sx) / flightTime;
  const vy = (ty - sy - 0.5 * gravity * flightTime * flightTime) / flightTime;

  snowfight.snowball = {
    x: sx,
    y: sy,
    vx,
    vy,
    age: 0,
    flightTime,
    targetX: tx,
    targetY: ty,
    outcome,
    fromSide: thrower.side === "left" ? 0 : 1,
  };
}

function stepSnowfight(dt: number): void {
  const kids = snowfight.kids;
  if (!kids) return;

  if (groundWidth < 520) {
    kids[0].el?.style.setProperty("display", "none");
    kids[1].el?.style.setProperty("display", "none");
    snowfight.snowball = null;
    return;
  }
  kids[0].el?.style.removeProperty("display");
  kids[1].el?.style.removeProperty("display");

  const thrower = kids[snowfight.activeThrower];
  const defender = kids[snowfight.activeThrower === 0 ? 1 : 0];

  snowfight.timer += dt;
  const p = Math.min(1, snowfight.timer / Math.max(0.05, snowfight.duration));
  const idleBob = Math.sin(windClock * 4.2) * 1.4;

  if (snowfight.phase === "scoop") {
    const scoopCurve = Math.sin(p * Math.PI);
    setKidPose(thrower, {
      bodyDeg: 18 * scoopCurve,
      bodyDuckY: 4 * scoopCurve,
      headDeg: 10 * scoopCurve,
      armThrowDeg: -54 * scoopCurve,
      armFrontDeg: 12 * scoopCurve,
      showBall: p > 0.45,
    });
    setKidPose(defender, {
      hopY: Math.max(0, idleBob),
      armThrowDeg: 10,
      armFrontDeg: -10,
      showBall: false,
    });

    if (snowfight.timer >= snowfight.duration) {
      snowfight.phase = "windup";
      snowfight.timer = 0;
      snowfight.duration = 0.42;
      const roll = Math.random();
      snowfight.outcome = roll < 0.44 ? "dodge" : roll < 0.84 ? "hit" : "fort";
    }
  } else if (snowfight.phase === "windup") {
    setKidPose(thrower, {
      bodyDeg: -12 * p,
      headDeg: -5 * p,
      armThrowDeg: 105 * p,
      armFrontDeg: -35 * p,
      showBall: true,
    });
    setKidPose(defender, {
      bodyDeg: -4 * p,
      armFrontDeg: -28 * p,
      showBall: false,
    });

    if (snowfight.timer >= snowfight.duration) {
      snowfight.phase = "flight";
      snowfight.timer = 0;
      snowfight.duration = 0.62;
      launchSnowball(thrower, defender, snowfight.outcome);
    }
  } else if (snowfight.phase === "flight") {
    const snap = Math.min(1, snowfight.timer / 0.16);
    setKidPose(thrower, {
      bodyDeg: -12 + 28 * snap,
      headDeg: 4 * snap,
      armThrowDeg: 105 - 210 * snap,
      armFrontDeg: -35 + 48 * snap,
      showBall: false,
    });

    // Defender ducks cleanly during the last 65% of flight on a dodge
    const duckT = snowfight.outcome === "dodge" ? Math.max(0, Math.min(1, (p - 0.35) / 0.45)) : 0;
    const duckEase = Math.sin(duckT * Math.PI * 0.5);
    setKidPose(defender, {
      bodyDeg: 24 * duckEase,
      bodyDuckY: 11 * duckEase,
      headDeg: -14 * duckEase,
      armThrowDeg: 25 * duckEase,
      armFrontDeg: -45 * duckEase,
      showBall: false,
    });

    const sb = snowfight.snowball;
    if (sb) {
      const gravity = 360;
      sb.age += dt;
      sb.x += sb.vx * dt;
      sb.y += sb.vy * dt + 0.5 * gravity * dt * dt;
      sb.vy += gravity * dt;

      snowfight.trailTimer -= dt;
      if (snowfight.trailTimer <= 0) {
        snowfight.trailTimer = 0.045;
        if (burstParticles.length < 64) {
          burstParticles.push({
            x: sb.x,
            y: sb.y,
            vx: -sb.vx * 0.08 + (Math.random() - 0.5) * 14,
            vy: -10 + Math.random() * 14,
            r: 1.5,
            age: 0,
            maxAge: 0.34,
          });
        }
      }

      if (sb.age >= sb.flightTime) {
        spawnSnowBurst(sb.targetX, sb.targetY, sb.outcome === "hit" ? 16 : 12);
        snowfight.snowball = null;
        snowfight.phase = "react";
        snowfight.timer = 0;
        snowfight.duration = 1.25 + Math.random() * 0.7;
        spawnKidBreath(thrower);
        spawnKidBreath(defender);
      }
    }
  } else {
    // React / recover
    const cheerHop = snowfight.outcome === "hit" ? Math.abs(Math.sin(p * Math.PI * 2)) * 5 : 0;
    const wobble = snowfight.outcome === "hit" ? Math.sin(p * Math.PI * 2) * (1 - p) * 14 : 0;
    const duckRecover = snowfight.outcome === "dodge" ? Math.max(0, 1 - p * 2.2) : 0;

    setKidPose(thrower, {
      hopY: cheerHop,
      armThrowDeg: snowfight.outcome === "hit" ? -125 : -15 * (1 - p),
      armFrontDeg: snowfight.outcome === "hit" ? -95 : 0,
      headDeg: snowfight.outcome === "hit" ? -8 : 0,
      showBall: false,
    });
    setKidPose(defender, {
      bodyDeg: snowfight.outcome === "dodge" ? 24 * duckRecover : -wobble,
      bodyDuckY: snowfight.outcome === "dodge" ? 11 * duckRecover : 0,
      headDeg: snowfight.outcome === "dodge" ? -14 * duckRecover : -wobble * 0.6,
      armThrowDeg: snowfight.outcome === "hit" ? 30 * (1 - p) : 0,
      showBall: false,
    });

    if (snowfight.timer >= snowfight.duration) {
      snowfight.activeThrower = snowfight.activeThrower === 0 ? 1 : 0;
      snowfight.phase = "scoop";
      snowfight.timer = 0;
      snowfight.duration = 0.72 + Math.random() * 0.25;
    }
  }
}

function updateCritters(dt: number): void {
  stepSnowfight(dt);

  if (groundWidth < 340) {
    if (reindeer?.el) reindeer.el.style.display = "none";
    if (fox?.el) fox.el.style.display = "none";
    return;
  }

  const treeClearRight = Math.max(220, groundWidth - 224);
  const leftZoneMin = groundWidth >= 520 ? Math.min(treeClearRight - 90, Math.round(groundWidth * 0.34)) : 20;

  if (reindeer) {
    const rMin = Math.max(leftZoneMin, Math.min(treeClearRight - 70, leftZoneMin + 50));
    stepCritter(reindeer, dt, rMin, treeClearRight);
  }
  if (fox) {
    if (groundWidth < 680) {
      fox.el?.style.setProperty("display", "none");
    } else {
      const fMax = Math.max(leftZoneMin + 40, treeClearRight - 88);
      stepCritter(fox, dt, leftZoneMin, fMax);
    }
  }
}

function paintSnowFrame(dt: number): void {
  if (!ctx || !canvasEl) return;
  const context = ctx;
  const width = viewWidth;
  const height = viewHeight;
  if (width <= 0 || height <= 0) return;

  windClock += dt;
  const gust = Math.sin(windClock * 0.36) * 14 + Math.sin(windClock * 0.14) * 8;

  context.clearRect(0, 0, width, height);

  // Twinkling sky starlight glints
  for (const sp of sparkles) {
    sp.phase += dt * sp.speed;
    const pulse = 0.08 + 0.36 * (0.5 + 0.5 * Math.sin(sp.phase));
    drawSparkle(context, sp, pulse);
  }

  // Far, mid & crystalline snowflakes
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
      context.fillStyle = `rgba(240, 249, 255, ${p.alpha.toFixed(3)})`;
      context.beginPath();
      context.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      context.fill();
    } else {
      context.save();
      context.translate(p.x, p.y);
      context.rotate(p.rot);
      context.strokeStyle = `rgba(228, 246, 255, ${p.alpha.toFixed(3)})`;
      context.lineWidth = 1.05;
      context.lineCap = "round";
      drawCrystal(context, p.r);
      context.restore();
    }
  }

  // Fading hoof / paw prints in the fresh snowbank
  if (!isNativeWebviewCovering()) {
    for (let i = tracks.length - 1; i >= 0; i -= 1) {
      const tr = tracks[i];
      tr.age += dt;
      if (tr.age >= tr.maxAge) {
        tracks.splice(i, 1);
        continue;
      }
      const alpha = (1 - tr.age / tr.maxAge) * 0.42;
      context.fillStyle = `rgba(72, 128, 168, ${alpha.toFixed(3)})`;
      context.beginPath();
      context.ellipse(tr.x, tr.y, tr.radiusX, tr.radiusY, 0, 0, Math.PI * 2);
      context.fill();
    }

    // Warm winter breath mist wisps when critters pause
    for (let i = puffs.length - 1; i >= 0; i -= 1) {
      const pf = puffs[i];
      pf.age += dt;
      if (pf.age >= pf.maxAge) {
        puffs.splice(i, 1);
        continue;
      }
      pf.x += pf.vx * dt;
      pf.y += pf.vy * dt;
      pf.r += 2.6 * dt;
      const alpha = (1 - pf.age / pf.maxAge) * 0.42;
      context.fillStyle = `rgba(240, 250, 255, ${alpha.toFixed(3)})`;
      context.beginPath();
      context.arc(pf.x, pf.y, pf.r, 0, Math.PI * 2);
      context.fill();
    }

    // Flying snowball in snowball fight
    const sb = snowfight.snowball;
    if (sb) {
      const grad = context.createRadialGradient(sb.x - 1.5, sb.y - 1.5, 0.8, sb.x, sb.y, 4.6);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.65, "#e6f5fd");
      grad.addColorStop(1, "#9ccbe6");
      context.fillStyle = grad;
      context.beginPath();
      context.arc(sb.x, sb.y, 4.4, 0, Math.PI * 2);
      context.fill();
    }

    // Impact snowburst droplets & powder trail
    for (let i = burstParticles.length - 1; i >= 0; i -= 1) {
      const bp = burstParticles[i];
      bp.age += dt;
      if (bp.age >= bp.maxAge) {
        burstParticles.splice(i, 1);
        continue;
      }
      bp.x += bp.vx * dt;
      bp.y += bp.vy * dt;
      bp.vy += 260 * dt;
      const alpha = (1 - bp.age / bp.maxAge) * 0.92;
      context.fillStyle = `rgba(235, 248, 255, ${alpha.toFixed(3)})`;
      context.beginPath();
      context.arc(bp.x, bp.y, bp.r, 0, Math.PI * 2);
      context.fill();
    }
  }
}

function tickSnow(now: number): void {
  rafId = 0;
  if (!shouldAnimate()) return;
  const dt = lastTs > 0 ? Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000)) : 0.016;
  lastTs = now;
  updateCritters(dt);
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
/* Resize, Pointer Peek & Lifecycle                                    */
/* ------------------------------------------------------------------ */

function refreshGroundMetrics(): void {
  if (!groundEl) return;
  const rect = groundEl.getBoundingClientRect();
  groundLeft = rect.width > 0 ? rect.left : document.body.classList.contains("fullscreen-mode") ? 0 : 252;
  groundWidth = rect.width > 0 ? rect.width : Math.max(320, viewWidth - groundLeft);

  if (snowBackEl) snowBackEl.innerHTML = buildSnowBackSvg(groundWidth);
  if (snowFrontEl) snowFrontEl.innerHTML = buildSnowFrontSvg(groundWidth);

  if (snowfight.kids) {
    const [leftKid, rightKid] = snowfight.kids;
    leftKid.x = Math.max(20, Math.min(74, Math.round(groundWidth * 0.05)));
    rightKid.x = Math.min(Math.round(groundWidth * 0.28), Math.max(leftKid.x + 158, 232));
    if (groundWidth < 520) {
      leftKid.el?.style.setProperty("display", "none");
      rightKid.el?.style.setProperty("display", "none");
    } else {
      leftKid.el?.style.removeProperty("display");
      rightKid.el?.style.removeProperty("display");
      setKidPose(leftKid, { showBall: snowfight.activeThrower === 0 && snowfight.phase !== "flight" && snowfight.phase !== "react" });
      setKidPose(rightKid, { showBall: snowfight.activeThrower === 1 && snowfight.phase !== "flight" && snowfight.phase !== "react" });
    }
  }

  if (reindeer) {
    const maxR = Math.max(120, groundWidth - 224);
    reindeer.x = Math.max(20, Math.min(maxR, reindeer.x));
    applyActorPose(reindeer);
  }
  if (fox) {
    const maxF = Math.max(80, groundWidth - 310);
    fox.x = Math.max(16, Math.min(maxF, fox.x));
    applyActorPose(fox);
  }
}

function resizeStage(): void {
  if (!canvasEl || !garlandEl) return;
  const width = window.innerWidth || 1280;
  const height = window.innerHeight || 720;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

  viewWidth = width;
  viewHeight = height;

  canvasEl.width = Math.round(width * dpr);
  canvasEl.height = Math.round(height * dpr);
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  garlandEl.innerHTML = buildGarlandSvg(width);
  refreshGroundMetrics();
  seedParticles(width, height);
  paintSnowFrame(0);
}

function handleResize(): void {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(resizeStage, 110);
}

function handlePointerMove(event: MouseEvent): void {
  if (!stageEl || stageEl.classList.contains("is-native-webview")) return;
  const treePeek = event.clientX >= viewWidth - 210 && event.clientY >= viewHeight - 240;
  const groundPeek = event.clientX >= groundLeft && event.clientY >= viewHeight - 62;
  treeEl?.classList.toggle("is-peek", treePeek);
  groundEl?.classList.toggle("is-ground-peek", groundPeek && !treePeek);
}

function handleVisibilityChange(): void {
  if (shouldAnimate()) startSnowLoop();
  else stopSnowLoop();
}

function createCritterActor(
  parent: HTMLElement,
  kind: "reindeer" | "fox",
  initialX: number,
  initialDir: 1 | -1,
): CritterActor {
  const el = document.createElement("div");
  el.className = `xmas-critter ${kind === "reindeer" ? "xmas-reindeer" : "xmas-fox"}`;
  el.innerHTML = kind === "reindeer" ? buildReindeerSvg() : buildFoxSvg();
  parent.appendChild(el);

  const headEl = el.querySelector<SVGElement>(`[data-part="${kind === "reindeer" ? "deer-head" : "fox-head"}"]`);
  const legOrder = ["bl", "br", "fl", "fr"];
  const legs = legOrder
    .map((id) => el.querySelector<SVGElement>(`[data-leg="${id}"]`))
    .filter((node): node is SVGElement => node !== null);

  const pivots: Array<[number, number]> =
    kind === "reindeer"
      ? [
          [19, 37],
          [22, 39],
          [39, 37],
          [41, 39],
        ]
      : [
          [17, 26],
          [19, 26],
          [32, 26],
          [34, 26],
        ];

  return {
    el,
    headEl,
    legs,
    pivots,
    kind,
    x: initialX,
    dir: initialDir,
    mode: "walk",
    pauseStyle: "admire",
    timer: 3.5,
    stride: Math.random() * Math.PI * 2,
    speed: kind === "reindeer" ? 36 : 44,
    stepTimer: 0.2,
    breathTimer: 0.4,
    width: kind === "reindeer" ? 68 : 56,
  };
}

function createSnowKidActor(
  parent: HTMLElement,
  side: "left" | "right",
  initialX: number,
): SnowKidActor {
  const el = document.createElement("div");
  el.className = `xmas-kid xmas-kid-${side}`;
  el.innerHTML = buildSnowKidSvg(side);
  parent.appendChild(el);

  return {
    el,
    bodyEl: el.querySelector<SVGElement>('[data-part="body"]'),
    headEl: el.querySelector<SVGElement>('[data-part="head"]'),
    armThrowEl: el.querySelector<SVGElement>('[data-part="arm-throw"]'),
    armFrontEl: el.querySelector<SVGElement>('[data-part="arm-front"]'),
    handBallEl: el.querySelector<SVGElement>('[data-part="hand-ball"]'),
    side,
    x: initialX,
  };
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

  const ground = document.createElement("div");
  ground.className = "xmas-ground";

  const snowBack = document.createElement("div");
  snowBack.className = "xmas-snow-back";

  const tree = document.createElement("div");
  tree.className = "xmas-tree-corner";
  tree.innerHTML = buildTreeCornerSvg();

  const critters = document.createElement("div");
  critters.className = "xmas-critters";

  const snowFront = document.createElement("div");
  snowFront.className = "xmas-snow-front";

  ground.append(snowBack, tree, critters, snowFront);
  stage.append(canvas, ground, garland);
  document.body.appendChild(stage);

  stageEl = stage;
  garlandEl = garland;
  groundEl = ground;
  snowBackEl = snowBack;
  snowFrontEl = snowFront;
  treeEl = tree;
  canvasEl = canvas;

  const initW = Math.max(480, (window.innerWidth || 1280) - 252);
  snowfight = {
    kids: [
      createSnowKidActor(critters, "left", Math.max(20, Math.min(74, Math.round(initW * 0.05)))),
      createSnowKidActor(critters, "right", Math.min(Math.round(initW * 0.28), 232)),
    ],
    activeThrower: 0,
    phase: "scoop",
    timer: 0,
    duration: 0.78,
    outcome: "dodge",
    snowball: null,
    trailTimer: 0,
  };
  reindeer = createCritterActor(critters, "reindeer", Math.max(360, Math.round(initW * 0.58)), 1);
  fox = createCritterActor(critters, "fox", Math.max(320, Math.round(initW * 0.42)), 1);

  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }

  resizeStage();

  if (typeof ResizeObserver !== "undefined") {
    groundObserver = new ResizeObserver(() => refreshGroundMetrics());
    groundObserver.observe(ground);
  }
  window.addEventListener("resize", handleResize, { passive: true });
  window.addEventListener("mousemove", handlePointerMove, { passive: true });
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

function unmountStage(): void {
  stopSnowLoop();
  window.clearTimeout(resizeTimer);
  groundObserver?.disconnect();
  groundObserver = null;
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("mousemove", handlePointerMove);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  stageEl?.remove();
  stageEl = null;
  garlandEl = null;
  groundEl = null;
  snowBackEl = null;
  snowFrontEl = null;
  treeEl = null;
  canvasEl = null;
  ctx = null;
  reindeer = null;
  fox = null;
  snowfight.kids = null;
  snowfight.snowball = null;
  particles = [];
  sparkles = [];
  tracks = [];
  puffs = [];
  burstParticles = [];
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
    startSnowLoop();
  } else {
    stopSnowLoop();
    if (!isNativeWebviewCovering()) {
      if (snowfight.kids) {
        snowfight.snowball = null;
        setKidPose(snowfight.kids[0], { armThrowDeg: -65, showBall: true });
        setKidPose(snowfight.kids[1], { armFrontDeg: -35, showBall: false });
      }
      if (reindeer) {
        reindeer.mode = "pause";
        reindeer.pauseStyle = "admire";
        applyActorPose(reindeer);
      }
      if (fox) {
        fox.mode = "pause";
        fox.pauseStyle = "rest";
        applyActorPose(fox);
      }
      paintSnowFrame(0);
    }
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
