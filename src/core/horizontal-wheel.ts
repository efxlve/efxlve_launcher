/**
 * Vertical wheel scrolls a horizontal tab strip when it overflows. The
 * non-passive listener lives on the strip itself, never on document: one
 * document-level non-passive wheel listener disables compositor scrolling for
 * the whole window.
 */

const horizontalWheelWired = new WeakSet<HTMLElement>();

export function wireHorizontalWheelStrip(bar: HTMLElement): void {
  if (horizontalWheelWired.has(bar)) return;
  horizontalWheelWired.add(bar);
  bar.addEventListener("wheel", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest(".col-dropdown-menu")) return;
    if (e.deltaY !== 0 && bar.scrollWidth > bar.clientWidth) {
      e.preventDefault();
      bar.scrollLeft += e.deltaY;
    }
  }, { passive: false });
}

export function wireHorizontalWheelStrips(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>(".gp-tabs, .lib-filters").forEach(wireHorizontalWheelStrip);
}
