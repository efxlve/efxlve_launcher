/**
 * Interface effects switch.
 *
 * The layout and every feature stay the same; only motion, glass blur and
 * hover transitions are removed. Defaults to the operating system's
 * "reduce motion" preference until the user makes an explicit choice.
 */

import { REDUCE_EFFECTS_KEY } from "./constants";

export function systemReducesMotion(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function initialReduceEffects(): boolean {
  const saved = localStorage.getItem(REDUCE_EFFECTS_KEY);
  if (saved === "true") return true;
  if (saved === "false") return false;
  return systemReducesMotion();
}

/** Fires when reduced-effects mode changes so native window blur stays in sync. */
export const REDUCE_EFFECTS_EVENT = "efxlve:reduce-effects";

let reduceEffectsApplied: boolean | null = null;

export function isReduceEffectsEnabled(): boolean {
  if (reduceEffectsApplied !== null) return reduceEffectsApplied;
  if (typeof document !== "undefined" && document.documentElement.classList.contains("reduce-effects")) {
    return true;
  }
  return initialReduceEffects();
}

export function applyReduceEffects(enabled: boolean): void {
  reduceEffectsApplied = enabled;
  document.documentElement.classList.toggle("reduce-effects", enabled);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(REDUCE_EFFECTS_EVENT, { detail: enabled }));
  }
}
