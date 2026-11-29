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
let reindeer: CritterActor | null = null;
let fox: CritterActor | null = null;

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

    <!-- Bethlehem Crown Star -->
    <g class="xmas-star-group" transform="translate(114, 18)">
      <circle cx="0" cy="0" r="15" fill="#ffd166" opacity="0.28"/>
      <path d="M0,-13 L3.2,-4.2 L12.5,-3.8 L5.2,2 L7.8,11.2 L0,5.8 L-7.8,11.2 L-5.2,2 L-12.5,-3.8 L-3.2,-4.2 Z" fill="#ffd166" stroke="#fff4c4" stroke-width="0.9"/>
      <path d="M0,-8 L1.8,-1.8 L8,0 L1.8,1.8 L0,8 L-1.8,1.8 L-8,0 L-1.8,-1.8 Z" fill="#fffaf0"/>
    </g>

    <!-- Rising Golden Starlight Motes -->
    <g fill="#ffe8ad">
      <path class="xmas-tree-sparkle" data-phase="0" d="M88,36 L89.5,40 L93.5,41.5 L89.5,43 L88,47 L86.5,43 L82.5,41.5 L86.5,40 Z"/>
      <path class="xmas-tree-sparkle" data-phase="1" d="M142,40 L143.3,43.5 L146.8,44.8 L143.3,46.1 L142,49.6 L140.7,46.1 L137.2,44.8 L140.7,43.5 Z"/>
      <path class="xmas-tree-sparkle" data-phase="2" d="M62,96 L63.2,99 L66.2,100.2 L63.2,101.4 L62,104.4 L60.8,101.4 L57.8,100.2 L60.8,99 Z"/>
      <path class="xmas-tree-sparkle" data-phase="0" d="M168,106 L169.2,109 L172.2,110.2 L169.2,111.4 L168,114.4 L166.8,111.4 L163.8,110.2 L166.8,109 Z"/>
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

function updateCritters(dt: number): void {
  if (groundWidth < 340) {
    if (reindeer?.el) reindeer.el.style.display = "none";
    if (fox?.el) fox.el.style.display = "none";
    return;
  }

  const treeClearRight = Math.max(220, groundWidth - 224);
  if (reindeer) {
    const rMin = Math.min(110, Math.max(20, treeClearRight * 0.28));
    stepCritter(reindeer, dt, rMin, treeClearRight);
  }
  if (fox) {
    const fMax = Math.max(90, treeClearRight - 96);
    stepCritter(fox, dt, 18, fMax);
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
  reindeer = createCritterActor(critters, "reindeer", Math.max(120, Math.round(initW * 0.56)), 1);
  fox = createCritterActor(critters, "fox", Math.max(40, Math.round(initW * 0.22)), 1);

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
  particles = [];
  sparkles = [];
  tracks = [];
  puffs = [];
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
