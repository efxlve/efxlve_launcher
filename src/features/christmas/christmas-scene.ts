/**
 * Live Christmas Theme Atmosphere (`data-surface="christmas"`).
 *
 * Mounts only when the active theme's CSS surface is `christmas` (including
 * cloned/customized Christmas themes and Theme Designer previews), and tears
 * down cleanly when switching away so other themes pay zero CPU/memory cost.
 *
 * Layers (all `pointer-events: none` so every UI control remains clickable):
 *  1. Multi-depth canvas snowfall (bokeh flakes, snow dots, rotating 6-arm
 *     crystals, and subtle starlight glints) with automatic pause when hidden,
 *     in `reduce-effects`, or behind native child webviews.
 *  2. Responsive pine-swag garland with twinkling faceted fairy lights along the
 *     window header seam.
 *  3. Handcrafted animated Christmas tree, ornaments, twinkling branch lights,
 *     crown star, and gift boxes in the bottom-right corner, fading smoothly
 *     out of the way when the cursor enters its corner.
 */

import { S } from "../../core/state";
import { SURFACE_APPLIED_EVENT } from "../../core/themes";

const STAGE_ID = "xmas-stage";
const CANVAS_ID = "xmas-snow-canvas";
const CHRISTMAS_SURFACE = "christmas";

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
let treeEl: HTMLElement | null = null;
let canvasEl: HTMLCanvasElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;

let rafId = 0;
let lastTs = 0;
let windClock = 0;
let viewWidth = 0;
let viewHeight = 0;
let resizeTimer = 0;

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
  const sagY = 20;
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

    // Braided evergreen swag arc
    cables.push(
      `<path d="M ${x0.toFixed(1)} ${topY} Q ${cx.toFixed(1)} ${sagY} ${x2.toFixed(1)} ${topY}" fill="none" stroke="#0d3521" stroke-width="4.2" stroke-linecap="round"/>`,
      `<path d="M ${x0.toFixed(1)} ${topY} Q ${cx.toFixed(1)} ${sagY} ${x2.toFixed(1)} ${topY}" fill="none" stroke="#1b5e3b" stroke-width="2" stroke-linecap="round" opacity="0.85"/>`,
    );

    // Delicate pine needle sprigs along the curve
    for (let s = 1; s <= 7; s += 1) {
      const t = s / 8;
      const omt = 1 - t;
      const px = omt * omt * x0 + 2 * omt * t * cx + t * t * x2;
      const py = omt * omt * topY + 2 * omt * t * sagY + t * t * topY;
      const tilt = (s % 2 === 0 ? 1 : -1) * 4;
      needles.push(
        `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${(px + tilt).toFixed(1)}" y2="${(py + 4.5).toFixed(1)}" stroke="#164e31" stroke-width="1.4" stroke-linecap="round"/>`,
      );
    }

    // Holly berry anchor cluster at each peg
    if (i > 0) {
      berries.push(
        `<g transform="translate(${x0.toFixed(1)}, ${topY + 2})">`,
        `  <path d="M0,0 C-4,-2 -7,1 -6,4 C-3,3 -1,2 0,0 Z" fill="#1d6f44"/>`,
        `  <path d="M0,0 C4,-2 7,1 6,4 C3,3 1,2 0,0 Z" fill="#238451"/>`,
        `  <circle cx="-1.6" cy="2.6" r="1.7" fill="#d92638"/>`,
        `  <circle cx="1.6" cy="2.6" r="1.7" fill="#c92232"/>`,
        `  <circle cx="0" cy="0.8" r="1.7" fill="#ef4454"/>`,
        `</g>`,
      );
    }

    // 5 fairy-light bulbs evenly distributed along the quadratic Bezier curve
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
        `  <circle class="xmas-bulb-glow" cx="0" cy="8.5" r="9" fill="url(#xmGarlandGlow${palIdx})"/>`,
        `  <rect x="-1.8" y="0" width="3.6" height="3.2" rx="0.8" fill="#d4a238"/>`,
        `  <path class="xmas-bulb-core" d="M-2.4,3.1 C-3.2,5.6 -2.4,10.2 0,11.2 C2.4,10.2 3.2,5.6 2.4,3.1 Z" fill="${palette.core}"/>`,
        `  <circle cx="-0.6" cy="5.6" r="0.8" fill="#ffffff" opacity="0.75"/>`,
        `</g>`,
      );
    }
  }

  return `<svg class="xmas-garland-svg" viewBox="0 0 ${safeW} 30" width="100%" height="30" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs>${bulbGlowDefs("xmGarlandGlow")}</defs>
    ${needles.join("")}
    ${cables.join("")}
    ${berries.join("")}
    ${bulbs.join("")}
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Handcrafted Christmas Tree & Gifts Corner SVG                       */
/* ------------------------------------------------------------------ */

function buildTreeCornerSvg(): string {
  // Every ornament sits strictly inside its bough tier's geometry.
  const ornaments: Array<{ cx: number; cy: number; r: number; kind: "Red" | "Gold" | "Ice" | "Pearl"; phase: number }> = [
    // Tier 1 (topmost, y=42..80, center x=114, half-width ~22)
    { cx: 108, cy: 62, r: 3.4, kind: "Red", phase: 0 },
    { cx: 121, cy: 68, r: 3.2, kind: "Gold", phase: 1 },
    // Tier 2 (y=68..112, half-width ~36)
    { cx: 99, cy: 92, r: 3.8, kind: "Ice", phase: 2 },
    { cx: 115, cy: 86, r: 4.0, kind: "Red", phase: 0 },
    { cx: 129, cy: 96, r: 3.6, kind: "Gold", phase: 1 },
    // Tier 3 (y=96..148, half-width ~50)
    { cx: 88, cy: 126, r: 4.2, kind: "Gold", phase: 1 },
    { cx: 105, cy: 118, r: 4.1, kind: "Red", phase: 2 },
    { cx: 122, cy: 128, r: 4.3, kind: "Pearl", phase: 0 },
    { cx: 140, cy: 124, r: 4.0, kind: "Ice", phase: 1 },
    // Tier 4 (y=128..184, half-width ~62)
    { cx: 78, cy: 162, r: 4.5, kind: "Red", phase: 0 },
    { cx: 97, cy: 152, r: 4.2, kind: "Gold", phase: 2 },
    { cx: 115, cy: 164, r: 4.6, kind: "Ice", phase: 1 },
    { cx: 133, cy: 154, r: 4.3, kind: "Red", phase: 0 },
    { cx: 150, cy: 166, r: 4.2, kind: "Gold", phase: 2 },
    // Tier 5 (bottom, y=162..216, half-width ~74)
    { cx: 68, cy: 196, r: 4.6, kind: "Gold", phase: 2 },
    { cx: 90, cy: 190, r: 4.7, kind: "Pearl", phase: 0 },
    { cx: 136, cy: 194, r: 4.7, kind: "Red", phase: 1 },
    { cx: 158, cy: 198, r: 4.5, kind: "Ice", phase: 2 },
  ];

  const branchLights: Array<{ x: number; y: number; idx: number }> = [
    { x: 114, y: 50, idx: 0 },
    { x: 103, y: 74, idx: 1 },
    { x: 125, y: 77, idx: 2 },
    { x: 92, y: 103, idx: 3 },
    { x: 114, y: 100, idx: 4 },
    { x: 136, y: 106, idx: 0 },
    { x: 80, y: 138, idx: 2 },
    { x: 100, y: 134, idx: 4 },
    { x: 126, y: 138, idx: 1 },
    { x: 147, y: 140, idx: 3 },
    { x: 70, y: 174, idx: 1 },
    { x: 92, y: 172, idx: 0 },
    { x: 112, y: 180, idx: 3 },
    { x: 132, y: 174, idx: 4 },
    { x: 155, y: 178, idx: 2 },
    { x: 114, y: 204, idx: 0 },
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

  return `<svg class="xmas-tree-corner-svg" viewBox="0 0 210 256" fill="none" xmlns="http://www.w3.org/2000/svg">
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
      <radialGradient id="xmTreeAura" cx="54%" cy="56%" r="48%">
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

      <linearGradient id="xmSnowMound" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#e4f3fc" stop-opacity="0.92"/>
        <stop offset="100%" stop-color="#9bd0ec" stop-opacity="0.72"/>
      </linearGradient>
    </defs>

    <!-- Warm Golden Ambient Aura -->
    <circle cx="114" cy="144" r="98" fill="url(#xmTreeAura)"/>

    <!-- Ground Snowbank Mound -->
    <path d="M4,256 C24,234 62,226 112,228 C162,230 190,236 208,256 Z" fill="url(#xmSnowMound)"/>
    <path d="M18,256 C48,244 82,240 120,242 C156,244 184,248 202,256 Z" fill="#ffffff" opacity="0.35"/>

    <!-- Cedar Trunk & Crimson Tree Skirt -->
    <rect x="103" y="206" width="22" height="28" rx="3" fill="#5c3318"/>
    <rect x="106" y="206" width="6" height="28" fill="#7c4724" opacity="0.6"/>
    <path d="M84,234 C96,227 132,227 144,234 L152,238 C130,243 98,243 76,238 Z" fill="#a81422"/>
    <path d="M82,235 C102,239 126,239 146,235" stroke="#f5be49" stroke-width="1.6" stroke-linecap="round"/>

    <!-- Five Sculpted Evergreen Tiers (Bottom to Top) -->
    <!-- Tier 5 -->
    <path d="M114,152 C92,172 64,190 36,204 C56,214 82,218 114,216 C146,218 172,214 192,204 C164,190 136,172 114,152 Z" fill="url(#xmPineDark)"/>
    <path d="M38,203 C58,197 74,208 94,203 C112,199 124,208 144,203 C162,199 174,206 190,203 C174,212 146,216 114,214 C82,216 54,212 38,203 Z" fill="url(#xmSnowCap)"/>

    <!-- Tier 4 -->
    <path d="M114,120 C95,140 70,158 46,172 C66,182 90,186 114,184 C138,186 162,182 182,172 C158,158 133,140 114,120 Z" fill="url(#xmPineLit)"/>
    <path d="M48,171 C68,165 82,175 100,171 C116,167 128,175 148,171 C162,167 170,173 180,171 C164,180 140,183 114,181 C88,183 64,180 48,171 Z" fill="url(#xmSnowCap)"/>

    <!-- Tier 3 -->
    <path d="M114,90 C97,108 77,125 58,139 C76,149 95,152 114,150 C133,152 152,149 170,139 C151,125 131,108 114,90 Z" fill="url(#xmPineDark)"/>
    <path d="M60,138 C78,133 92,142 108,138 C122,135 134,142 150,138 C160,135 164,139 168,138 C154,146 135,149 114,148 C93,149 74,146 60,138 Z" fill="url(#xmSnowCap)"/>

    <!-- Tier 2 -->
    <path d="M114,62 C100,78 85,94 70,106 C84,114 99,117 114,116 C129,117 144,114 158,106 C143,94 128,78 114,62 Z" fill="url(#xmPineLit)"/>
    <path d="M72,105 C86,101 98,109 114,106 C128,103 140,109 156,105 C144,112 129,115 114,114 C99,115 84,112 72,105 Z" fill="url(#xmSnowCap)"/>

    <!-- Tier 1 (Top) -->
    <path d="M114,34 C104,48 94,62 84,74 C94,81 104,83 114,82 C124,83 134,81 144,74 C134,62 124,48 114,34 Z" fill="url(#xmPineLit)"/>
    <path d="M86,73 C96,69 105,76 114,74 C123,72 132,76 142,73 C133,79 124,81 114,80 C104,81 95,79 86,73 Z" fill="url(#xmSnowCap)"/>

    <!-- Swooping Champagne Gold Garlands -->
    <path d="M92,66 Q114,78 136,68" stroke="url(#xmGoldRibbon)" stroke-width="2" stroke-linecap="round" opacity="0.9"/>
    <path d="M77,98 Q114,114 150,100" stroke="url(#xmGoldRibbon)" stroke-width="2.2" stroke-linecap="round" opacity="0.9"/>
    <path d="M64,132 Q114,152 164,134" stroke="url(#xmGoldRibbon)" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/>
    <path d="M51,168 Q114,192 177,168" stroke="url(#xmGoldRibbon)" stroke-width="2.6" stroke-linecap="round" opacity="0.9"/>

    <!-- Branch Fairy Lights & Glass Baubles -->
    ${lightMarkup}
    ${ornamentMarkup}

    <!-- Bethlehem Crown Star -->
    <g class="xmas-star-group" transform="translate(114, 24)">
      <circle cx="0" cy="0" r="15" fill="#ffd166" opacity="0.28"/>
      <path d="M0,-13 L3.2,-4.2 L12.5,-3.8 L5.2,2 L7.8,11.2 L0,5.8 L-7.8,11.2 L-5.2,2 L-12.5,-3.8 L-3.2,-4.2 Z" fill="#ffd166" stroke="#fff4c4" stroke-width="0.9"/>
      <path d="M0,-8 L1.8,-1.8 L8,0 L1.8,1.8 L0,8 L-1.8,1.8 L-8,0 L-1.8,-1.8 Z" fill="#fffaf0"/>
    </g>

    <!-- Rising Golden Starlight Motes -->
    <g fill="#ffe8ad">
      <path class="xmas-tree-sparkle" data-phase="0" d="M88,42 L89.5,46 L93.5,47.5 L89.5,49 L88,53 L86.5,49 L82.5,47.5 L86.5,46 Z"/>
      <path class="xmas-tree-sparkle" data-phase="1" d="M142,46 L143.3,49.5 L146.8,50.8 L143.3,52.1 L142,55.6 L140.7,52.1 L137.2,50.8 L140.7,49.5 Z"/>
      <path class="xmas-tree-sparkle" data-phase="2" d="M62,102 L63.2,105 L66.2,106.2 L63.2,107.4 L62,110.4 L60.8,107.4 L57.8,106.2 L60.8,105 Z"/>
      <path class="xmas-tree-sparkle" data-phase="0" d="M168,112 L169.2,115 L172.2,116.2 L169.2,117.4 L168,120.4 L166.8,117.4 L163.8,116.2 L166.8,115 Z"/>
    </g>

    <!-- Gift Boxes on the Snowbank -->
    <!-- Crimson Gift (Left) -->
    <g transform="translate(26, 206)">
      <rect x="2" y="7" width="32" height="25" rx="2.5" fill="#b51a28" stroke="#850e19" stroke-width="1"/>
      <rect x="0" y="4" width="36" height="6.5" rx="2" fill="#e03142"/>
      <rect x="15.5" y="4" width="5" height="28" fill="#f5be49"/>
      <rect x="2" y="16" width="32" height="4" fill="#f5be49" opacity="0.9"/>
      <path d="M18,4 C13,-2 7,0 10,4 Z" fill="#ffe08a"/>
      <path d="M18,4 C23,-2 29,0 26,4 Z" fill="#ffe08a"/>
    </g>

    <!-- Royal Sapphire Gift (Front Left) -->
    <g transform="translate(55, 220)">
      <rect x="1.5" y="5" width="23" height="17" rx="2" fill="#1d4ed8" stroke="#1e3a8a" stroke-width="1"/>
      <rect x="0" y="2.5" width="26" height="5" rx="1.5" fill="#3b82f6"/>
      <rect x="11" y="2.5" width="4" height="19.5" fill="#e0f2fe"/>
      <path d="M13,2.5 C9,-2 5,0 7.5,2.5 Z" fill="#f8fafc"/>
      <path d="M13,2.5 C17,-2 21,0 18.5,2.5 Z" fill="#f8fafc"/>
    </g>

    <!-- Evergreen Gift (Right) -->
    <g transform="translate(148, 212)">
      <rect x="2" y="6" width="28" height="21" rx="2.2" fill="#187543" stroke="#0e4a29" stroke-width="1"/>
      <rect x="0" y="3.5" width="32" height="5.5" rx="1.8" fill="#299c5e"/>
      <rect x="14" y="3.5" width="4.5" height="23.5" fill="#ffe08a"/>
      <path d="M16.2,3.5 C12,-1.5 7,0.5 9.5,3.5 Z" fill="#fff2c2"/>
      <path d="M16.2,3.5 C20.5,-1.5 25.5,0.5 23,3.5 Z" fill="#fff2c2"/>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Canvas Snowfall Simulation                                          */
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

  // Far & mid circular snowflakes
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
}

function tickSnow(now: number): void {
  rafId = 0;
  if (!shouldAnimate()) return;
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
/* Resize, Pointer Peek & Lifecycle                                    */
/* ------------------------------------------------------------------ */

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
  seedParticles(width, height);
  paintSnowFrame(0);
}

function handleResize(): void {
  window.clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(resizeStage, 110);
}

function handlePointerMove(event: MouseEvent): void {
  if (!treeEl || !stageEl || stageEl.classList.contains("is-native-webview")) return;
  const peek = event.clientX >= viewWidth - 210 && event.clientY >= viewHeight - 250;
  treeEl.classList.toggle("is-peek", peek);
}

function handleVisibilityChange(): void {
  if (shouldAnimate()) startSnowLoop();
  else stopSnowLoop();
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

  const snowFloor = document.createElement("div");
  snowFloor.className = "xmas-snow-floor";

  const tree = document.createElement("div");
  tree.className = "xmas-tree-corner";
  tree.innerHTML = buildTreeCornerSvg();

  stage.append(canvas, snowFloor, tree, garland);
  document.body.appendChild(stage);

  stageEl = stage;
  garlandEl = garland;
  treeEl = tree;
  canvasEl = canvas;

  try {
    ctx = canvas.getContext("2d");
  } catch {
    ctx = null;
  }

  resizeStage();
  window.addEventListener("resize", handleResize, { passive: true });
  window.addEventListener("mousemove", handlePointerMove, { passive: true });
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

function unmountStage(): void {
  stopSnowLoop();
  window.clearTimeout(resizeTimer);
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("mousemove", handlePointerMove);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  stageEl?.remove();
  stageEl = null;
  garlandEl = null;
  treeEl = null;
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
    startSnowLoop();
  } else {
    stopSnowLoop();
    if (!isNativeWebviewCovering()) paintSnowFrame(0);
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
