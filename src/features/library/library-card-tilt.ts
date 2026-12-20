/**
 * 3D card tilt and hover-settle motion for library and profile cover grids.
 *
 * Tracks cursor position to drive cover tilt, the physical case spine/foil
 * reflections and the settle teardown, while keeping scroll cost minimal.
 */

import { S } from "../../core/state";
import { viewEl } from "../../core/dom";
import { syncDensityMenu } from "./library-options";

let cardSettleWired = false;
let activeTiltCard: HTMLElement | null = null;
let tiltRaf = 0;
let lastPointerX = 0;
let lastPointerY = 0;
let hasPointerPosition = false;
let cachedCardRect: DOMRect | null = null;
let lastRectCard: HTMLElement | null = null;
let cardScrollTimer = 0;
let cardScrollActive = false;
const cardSettleTimers = new WeakMap<HTMLElement, number>();
const reducedMotionMql =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
const TILT_CARD_SELECTOR = ".pgrid > .pcard, .profile-ach-card, .profile-recent-card";

function clearCardVars(card: HTMLElement): void {
  card.style.removeProperty("--rx");
  card.style.removeProperty("--ry");
  card.style.removeProperty("--mx");
  card.style.removeProperty("--my");
  card.style.removeProperty("--nx");
  card.style.removeProperty("--ny");
  card.style.removeProperty("--glare-angle");
}

function clearCardTilt(card: HTMLElement): void {
  card.classList.remove("pcard-tilting", "pcard-hovering");
  card.classList.add("pcard-settling");
  cachedCardRect = null;
  lastRectCard = null;

  const existing = cardSettleTimers.get(card);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    cardSettleTimers.delete(card);
    card.classList.remove("pcard-settling");
    clearCardVars(card);
  }, 260);
  cardSettleTimers.set(card, timer);
}

/** Drops hover/settle motion immediately (no 260 ms teardown) during scroll. */
function resetCardMotion(card: HTMLElement): void {
  card.classList.remove("pcard-tilting", "pcard-hovering", "pcard-settling");
  const existing = cardSettleTimers.get(card);
  if (existing) {
    window.clearTimeout(existing);
    cardSettleTimers.delete(card);
  }
  clearCardVars(card);
}

function markCardHovering(card: HTMLElement): void {
  const existing = cardSettleTimers.get(card);
  if (existing) {
    window.clearTimeout(existing);
    cardSettleTimers.delete(card);
    card.classList.remove("pcard-settling");
  }
  card.classList.add("pcard-hovering");
}

function scheduleCardTilt(card: HTMLElement): void {
  activeTiltCard = card;
  if (tiltRaf) return;
  tiltRaf = window.requestAnimationFrame(() => {
    tiltRaf = 0;
    const current = activeTiltCard;
    if (!current || !current.isConnected) return;
    if (current !== lastRectCard || !cachedCardRect) {
      lastRectCard = current;
      cachedCardRect = current.getBoundingClientRect();
    }
    const rect = cachedCardRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const px = Math.min(1, Math.max(0, (lastPointerX - rect.left) / rect.width));
    const py = Math.min(1, Math.max(0, (lastPointerY - rect.top) / rect.height));
    const nx = (px - 0.5) * 2;
    const ny = (py - 0.5) * 2;
    const isCase = current.classList.contains("is-case");
    // Normal covers get a calmer tilt than the full physical-box physics.
    const maxRx = isCase ? (S.caseTilt ? 9.5 : 0) : 4;
    const maxRy = isCase ? (S.caseTilt ? 11.5 : 0) : 5;
    const rx = -ny * maxRx;
    const ry = nx * maxRy;
    const glareAngle = 122 + nx * 34 - ny * 18;
    current.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
    current.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
    current.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
    current.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
    current.style.setProperty("--nx", nx.toFixed(3));
    current.style.setProperty("--ny", ny.toFixed(3));
    current.style.setProperty("--glare-angle", `${glareAngle.toFixed(1)}deg`);
    current.classList.add("pcard-tilting");
  });
}

function finishCardScroll(): void {
  cardScrollActive = false;
  viewEl?.classList.remove("lib-card-scrolling");
  if (!hasPointerPosition) return;
  if (S.view !== "library" && S.view !== "profile") return;
  if (S.reduceEffects || reducedMotionMql?.matches) return;
  const target = document.elementFromPoint(lastPointerX, lastPointerY);
  const card = (target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null;
  if (!card) return;
  markCardHovering(card);
  scheduleCardTilt(card);
}

function clearPointerPresence(): void {
  hasPointerPosition = false;
}

/**
 * Tracks cursor position over a hovered card to drive 3D tilt, the normal
 * cover's cursor-following light, and the physical case's spine/foil
 * reflections, and keeps the card unclipped until its settle animation ends.
 */
export function wireCardSettle(): void {
  if (cardSettleWired) return;
  cardSettleWired = true;

  // `#view` is its own scroll container; scroll events do not bubble to window.
  if (viewEl) {
    viewEl.addEventListener("scroll", () => {
      // Only the cover-grid views need hover suppression; scrolling Settings or
      // Downloads must not walk their cards or schedule this timer.
      if (S.view !== "library" && S.view !== "profile") return;
      cachedCardRect = null;
      if (!cardScrollActive) {
        cardScrollActive = true;
        viewEl.classList.add("lib-card-scrolling");
        if (tiltRaf) {
          window.cancelAnimationFrame(tiltRaf);
          tiltRaf = 0;
        }
        if (activeTiltCard) {
          resetCardMotion(activeTiltCard);
          activeTiltCard = null;
        }
        viewEl.querySelectorAll<HTMLElement>(".pcard-hovering, .pcard-tilting, .pcard-settling").forEach(resetCardMotion);
      }
      window.clearTimeout(cardScrollTimer);
      cardScrollTimer = window.setTimeout(finishCardScroll, 140);
    }, { passive: true });
  }
  window.addEventListener("resize", () => {
    cachedCardRect = null;
    if (S.libOpenMenu === "view") syncDensityMenu();
  }, { passive: true });
  document.documentElement?.addEventListener("pointerleave", clearPointerPresence, { passive: true });
  window.addEventListener("blur", clearPointerPresence, { passive: true });

  // The lifted/tilted cover is driven by this class, not :hover. The browser
  // can drop :hover before pointerout runs, which used to start the leave
  // transition with the 65ms tracking duration and snap the cover back.
  document.addEventListener(
    "pointerover",
    (e) => {
      if (e.pointerType !== "touch") {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        hasPointerPosition = true;
      }
      if (cardScrollActive) return;
      if (
        e.pointerType === "touch" ||
        (S.view !== "library" && S.view !== "profile") ||
        S.reduceEffects ||
        Boolean(reducedMotionMql?.matches)
      ) return;
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR);
      if (!card) return;
      markCardHovering(card);
    },
    { passive: true },
  );

  document.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerType === "touch") return;
      // Keep the latest cursor position even while scrolling or off a card so
      // finishCardScroll never revives a stale hover target.
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      hasPointerPosition = true;
      if (cardScrollActive) return;
      // The tilt only exists on the library and profile cover grids. Every other
      // view skips the `closest()` walk on pointer move.
      if (S.view !== "library" && S.view !== "profile") {
        if (activeTiltCard) {
          clearCardTilt(activeTiltCard);
          activeTiltCard = null;
        }
        return;
      }
      const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null;
      if (activeTiltCard && activeTiltCard !== card) {
        clearCardTilt(activeTiltCard);
        activeTiltCard = null;
      }
      if (!card) return;
      markCardHovering(card);
      scheduleCardTilt(card);
    },
    { passive: true },
  );

  document.addEventListener("pointerout", (e) => {
    if (cardScrollActive) return;
    const card = (e.target as HTMLElement | null)?.closest<HTMLElement>(".pcard, .profile-ach-card, .profile-recent-card");
    if (!card) return;
    const next = e.relatedTarget as Node | null;
    if (next && card.contains(next)) return;
    if (activeTiltCard === card) activeTiltCard = null;
    clearCardTilt(card);
  });
}

wireCardSettle();
