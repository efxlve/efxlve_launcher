/**
 * Sticky library toolbar (`.lib-head`).
 *
 * The strip carries All, Installed, Favorites and Collections — the tabs the
 * slide-over filter panel does not have. It pins under the page header while
 * the grid scrolls, leaves on a downward scroll so the covers get the height,
 * and slides back on the first upward scroll instead of waiting for the top.
 */

import { S } from "../../core/state";

/** `#view` pads its first child by 20px; past that the toolbar is pinned. */
const PIN_AT = 20;
/** A scrolled grid must clear the bar before a downward move may hide it. */
const HIDE_AT = 96;
/** Small opposite moves are scroll jitter, not a direction change. */
const HIDE_STEP = 6;
const SHOW_STEP = 3;

export interface LibraryHeadState {
  hidden: boolean;
  pinned: boolean;
}

/**
 * Next toolbar state after a scroll. Hidden is sticky per direction: a grid
 * that keeps scrolling down never re-shows the bar, and a single upward pull
 * brings it back.
 */
export function nextLibraryHeadState(top: number, lastTop: number, hidden: boolean): LibraryHeadState {
  if (top <= PIN_AT) return { hidden: false, pinned: false };
  const delta = top - lastTop;
  if (delta < -SHOW_STEP) return { hidden: false, pinned: true };
  if (delta > HIDE_STEP && top > HIDE_AT) return { hidden: true, pinned: true };
  return { hidden, pinned: true };
}

let wired = false;
let lastTop = 0;
let hidden = false;
let frame = 0;

function viewEl(): HTMLElement | null {
  return document.getElementById("view");
}

function headEl(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#view .lib-head");
}

function paint(state: LibraryHeadState): void {
  hidden = state.hidden;
  const view = viewEl();
  if (!view) return;
  view.classList.toggle("lib-head-pinned", state.pinned);
  view.classList.toggle("lib-head-hidden", state.hidden);
}

function onScroll(): void {
  frame = 0;
  if (S.view !== "library") return;
  const view = viewEl();
  if (!view || !headEl()) return;
  const top = view.scrollTop;
  const state = nextLibraryHeadState(top, lastTop, hidden);
  lastTop = top;
  paint(state);
}

/**
 * Binds the scroll listener once and mirrors the toolbar to the current scroll
 * position. Called after every library paint: a rebuild replaces the head node,
 * while the hidden state lives on `#view` so it survives that rebuild.
 */
export function initLibraryHeadAutoHide(): void {
  if (!wired) {
    wired = true;
    viewEl()?.addEventListener("scroll", () => {
      if (frame) return;
      frame = window.requestAnimationFrame(onScroll);
    }, { passive: true });
  }
  const view = viewEl();
  if (S.view !== "library" || !view || !headEl()) {
    lastTop = 0;
    paint({ hidden: false, pinned: false });
    return;
  }
  lastTop = view.scrollTop;
  // Only the top of the page forces the bar back into view. A rebuild while
  // the reader sits deeper in the grid keeps the current direction state.
  if (lastTop <= PIN_AT) hidden = false;
  paint({ hidden, pinned: lastTop > PIN_AT });
}
