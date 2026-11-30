/**
 * Pure curve math and SVG artwork builders for the live Christmas theme.
 *
 * Kept side-effect free so `christmas-scene.ts` focuses exclusively on
 * canvas simulation, character choreography, and DOM lifecycle.
 */

export const GROUND_HEIGHT = 84;

export const BULB_PALETTE = [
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

/* ------------------------------------------------------------------ */
/* Garland & Fairy Lights SVG                                          */
/* ------------------------------------------------------------------ */

export function buildGarlandSvg(width: number): string {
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
export function snowPathBottom(x: number, width: number): number {
  const safeW = Math.max(320, width);
  const base = 18 + Math.sin(x * 0.012) * 3.2 + Math.cos(x * 0.0055) * 2.2;
  const distFromTree = Math.max(0, safeW - 110 - x);
  const treeKnoll = 14 * Math.exp(-(distFromTree * distFromTree) / (2 * 115 * 115));
  return base + treeKnoll;
}

/** Foreground snow lip height in pixels above bottom edge (wraps in front of feet/gifts). */
export function snowFrontBottom(x: number, width: number): number {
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

export function buildSnowBackSvg(width: number): string {
  const safeW = Math.max(320, Math.round(width));
  const backHorizon = sampleSvgCurve(
    safeW,
    (x, w) => snowPathBottom(x, w) + 9 + Math.sin(x * 0.008 + 2.4) * 4,
  );
  const midCurve = sampleSvgCurve(safeW, snowPathBottom);

  const pineRatios = [0.025, 0.08, 0.14, 0.27, 0.38, 0.48, 0.58, 0.67, 0.75];
  const distantPines = pineRatios
    .map((r) => Math.round(safeW * r))
    .filter((px) => px < safeW - 228)
    .map((px, idx) => {
      const py = GROUND_HEIGHT - (snowPathBottom(px, safeW) + 8);
      const s = 0.68 + (idx % 4) * 0.14;
      const topFill = idx % 2 === 0 ? "#0f4529" : "#0c3821";
      const lowFill = idx % 2 === 0 ? "#0a301c" : "#082515";
      return `
      <g transform="translate(${px}, ${py.toFixed(1)}) scale(${s.toFixed(2)})" opacity="0.64">
        <rect x="-1.6" y="0" width="3.2" height="7" fill="#3a2316"/>
        <polygon points="0,-29 -8.5,-13 8.5,-13" fill="${topFill}"/>
        <polygon points="0,-20 -11,-4 11,-4" fill="${lowFill}"/>
        <polygon points="0,-11 -13,3 13,3" fill="${lowFill}"/>
        <path d="M-5.5,-17 Q0,-19.5 5.5,-17" stroke="#dff1fc" stroke-width="1.5" stroke-linecap="round" fill="none" opacity="0.78"/>
        <path d="M-8,-8 Q0,-11 8,-8" stroke="#dff1fc" stroke-width="1.5" stroke-linecap="round" fill="none" opacity="0.74"/>
        <path d="M-10,0 Q0,-3 10,0" stroke="#e8f6ff" stroke-width="1.6" stroke-linecap="round" fill="none" opacity="0.7"/>
      </g>`;
    })
    .join("");

  // Rustic snow-capped wooden fence sitting naturally along the midground ridge
  let fenceMarkup = "";
  if (safeW >= 680) {
    const startX = Math.round(safeW * 0.34);
    const endX = Math.min(safeW - 252, Math.round(safeW * 0.67));
    if (endX - startX >= 80) {
      const postCount = Math.max(3, Math.min(9, Math.round((endX - startX) / 38)));
      const stepX = (endX - startX) / postCount;
      const fencePosts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i <= postCount; i += 1) {
        const fx = startX + i * stepX;
        const fy = GROUND_HEIGHT - snowPathBottom(fx, safeW) - 1;
        fencePosts.push({ x: fx, y: fy });
      }
      const rails: string[] = [];
      for (let i = 0; i < fencePosts.length - 1; i += 1) {
        const a = fencePosts[i];
        const b = fencePosts[i + 1];
        rails.push(
          `<line x1="${a.x.toFixed(1)}" y1="${(a.y - 9).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(b.y - 9).toFixed(1)}" stroke="#4a2c18" stroke-width="2.6" stroke-linecap="round"/>`,
          `<line x1="${a.x.toFixed(1)}" y1="${(a.y - 4.5).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(b.y - 4.5).toFixed(1)}" stroke="#4a2c18" stroke-width="2.2" stroke-linecap="round"/>`,
          `<line x1="${a.x.toFixed(1)}" y1="${(a.y - 10.2).toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${(b.y - 10.2).toFixed(1)}" stroke="#e9f6ff" stroke-width="1.7" stroke-linecap="round" opacity="0.88"/>`,
        );
      }
      const posts = fencePosts
        .map(
          (p) => `
          <rect x="${(p.x - 1.7).toFixed(1)}" y="${(p.y - 13).toFixed(1)}" width="3.4" height="15" rx="1" fill="#5e3920" stroke="#3b2110" stroke-width="0.5"/>
          <ellipse cx="${p.x.toFixed(1)}" cy="${(p.y - 13.4).toFixed(1)}" rx="2.7" ry="1.4" fill="#f3fafe"/>`,
        )
        .join("");
      fenceMarkup = `<g opacity="0.88">${rails.join("")}${posts}</g>`;
    }
  }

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
    ${fenceMarkup}
    <path d="${midCurve} L${safeW},${GROUND_HEIGHT} L0,${GROUND_HEIGHT} Z" fill="url(#xmMidPath)"/>
    <path d="${midCurve}" fill="none" stroke="#eff9ff" stroke-width="1.2" opacity="0.7"/>
  </svg>`;
}

export function buildSnowFrontSvg(width: number): string {
  const safeW = Math.max(320, Math.round(width));
  const frontCurve = sampleSvgCurve(safeW, snowFrontBottom);

  const frostDots: string[] = [];
  const dotCount = Math.max(14, Math.round(safeW / 46));
  for (let i = 0; i < dotCount; i += 1) {
    const fx = ((i + 0.35) / dotCount) * safeW;
    const fy = GROUND_HEIGHT - snowFrontBottom(fx, safeW) + 4.5 + (i % 3) * 2.8;
    if (i % 5 === 0) {
      const r = 2.4;
      frostDots.push(
        `<path d="M${fx.toFixed(1)},${(fy - r).toFixed(1)} L${(fx + 0.7).toFixed(1)},${(fy - 0.7).toFixed(1)} L${(fx + r).toFixed(1)},${fy.toFixed(1)} L${(fx + 0.7).toFixed(1)},${(fy + 0.7).toFixed(1)} L${fx.toFixed(1)},${(fy + r).toFixed(1)} L${(fx - 0.7).toFixed(1)},${(fy + 0.7).toFixed(1)} L${(fx - r).toFixed(1)},${fy.toFixed(1)} L${(fx - 0.7).toFixed(1)},${(fy - 0.7).toFixed(1)} Z" fill="#ffffff" opacity="0.72"/>`,
      );
    } else {
      frostDots.push(
        `<circle cx="${fx.toFixed(1)}" cy="${fy.toFixed(1)}" r="${i % 2 === 0 ? 1.25 : 0.9}" fill="#ffffff" opacity="${i % 3 === 0 ? 0.68 : 0.38}"/>`,
      );
    }
  }

  // Soft snow drift folds along the lower bank for 3D depth
  const foldCount = Math.max(2, Math.floor(safeW / 320));
  const driftFolds: string[] = [];
  for (let i = 0; i < foldCount; i += 1) {
    const x0 = Math.round(((i + 0.25) / foldCount) * safeW);
    const y0 = GROUND_HEIGHT - snowFrontBottom(x0, safeW) + 7.5;
    driftFolds.push(
      `<path d="M${x0},${y0.toFixed(1)} Q${x0 + 42},${(y0 + 3.4).toFixed(1)} ${x0 + 88},${(y0 - 0.6).toFixed(1)}" fill="none" stroke="#85badb" stroke-width="1.2" opacity="0.42" stroke-linecap="round"/>`,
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
    ${driftFolds.join("")}
    <path d="${frontCurve}" fill="none" stroke="#ffffff" stroke-width="1.6" opacity="0.82"/>
    ${frostDots.join("")}
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Handcrafted Christmas Tree & Gifts Corner SVG                       */
/* ------------------------------------------------------------------ */

export function buildTreeCornerSvg(): string {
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

    <!-- Cedar Trunk & Crimson Tree Skirt -->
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
/* Frosted Wrought-Iron Lamppost + Perched Winter Robin                */
/* ------------------------------------------------------------------ */

export function buildLamppostSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 56 96" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="xmLampHalo" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffd97d" stop-opacity="0.72"/>
        <stop offset="45%" stop-color="#ffb703" stop-opacity="0.24"/>
        <stop offset="100%" stop-color="#ffb703" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="xmLampSnowPool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffe599" stop-opacity="0.44"/>
        <stop offset="55%" stop-color="#ffd166" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#ffd166" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="xmLampGlass" x1="50%" y1="0%" x2="50%" y2="100%">
        <stop offset="0%" stop-color="#fff8d6"/>
        <stop offset="60%" stop-color="#ffd166"/>
        <stop offset="100%" stop-color="#f59e0b"/>
      </linearGradient>
    </defs>

    <!-- Warm Golden Pool Reflected onto Snowbank -->
    <ellipse cx="22" cy="90" rx="22" ry="5" fill="url(#xmLampSnowPool)"/>

    <!-- Warm Lantern Outer Aura -->
    <g transform="translate(22, 18)">
      <circle class="xmas-lamp-halo" cx="0" cy="0" r="24" fill="url(#xmLampHalo)"/>
    </g>

    <!-- Fluted Cast-Iron Post & Plinth -->
    <path d="M16,91 L28,91 L26.5,83 L17.5,83 Z" fill="#18252d" stroke="#364e5c" stroke-width="0.6"/>
    <path d="M18.2,83 L25.8,83 L24.2,76 L19.8,76 Z" fill="#21323c"/>
    <rect x="20.4" y="27" width="3.2" height="50" fill="#1b2b34"/>
    <line x1="21.4" y1="28" x2="21.4" y2="76" stroke="#476373" stroke-width="0.9" opacity="0.7"/>

    <!-- Decorative Scroll Crossbar (Robin perch on right) -->
    <path d="M14,31 L43,31" stroke="#18252d" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="14" cy="31" r="1.4" fill="#d4a238"/>
    <circle cx="43" cy="31" r="1.4" fill="#d4a238"/>
    <path d="M23.5,41 Q29,32 36,31" stroke="#253945" stroke-width="1.4" stroke-linecap="round"/>

    <!-- Holly Wreath & Crimson Velvet Bow Around Post -->
    <g transform="translate(22, 43)">
      <circle cx="0" cy="0" r="5.2" stroke="#1b6b3e" stroke-width="2.6"/>
      <circle cx="0" cy="0" r="5.2" stroke="#299158" stroke-width="1.3" stroke-dasharray="2.5 2"/>
      <circle cx="-2.2" cy="-2.5" r="1.15" fill="#e03142"/>
      <circle cx="2.5" cy="-1.2" r="1.15" fill="#ef4454"/>
      <circle cx="-1" cy="2.6" r="1.1" fill="#c92232"/>
      <!-- Bow Ribbon -->
      <path d="M0,4 C-4,2 -6,5 -3.5,6.5 Z" fill="#e03142"/>
      <path d="M0,4 C4,2 6,5 3.5,6.5 Z" fill="#e03142"/>
      <g transform="translate(-0.5, 4.5)">
        <path class="xmas-scarf-tail" d="M0,0 L-3,6 L-0.5,6.5 L1,1 Z" fill="#c92232"/>
      </g>
    </g>

    <!-- Hexagonal Lantern Cage, Candle Flame & Snow Cap -->
    <rect x="17.5" y="25" width="9" height="2.6" rx="1" fill="#18252d"/>
    <path d="M15.5,11.5 L28.5,11.5 L26.5,25 L17.5,25 Z" fill="url(#xmLampGlass)" stroke="#18252d" stroke-width="1.2"/>
    <line x1="22" y1="11.5" x2="22" y2="25" stroke="#18252d" stroke-width="1"/>
    <!-- Flickering Inner Candle Flame -->
    <g transform="translate(22, 20.5)">
      <path class="xmas-lamp-flame" d="M0,-6.5 C2.4,-3 2.4,0 0,1.2 C-2.4,0 -2.4,-3 0,-6.5 Z" fill="#fffdf0"/>
    </g>
    <!-- Peaked Roof, Finial & Snow Pillow -->
    <path d="M13.5,12 L22,5.5 L30.5,12 Z" fill="#1b2b34" stroke="#3c5463" stroke-width="0.7"/>
    <circle cx="22" cy="4.2" r="1.6" fill="#d4a238"/>
    <path d="M13.2,11.4 Q22,5.2 30.8,11.4 Q26,12.8 22,12.2 Q18,12.8 13.2,11.4 Z" fill="#f2fafe"/>

    <!-- Perched Winter Robin on Crossbar -->
    <g transform="translate(38, 30)">
      <g data-part="robin">
        <!-- Claws gripping crossbar -->
        <path d="M-1.5,0 L-1.5,1.8 M1.5,0 L1.5,1.8" stroke="#c97a3d" stroke-width="1.1" stroke-linecap="round"/>
        <!-- Tail Feathers -->
        <path d="M-4,-3 L-11.5,-7.5 L-10.2,-4.2 L-3.5,-1 Z" fill="#423229"/>
        <!-- Plump Body & Bright Orange-Red Breast -->
        <ellipse cx="0" cy="-3.8" rx="5.2" ry="4.1" fill="#594236"/>
        <path d="M0.5,-7.6 C4.2,-7.6 5.6,-4.4 4.8,-1.2 C3.4,0.6 0.4,0.5 -0.8,-1.2 Z" fill="#eb5e28"/>
        <path d="M1.2,-6.5 C3.4,-6.3 4.3,-4.2 3.8,-2.2 C2.8,-1.5 1.5,-1.5 0.8,-2.5 Z" fill="#ff8f52" opacity="0.7"/>
        <!-- Flapping Wing -->
        <g data-part="robin-wing">
          <path d="M-3.8,-5 C-1.5,-6.4 1.5,-5.5 2,-3 C0.5,-1.4 -3,-1.6 -4.5,-3 Z" fill="#3b2b23"/>
          <path d="M-3,-4.2 L0.8,-3.5" stroke="#8c7161" stroke-width="0.7" stroke-linecap="round"/>
        </g>
        <!-- Robin Head, Eye & Gold Beak -->
        <circle cx="2.5" cy="-7.6" r="3.4" fill="#594236"/>
        <circle cx="3.8" cy="-8" r="0.9" fill="#14110f"/>
        <circle cx="4.1" cy="-8.3" r="0.3" fill="#ffffff"/>
        <path d="M5.6,-8.2 L9,-7.2 L5.5,-6.2 Z" fill="#f5be49"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Cheerful Interactive Waving Snowman SVG                             */
/* ------------------------------------------------------------------ */

export function buildSnowmanSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 68 74" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="xmSnowmanSph" cx="38%" cy="32%" r="68%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="68%" stop-color="#e4f3fc"/>
        <stop offset="100%" stop-color="#a7d2ec"/>
      </radialGradient>
      <radialGradient id="xmMiniLampGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffe18c" stop-opacity="0.9"/>
        <stop offset="50%" stop-color="#f59e0b" stop-opacity="0.35"/>
        <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
      </radialGradient>
    </defs>

    <!-- Cute Stacked Snowball Decoration beside Base -->
    <circle cx="12.5" cy="65.5" r="4.2" fill="url(#xmSnowmanSph)" stroke="#a7d2ec" stroke-width="0.5"/>
    <circle cx="18.2" cy="66.8" r="3.2" fill="url(#xmSnowmanSph)" stroke="#a7d2ec" stroke-width="0.5"/>

    <!-- Articulated Rigged Snowman Body -->
    <g data-part="snowman-rig">
      <!-- Bottom Snow Sphere -->
      <ellipse cx="34" cy="56" rx="16.5" ry="13.5" fill="url(#xmSnowmanSph)" stroke="#b8dcf2" stroke-width="0.7"/>

      <!-- Left Twig Arm Holding Miniature Glowing Lantern -->
      <g data-part="arm-l">
        <path d="M22,37 L10.5,33 L8,29.5 M10.5,33 L7,34.5" stroke="#633a1e" stroke-width="2.1" stroke-linecap="round"/>
        <!-- Hanging Mini Brass Lantern -->
        <g transform="translate(8, 35)">
          <circle cx="0" cy="4.5" r="7.5" fill="url(#xmMiniLampGlow)"/>
          <line x1="0" y1="-1" x2="0" y2="1.8" stroke="#475569" stroke-width="0.9"/>
          <rect x="-2.4" y="1.8" width="4.8" height="5.2" rx="1" fill="#ffd166" stroke="#334155" stroke-width="0.9"/>
          <circle cx="0" cy="4.4" r="1.2" fill="#fffdf5"/>
        </g>
      </g>

      <!-- Right Waving Twig Arm (animated in JS around shoulder (46, 37)) -->
      <g data-part="arm-r">
        <path d="M46,37 L57,29 L60.5,25.5 M57,29 L61.5,29.5 M55,30.5 L57,25.5" stroke="#633a1e" stroke-width="2.1" stroke-linecap="round"/>
      </g>

      <!-- Middle Torso Sphere & Coal Buttons -->
      <ellipse cx="34" cy="38" rx="12.5" ry="10.5" fill="url(#xmSnowmanSph)" stroke="#b8dcf2" stroke-width="0.7"/>
      <circle cx="34.5" cy="35" r="1.5" fill="#1e293b"/>
      <circle cx="34.8" cy="40" r="1.5" fill="#1e293b"/>
      <circle cx="34.5" cy="45" r="1.5" fill="#1e293b"/>

      <!-- Holly Red & Gold Winter Scarf + Fluttering Tail -->
      <g transform="translate(26, 29.5)">
        <path class="xmas-scarf-tail" d="M0,0 L-9,6 L-6.5,10.2 L3,3 Z" fill="#c92232"/>
      </g>
      <path d="M24,27.5 C29,31 39,31 44,27.5 L43.2,31.5 C38.5,34 29.5,34 24.8,31.5 Z" fill="#e03142" stroke="#96131f" stroke-width="0.6"/>
      <line x1="29" y1="29" x2="29.5" y2="32.4" stroke="#ffd166" stroke-width="1.5"/>
      <line x1="38.5" y1="29" x2="38" y2="32.4" stroke="#ffd166" stroke-width="1.5"/>

      <!-- Head, Smile, Carrot Nose & Top Hat -->
      <ellipse cx="34" cy="21" rx="9.5" ry="8.8" fill="url(#xmSnowmanSph)" stroke="#b8dcf2" stroke-width="0.7"/>
      <!-- Rosy Cheeks -->
      <ellipse cx="28.2" cy="22.8" rx="2" ry="1.2" fill="#ff7d8d" opacity="0.58"/>
      <ellipse cx="39.8" cy="22.8" rx="2" ry="1.2" fill="#ff7d8d" opacity="0.58"/>
      <!-- Eyes -->
      <circle cx="31.2" cy="19.2" r="1.35" fill="#141921"/>
      <circle cx="31.6" cy="18.8" r="0.4" fill="#ffffff"/>
      <circle cx="37.2" cy="19.2" r="1.35" fill="#141921"/>
      <circle cx="37.6" cy="18.8" r="0.4" fill="#ffffff"/>
      <!-- Smile Pebbles -->
      <circle cx="30.6" cy="24.5" r="0.85" fill="#1e293b"/>
      <circle cx="32.4" cy="25.6" r="0.85" fill="#1e293b"/>
      <circle cx="34.5" cy="26" r="0.9" fill="#1e293b"/>
      <circle cx="36.6" cy="25.5" r="0.85" fill="#1e293b"/>
      <circle cx="38.2" cy="24.3" r="0.85" fill="#1e293b"/>
      <!-- Carrot Nose -->
      <path d="M34.5,20.4 L44.5,22 L34.5,23.6 Z" fill="#f97316" stroke="#c2410c" stroke-width="0.5"/>
      <path d="M35.5,21.2 L42,22" stroke="#fdba74" stroke-width="0.8" stroke-linecap="round"/>

      <!-- Articulated Top Hat with Holly Leaf -->
      <g data-part="hat">
        <path d="M22.5,14.5 L45.5,14.5 L45,16.8 L23,16.8 Z" fill="#1e293b" stroke="#0f172a" stroke-width="0.6"/>
        <path d="M26,4.5 L42,4.5 L41.5,14.8 L26.5,14.8 Z" fill="#273649"/>
        <rect x="26.4" y="12.2" width="15.2" height="2.4" fill="#c92232"/>
        <!-- Snow Puff on Brim + Holly -->
        <path d="M23.5,14.4 Q29,12.6 34.5,14.4 Z" fill="#f3fafe"/>
        <path d="M38.5,12.6 C40.5,9.5 43.5,10 42.5,13 Z" fill="#1f8e52"/>
        <circle cx="40.5" cy="13.2" r="1.2" fill="#ef4454"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Hopping Arctic Snow Bunny SVG                                       */
/* ------------------------------------------------------------------ */

export function buildBunnySvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 40 38" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="xmBunnyCoat" cx="42%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="70%" stop-color="#e8f4fc"/>
        <stop offset="100%" stop-color="#bdd9ec"/>
      </radialGradient>
    </defs>

    <!-- Articulated Rigged Bunny (squash/tilt on leap) -->
    <g data-part="bunny-rig">
      <!-- Fluffy Cotton Tail -->
      <circle cx="9.2" cy="24.5" r="3.4" fill="#ffffff" stroke="#c3def0" stroke-width="0.6"/>

      <!-- Hind Leg & Haunch -->
      <g data-leg="hind">
        <ellipse cx="14.5" cy="27.5" rx="4.4" ry="3.2" fill="url(#xmBunnyCoat)"/>
        <path d="M12.5,30.5 L19.5,31.5 C20.5,31.8 20.5,33.5 19,33.6 L11.5,33.2 C10.4,33 10.6,30.8 12.5,30.5 Z" fill="#f5fbff" stroke="#bfd9ea" stroke-width="0.5"/>
      </g>

      <!-- Plump Rounded Body -->
      <ellipse cx="18.5" cy="25" rx="8.2" ry="6.2" fill="url(#xmBunnyCoat)"/>

      <!-- Front Paws -->
      <g data-leg="front">
        <path d="M23.5,27.5 L24.5,33 L27.6,33.2 L26.5,27.5 Z" fill="#ffffff" stroke="#bfd9ea" stroke-width="0.5"/>
      </g>

      <!-- Festive Red Neck Ribbon & Tiny Gold Bell -->
      <path d="M20.5,21.5 Q24.5,23.5 27.5,20.5" stroke="#d92638" stroke-width="2" stroke-linecap="round"/>
      <circle cx="26.5" cy="22.8" r="1.45" fill="#ffd166" stroke="#b97c10" stroke-width="0.5"/>

      <!-- Articulated Head & Long Twitching Ears -->
      <g data-part="bunny-head">
        <!-- Far Ear -->
        <g data-part="bunny-ear-back">
          <path d="M23.5,14.5 C21,8 22.5,3 24.8,3.2 C26.8,3.4 26.8,9.5 25.5,14.5 Z" fill="#dceefa" stroke="#b8d5e8" stroke-width="0.5"/>
        </g>
        <!-- Front Ear -->
        <g data-part="bunny-ear-front">
          <path d="M25.5,14.8 C25,8.2 27.5,3.2 29.8,3.8 C31.8,4.4 30.2,10.5 28.2,15 Z" fill="#ffffff" stroke="#c3def0" stroke-width="0.6"/>
          <path d="M26.8,13 C26.8,9 28,5.8 29.2,6.2 C29.8,6.6 29.2,10 28,13.2 Z" fill="#f6b8c6"/>
        </g>

        <!-- Cheeky Rounded Head -->
        <ellipse cx="27.5" cy="18.5" rx="5.8" ry="4.8" fill="url(#xmBunnyCoat)"/>
        <!-- Glossy Eye, Rosy Cheek & Pink Nose -->
        <circle cx="29.4" cy="17.6" r="1.2" fill="#18222d"/>
        <circle cx="29.7" cy="17.2" r="0.38" fill="#ffffff"/>
        <ellipse cx="27" cy="19.6" rx="1.3" ry="0.8" fill="#ffa3b5" opacity="0.5"/>
        <circle cx="33.1" cy="18.8" r="1.1" fill="#ff8fa3"/>
        <path d="M33.2,19.4 L35.5,19 M33.2,20.2 L35.2,20.8" stroke="#9ec4dc" stroke-width="0.6" stroke-linecap="round"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Waddling & Belly-Sliding Tuxedo Penguin SVG                         */
/* ------------------------------------------------------------------ */

export function buildPenguinSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 44 46" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmPenguinBack" x1="20%" y1="0%" x2="80%" y2="100%">
        <stop offset="0%" stop-color="#2c3e55"/>
        <stop offset="60%" stop-color="#1a2738"/>
        <stop offset="100%" stop-color="#0f1722"/>
      </linearGradient>
      <linearGradient id="xmPenguinBelly" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="100%" stop-color="#d7ecfa"/>
      </linearGradient>
    </defs>

    <!-- Articulated Penguin Rig (rocks in waddle, tilts 72deg in belly-slide) -->
    <g data-part="penguin-rig">
      <!-- Webbed Feet -->
      <g data-leg="pl">
        <path d="M16,38.5 L15.5,42.5 L20.5,43.2 C21.5,43.2 21.5,41.6 19.5,41 L18.5,38.5 Z" fill="#f59e0b" stroke="#b45309" stroke-width="0.5"/>
      </g>
      <g data-leg="pr">
        <path d="M23.5,38.5 L23,42.5 L28.8,43.2 C29.8,43.2 29.8,41.6 27.6,41 L26.2,38.5 Z" fill="#fbbf24" stroke="#b45309" stroke-width="0.5"/>
      </g>

      <!-- Far Flipper -->
      <g data-part="wing-l">
        <path d="M26.5,24 C31.5,25.5 33.5,31.5 31.2,34 C29.2,34.5 27,31 26,26 Z" fill="#182433"/>
      </g>

      <!-- Tail Tuft -->
      <path d="M12,35.5 L6.5,33.5 L8.5,37.8 Z" fill="#182433"/>

      <!-- Sleek Plumage Body & Snow-White Belly -->
      <path d="M12,31 C11,22 15,11 22,11 C28.5,11 31,21 30.5,31 C30,38.5 25.5,40.5 21,40.5 C16,40.5 12.5,37.5 12,31 Z" fill="url(#xmPenguinBack)"/>
      <path d="M18,22.5 C19.5,19.5 25,19.5 27.5,23 C29.5,27 29.2,36 24.5,38.5 C20.5,39.5 17,37 16.5,31 C16.2,27 17,24.5 18,22.5 Z" fill="url(#xmPenguinBelly)"/>

      <!-- Cozy Emerald & Gold Striped Winter Scarf -->
      <g transform="translate(15, 22)">
        <path class="xmas-scarf-tail" d="M0,0 L-7,4.5 L-5,8 L2,2.5 Z" fill="#1f8e52"/>
      </g>
      <path d="M14.5,20.2 C18.5,22.8 25.5,22.8 29,20.2 L28.5,23.2 C25,25 18.5,25 14.8,23.2 Z" fill="#299c5e" stroke="#114d2c" stroke-width="0.5"/>
      <line x1="19" y1="21.4" x2="19.3" y2="24" stroke="#ffd166" stroke-width="1.3"/>
      <line x1="24.8" y1="21.4" x2="24.5" y2="24" stroke="#ffd166" stroke-width="1.3"/>

      <!-- Expressive Head, Earmuffs & Orange Beak -->
      <circle cx="25.5" cy="15.2" r="1.25" fill="#0f1722"/>
      <circle cx="25.9" cy="14.8" r="0.4" fill="#ffffff"/>
      <ellipse cx="23.5" cy="17.8" rx="1.7" ry="1.05" fill="#ff7d8d" opacity="0.62"/>
      <path d="M29,15.2 L35.2,16.8 L28.8,18.6 Z" fill="#f59e0b" stroke="#b45309" stroke-width="0.5"/>
      <!-- Festive Red Headband & Fluffy Ear-Muff -->
      <path d="M17.5,15 C18.5,9.8 24,9.5 26,12.8" stroke="#e03142" stroke-width="2" stroke-linecap="round"/>
      <circle cx="18.2" cy="15.5" r="3.4" fill="#e03142" stroke="#ffd166" stroke-width="0.8"/>
      <circle cx="18.2" cy="15.5" r="1.5" fill="#fff5f5" opacity="0.4"/>

      <!-- Front Flipper Wing -->
      <g data-part="wing-r">
        <path d="M16.5,24 C12,26.5 11.5,33.5 14.5,35 C16.5,35.2 18.2,30.5 18,25.5 Z" fill="#233447" stroke="#0f1722" stroke-width="0.6"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Articulated Winter Animals (Reindeer + Arctic Fox)                  */
/* ------------------------------------------------------------------ */

export function buildReindeerSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 -8 68 68" fill="none" xmlns="http://www.w3.org/2000/svg">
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
      <linearGradient id="xmSantaCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ec3b4b"/>
        <stop offset="58%" stop-color="#c92232"/>
        <stop offset="100%" stop-color="#8c111d"/>
      </linearGradient>
    </defs>

    <!-- Far legs -->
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

    <!-- Festive Saddle Blanket & Loose Golden Rein -->
    <path d="M20,27 Q28,25.5 36,27 L36.5,33.5 Q28,35 19.5,33.5 Z" fill="#1b7042" stroke="#ffd166" stroke-width="0.8"/>
    <path d="M22,22.5 Q32,27 42.5,27" stroke="#ffd166" stroke-width="0.9" stroke-linecap="round" opacity="0.9"/>

    <!-- Near legs -->
    <g data-leg="bl">
      <path d="M18,37 L16,54 L20,54 L22,38 Z" fill="#8f4d29"/>
      <rect x="15.6" y="52.4" width="4.6" height="3.4" rx="1" fill="#2b160a"/>
    </g>
    <g data-leg="fl">
      <path d="M37,37 L38,54 L42,54 L41,37 Z" fill="#9b5630"/>
      <rect x="37.8" y="52.4" width="4.6" height="3.4" rx="1" fill="#2b160a"/>
    </g>

    <!-- Backwards-Riding Santa Claus (Nasreddin-style facing the tail) -->
    <g data-part="santa">
      <!-- Toy Sack Slung Behind Santa (on head/antler side) -->
      <path d="M32,14 C36,13 40,16 39.5,22.5 C39,25.5 34.5,26 32,24 Z" fill="#1e7d4a" stroke="#114d2c" stroke-width="0.6"/>
      <path d="M33,15 Q35.5,14.5 37.5,16" stroke="#ffd166" stroke-width="1" stroke-linecap="round"/>

      <!-- Chubby Red Coat Torso, Fur Trim & Gold-Buckle Belt -->
      <path d="M22.5,15 C22,12 33,12 34,15 L35,25.5 C34.5,28 23,28 22,25.5 C21.2,22 21.5,18 22.5,15 Z" fill="url(#xmSantaCoat)"/>
      <path d="M23,14.5 C21.8,19 22,23.5 23,26.5" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M21.2,25.5 Q28,27.5 35.5,25.5" stroke="#f8fafc" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M21.8,21.5 Q28.5,23 34.8,21.5" stroke="#141921" stroke-width="2.2"/>
      <rect x="23" y="20.4" width="3.2" height="2.6" rx="0.5" fill="none" stroke="#ffd166" stroke-width="0.9"/>

      <!-- Straddling Bent Knee & Winter Boot (facing left toward tail) -->
      <path d="M28.5,25.5 L23.5,28.5 L24.5,34.5 L28.2,34.5 L27.8,29.5 L31.2,26.8 Z" fill="#c92232"/>
      <rect x="23.8" y="33.2" width="4.8" height="2" rx="0.9" fill="#ffffff"/>
      <path d="M24,35 L28.2,35 L28.2,38.4 L21.8,38.4 C21.2,37.2 22.4,35.8 24,35 Z" fill="#181c24"/>
      <circle cx="24.8" cy="36.2" r="0.65" fill="#ffd166"/>

      <!-- Head, Rosy Nose, White Beard & Flopped Santa Hat (facing left) -->
      <circle cx="25.8" cy="8.8" r="4.5" fill="#fbd3b6"/>
      <circle cx="20.7" cy="9.4" r="1.35" fill="#f87171"/>
      <circle cx="24.6" cy="9.9" r="1.15" fill="#ff7d8d" opacity="0.55"/>
      <circle cx="23.2" cy="7.8" r="0.85" fill="#181210"/>
      <path d="M22,6.5 Q23.4,5.9 24.6,6.6" stroke="#ffffff" stroke-width="0.9" stroke-linecap="round"/>
      <path d="M21.5,9.8 C18.5,12.2 19,17 22,18.8 C24.6,19.8 28.2,17.8 28.6,13.5 C28.6,11 26,9.8 21.5,9.8 Z" fill="#ffffff" stroke="#dceefb" stroke-width="0.45"/>
      <path d="M21,10.2 Q22.8,9.5 24.6,10.9" stroke="#f1f5f9" stroke-width="1.2" stroke-linecap="round"/>

      <!-- Classic Red Velvet Hat with Trailing Pom-Pom -->
      <path d="M21.5,6.4 C22.5,0.2 30,-0.2 34.5,3.8 C36.2,5.3 36.6,8.2 35.2,9.8 L32.2,8.8 C31.8,6.8 29.2,6 27.2,6.4 Z" fill="#d92638" stroke="#96131f" stroke-width="0.5"/>
      <path d="M20.8,6.4 Q26.2,4.8 31.4,6.6" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="35.3" cy="9.2" r="2.1" fill="#ffffff" stroke="#dbeafe" stroke-width="0.4"/>

      <!-- Near Waving Arm -->
      <g data-part="santa-arm">
        <path d="M26,15.5 L18.5,14 L18.5,17.2 L26,18.2 Z" fill="#d92638" stroke="#96131f" stroke-width="0.4"/>
        <rect x="17.2" y="14" width="2" height="3.2" rx="0.8" fill="#ffffff"/>
        <circle cx="16.2" cy="15.5" r="2" fill="#1f8e52" stroke="#114d2c" stroke-width="0.45"/>
      </g>
    </g>

    <!-- Fluttering Scarf Tail -->
    <path class="xmas-scarf-tail" d="M38,29 L29,34 L31,38 L40,32 Z" fill="#c92232"/>

    <!-- Head, Neck, Antlers & Glowing Ruby Nose -->
    <g data-part="deer-head">
      <path d="M38,31 C40,24 43,19 47,19 L52,22 C50,27 47,32 43,35 Z" fill="url(#xmDeerCoat)"/>
      <path d="M44,23 C46,24 47,27 45,30 C43,29 42,26 44,23 Z" fill="#f3e3cf" opacity="0.85"/>

      <path d="M38.5,27.5 C42,29.5 46,29 49.5,26.5 L48.5,30.5 C45,32.5 41,32.5 37.8,30.5 Z" fill="#e03142" stroke="#96131f" stroke-width="0.6"/>
      <circle cx="46.5" cy="31.5" r="2.2" fill="#ffd166" stroke="#b97c10" stroke-width="0.6"/>

      <path d="M46,16 C45,10 42,6 39,4 M44.5,11 C46.5,9 48.5,7.5 49,5.5 M42.5,8 C40.5,8 38.5,8.5 37,7.5" stroke="#c89347" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M49,16 C50,9.5 53,5 56,3 M50.5,10.5 C48.5,8.5 47,6.5 46.5,4.5 M53,7.5 C55,7.5 57,8 58.5,6.8" stroke="#e4b76b" stroke-width="1.8" stroke-linecap="round"/>

      <ellipse cx="45.5" cy="18.2" rx="3" ry="1.6" transform="rotate(-25 45.5 18.2)" fill="#9b5630"/>
      <ellipse cx="45.6" cy="18.3" rx="1.7" ry="0.8" transform="rotate(-25 45.6 18.3)" fill="#e8b8a4"/>

      <path d="M45,18 C47,14.5 52,14.5 55.5,17 L61.5,19.2 C63.5,20 63.5,23 61,24 L54,24.5 C50,25 46,23 45,18 Z" fill="#a86038"/>
      <circle cx="52.2" cy="18.5" r="1.35" fill="#180d07"/>
      <circle cx="52.6" cy="18.1" r="0.45" fill="#ffffff"/>
      <circle class="xmas-deer-nose-glow" cx="62.2" cy="20.4" r="6.5" fill="url(#xmNoseGlow)"/>
      <circle cx="62.2" cy="20.4" r="2.2" fill="#ff2e4c"/>
      <circle cx="61.6" cy="19.7" r="0.75" fill="#ffd6dc"/>
    </g>
  </svg>`;
}

export function buildFoxSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 56 40" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmFoxCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ffffff"/>
        <stop offset="65%" stop-color="#e3f1fc"/>
        <stop offset="100%" stop-color="#bdd8ec"/>
      </linearGradient>
    </defs>

    <g class="xmas-fox-tail">
      <path d="M16,25 C8,22 3,16 5,12 C8,10 14,13 18,21 Z" fill="url(#xmFoxCoat)" stroke="#b6d2e6" stroke-width="0.6"/>
      <path d="M5.5,12.2 C7.5,11 10,12 11.5,14.5 C8.5,15.2 6.5,14.5 5.5,12.2 Z" fill="#ffffff"/>
    </g>

    <g data-leg="br">
      <path d="M18,26 L17,36 L20,36 L21,26 Z" fill="#bdd8ec"/>
    </g>
    <g data-leg="fr">
      <path d="M32,26 L33,36 L36,36 L35,26 Z" fill="#bdd8ec"/>
    </g>

    <path d="M14,24 C14,19 22,18 31,19 C36,19.5 39,22.5 38,26.5 C36,29.5 29,30 22,29.5 C16,29 14,27 14,24 Z" fill="url(#xmFoxCoat)"/>

    <g data-leg="bl">
      <path d="M16,26 L14.5,36.5 L17.8,36.5 L19.2,26.5 Z" fill="#f3f9ff"/>
    </g>
    <g data-leg="fl">
      <path d="M30,26 L30.5,36.5 L33.8,36.5 L33.5,26 Z" fill="#f3f9ff"/>
    </g>

    <path class="xmas-scarf-tail" d="M33,21 L26,24.5 L27.5,27.5 L34.5,23.5 Z" fill="#1f8e52"/>

    <g data-part="fox-head">
      <path d="M31,20 C33,17 37,16.5 40,18 L39,23 C36,25 32,24.5 31,20 Z" fill="url(#xmFoxCoat)"/>
      <path d="M31.5,20 C34,21.5 37,21.5 39.5,20 L39,23 C36.5,24.2 33.5,23.8 31.5,22 Z" fill="#1f8e52" stroke="#f5be49" stroke-width="0.6"/>
      <path d="M34,16 L35.5,9.5 L39,14.5 Z" fill="#e6f3fc"/>
      <path d="M35.5,14.8 L36,11.2 L38,14 Z" fill="#f4b6c2"/>
      <path d="M38.5,16 L41,9.5 L43,15.5 Z" fill="#ffffff"/>
      <path d="M39.5,15 L41,11.3 L42.2,14.8 Z" fill="#f4b6c2"/>
      <path d="M34,17 C35,13.8 40,13.2 44,15.2 L49.5,17.8 C50.8,18.5 50.6,20.4 48.8,21 L42,21.8 C38,22.2 34.5,20.5 34,17 Z" fill="#ffffff"/>
      <circle cx="41.5" cy="17.2" r="1.15" fill="#18222d"/>
      <circle cx="41.9" cy="16.8" r="0.38" fill="#ffffff"/>
      <circle cx="49.5" cy="18.6" r="1.35" fill="#18222d"/>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Detailed Snowball-Fight Kids SVG (Left Red Parka & Right Teal Parka)*/
/* ------------------------------------------------------------------ */

export function buildSnowKidSvg(side: "left" | "right"): string {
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

      <!-- Mini Snow Fort & Stacked Spare Snowballs -->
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
        <rect x="22" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
        <rect x="33" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
        <path d="M21.5,62 L29.5,62 L31.5,66.5 L21.5,66.5 Z" fill="#542e16"/>
        <path d="M33,62 L41,62 L43,66.5 L33,66.5 Z" fill="#63361a"/>
        <rect x="21" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
        <rect x="32.5" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
      </g>

      <!-- Articulated Upper Body -->
      <g data-part="body">
        <g data-part="arm-front">
          <path d="M37,36 L44,44 L41.5,46.5 L34.5,39 Z" fill="#a81927"/>
          <circle cx="43.5" cy="46" r="3.1" fill="#f5be49" stroke="#c28212" stroke-width="0.6"/>
          <circle cx="45" cy="44.8" r="1.3" fill="#f5be49"/>
        </g>

        <path d="M22,34 C22,31 41,31 41,34 L43.5,51.5 C43.5,53.5 20.5,53.5 20.5,51.5 Z" fill="url(#xmKidRedCoat)"/>
        <path d="M22.5,40.5 Q32,42 41.5,40.5" stroke="#850e19" stroke-width="0.9" opacity="0.55"/>
        <path d="M21.5,46 Q32,47.5 42.5,46" stroke="#850e19" stroke-width="0.9" opacity="0.55"/>
        <path d="M20,51.2 Q32,53.2 44,51.2 L44.4,54 Q32,56 19.6,54 Z" fill="#f5efe6"/>
        <rect x="34.5" y="38.5" width="3.2" height="1.5" rx="0.7" fill="#d4a238"/>
        <rect x="34.5" y="44" width="3.2" height="1.5" rx="0.7" fill="#d4a238"/>

        <path class="xmas-scarf-tail" d="M25,33 L15,39 L17.5,43 L27,36 Z" fill="#1f8e52"/>
        <path class="xmas-scarf-tail" d="M19,36.5 L21.5,40.5" stroke="#ffd166" stroke-width="1.6"/>
        <path d="M24,31.5 C29,34.5 36,34.5 40,31.5 L39.5,35.5 C35.5,37.5 28.5,37.5 24.5,35.5 Z" fill="#299c5e" stroke="#135c35" stroke-width="0.6"/>
        <path d="M28,33 L28.5,36.2 M34.5,33 L34,36.2" stroke="#ffd166" stroke-width="1.4"/>

        <g data-part="head">
          <ellipse cx="32.5" cy="31" rx="8.5" ry="3.2" fill="#f5efe6"/>
          <circle cx="33" cy="24.5" r="8.2" fill="#f9d4b8"/>
          <circle cx="25.4" cy="25" r="2" fill="#f2c19f"/>
          <ellipse cx="36.2" cy="26.8" rx="2.1" ry="1.3" fill="#ff7d8d" opacity="0.62"/>
          <circle cx="36.8" cy="23.8" r="1.25" fill="#1b1411"/>
          <circle cx="37.2" cy="23.4" r="0.42" fill="#ffffff"/>
          <path d="M35.5,28.4 Q37.8,29.8 39.5,28.1" stroke="#7c382c" stroke-width="1.1" stroke-linecap="round"/>

          <path d="M23.5,21.5 C24,14 28.5,11 33,11 C38,11 41.5,14.5 42,21.5 Z" fill="#c92232"/>
          <path d="M23,20 C28,18.2 37.5,18.2 42.5,20 L42.2,23.2 C37.5,21.5 28,21.5 23.3,23.2 Z" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
          <path d="M27,19.4 L27,22.4 M31,19.1 L31,22.1 M35,19.1 L35,22.1 M39,19.4 L39,22.4" stroke="#d49419" stroke-width="0.9"/>
          <circle cx="31.5" cy="10.2" r="3.6" fill="#ffffff"/>
          <circle cx="30.5" cy="9.4" r="2.2" fill="#f0f8ff"/>
        </g>

        <g data-part="arm-throw">
          <path d="M24.2,35.5 L29.8,35.5 L29.5,47.5 L24.5,47.5 Z" fill="#d92638"/>
          <rect x="24" y="45.8" width="6" height="2.4" rx="1" fill="#f5efe6"/>
          <circle cx="27" cy="49.8" r="3.3" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
          <circle cx="29.4" cy="48.8" r="1.35" fill="#f5be49"/>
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

    <!-- Mini Snow Fort & Stacked Spare Snowballs -->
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
      <rect x="35" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
      <rect x="46" y="59.5" width="8" height="3" rx="1.2" fill="#f5efe6"/>
      <path d="M35,62 L43,62 L43,66.5 L33,66.5 Z" fill="#7c222b"/>
      <path d="M46.5,62 L54.5,62 L54.5,66.5 L44.5,66.5 Z" fill="#631b22"/>
      <rect x="32.5" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
      <rect x="44" y="65.5" width="11" height="2.2" rx="1" fill="#261409"/>
    </g>

    <!-- Articulated Upper Body -->
    <g data-part="body">
      <g data-part="arm-front">
        <path d="M39,36 L32,44 L34.5,46.5 L41.5,39 Z" fill="#106158"/>
        <circle cx="32.5" cy="46" r="3.1" fill="#d92638" stroke="#96131f" stroke-width="0.6"/>
        <circle cx="31" cy="44.8" r="1.3" fill="#d92638"/>
      </g>

      <path d="M35,34 C35,31 54,31 54,34 L55.5,51.5 C55.5,53.5 32.5,53.5 32.5,51.5 Z" fill="url(#xmKidTealCoat)"/>
      <path d="M34.5,40.5 Q44,42 53.5,40.5" stroke="#093b36" stroke-width="0.9" opacity="0.55"/>
      <path d="M33.5,46 Q44,47.5 54.5,46" stroke="#093b36" stroke-width="0.9" opacity="0.55"/>
      <path d="M32,51.2 Q44,53.2 56,51.2 L56.4,54 Q44,56 31.6,54 Z" fill="#f5efe6"/>
      <line x1="39.5" y1="35" x2="39.5" y2="51" stroke="#f5be49" stroke-width="1.1"/>

      <path class="xmas-scarf-tail" d="M51,33 L61,39 L58.5,43 L49,36 Z" fill="#f5be49"/>
      <path class="xmas-scarf-tail" d="M55,36 L53,40" stroke="#c92232" stroke-width="1.6"/>
      <path d="M36,31.5 C40,34.5 47,34.5 52,31.5 L51.5,35.5 C47.5,37.5 40.5,37.5 36.5,35.5 Z" fill="#f5be49" stroke="#b97c10" stroke-width="0.6"/>
      <path d="M41.5,33 L42,36.2 M47.5,33 L47,36.2" stroke="#c92232" stroke-width="1.4"/>

      <g data-part="head">
        <ellipse cx="43.5" cy="31" rx="8.5" ry="3.2" fill="#f5efe6"/>
        <circle cx="43" cy="24.5" r="8.2" fill="#f6cca9"/>
        <circle cx="50.6" cy="25" r="2" fill="#eab78e"/>
        <ellipse cx="39.8" cy="26.8" rx="2.1" ry="1.3" fill="#ff7d8d" opacity="0.62"/>
        <circle cx="39.2" cy="23.8" r="1.25" fill="#1b1411"/>
        <circle cx="38.8" cy="23.4" r="0.42" fill="#ffffff"/>
        <path d="M36.5,28.1 Q38.2,29.8 40.5,28.4" stroke="#7c382c" stroke-width="1.1" stroke-linecap="round"/>

        <path d="M34,21.5 C34.5,14.5 38,11 43,11 C47.5,11 52,14 52.5,21.5 Z" fill="#c92232"/>
        <path d="M34.8,17.8 Q43,16 51.4,17.8" stroke="#fff7eb" stroke-width="2.2"/>
        <path d="M33.5,20 C38.5,18.2 48,18.2 53,20 L52.7,23.2 C48,21.5 38.5,21.5 33.8,23.2 Z" fill="#f5efe6" stroke="#c9d6df" stroke-width="0.6"/>
        <path d="M48.5,21.5 C51.5,21.5 53,24 52,27.5 C50.5,28.5 48.5,27 48.5,24 Z" fill="#c92232"/>
        <circle cx="44.5" cy="10.2" r="3.6" fill="#ffffff"/>
        <circle cx="45.5" cy="9.4" r="2.2" fill="#f0f8ff"/>
      </g>

      <g data-part="arm-throw">
        <path d="M46.2,35.5 L51.8,35.5 L51.5,47.5 L46.5,47.5 Z" fill="#1b9487"/>
        <rect x="46" y="45.8" width="6" height="2.4" rx="1" fill="#f5efe6"/>
        <circle cx="49" cy="49.8" r="3.3" fill="#d92638" stroke="#96131f" stroke-width="0.6"/>
        <circle cx="46.6" cy="48.8" r="1.35" fill="#d92638"/>
        <circle data-part="hand-ball" cx="48.2" cy="52" r="4.1" fill="url(#xmSnowballGradR)" stroke="#bfe2f6" stroke-width="0.5"/>
      </g>
    </g>
  </svg>`;
}

/* ------------------------------------------------------------------ */
/* Cozy Winter Park Bench Duo, Craft Duo, Brazier Duo & Snow Shoveler */
/* ------------------------------------------------------------------ */

export function buildBenchDuoSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 84 62" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmBenchCamel" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#d49e62"/>
        <stop offset="60%" stop-color="#b07a42"/>
        <stop offset="100%" stop-color="#805327"/>
      </linearGradient>
      <linearGradient id="xmBenchNavy" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#355273"/>
        <stop offset="60%" stop-color="#223852"/>
        <stop offset="100%" stop-color="#142233"/>
      </linearGradient>
    </defs>

    <!-- Frosted Cast-Iron & Cedar Park Bench -->
    <g>
      <!-- Iron Frame & Legs -->
      <path d="M12,39 L12,58 M72,39 L72,58 M16,25 L16,44 M68,25 L68,44" stroke="#18242c" stroke-width="2.6" stroke-linecap="round"/>
      <!-- Cedar Backrest Planks -->
      <rect x="8" y="24.5" width="68" height="4.2" rx="1.2" fill="#7c4a28" stroke="#452712" stroke-width="0.6"/>
      <rect x="8" y="30.2" width="68" height="4.2" rx="1.2" fill="#8b552f" stroke="#452712" stroke-width="0.6"/>
      <rect x="8" y="36" width="68" height="3.6" rx="1.1" fill="#6e4122" stroke="#452712" stroke-width="0.6"/>
      <!-- Snow Drift Along Bench Top Rail -->
      <path d="M8,25.2 Q20,22.2 34,25.2 Q48,22.8 62,25.2 Q69,23.5 76,25.2 Q72,26.6 62,26.2 Q42,26.8 8,26.2 Z" fill="#eff9ff"/>
      <!-- Seat Plank -->
      <rect x="6" y="42" width="72" height="4.8" rx="1.4" fill="#945c34" stroke="#452712" stroke-width="0.7"/>
      <!-- Scroll Armrests -->
      <path d="M8,36 C5,36 4.5,42 9,42.5 M76,36 C79,36 79.5,42 75,42.5" stroke="#1b2b34" stroke-width="2.1" stroke-linecap="round"/>
    </g>

    <!-- Left Companion (Camel Overcoat, Short Hair, Emerald Scarf, Cocoa Mug) -->
    <g>
      <!-- Seated Legs & Winter Boots -->
      <path d="M23,44 L23,55.5 L27.8,55.5 L28.2,44 Z" fill="#1e324a"/>
      <path d="M30,44 L30.2,55.5 L35,55.5 L35.2,44 Z" fill="#26405e"/>
      <rect x="22" y="54.5" width="6.5" height="3.4" rx="1.2" fill="#3a2112"/>
      <rect x="29.5" y="54.5" width="6.5" height="3.4" rx="1.2" fill="#472916"/>

      <!-- Coat Torso & Shearling Collar -->
      <path d="M20,29.5 C20.5,26.5 36.5,26.5 37,29.5 L38,44.5 C38,46 19.5,46 19.5,44.5 Z" fill="url(#xmBenchCamel)"/>
      <path d="M22.5,27.5 L27,32 L33.5,27.5" fill="#f5efe6" opacity="0.85"/>
      <!-- Cozy Emerald Scarf -->
      <g transform="translate(23, 28)">
        <path class="xmas-scarf-tail" d="M0,0 L-5,6 L-2.5,7.8 L2.5,2 Z" fill="#1b7846"/>
      </g>
      <path d="M23,26.8 C26.5,29.2 31.5,29.2 34.5,26.8 L34,29.8 C31,31.2 26.5,31.2 23.5,29.8 Z" fill="#238f54" stroke="#124f2d" stroke-width="0.5"/>

      <!-- Steaming Porcelain Cocoa Mug -->
      <g data-part="mug-l">
        <path d="M22,32 L26,38.5 L32,38.5" stroke="#a6723c" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="32.5" cy="38.2" r="2.2" fill="#f5be49"/>
        <rect x="33.2" y="34" width="5.2" height="5.4" rx="1.1" fill="#fffaf2" stroke="#cbd5e1" stroke-width="0.6"/>
        <path d="M38.4,35.2 C40,35.2 40,38.2 38.4,38.2" stroke="#e2e8f0" stroke-width="0.9"/>
      </g>

      <!-- Head Tilted Warmly Right -->
      <g data-part="head-l">
        <circle cx="29" cy="21" r="6" fill="#f5cba9"/>
        <path d="M23,20 C23,14.5 28,13 33.5,14.8 C35,16 35.2,18.2 34.5,19.5 C32.5,17.2 27.5,16.8 23,20 Z" fill="#462b1c"/>
        <!-- Subtle beard trim & warm smile -->
        <path d="M26,25 Q29.8,27.2 33.8,24.5" stroke="#462b1c" stroke-width="1.3" stroke-linecap="round" opacity="0.65"/>
        <circle cx="31.8" cy="20.4" r="0.9" fill="#181210"/>
        <ellipse cx="32.8" cy="22.4" rx="1.4" ry="0.85" fill="#ff7d8d" opacity="0.55"/>
        <path d="M29.8,24 Q31.4,25 32.8,23.8" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
      </g>
    </g>

    <!-- Right Companion (Navy Peacoat, Cuffed Beanie, Arm Resting Behind Companion + Cocoa Mug) -->
    <g>
      <path d="M46,44 L46.2,55.5 L51,55.5 L51.4,44 Z" fill="#1e293b"/>
      <path d="M53.2,44 L53.6,55.5 L58.4,55.5 L58.2,44 Z" fill="#273649"/>
      <rect x="45.5" y="54.5" width="6.5" height="3.4" rx="1.2" fill="#221712"/>
      <rect x="52.8" y="54.5" width="6.5" height="3.4" rx="1.2" fill="#2b1d17"/>

      <!-- Companion Arm Gently Along Bench Top Rail -->
      <path d="M44,30 C39.5,28.5 36.5,28.5 34.5,29.8" stroke="#223852" stroke-width="3.2" stroke-linecap="round"/>
      <circle cx="34" cy="29.8" r="2.1" fill="#c92232"/>

      <!-- Navy Coat Torso & Mustard Scarf -->
      <path d="M43.5,29.5 C44,26.5 60,26.5 60.5,29.5 L61.5,44.5 C61.5,46 43,46 43,44.5 Z" fill="url(#xmBenchNavy)"/>
      <path d="M46.5,26.8 C50,29.2 55,29.2 58,26.8 L57.5,29.8 C54.5,31.2 50,31.2 47,29.8 Z" fill="#e9b44c" stroke="#a87619" stroke-width="0.5"/>

      <!-- Held Red Cocoa Mug -->
      <g data-part="mug-r">
        <path d="M59.5,32.5 L56,38.5 L50.5,38.5" stroke="#294361" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="50" cy="38.2" r="2.1" fill="#c92232"/>
        <rect x="44.8" y="34" width="5.2" height="5.4" rx="1.1" fill="#d92638" stroke="#850e19" stroke-width="0.6"/>
        <path d="M44.8,35.2 C43.2,35.2 43.2,38.2 44.8,38.2" stroke="#f5be49" stroke-width="0.9"/>
      </g>

      <!-- Head with Burgundy Beanie Looking Left Toward Companion -->
      <g data-part="head-r">
        <circle cx="51.5" cy="21.2" r="6" fill="#efc19c"/>
        <circle cx="48.6" cy="20.6" r="0.9" fill="#181210"/>
        <ellipse cx="47.8" cy="22.6" rx="1.4" ry="0.85" fill="#ff7d8d" opacity="0.55"/>
        <path d="M47.6,24 Q49.2,25.2 50.8,24" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
        <!-- Cuffed Crimson Knit Beanie -->
        <path d="M45,19 C45.2,13.5 48.5,11.5 51.8,11.5 C55,11.5 58,13.8 58.2,19 Z" fill="#a81422"/>
        <path d="M44.6,18.2 Q51.5,16.8 58.5,18.2 L58.2,20.8 Q51.5,19.5 44.8,20.8 Z" fill="#c92232" stroke="#780d17" stroke-width="0.5"/>
      </g>
    </g>
  </svg>`;
}

export function buildDecorDuoSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 86 66" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      ${bulbGlowDefs("xmDecorGlow")}
      <linearGradient id="xmDecorGreen" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#227553"/>
        <stop offset="60%" stop-color="#155239"/>
        <stop offset="100%" stop-color="#0b3322"/>
      </linearGradient>
      <linearGradient id="xmDecorPlum" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#a83265"/>
        <stop offset="60%" stop-color="#7d1f47"/>
        <stop offset="100%" stop-color="#54112e"/>
      </linearGradient>
    </defs>

    <!-- Frosted Potted Baby Spruce Tree (right side of vignette) -->
    <g transform="translate(65, 58)">
      <!-- Cedar Planter Tub -->
      <path d="M-7,-7 L7,-7 L5.5,4 L-5.5,4 Z" fill="#704022" stroke="#42220f" stroke-width="0.7"/>
      <line x1="-6.6" y1="-3" x2="6.6" y2="-3" stroke="#d4a238" stroke-width="1"/>
      <!-- Mini Pine Tiers -->
      <path d="M0,-22 L-13,-7 Q0,-5 13,-7 Z" fill="#135230"/>
      <path d="M0,-33 L-10.5,-17 Q0,-15 10.5,-17 Z" fill="#1b6b3e"/>
      <path d="M0,-43 L-7.5,-27 Q0,-25 7.5,-27 Z" fill="#23824d"/>
      <!-- Snow Caps -->
      <path d="M-9,-9 Q0,-12 9,-9 M-7,-19 Q0,-21 7,-19 M-5,-29 Q0,-31 5,-29" stroke="#eef9ff" stroke-width="1.4" stroke-linecap="round"/>
      <!-- Twinkling Mini Lights & Ornaments -->
      <g class="xmas-bulb" data-phase="1" transform="translate(-4, -14)">
        <circle class="xmas-bulb-glow" cx="0" cy="0" r="5" fill="url(#xmDecorGlow0)"/>
        <circle class="xmas-bulb-core" cx="0" cy="0" r="1.7" fill="#ffd166"/>
      </g>
      <g class="xmas-bulb" data-phase="3" transform="translate(5, -20)">
        <circle class="xmas-bulb-glow" cx="0" cy="0" r="5" fill="url(#xmDecorGlow1)"/>
        <circle class="xmas-bulb-core" cx="0" cy="0" r="1.7" fill="#ff4764"/>
      </g>
      <g class="xmas-bulb" data-phase="0" transform="translate(-1, -30)">
        <circle class="xmas-bulb-glow" cx="0" cy="0" r="5" fill="url(#xmDecorGlow3)"/>
        <circle class="xmas-bulb-core" cx="0" cy="0" r="1.7" fill="#72efdd"/>
      </g>
      <!-- Tiny Gold Star Tip -->
      <path d="M0,-47 L1.3,-43.8 L4.5,-43.6 L2,-41.5 L2.8,-38.5 L0,-40.3 L-2.8,-38.5 L-2,-41.5 L-4.5,-43.6 L-1.3,-43.8 Z" fill="#ffd166"/>
    </g>

    <!-- Woven Basket of Mini Baubles -->
    <g transform="translate(47, 56)">
      <path d="M-4,0 L4,0 L3.2,6 L-3.2,6 Z" fill="#9e6632" stroke="#5e3a19" stroke-width="0.6"/>
      <circle cx="-1.5" cy="-0.8" r="1.8" fill="#ef4454"/>
      <circle cx="1.6" cy="-0.6" r="1.8" fill="#ffd166"/>
    </g>

    <!-- Woman A (Left-Back: Emerald Wool Coat, Dark Wavy Bob, Mustard Headband, Holding Bauble Tray Close) -->
    <g>
      <!-- Boots & Trousers -->
      <path d="M12,46 L11.5,58 L16.2,58 L16.8,46 Z" fill="#1f2937"/>
      <path d="M18.2,46 L18.5,58 L23,58 L22.6,46 Z" fill="#111827"/>
      <path d="M10.5,57 L16.8,57 L17.5,61 L10.5,61 Z" fill="#4f2c17"/>
      <path d="M17.8,57 L24,57 L24.5,61 L17.8,61 Z" fill="#3d2110"/>

      <!-- Coat & Gentle Near Arm Beside Companion -->
      <path d="M10.5,30 C11.5,27 23.5,27 24.5,30 L26,47.5 C26,49 9.5,49 9.5,47.5 Z" fill="url(#xmDecorGreen)"/>
      <path d="M10.2,46.8 Q17.5,48.6 25.5,46.8" stroke="#f5efe6" stroke-width="1.8" stroke-linecap="round"/>

      <!-- Holding Wooden Ornament Box Toward Friend -->
      <g data-part="arm-hold">
        <path d="M18.5,31 L27,36.5 L31,36" stroke="#186043" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="31.5" cy="36" r="2.2" fill="#f5be49"/>
        <rect x="29.5" y="33" width="6.5" height="4.2" rx="0.8" fill="#8b552f" stroke="#4d2c15" stroke-width="0.6"/>
        <circle cx="31.8" cy="32.5" r="1.6" fill="#ff4764"/>
        <circle cx="34.2" cy="32.7" r="1.6" fill="#ffd166"/>
      </g>

      <!-- Head Looking Fondly Right -->
      <g data-part="head-l">
        <!-- Dark Shoulder-Length Wavy Hair -->
        <path d="M10.5,22 C9.5,16 14,13 18,13.5 C21.5,14 23,17 22.5,22 C22.5,25.5 21,28 19,28.5 L12,28 Z" fill="#231915"/>
        <circle cx="17.8" cy="21" r="5.6" fill="#f7cfb0"/>
        <path d="M12.2,19.5 C12.5,15.5 16.5,14.5 20.5,16 C18,16.5 14.5,17 12.2,19.5 Z" fill="#231915"/>
        <!-- Mustard Knit Earwarmer Headband -->
        <path d="M13,16.5 Q17.5,14.5 22,17.2" stroke="#f5be49" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="20.4" cy="20.5" r="0.9" fill="#181210"/>
        <ellipse cx="19.6" cy="22.4" rx="1.3" ry="0.8" fill="#ff7d8d" opacity="0.58"/>
        <path d="M19,23.8 Q20.4,24.8 21.8,23.6" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
      </g>
    </g>

    <!-- Woman B (Front-Right: Plum Parka, Auburn Braid, Ivory Beret, Hanging Gold Ornament) -->
    <g>
      <path d="M29,46 L28.5,58 L33.2,58 L33.8,46 Z" fill="#1e3a5f"/>
      <path d="M35.5,46 L36,58 L40.5,58 L40,46 Z" fill="#254875"/>
      <path d="M27.8,57 L34.2,57 L35,61 L27.8,61 Z" fill="#7c4a28"/>
      <path d="M35.2,57 L41.5,57 L42.2,61 L35.2,61 Z" fill="#633a1e"/>

      <!-- Warm Plum Quilted Coat & Scarf -->
      <path d="M27.5,30 C28.5,27 41.5,27 42.5,30 L44,47.5 C44,49 26.5,49 26.5,47.5 Z" fill="url(#xmDecorPlum)"/>
      <path d="M27.5,37 Q35,38.5 42.5,37 M27,42 Q35,43.5 43,42" stroke="#470e26" stroke-width="0.8" opacity="0.55"/>
      <g transform="translate(29, 29.5)">
        <path class="xmas-scarf-tail" d="M0,0 L-5.5,5.5 L-3,7.5 L2,2 Z" fill="#f5be49"/>
      </g>
      <path d="M30,27.5 C33.5,30 38.5,30 41.5,27.5 L41,30.5 C38,32 33,32 30.5,30.5 Z" fill="#ffd166" stroke="#b97c10" stroke-width="0.5"/>

      <!-- Extended Arm Hanging Ornament Onto Baby Pine -->
      <g data-part="arm-hang">
        <path d="M38.5,31 L48.5,28 L53.5,26.5" stroke="#8f2956" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="54.2" cy="26.2" r="2.2" fill="#fff5e6"/>
        <line x1="54.5" y1="27.5" x2="54.5" y2="30" stroke="#ffd166" stroke-width="0.8"/>
        <circle cx="54.5" cy="31.8" r="2.4" fill="#ffd166" stroke="#b97c10" stroke-width="0.5"/>
      </g>

      <!-- Head with Ivory Knit Beret & Long Auburn Braid -->
      <g data-part="head-r">
        <!-- Long Auburn Braid Down Back -->
        <path d="M30,23 C28,27 28,31 29.5,35" stroke="#8c3b20" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="29.6" cy="35.6" r="1.1" fill="#e03142"/>
        <circle cx="35.5" cy="21" r="5.6" fill="#fbe0ca"/>
        <path d="M30,19.5 C30,15 34.5,14 39.5,15.8 C36.5,16.5 33,17.2 30,19.5 Z" fill="#9c4225"/>
        <!-- Ivory Knit Beret -->
        <path d="M29,17.2 C28.8,13 33.5,11.2 38.5,12.5 C41.5,13.5 41.2,16.5 38.5,17 Z" fill="#f5efe6" stroke="#cbd5e1" stroke-width="0.6"/>
        <circle cx="34.5" cy="11.8" r="1.2" fill="#ffffff"/>
        <circle cx="38" cy="20.5" r="0.9" fill="#181210"/>
        <ellipse cx="37.4" cy="22.4" rx="1.3" ry="0.8" fill="#ff7d8d" opacity="0.58"/>
        <path d="M37,23.8 Q38.4,24.8 39.6,23.6" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
      </g>
    </g>
  </svg>`;
}

export function buildFireDuoSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 88 66" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="xmFirePool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#ffb703" stop-opacity="0.48"/>
        <stop offset="55%" stop-color="#fb8500" stop-opacity="0.18"/>
        <stop offset="100%" stop-color="#fb8500" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="xmFireRed" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#dc2638"/>
        <stop offset="65%" stop-color="#a81422"/>
        <stop offset="100%" stop-color="#780c17"/>
      </linearGradient>
      <linearGradient id="xmFireCharcoal" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#475569"/>
        <stop offset="65%" stop-color="#334155"/>
        <stop offset="100%" stop-color="#1e293b"/>
      </linearGradient>
    </defs>

    <!-- Warm Crackling Firelight Reflection on Snow -->
    <ellipse cx="44" cy="60" rx="28" ry="6" fill="url(#xmFirePool)"/>

    <!-- Stacked Firewood Logs Left of Brazier -->
    <g transform="translate(27, 56)">
      <ellipse cx="4" cy="3" rx="3.8" ry="2.2" fill="#5e3a1f"/>
      <ellipse cx="8" cy="3" rx="3.8" ry="2.2" fill="#754928"/>
      <ellipse cx="6" cy="0.5" rx="3.6" ry="2.1" fill="#8c5933"/>
      <circle cx="8" cy="3" r="1.4" fill="#d4a373"/>
      <circle cx="6" cy="0.5" r="1.3" fill="#deb68c"/>
    </g>

    <!-- Cast-Iron Brazier Fire Barrel -->
    <g>
      <g transform="translate(44, 38)">
        <circle class="xmas-lamp-halo" cx="0" cy="-2" r="16" fill="url(#xmFirePool)"/>
        <!-- Dancing Multi-Tone Flames -->
        <path class="xmas-lamp-flame" d="M-5,2 C-6,-4 -2,-10 0,-12 C2,-9 6,-4 5,2 Z" fill="#fb8500"/>
        <path class="xmas-lamp-flame" d="M-3,2 C-3,-3 0,-7.5 1,-8.5 C2.5,-6 4,-2 3,2 Z" fill="#ffd166"/>
      </g>
      <path d="M36.5,41 L51.5,41 L50,60 L38,60 Z" fill="#23303a" stroke="#111820" stroke-width="0.9"/>
      <line x1="36.2" y1="45" x2="51.8" y2="45" stroke="#475569" stroke-width="1.3"/>
      <line x1="37" y1="53" x2="51" y2="53" stroke="#475569" stroke-width="1.3"/>
      <!-- Glowing Embers Rim -->
      <ellipse cx="44" cy="41" rx="7.5" ry="2" fill="#ea580c"/>
    </g>

    <!-- Left Person Warming Hands (Crimson Fur-Hood Parka) -->
    <g>
      <path d="M16,46 L16.5,58 L21,58 L21.5,46 Z" fill="#1e3a5f"/>
      <path d="M23,46 L23.5,58 L28,58 L27.5,46 Z" fill="#254875"/>
      <path d="M15.5,57 L22,57 L22.5,61 L15.5,61 Z" fill="#4a2b17"/>
      <path d="M22.5,57 L29,57 L29.5,61 L22.5,61 Z" fill="#3a2112"/>

      <path d="M14,29.5 C15,27 28,27 29,29.5 L30,47.5 C30,49 13,49 13,47.5 Z" fill="url(#xmFireRed)"/>
      <path d="M13,46.8 Q21.5,48.6 30,46.8" stroke="#f5efe6" stroke-width="2" stroke-linecap="round"/>

      <g data-part="warm-l">
        <path d="M25.5,32.5 L34,37.5" stroke="#c92232" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="35" cy="38" r="2.2" fill="#f5efe6"/>
      </g>

      <g data-part="head-fl">
        <!-- Fluffy Hood Collar -->
        <ellipse cx="21.5" cy="27.5" rx="6.5" ry="3" fill="#f5efe6"/>
        <circle cx="22.2" cy="21" r="5.6" fill="#fbe0ca"/>
        <path d="M16,22 C16,15.5 21.5,14 26.5,16 C23,16.5 19,18 16,22 Z" fill="#3b2318"/>
        <path d="M15,20 C15.5,13 21,12 25.5,14.2 L23.5,17 C19.5,16 17,17.5 16.5,22 Z" fill="#a81422"/>
        <circle cx="24.5" cy="20.6" r="0.9" fill="#181210"/>
        <ellipse cx="24" cy="22.4" rx="1.3" ry="0.8" fill="#ff7d8d" opacity="0.6"/>
        <path d="M23.5,24 Q24.8,24.9 26.2,23.7" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
      </g>
    </g>

    <!-- Right Person Warming Hands (Charcoal Shearling Jacket + Mustard Beanie) -->
    <g>
      <path d="M60,46 L60.5,58 L65,58 L64.5,46 Z" fill="#1e293b"/>
      <path d="M66.5,46 L67,58 L71.5,58 L71,46 Z" fill="#0f172a"/>
      <path d="M59.5,57 L66,57 L66.5,61 L59.5,61 Z" fill="#2b1b12"/>
      <path d="M66,57 L72.5,57 L73,61 L66,61 Z" fill="#22140d"/>

      <path d="M58,29.5 C59,27 72,27 73,29.5 L74,47.5 C74,49 57,49 57,47.5 Z" fill="url(#xmFireCharcoal)"/>
      <path d="M60.5,27.5 C63.5,30 68.5,30 71,27.5 L70.5,30.5 C67.5,32 63.5,32 61,30.5 Z" fill="#f5be49"/>

      <g data-part="warm-r">
        <path d="M62,32.5 L53.5,37.5" stroke="#475569" stroke-width="3.2" stroke-linecap="round"/>
        <circle cx="52.5" cy="38" r="2.2" fill="#d92638"/>
      </g>

      <g data-part="head-fr">
        <circle cx="65.5" cy="21" r="5.6" fill="#f0c09b"/>
        <circle cx="62.8" cy="20.6" r="0.9" fill="#181210"/>
        <ellipse cx="62" cy="22.4" rx="1.3" ry="0.8" fill="#ff7d8d" opacity="0.55"/>
        <path d="M61.5,24 Q63,24.9 64.5,23.7" stroke="#7c382c" stroke-width="0.9" stroke-linecap="round"/>
        <!-- Mustard Knit Bobble Beanie -->
        <path d="M59.5,18.5 C60,13 63,11 65.8,11 C69,11 71.8,13.5 72,18.5 Z" fill="#d97706"/>
        <path d="M59.2,17.8 Q65.6,16.4 72.2,17.8 L72,20.4 Q65.6,19 59.4,20.4 Z" fill="#f5be49"/>
        <circle cx="65.8" cy="10.2" r="2.1" fill="#ffffff"/>
      </g>
    </g>
  </svg>`;
}

export function buildShovelerSvg(): string {
  return `<svg class="xmas-critter-svg" viewBox="0 0 68 64" fill="none" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="xmShovelCoat" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#22684c"/>
        <stop offset="60%" stop-color="#154733"/>
        <stop offset="100%" stop-color="#0d2e20"/>
      </linearGradient>
    </defs>

    <!-- Fresh Snow Drift Mound Being Shoveled -->
    <g>
      <path d="M40,60 C43,49 52,46 60,49 C64,51 66,56 66,60 Z" fill="#e6f5fd" stroke="#b6d9ee" stroke-width="0.8"/>
      <path d="M44,51 C50,47.5 57,48 62,51" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/>
    </g>

    <!-- Sturdy Winter Overalls & Boots -->
    <g>
      <path d="M16,44 L14,56 L20.5,56 L22.5,44 Z" fill="#1e293b"/>
      <path d="M25.5,44 L27.5,56 L34,56 L32,44 Z" fill="#273649"/>
      <path d="M13,55.5 L21,55.5 L22.5,59.5 L13,59.5 Z" fill="#52301a"/>
      <path d="M27,55.5 L35,55.5 L36.5,59.5 L27,59.5 Z" fill="#422614"/>
    </g>

    <!-- Articulated Upper Body Bending & Lifting -->
    <g data-part="shoveler-body">
      <!-- Flannel Jacket -->
      <path d="M15,28.5 C16,25.5 31,25.5 32,28.5 L33.5,45.5 C33.5,47.5 14,47.5 14,45.5 Z" fill="url(#xmShovelCoat)"/>
      <path d="M15.5,28.5 Q23.5,31.5 31.5,28.5 L32,33 Q23.5,35.5 15,33 Z" fill="#b52332" opacity="0.85"/>

      <!-- Head & Cozy Earflap Ushanka Hat -->
      <g>
        <circle cx="24" cy="20.5" r="6" fill="#f3c6a5"/>
        <ellipse cx="27.2" cy="22" rx="1.6" ry="1" fill="#ff7d8d" opacity="0.62"/>
        <circle cx="27.6" cy="19.6" r="0.95" fill="#181210"/>
        <path d="M27,23.4 Q28.8,24.4 30.2,23" stroke="#7c382c" stroke-width="1" stroke-linecap="round"/>
        <!-- Trapper Ushanka Hat -->
        <path d="M17.2,19 C17.5,12.5 21.5,11 24.5,11 C28,11 30.5,13 30.8,19 Z" fill="#5e3a22"/>
        <path d="M17.2,17.2 C16,20.5 16.5,25.5 18.8,26.2 C20.5,26.5 21,23.5 20.5,19.5 Z" fill="#e8ddd2" stroke="#b6a89b" stroke-width="0.5"/>
        <path d="M22.5,15.5 Q27,13.8 31,16.5 L30.2,19 Q26.5,17.2 22.8,18.2 Z" fill="#efe6dd"/>
      </g>

      <!-- Snow Shovel & Worker Arms -->
      <g data-part="shovel">
        <path d="M19,31.5 L26,38.5 L33,40.5" stroke="#18543c" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Cedar Shovel Handle & Steel Blade -->
        <line x1="20" y1="33" x2="42.5" y2="49" stroke="#a66b38" stroke-width="2.4" stroke-linecap="round"/>
        <circle cx="20" cy="33" r="2.2" fill="#d97706"/>
        <circle cx="32.5" cy="41.5" r="2.2" fill="#d97706"/>
        <path d="M40.5,46 L49.5,51.5 C51,52.5 49.5,56.5 46.5,55.5 L38,50.5 Z" fill="#2c4e70" stroke="#182c40" stroke-width="0.7"/>
        <!-- Fresh Scoop of Snow on Blade (toggled on lift/toss) -->
        <path data-part="shovel-snow" d="M40.5,47.5 Q45.5,44 49.5,50 Q45.5,51.5 40.5,47.5 Z" fill="#ffffff"/>
      </g>
    </g>
  </svg>`;
}
