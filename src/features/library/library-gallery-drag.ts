/**
 * Hold-and-drag reorder for gallery cards in the collections overview.
 *
 * Kept apart from `library-view.ts` with its own pointer lifecycle; a moved
 * pointer must not also select the collection, so the follow-up click is
 * consumed.
 */

import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { epicReorderCollections } from "../../epic";
import { refreshCollectionRailInPlace } from "../collections/collections-rail";
import { animateFlip, cancelFlip } from "./library-flip";

/** Set while a collection gallery card is dragged so the following click does not select it. */
let collectionDragged = false;
let collectionTabsWired = false;
let collectionClickResetTimer = 0;

export function consumeCollectionDragClick(): boolean {
  if (!collectionDragged) return false;
  collectionDragged = false;
  return true;
}

export function initCollectionTabs(): void {
  if (collectionTabsWired) return;
  collectionTabsWired = true;
  let draggedEl: HTMLElement | null = null;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let moved = false;
  let activePointerId: number | null = null;
  let captureCard: HTMLElement | null = null;
  let cardRects = new Map<HTMLElement, DOMRect>();

  const cardOf = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const galleryCard = target.closest<HTMLElement>(".col-gallery-card");
    if (!galleryCard?.dataset.colId || !galleryCard.closest(".col-gallery-grid")) return null;
    if (target.closest("button") || target.closest(".col-card-actions")) return null;
    return galleryCard;
  };

  document.addEventListener("pointerdown", (e) => {
    // A second finger during an active drag must not steal the drag.
    if (dragging) return;
    if (collectionClickResetTimer) {
      window.clearTimeout(collectionClickResetTimer);
      collectionClickResetTimer = 0;
    }
    if (e.button !== 0) return;
    const galleryCard = cardOf(e.target);
    if (!galleryCard) return;
    const container = galleryCard.parentElement;
    if (!container || container.querySelectorAll(".col-gallery-card").length < 2) return;
    collectionDragged = false;
    draggedEl = galleryCard;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    moved = false;
    activePointerId = e.pointerId;
    cardRects = new Map();
  });

  document.addEventListener("pointermove", (e) => {
    if (!draggedEl || !dragging) return;
    if (activePointerId === null || e.pointerId !== activePointerId) return;
    const container = draggedEl.parentElement;
    if (!container) return;
    const cards = [...container.querySelectorAll<HTMLElement>(".col-gallery-card")];
    if (cards.length < 2) return;
    if (!moved) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      moved = true;
      collectionDragged = true;
      draggedEl.classList.add("col-card-dragging");
      // Capture only once the drag threshold passes so a plain press/release
      // with tiny drift still reaches the card as a normal click.
      captureCard = draggedEl;
      if (typeof draggedEl.setPointerCapture === "function") {
        try {
          draggedEl.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic pointer events in tests have no active pointer to capture.
        }
      }
      // Measure once at drag start; each reorder refreshes the cached rects
      // from its own post-insert layout pass instead of reading every card on
      // every pointermove pixel.
      cardRects = measureGalleryCards(cards);
    }
    e.preventDefault();
    for (const other of cards) {
      if (other === draggedEl) continue;
      const rect = cardRects.get(other);
      if (!rect) continue;
      if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const isAfter = e.clientX > rect.left + rect.width / 2;
        const target = isAfter ? other.nextElementSibling : other;
        if (draggedEl.nextElementSibling !== target && target !== draggedEl) {
          cardRects = slideGalleryCards(container, draggedEl, target);
        }
        break;
      }
    }
  });

  const releaseCapture = (): void => {
    const pointerId = activePointerId;
    const capture = captureCard;
    activePointerId = null;
    captureCard = null;
    if (pointerId === null || !capture) return;
    if (typeof capture.releasePointerCapture === "function") {
      try {
        capture.releasePointerCapture(pointerId);
      } catch {
        // Capture may already have been released implicitly on pointerup.
      }
    }
  };

  const finish = (): void => {
    releaseCapture();
    if (!draggedEl || !dragging) return;
    draggedEl.classList.remove("col-card-dragging");
    const didMove = moved;
    const container = draggedEl.parentElement;
    draggedEl = null;
    dragging = false;
    moved = false;
    cardRects = new Map();
    if (!didMove || !container) return;
    const ids = [...container.querySelectorAll<HTMLElement>(".col-gallery-card")]
      .map((el) => el.dataset.colId)
      .filter((id): id is string => Boolean(id));
    void persistCollectionOrder(ids);
    if (collectionClickResetTimer) window.clearTimeout(collectionClickResetTimer);
    collectionClickResetTimer = window.setTimeout(() => {
      collectionClickResetTimer = 0;
      if (!dragging) collectionDragged = false;
    }, 0);
  };

  const finishFor = (event: PointerEvent): void => {
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    finish();
  };

  document.addEventListener("pointerup", finishFor);
  document.addEventListener("pointercancel", finishFor);
  window.addEventListener("blur", finish);
}

function measureGalleryCards(cards: HTMLElement[]): Map<HTMLElement, DOMRect> {
  return new Map(cards.map((el) => [el, el.getBoundingClientRect()]));
}

/** Slide gallery grid cards into their new order with a 2D FLIP animation. */
function slideGalleryCards(
  grid: HTMLElement,
  dragged: HTMLElement,
  before: Element | null,
): Map<HTMLElement, DOMRect> {
  const cards = [...grid.querySelectorAll<HTMLElement>(".col-gallery-card")];
  // Cancel any in-flight FLIP transforms before measuring the new layout.
  for (const el of cards) cancelFlip(el);
  const from = new Map(cards.map((el) => {
    const r = el.getBoundingClientRect();
    return [el, { x: r.left, y: r.top }];
  }));
  const reduce = typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  grid.insertBefore(dragged, before);
  const next = new Map<HTMLElement, DOMRect>();
  for (const el of cards) {
    const curr = el.getBoundingClientRect();
    next.set(el, curr);
    if (reduce) continue;
    const prev = from.get(el);
    if (!prev) continue;
    const dx = prev.x - curr.left;
    const dy = prev.y - curr.top;
    if (dx === 0 && dy === 0) continue;
    animateFlip(el, dx, dy, 160);
  }
  return next;
}

export async function persistCollectionOrder(ids: string[]): Promise<void> {
  const byId = new Map(S.epicCollections.map((c) => [c.id, c]));
  const ordered = ids.flatMap((id) => {
    const col = byId.get(id);
    if (!col) return [];
    byId.delete(id);
    return [col];
  });
  // Keep collections that arrived while the drag was in flight instead of
  // dropping them; the backend appends unknown ids the same way. The pinned
  // chip order is the player's own and stays untouched by a gallery reorder.
  ordered.push(...byId.values());
  S.epicCollections = ordered;
  const orderedIds = ordered.map((col) => col.id);
  S.libraryDataRev++;
  refreshCollectionRailInPlace();
  try {
    await epicReorderCollections(orderedIds);
  } catch (err) {
    toast(String(err));
  }
}
