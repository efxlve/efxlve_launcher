/**
 * Hold-and-drag reorder for gallery cards in the collections overview.
 *
 * Kept apart from `library-view.ts` with its own pointer lifecycle; a moved
 * pointer must not also select the collection, so the follow-up click is
 * consumed.
 */

import { reorderPinnedCollections } from "../../core/collection-pins";
import { S } from "../../core/state";
import { toast } from "../../core/toast";
import { epicReorderCollections } from "../../epic";
import { refreshCollectionRailInPlace } from "../collections/collections-rail";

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

  const cardOf = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const galleryCard = target.closest<HTMLElement>(".col-gallery-card");
    if (!galleryCard?.dataset.colId || !galleryCard.closest(".col-gallery-grid")) return null;
    if (target.closest("button") || target.closest(".col-card-actions")) return null;
    return galleryCard;
  };

  document.addEventListener("pointerdown", (e) => {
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
  });

  document.addEventListener("pointermove", (e) => {
    if (!draggedEl || !dragging) return;
    const container = draggedEl.parentElement;
    if (!container) return;
    const cards = [...container.querySelectorAll<HTMLElement>(".col-gallery-card")];
    if (cards.length < 2) return;
    if (!moved) {
      if (Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
      moved = true;
      collectionDragged = true;
      draggedEl.classList.add("col-card-dragging");
    }
    e.preventDefault();
    for (const other of cards) {
      if (other === draggedEl) continue;
      const rect = other.getBoundingClientRect();
      if (e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const isAfter = e.clientX > rect.left + rect.width / 2;
        const target = isAfter ? other.nextElementSibling : other;
        if (draggedEl.nextElementSibling !== target && target !== draggedEl) {
          slideGalleryCards(container, draggedEl, target);
        }
        break;
      }
    }
  });

  const finish = (): void => {
    if (!draggedEl || !dragging) return;
    draggedEl.classList.remove("col-card-dragging");
    const didMove = moved;
    const container = draggedEl.parentElement;
    draggedEl = null;
    dragging = false;
    moved = false;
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

  document.addEventListener("pointerup", finish);
  document.addEventListener("pointercancel", finish);
  window.addEventListener("blur", finish);
}

/** Slide gallery grid cards into their new order with a 2D FLIP animation. */
function slideGalleryCards(grid: HTMLElement, dragged: HTMLElement, before: Element | null): void {
  const cards = [...grid.querySelectorAll<HTMLElement>(".col-gallery-card")];
  // Cancel any in-flight FLIP transforms before measuring the new layout.
  for (const el of cards) {
    el.style.transition = "none";
    el.style.transform = "";
  }
  const from = new Map(cards.map((el) => {
    const r = el.getBoundingClientRect();
    return [el, { x: r.left, y: r.top }];
  }));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  grid.insertBefore(dragged, before);
  if (reduce) return;
  for (const el of cards) {
    const prev = from.get(el);
    if (!prev) continue;
    const curr = el.getBoundingClientRect();
    const dx = prev.x - curr.x;
    const dy = prev.y - curr.y;
    if (dx === 0 && dy === 0) continue;
    el.style.transition = "none";
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      el.style.transition = "transform 160ms cubic-bezier(0.2, 0, 0, 1)";
      el.style.transform = "";
      el.addEventListener("transitionend", () => {
        el.style.transition = "";
      }, { once: true });
    });
  }
}

export async function persistCollectionOrder(ids: string[]): Promise<void> {
  const byId = new Map(S.epicCollections.map((c) => [c.id, c]));
  S.epicCollections = ids.flatMap((id) => {
    const col = byId.get(id);
    return col ? [col] : [];
  });
  reorderPinnedCollections(ids);
  S.libraryDataRev++;
  refreshCollectionRailInPlace();
  try {
    await epicReorderCollections(ids);
  } catch (err) {
    toast(String(err));
  }
}
