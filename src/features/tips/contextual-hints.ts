/**
 * One-time contextual hints.
 *
 * The tips page is the reference; these are the two things a player will not
 * discover from a label: the game-card context menu and the download settings.
 * Each hint asks once and leaves the page as soon as it is answered.
 */

import { TIP_HINT_PREFIX } from "../../core/constants";
import { icon } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

/** True once the player dismissed or followed this hint. */
export function tipHintSeen(id: string): boolean {
  return localStorage.getItem(TIP_HINT_PREFIX + id) === "true";
}

/** Remember the answer so the hint does not return on every visit. */
export function markTipSeen(id: string): void {
  if (!id) return;
  try {
    localStorage.setItem(TIP_HINT_PREFIX + id, "true");
  } catch {
    /* private mode */
  }
}

/**
 * A quiet inline hint. `body` is already translated by the caller so the
 * locale check sees the literal key next to the page it belongs to.
 */
export function contextHintHtml(id: string, body: string): string {
  return `
    <section class="tip-hint" data-tip-hint="${esc(id)}">
      <span class="tip-hint-icon" aria-hidden="true">${icon("info", 15)}</span>
      <p class="tip-hint-text">${esc(body)}</p>
      <button type="button" class="tip-hint-link" data-act="tip-hint-open" data-tip="${esc(id)}">${esc(t("tips.title"))}</button>
      <button type="button" class="tip-hint-close" data-act="tip-hint-dismiss" data-tip="${esc(id)}" title="${esc(t("common.close"))}" aria-label="${esc(t("common.close"))}">${icon("x", 13)}</button>
    </section>`;
}
