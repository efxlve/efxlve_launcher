/**
 * Live Christmas Theme Atmosphere (`data-surface="christmas"`).
 *
 * Mounts only when the active theme's CSS surface is `christmas` (including
 * cloned/customized Christmas themes and Theme Designer previews), and tears
 * down cleanly when switching away so other themes pay zero CPU/memory cost.
 *
 * Layers (all `pointer-events: none` so every UI control remains clickable):
 *  1. Multi-depth canvas snowfall, sky glints, fading tracks, breath wisps &
 *     snowball-fight / sliding snow powder.
 *  2. Responsive pine-swag garland with twinkling faceted fairy lights along the
 *     window header seam.
 *  3. Continuous multi-layer snowy ground terrain across the content pane,
 *     anchoring the Christmas tree & gift corner inside real snow drifts along
 *     with the snowball-fight kids, frosted lamppost + winter robin, cozy
 *     park bench duo, waving snowman, hugging sleeping pup & snow bunny,
 *     pine-decorating duo, and Rudolph with backwards-riding Santa.
 */

import { S } from "../../core/state";
import { SURFACE_APPLIED_EVENT } from "../../core/themes";
import {
  buildBenchDuoSvg,
  buildDecorDuoSvg,
  buildGarlandSvg,
  buildLamppostSvg,
  buildNapDuoSvg,
  buildReindeerSvg,
  buildSnowBackSvg,
  buildSnowFrontSvg,
  buildSnowKidSvg,
  buildSnowmanSvg,
  buildTreeCornerSvg,
  snowPathBottom,
} from "./christmas-art";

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
  sleepZ?: boolean;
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
  santaEl: SVGElement | null;
  santaArmEl: SVGElement | null;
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

interface LamppostActor {
  el: HTMLElement | null;
  robinEl: SVGElement | null;
  robinWingEl: SVGElement | null;
  x: number;
  flapTimer: number;
  flapDuration: number;
  breathTimer: number;
}

interface SnowmanActor {
  el: HTMLElement | null;
  rigEl: SVGElement | null;
  armLeftEl: SVGElement | null;
  armRightEl: SVGElement | null;
  hatEl: SVGElement | null;
  x: number;
  waveCooldown: number;
  waveTimer: number;
}

interface BenchDuoActor {
  el: HTMLElement | null;
  headLeftEl: SVGElement | null;
  headRightEl: SVGElement | null;
  mugLeftEl: SVGElement | null;
  mugRightEl: SVGElement | null;
  x: number;
  steamTimer: number;
}

interface NapDuoActor {
  el: HTMLElement | null;
  breatheEl: SVGElement | null;
  tailEl: SVGElement | null;
  x: number;
  zzzTimer: number;
}

interface DecorDuoActor {
  el: HTMLElement | null;
  headLeftEl: SVGElement | null;
  headRightEl: SVGElement | null;
  armHangEl: SVGElement | null;
  armHoldEl: SVGElement | null;
  x: number;
  breathTimer: number;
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
let meadowMinX = 480;
let resizeTimer = 0;
/** A fast wheel burst needs the raster budget for new scroll tiles. */
let scrollUntil = 0;
let scrollIdleTimer = 0;

let particles: SnowParticle[] = [];
let sparkles: SparkleGlint[] = [];
let tracks: SnowTrack[] = [];
let puffs: BreathPuff[] = [];
let burstParticles: SnowBurstParticle[] = [];
let reindeer: CritterActor | null = null;
let lamppost: LamppostActor | null = null;
let benchDuo: BenchDuoActor | null = null;
let snowman: SnowmanActor | null = null;
let napDuo: NapDuoActor | null = null;
let decorDuo: DecorDuoActor | null = null;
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
/* Shared Snow Track, Breath & Particle Helpers                        */
/* ------------------------------------------------------------------ */

function spawnTrackAt(centerX: number, radiusX: number, radiusY: number, maxAge = 2.8): void {
  if (tracks.length >= 34) tracks.shift();
  const snowY = snowPathBottom(centerX, groundWidth);
  tracks.push({
    x: groundLeft + centerX,
    y: viewHeight - snowY + 2,
    radiusX,
    radiusY,
    age: 0,
    maxAge,
  });
}

function spawnBreathAt(x: number, y: number, dir: 1 | -1, radius: number, maxAge = 1.2, sleepZ = false): void {
  if (puffs.length >= 20) puffs.shift();
  puffs.push({
    x,
    y,
    vx: sleepZ ? (Math.random() - 0.5) * 4 : dir * (7 + Math.random() * 6),
    vy: sleepZ ? -9 - Math.random() * 4 : -9 - Math.random() * 6,
    r: radius,
    age: 0,
    maxAge,
    sleepZ,
  });
}

function spawnSnowBurst(x: number, y: number, count = 14): void {
  for (let i = 0; i < count; i += 1) {
    if (burstParticles.length >= 72) burstParticles.shift();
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
  if (puffs.length < 20) {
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

/* ------------------------------------------------------------------ */
/* Reindeer & Arctic Fox Kinematics                                    */
/* ------------------------------------------------------------------ */

function applyActorPose(actor: CritterActor): void {
  if (!actor.el) return;
  const centerX = actor.x + actor.width * 0.5;
  const yBottom = snowPathBottom(centerX, groundWidth) - 5;
  const bounce = actor.mode === "walk" ? Math.abs(Math.sin(actor.stride)) * (actor.kind === "reindeer" ? 2.4 : 3.2) : 0;

  actor.el.style.transform = `translate3d(${actor.x.toFixed(1)}px, ${(-yBottom - bounce + 18).toFixed(1)}px, 0) scaleX(${actor.dir})`;

  const swingAmp = actor.mode === "walk" ? (actor.kind === "reindeer" ? 22 : 26) : 0;
  const s1 = Math.sin(actor.stride) * swingAmp;
  const s2 = Math.sin(actor.stride + Math.PI) * swingAmp;
  const angles = [s1, s2, s2 * 0.9, s1 * 0.9];
  for (let i = 0; i < actor.legs.length; i += 1) {
    const [px, py] = actor.pivots[i];
    const deg = angles[i] ?? 0;
    actor.legs[i].setAttribute("transform", `rotate(${deg.toFixed(1)}, ${px}, ${py})`);
  }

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

  if (actor.santaEl) {
    const saddleBounce = actor.mode === "walk" ? Math.sin(actor.stride - 0.6) * 1.4 : 0;
    const saddleRock =
      actor.mode === "walk" ? Math.cos(actor.stride) * 3.2 : Math.sin(windClock * 1.6) * 2.2;
    actor.santaEl.setAttribute(
      "transform",
      `translate(0, ${saddleBounce.toFixed(1)}) rotate(${saddleRock.toFixed(1)}, 27, 26)`,
    );
    const waveDeg =
      actor.mode === "walk"
        ? -14 + Math.sin(windClock * 5.2) * 14
        : -22 + Math.sin(windClock * 4.2) * 18;
    actor.santaArmEl?.setAttribute("transform", `rotate(${waveDeg.toFixed(1)}, 26, 16)`);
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
      const footCenter = actor.x + actor.width * 0.5 + (actor.kind === "reindeer" ? -10 : -7) * actor.dir;
      spawnTrackAt(footCenter, actor.kind === "reindeer" ? 3.2 : 2.3, actor.kind === "reindeer" ? 1.3 : 1.0);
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
      const muzzleOffset = actor.kind === "reindeer" ? 65 : 49;
      const muzzleX = groundLeft + actor.x + (actor.dir === 1 ? muzzleOffset : actor.width - muzzleOffset);
      const snowY = snowPathBottom(actor.x + actor.width * 0.5, groundWidth);
      spawnBreathAt(muzzleX, viewHeight - snowY - (actor.kind === "reindeer" ? 36 : 21), actor.dir, actor.kind === "reindeer" ? 2.6 : 2.0, 1.25);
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
/* Scenic Props & Winter Park Vignettes (shared ground positioning)    */
/* ------------------------------------------------------------------ */

function applyPropGroundTransform(el: HTMLElement | null, x: number, width: number): void {
  if (!el) return;
  const yBottom = snowPathBottom(x + width * 0.5, groundWidth) - 4;
  el.style.transform = `translate3d(${x.toFixed(1)}px, ${(-yBottom + 18).toFixed(1)}px, 0)`;
}

function stepLamppost(lamp: LamppostActor, dt: number): void {
  if (!lamp.el || lamp.el.style.display === "none") return;

  if (lamp.flapTimer > 0) {
    lamp.flapTimer = Math.max(0, lamp.flapTimer - dt);
  } else if (Math.random() < dt * 0.28) {
    lamp.flapDuration = 0.42 + Math.random() * 0.3;
    lamp.flapTimer = lamp.flapDuration;
  }

  lamp.breathTimer -= dt;
  if (lamp.breathTimer <= 0) {
    lamp.breathTimer = 2.6 + Math.random() * 2.2;
    const snowY = snowPathBottom(lamp.x + 28, groundWidth) - 4;
    const robinX = groundLeft + lamp.x + 46;
    const robinY = viewHeight - snowY - 96 + 24;
    spawnBreathAt(robinX, robinY, 1, 1.35, 0.9);
  }

  const flapping = lamp.flapTimer > 0;
  const robinHop = flapping ? Math.abs(Math.sin(windClock * 24)) * 1.8 : 0;
  const robinTilt = flapping
    ? Math.sin(windClock * 18) * 6
    : Math.sin(windClock * 1.9) * 5 + (Math.sin(windClock * 0.7) > 0.75 ? -9 : 0);

  lamp.robinEl?.setAttribute(
    "transform",
    `translate(0, ${(-robinHop).toFixed(1)}) rotate(${robinTilt.toFixed(1)}, 0, 0)`,
  );
  const wingDeg = flapping ? -28 * Math.abs(Math.sin(windClock * 36)) : Math.sin(windClock * 2.4) * 2;
  lamp.robinWingEl?.setAttribute("transform", `rotate(${wingDeg.toFixed(1)}, 1, -4)`);
}

function stepSnowman(man: SnowmanActor, dt: number): void {
  if (!man.el || man.el.style.display === "none") return;

  if (man.waveTimer > 0) {
    man.waveTimer = Math.max(0, man.waveTimer - dt);
  } else {
    man.waveCooldown -= dt;
    if (man.waveCooldown <= 0) {
      man.waveTimer = 2.2;
      man.waveCooldown = 3.2 + Math.random() * 3.0;
    }
  }

  const waving = man.waveTimer > 0;
  const sway = Math.sin(windClock * 1.7) * 2.6;
  const bounce = waving ? Math.abs(Math.sin(windClock * 7.5)) * 2.6 : Math.sin(windClock * 1.7) * 0.5;
  man.rigEl?.setAttribute(
    "transform",
    `translate(0, ${(-Math.max(0, bounce)).toFixed(1)}) rotate(${sway.toFixed(1)}, 34, 68)`,
  );

  // Left arm gently swings its tiny brass lantern
  const leftSwing = Math.sin(windClock * 2.1) * 5.5;
  man.armLeftEl?.setAttribute("transform", `rotate(${leftSwing.toFixed(1)}, 22, 37)`);

  // Right arm waves joyfully in greeting bursts
  const rightWave = waving
    ? -24 + Math.sin(windClock * 11) * 24
    : Math.sin(windClock * 1.9 + 1.2) * 5;
  man.armRightEl?.setAttribute("transform", `rotate(${rightWave.toFixed(1)}, 46, 37)`);

  // Top hat tips playfully during a wave
  const hatTilt = waving ? Math.sin(windClock * 7.5) * 5 : Math.sin(windClock * 1.7) * 1.5;
  const hatLift = waving ? -Math.abs(Math.sin(windClock * 7.5)) * 1.4 : 0;
  man.hatEl?.setAttribute(
    "transform",
    `translate(0, ${hatLift.toFixed(1)}) rotate(${hatTilt.toFixed(1)}, 34, 15)`,
  );
}

function stepBenchDuo(bench: BenchDuoActor, dt: number): void {
  if (!bench.el || bench.el.style.display === "none") return;

  const nodLeft = 3 + Math.sin(windClock * 1.4) * 3.5;
  const nodRight = -3 + Math.sin(windClock * 1.4 + 1.1) * 3.5;
  bench.headLeftEl?.setAttribute("transform", `rotate(${nodLeft.toFixed(1)}, 29, 25)`);
  bench.headRightEl?.setAttribute("transform", `rotate(${nodRight.toFixed(1)}, 51, 25)`);

  const sipWave = Math.sin(windClock * 1.2);
  const mugLiftL = sipWave > 0.55 ? (sipWave - 0.55) * 5.5 : 0;
  const mugLiftR = sipWave < -0.55 ? (-sipWave - 0.55) * 5.5 : 0;
  bench.mugLeftEl?.setAttribute("transform", `translate(0, ${(-mugLiftL).toFixed(1)})`);
  bench.mugRightEl?.setAttribute("transform", `translate(0, ${(-mugLiftR).toFixed(1)})`);

  bench.steamTimer -= dt;
  if (bench.steamTimer <= 0) {
    bench.steamTimer = 1.1 + Math.random() * 0.9;
    const snowY = snowPathBottom(bench.x + 42, groundWidth) - 4;
    const pickLeft = Math.random() > 0.5;
    const mugX = groundLeft + bench.x + (pickLeft ? 36 : 47);
    const mugY = viewHeight - snowY - 62 + 33;
    spawnBreathAt(mugX, mugY, pickLeft ? 1 : -1, 1.5, 1.05);
  }
}

function stepDecorDuo(decor: DecorDuoActor, dt: number): void {
  if (!decor.el || decor.el.style.display === "none") return;

  const reachDeg = Math.sin(windClock * 2.1) * 9 - 4;
  decor.armHangEl?.setAttribute("transform", `rotate(${reachDeg.toFixed(1)}, 38, 31)`);

  const trayBob = Math.sin(windClock * 1.7 + 0.8) * 1.1;
  decor.armHoldEl?.setAttribute("transform", `translate(0, ${trayBob.toFixed(1)})`);

  const glance = Math.sin(windClock * 1.3);
  const headL = 4 + (glance > 0.5 ? 5 : 0);
  const headR = glance > 0.5 ? -8 : 3;
  decor.headLeftEl?.setAttribute("transform", `rotate(${headL.toFixed(1)}, 18, 25)`);
  decor.headRightEl?.setAttribute("transform", `rotate(${headR.toFixed(1)}, 35, 25)`);

  decor.breathTimer -= dt;
  if (decor.breathTimer <= 0) {
    decor.breathTimer = 2.0 + Math.random() * 1.6;
    const snowY = snowPathBottom(decor.x + 43, groundWidth) - 4;
    const mx = groundLeft + decor.x + (Math.random() > 0.5 ? 21 : 39);
    const my = viewHeight - snowY - 66 + 24;
    spawnBreathAt(mx, my, 1, 1.45, 0.95);
  }
}

function stepNapDuo(nap: NapDuoActor, dt: number): void {
  if (!nap.el || nap.el.style.display === "none") return;

  // Soft sleeping chest rise & fall
  const breatheScale = 1 + (0.5 + 0.5 * Math.sin(windClock * 1.9)) * 0.045;
  nap.breatheEl?.setAttribute(
    "transform",
    `translate(0, ${((1 - breatheScale) * 38).toFixed(2)}) scale(1, ${breatheScale.toFixed(3)})`,
  );

  // Occasional sleepy dreamy wag on the pup's curled tail
  const wagPulse = Math.sin(windClock * 0.9);
  const tailDeg = wagPulse > 0.72 ? Math.sin(windClock * 14) * 5.5 : 0;
  nap.tailEl?.setAttribute("transform", `rotate(${tailDeg.toFixed(1)}, 13, 33)`);

  nap.zzzTimer -= dt;
  if (nap.zzzTimer <= 0) {
    nap.zzzTimer = 1.9 + Math.random() * 1.3;
    const snowY = snowPathBottom(nap.x + 34, groundWidth) - 4;
    const zX = groundLeft + nap.x + 31;
    const zY = viewHeight - snowY - 48 + 16;
    spawnBreathAt(zX, zY, 1, 2.2, 1.75, true);
  }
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
    const armDeg = (opts.armThrowDeg ?? 0) * dir;
    const pivotX = kid.side === "left" ? 27 : 49;
    kid.armThrowEl.setAttribute("transform", `rotate(${armDeg.toFixed(1)}, ${pivotX}, 36)`);
  }
  if (kid.armFrontEl) {
    const frontDeg = (opts.armFrontDeg ?? 0) * dir;
    kid.armFrontEl.setAttribute("transform", `rotate(${frontDeg.toFixed(1)}, 38, 37)`);
  }
  if (kid.handBallEl) {
    kid.handBallEl.style.opacity = opts.showBall ? "1" : "0";
  }
}

function spawnKidBreath(kid: SnowKidActor): void {
  const yBottom = kidBaseY(kid);
  const mouthX = groundLeft + kid.x + (kid.side === "left" ? 41 : 35);
  const mouthY = viewHeight - yBottom - 72 + 28;
  spawnBreathAt(mouthX, mouthY, kid.side === "left" ? 1 : -1, 2.1, 1.1);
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
        if (burstParticles.length < 72) {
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

/* ------------------------------------------------------------------ */
/* Master Animation Loop                                               */
/* ------------------------------------------------------------------ */

function updateCritters(dt: number): void {
  stepSnowfight(dt);
  if (lamppost) stepLamppost(lamppost, dt);
  if (benchDuo) stepBenchDuo(benchDuo, dt);
  if (snowman) stepSnowman(snowman, dt);
  if (napDuo) stepNapDuo(napDuo, dt);
  if (decorDuo) stepDecorDuo(decorDuo, dt);

  if (groundWidth < 340) {
    if (reindeer?.el) reindeer.el.style.display = "none";
    return;
  }

  const treeClearRight = Math.max(220, groundWidth - 224);
  if (reindeer) {
    const rMin = Math.max(20, Math.min(treeClearRight - 40, meadowMinX));
    stepCritter(reindeer, dt, rMin, treeClearRight);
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

    for (let i = puffs.length - 1; i >= 0; i -= 1) {
      const pf = puffs[i];
      pf.age += dt;
      if (pf.age >= pf.maxAge) {
        puffs.splice(i, 1);
        continue;
      }
      pf.x += pf.vx * dt;
      pf.y += pf.vy * dt;
      pf.r += (pf.sleepZ ? 0.9 : 2.6) * dt;
      const alpha = (1 - pf.age / pf.maxAge) * (pf.sleepZ ? 0.62 : 0.42);
      if (pf.sleepZ) {
        const s = pf.r;
        context.strokeStyle = `rgba(224, 244, 255, ${alpha.toFixed(3)})`;
        context.lineWidth = 1.1;
        context.lineCap = "round";
        context.lineJoin = "round";
        context.beginPath();
        context.moveTo(pf.x - s, pf.y - s);
        context.lineTo(pf.x + s, pf.y - s);
        context.lineTo(pf.x - s, pf.y + s);
        context.lineTo(pf.x + s, pf.y + s);
        context.stroke();
      } else {
        context.fillStyle = `rgba(240, 250, 255, ${alpha.toFixed(3)})`;
        context.beginPath();
        context.arc(pf.x, pf.y, pf.r, 0, Math.PI * 2);
        context.fill();
      }
    }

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
  // A sudden scroll queues a viewport of tiles. Painting the full-window
  // canvas and moving the critters in the same frames starves that raster
  // queue, so the launcher freezes until the scroll catches up. Hold the
  // scene while the content is moving and resume once it settles.
  if (now < scrollUntil) {
    lastTs = 0;
    rafId = window.requestAnimationFrame(tickSnow);
    return;
  }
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

  let rightKidEnd = 290;
  if (snowfight.kids) {
    const [leftKid, rightKid] = snowfight.kids;
    leftKid.x = Math.max(20, Math.min(72, Math.round(groundWidth * 0.045)));
    rightKid.x = Math.min(Math.round(groundWidth * 0.25), Math.max(leftKid.x + 158, 248));
    rightKidEnd = rightKid.x + 76;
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

  const rightSafeLimit = Math.max(420, groundWidth - 224);
  let cursorX = groundWidth >= 520 ? rightKidEnd + 28 : 20;

  if (lamppost) {
    if (groundWidth < 600) {
      lamppost.el?.style.setProperty("display", "none");
    } else {
      const lampX = Math.max(cursorX, Math.min(rightSafeLimit - 180, Math.round(groundWidth * 0.24)));
      lamppost.x = lampX;
      lamppost.el?.style.removeProperty("display");
      applyPropGroundTransform(lamppost.el, lampX, 56);
      cursorX = lampX + 46;
    }
  }

  if (benchDuo) {
    if (groundWidth < 660) {
      benchDuo.el?.style.setProperty("display", "none");
    } else {
      const bx = cursorX;
      benchDuo.x = bx;
      benchDuo.el?.style.removeProperty("display");
      applyPropGroundTransform(benchDuo.el, bx, 84);
      cursorX = bx + 84 + 34;
    }
  }

  if (snowman) {
    if (groundWidth < 1240) {
      snowman.el?.style.setProperty("display", "none");
    } else {
      const sx = Math.max(cursorX, Math.min(rightSafeLimit - 340, Math.round(groundWidth * 0.38)));
      snowman.x = sx;
      snowman.el?.style.removeProperty("display");
      applyPropGroundTransform(snowman.el, sx, 68);
      cursorX = sx + 68 + 38;
    }
  }

  if (napDuo) {
    if (groundWidth < 560) {
      napDuo.el?.style.setProperty("display", "none");
    } else {
      const nx = Math.max(cursorX, Math.min(rightSafeLimit - 175, Math.round(groundWidth * 0.49)));
      napDuo.x = nx;
      napDuo.el?.style.removeProperty("display");
      applyPropGroundTransform(napDuo.el, nx, 68);
      cursorX = nx + 68 + 34;
    }
  }

  if (decorDuo) {
    if (groundWidth < 840) {
      decorDuo.el?.style.setProperty("display", "none");
    } else {
      const dx = Math.max(cursorX, Math.min(rightSafeLimit - 110, Math.round(groundWidth * 0.6)));
      decorDuo.x = dx;
      decorDuo.el?.style.removeProperty("display");
      applyPropGroundTransform(decorDuo.el, dx, 86);
      cursorX = dx + 86 + 24;
    }
  }

  meadowMinX = Math.max(20, Math.min(rightSafeLimit - 90, cursorX));
  if (reindeer) {
    const maxR = Math.max(meadowMinX + 40, rightSafeLimit);
    reindeer.x = Math.max(meadowMinX, Math.min(maxR, reindeer.x));
    applyActorPose(reindeer);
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

/** Wheel fires before the scroll commits, so the scene is already holding on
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

/* ------------------------------------------------------------------ */
/* Actor Factories                                                     */
/* ------------------------------------------------------------------ */

function createReindeerActor(
  parent: HTMLElement,
  initialX: number,
  initialDir: 1 | -1,
): CritterActor {
  const el = document.createElement("div");
  el.className = "xmas-critter xmas-reindeer";
  el.innerHTML = buildReindeerSvg();
  parent.appendChild(el);

  const headEl = el.querySelector<SVGElement>('[data-part="deer-head"]');
  const santaEl = el.querySelector<SVGElement>('[data-part="santa"]');
  const santaArmEl = el.querySelector<SVGElement>('[data-part="santa-arm"]');
  const legOrder = ["bl", "br", "fl", "fr"];
  const legs = legOrder
    .map((id) => el.querySelector<SVGElement>(`[data-leg="${id}"]`))
    .filter((node): node is SVGElement => node !== null);

  const pivots: Array<[number, number]> = [
    [19, 37],
    [22, 39],
    [39, 37],
    [41, 39],
  ];

  return {
    el,
    headEl,
    santaEl,
    santaArmEl,
    legs,
    pivots,
    kind: "reindeer",
    x: initialX,
    dir: initialDir,
    mode: "walk",
    pauseStyle: "admire",
    timer: 3.5,
    stride: Math.random() * Math.PI * 2,
    speed: 36,
    stepTimer: 0.2,
    breathTimer: 0.4,
    width: 72,
  };
}

function createLamppostActor(parent: HTMLElement, initialX: number): LamppostActor {
  const el = document.createElement("div");
  el.className = "xmas-prop xmas-lamppost";
  el.innerHTML = buildLamppostSvg();
  parent.appendChild(el);

  return {
    el,
    robinEl: el.querySelector<SVGElement>('[data-part="robin"]'),
    robinWingEl: el.querySelector<SVGElement>('[data-part="robin-wing"]'),
    x: initialX,
    flapTimer: 0,
    flapDuration: 0.5,
    breathTimer: 1.5,
  };
}

function createSnowmanActor(parent: HTMLElement, initialX: number): SnowmanActor {
  const el = document.createElement("div");
  el.className = "xmas-prop xmas-snowman";
  el.innerHTML = buildSnowmanSvg();
  parent.appendChild(el);

  return {
    el,
    rigEl: el.querySelector<SVGElement>('[data-part="snowman-rig"]'),
    armLeftEl: el.querySelector<SVGElement>('[data-part="arm-l"]'),
    armRightEl: el.querySelector<SVGElement>('[data-part="arm-r"]'),
    hatEl: el.querySelector<SVGElement>('[data-part="hat"]'),
    x: initialX,
    waveCooldown: 1.4,
    waveTimer: 2.0,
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

function createBenchDuoActor(parent: HTMLElement, initialX: number): BenchDuoActor {
  const el = document.createElement("div");
  el.className = "xmas-prop xmas-bench";
  el.innerHTML = buildBenchDuoSvg();
  parent.appendChild(el);

  return {
    el,
    headLeftEl: el.querySelector<SVGElement>('[data-part="head-l"]'),
    headRightEl: el.querySelector<SVGElement>('[data-part="head-r"]'),
    mugLeftEl: el.querySelector<SVGElement>('[data-part="mug-l"]'),
    mugRightEl: el.querySelector<SVGElement>('[data-part="mug-r"]'),
    x: initialX,
    steamTimer: 0.9,
  };
}

function createNapDuoActor(parent: HTMLElement, initialX: number): NapDuoActor {
  const el = document.createElement("div");
  el.className = "xmas-prop xmas-nap-duo";
  el.innerHTML = buildNapDuoSvg();
  parent.appendChild(el);

  return {
    el,
    breatheEl: el.querySelector<SVGElement>('[data-part="nap-breathe"]'),
    tailEl: el.querySelector<SVGElement>('[data-part="nap-tail"]'),
    x: initialX,
    zzzTimer: 1.2,
  };
}

function createDecorDuoActor(parent: HTMLElement, initialX: number): DecorDuoActor {
  const el = document.createElement("div");
  el.className = "xmas-prop xmas-decor-duo";
  el.innerHTML = buildDecorDuoSvg();
  parent.appendChild(el);

  return {
    el,
    headLeftEl: el.querySelector<SVGElement>('[data-part="head-l"]'),
    headRightEl: el.querySelector<SVGElement>('[data-part="head-r"]'),
    armHangEl: el.querySelector<SVGElement>('[data-part="arm-hang"]'),
    armHoldEl: el.querySelector<SVGElement>('[data-part="arm-hold"]'),
    x: initialX,
    breathTimer: 1.4,
  };
}

/* ------------------------------------------------------------------ */
/* Mount / Unmount & Theme Watcher Lifecycle                           */
/* ------------------------------------------------------------------ */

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
  lamppost = createLamppostActor(critters, Math.max(330, Math.round(initW * 0.24)));
  benchDuo = createBenchDuoActor(critters, Math.max(376, Math.round(initW * 0.28)));
  snowman = createSnowmanActor(critters, Math.max(480, Math.round(initW * 0.38)));
  napDuo = createNapDuoActor(critters, Math.max(520, Math.round(initW * 0.49)));
  decorDuo = createDecorDuoActor(critters, Math.max(610, Math.round(initW * 0.6)));
  snowfight = {
    kids: [
      createSnowKidActor(critters, "left", Math.max(20, Math.min(72, Math.round(initW * 0.045)))),
      createSnowKidActor(critters, "right", Math.min(Math.round(initW * 0.25), 248)),
    ],
    activeThrower: 0,
    phase: "scoop",
    timer: 0,
    duration: 0.78,
    outcome: "dodge",
    snowball: null,
    trailTimer: 0,
  };
  reindeer = createReindeerActor(critters, Math.max(640, Math.round(initW * 0.68)), 1);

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
  window.addEventListener("wheel", markScrollActivity, { passive: true, capture: true });
  document.addEventListener("scroll", markScrollActivity, { passive: true, capture: true });
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

function unmountStage(): void {
  stopSnowLoop();
  window.clearTimeout(resizeTimer);
  window.clearTimeout(scrollIdleTimer);
  scrollUntil = 0;
  groundObserver?.disconnect();
  groundObserver = null;
  window.removeEventListener("resize", handleResize);
  window.removeEventListener("mousemove", handlePointerMove);
  window.removeEventListener("wheel", markScrollActivity, { capture: true });
  document.removeEventListener("scroll", markScrollActivity, { capture: true });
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
  lamppost = null;
  benchDuo = null;
  snowman = null;
  napDuo = null;
  decorDuo = null;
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
      if (lamppost) applyPropGroundTransform(lamppost.el, lamppost.x, 56);
      if (benchDuo) applyPropGroundTransform(benchDuo.el, benchDuo.x, 84);
      if (snowman) applyPropGroundTransform(snowman.el, snowman.x, 68);
      if (napDuo) applyPropGroundTransform(napDuo.el, napDuo.x, 68);
      if (decorDuo) applyPropGroundTransform(decorDuo.el, decorDuo.x, 86);
      if (reindeer) {
        reindeer.mode = "pause";
        reindeer.pauseStyle = "admire";
        applyActorPose(reindeer);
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
