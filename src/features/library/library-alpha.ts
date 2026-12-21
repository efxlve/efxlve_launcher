/**
 * Fixed alphabet quick-jump rail (`#lib-alpha`) mounted beside `#view`.
 *
 * Lives in `#content` outside `#view` so scrolling and page-enter transforms
 * never shift it, reserves its own right-hand gutter (`#content.has-lib-alpha`),
 * highlights the currently visible letter on scroll, and supports click + drag
 * scrubbing along A–Z / `#`.
 */

import { LIBRARY_RESULTS_EVENT } from "../../core/constants";
import { S } from "../../core/state";
import type { EpicSort } from "../../core/types";
import { esc } from "../../core/utils";
import type { EpicSummary } from "../../epic";
import { t } from "../../i18n";
import { effectiveLibGroupBy } from "./library-groups";
import { alphaLetterOf, seriesSortKeys } from "./library-sort";
import { effectiveSortTitle } from "./sort-name";

export { alphaLetterOf };

const ALPHA_LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

let currentVisibleRef: EpicSummary[] = [];
let appLetterMap = new Map<string, string>();
let scrollRaf = 0;
let scrubbing = false;
let lastScrubIndex = -1;
let jumpCallback: ((index: number, instant?: boolean, letter?: string) => void) | null = null;
let eventsBound = false;
/**
 * Flat-grid letter anchors: the first mounted card of each letter. Rebuilt
 * when the mounted set changes, then probed with at most 27 rect reads per
 * scroll frame instead of every card in the grid.
 */
let letterAnchors: { letter: string; el: HTMLElement }[] = [];
let anchorsDirty = true;

export function registerAlphaJumpHandler(fn: (index: number, instant?: boolean, letter?: string) => void): void {
  jumpCallback = fn;
}

export function hideLibraryAlphaRail(): void {
  const nav = document.getElementById("lib-alpha");
  const content = document.getElementById("content");
  if (nav) {
    nav.hidden = true;
    nav.innerHTML = "";
  }
  content?.classList.remove("has-lib-alpha");
  letterAnchors = [];
  anchorsDirty = true;
}

function rebuildLetterAnchors(view: HTMLElement): void {
  anchorsDirty = false;
  const seen = new Set<string>();
  const next: { letter: string; el: HTMLElement }[] = [];
  const cards = view.querySelectorAll<HTMLElement>("[data-lib-item]");
  for (let i = 0; i < cards.length; i++) {
    const el = cards[i];
    const appName = el.dataset.libItem || "";
    const letter = appLetterMap.get(appName);
    if (!letter || seen.has(letter)) continue;
    seen.add(letter);
    next.push({ letter, el });
  }
  letterAnchors = next;
}

function updateActiveLetterFromScroll(): void {
  scrollRaf = 0;
  const nav = document.getElementById("lib-alpha");
  const view = document.getElementById("view");
  if (!nav || nav.hidden || !view || currentVisibleRef.length === 0) return;

  const viewRect = view.getBoundingClientRect();
  const probeY = viewRect.top + 88;
  let activeApp = "";
  // Grouped shelves: probe the shelf sections (at most a few dozen), never the
  // hundreds of cards inside them. Collapsed shelves still carry `data-lib-first`.
  const sections = view.querySelectorAll<HTMLElement>(".lib-group");
  if (sections.length > 0) {
    let target = sections[sections.length - 1];
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].getBoundingClientRect().bottom >= probeY) {
        target = sections[i];
        break;
      }
    }
    activeApp = target.dataset.libFirst || target.querySelector<HTMLElement>("[data-lib-item]")?.dataset.libItem || "";
  } else {
    if (anchorsDirty) rebuildLetterAnchors(view);
    if (letterAnchors.length > 0) {
      // Anchors mark each letter's first card: pick the LAST anchor that has
      // already reached the probe line, so a long letter keeps highlighting
      // its own tab until the next letter's first card actually crosses it.
      let target = letterAnchors[0].el;
      for (let i = 0; i < letterAnchors.length; i++) {
        if (letterAnchors[i].el.getBoundingClientRect().top <= probeY) target = letterAnchors[i].el;
        else break;
      }
      activeApp = target.dataset.libItem || "";
    }
  }
  const activeLetter = activeApp ? appLetterMap.get(activeApp) ?? "" : "";
  const buttons = nav.querySelectorAll<HTMLButtonElement>(".lib-alpha-btn");
  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i];
    btn.classList.toggle("is-current", Boolean(activeLetter) && btn.dataset.letter === activeLetter);
  }
}

export function initLibraryAlphaEvents(): void {
  if (eventsBound) return;
  eventsBound = true;

  const view = document.getElementById("view");
  view?.addEventListener(
    "scroll",
    () => {
      if (scrollRaf) return;
      scrollRaf = window.requestAnimationFrame(updateActiveLetterFromScroll);
    },
    { passive: true },
  );
  // Appended chunks and rebuilt grids change the card set; measure them again.
  window.addEventListener(LIBRARY_RESULTS_EVENT, () => {
    anchorsDirty = true;
  });

  const nav = document.getElementById("lib-alpha");
  if (!nav) return;

  const scrubAt = (clientX: number, clientY: number) => {
    const hit = document.elementFromPoint(clientX, clientY)?.closest<HTMLButtonElement>(".lib-alpha-btn");
    if (!hit || hit.disabled) return;
    const idx = Number(hit.dataset.index);
    if (!Number.isFinite(idx) || idx < 0 || idx === lastScrubIndex) return;
    lastScrubIndex = idx;
    jumpCallback?.(idx, true, hit.dataset.letter);
  };

  nav.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(".lib-alpha-btn");
    if (!btn || btn.disabled) return;
    const index = Number(btn.dataset.index);
    if (!Number.isFinite(index) || index < 0) return;
    scrubbing = true;
    lastScrubIndex = index;
    try {
      nav.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer id.
    }
    // Pointer capture retargets the compatibility click to `nav`, so the
    // delegated `data-act` handler never sees the button. Jump here; dragging
    // to another letter is handled by `scrubAt` above.
    jumpCallback?.(index, false, btn.dataset.letter);
  });

  nav.addEventListener("pointermove", (e) => {
    if (!scrubbing) return;
    scrubAt(e.clientX, e.clientY);
  });

  const stopScrub = () => {
    scrubbing = false;
    lastScrubIndex = -1;
  };
  nav.addEventListener("pointerup", stopScrub);
  nav.addEventListener("pointercancel", stopScrub);
}

/**
 * Synchronizes `#lib-alpha` inside `#content` with the current library view.
 */
export function syncLibraryAlphaRail(visible: EpicSummary[], sort: EpicSort = S.epicSort): void {
  initLibraryAlphaEvents();
  const nav = document.getElementById("lib-alpha");
  const content = document.getElementById("content");
  if (!nav || !content) return;

  const groupMode = effectiveLibGroupBy();
  const eligible =
    S.view === "library" &&
    !S.currentModalAppName &&
    S.epicViewMode !== "split" &&
    visible.length >= 12 &&
    (groupMode === "letter" ||
      (groupMode === "none" && (sort === "alpha" || sort === "alphaDesc" || sort === "series")));

  if (!eligible) {
    hideLibraryAlphaRail();
    currentVisibleRef = [];
    appLetterMap.clear();
    return;
  }

  currentVisibleRef = visible;
  appLetterMap = new Map();
  const firstIndex = new Map<string, number>();
  const seriesMap = sort === "series" ? seriesSortKeys(visible) : null;

  visible.forEach((item, index) => {
    const keySource = seriesMap
      ? seriesMap.get(item.appName) || effectiveSortTitle(item)
      : effectiveSortTitle(item);
    const letter = alphaLetterOf(keySource);
    appLetterMap.set(item.appName, letter);
    if (!firstIndex.has(letter)) firstIndex.set(letter, index);
  });

  const baseLetters = sort === "alphaDesc" ? [...ALPHA_LETTERS].reverse() : ALPHA_LETTERS;
  const letters = firstIndex.has("#")
    ? sort === "alphaDesc"
      ? [...baseLetters, "#"]
      : ["#", ...baseLetters]
    : baseLetters;

  nav.setAttribute("aria-label", t("lib.alphaJump"));
  nav.innerHTML = letters
    .map((letter) => {
      const index = firstIndex.get(letter);
      const title = t("lib.alphaJumpTo", { letter });
      return `<button type="button" class="lib-alpha-btn" data-act="lib-alpha-jump" data-letter="${letter}" data-index="${index ?? ""}" ${index === undefined ? "disabled" : ""} title="${esc(title)}" aria-label="${esc(title)}">${letter}</button>`;
    })
    .join("");

  anchorsDirty = true;
  nav.hidden = false;
  content.classList.add("has-lib-alpha");
  if (!scrollRaf) {
    scrollRaf = window.requestAnimationFrame(updateActiveLetterFromScroll);
  }
}
