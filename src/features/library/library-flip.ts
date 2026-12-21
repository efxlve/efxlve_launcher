/**
 * Shared FLIP (First-Last-Invert-Play) transition helper for library reorder
 * drags. A fast second swap must cancel the previous swap's pending animation
 * frame and its `transitionend` listener; otherwise listeners pile up and an
 * interrupted transition fires early on a later hover/swap.
 */

interface FlipState {
  raf: number;
  version: number;
  cleanup: (() => void) | null;
}

const flipStates = new WeakMap<HTMLElement, FlipState>();

function stateOf(el: HTMLElement): FlipState {
  let state = flipStates.get(el);
  if (!state) {
    state = { raf: 0, version: 0, cleanup: null };
    flipStates.set(el, state);
  }
  return state;
}

/** Cancels a pending FLIP frame and any earlier transition listener for one element. */
export function cancelFlip(el: HTMLElement): void {
  const state = stateOf(el);
  if (state.raf) {
    cancelAnimationFrame(state.raf);
    state.raf = 0;
  }
  // Drop the listener while it still matches the active version: finish()
  // ignores itself once the version has been bumped.
  state.cleanup?.();
  state.cleanup = null;
  state.version++;
  el.style.transition = "";
  el.style.transform = "";
}

/** Slides an element from its pre-swap offset to its new layout slot. */
export function animateFlip(el: HTMLElement, dx: number, dy: number, durationMs: number): void {
  cancelFlip(el);
  const state = stateOf(el);
  const version = state.version;
  el.style.transition = "none";
  el.style.transform = `translate(${dx}px, ${dy}px)`;
  state.raf = requestAnimationFrame(() => {
    state.raf = 0;
    if (state.version !== version) return;
    el.style.transition = `transform ${durationMs}ms cubic-bezier(0.2, 0, 0, 1)`;
    el.style.transform = "";
    const onEnd = (event: TransitionEvent): void => {
      if (event.target !== el || event.propertyName !== "transform") return;
      finish();
    };
    const finish = (): void => {
      if (state.version !== version) return;
      el.removeEventListener("transitionend", onEnd);
      el.style.transition = "";
      state.cleanup = null;
    };
    state.cleanup = finish;
    el.addEventListener("transitionend", onEnd);
  });
}
