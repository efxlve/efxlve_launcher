/**
 * First-run welcome panel for an empty library.
 *
 * It replaces the plain "connect an account" empty state only while no store
 * account is connected and no game exists. Skipping it restores that empty
 * state and is remembered on this machine; there is no second variant of the
 * library page to keep in sync.
 */

import { START_PANEL_SKIPPED_KEY } from "../../core/constants";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { storeLogo } from "../store/store-logos";

/** True once the user chose "Skip for now". */
export function startPanelSkipped(): boolean {
  return localStorage.getItem(START_PANEL_SKIPPED_KEY) === "true";
}

/** Remember the skip so the welcome panel does not return on every boot. */
export function skipStartPanel(): void {
  localStorage.setItem(START_PANEL_SKIPPED_KEY, "true");
}

/** One store mark with its name, used inside the account card. */
function storeChip(id: string, name: string): string {
  return `
    <div class="start-store">
      ${storeLogo(id, 32, "start-store-logo", name)}
      <span class="start-store-name">${esc(name)}</span>
    </div>`;
}

/**
 * The welcome block. Every action is an existing launcher command, so the panel
 * adds no new navigation or backend surface of its own.
 */
export function startPanelHtml(): string {
  return `
    <section class="start-panel" aria-labelledby="start-panel-title">
      <div class="start-copy">
        <h2 id="start-panel-title" class="start-title">${esc(t("start.title"))}</h2>
        <p class="start-sub">${esc(t("start.sub"))}</p>
        <div class="start-alts">
          <button type="button" class="start-link" data-act="import-custom-games-folder">${esc(t("start.customFolderBtn"))}</button>
          <button type="button" class="start-link" data-act="open-store">${esc(t("start.storeBtn"))}</button>
          <button type="button" class="start-link" data-view="tips">${esc(t("start.tipsBtn"))}</button>
        </div>
      </div>
      <aside class="start-connect" aria-labelledby="start-connect-title">
        <div class="start-connect-title" id="start-connect-title">${esc(t("start.connectTitle"))}</div>
        <div class="start-stores">
          ${storeChip("epic", "Epic")}
          ${storeChip("gog", "GOG")}
          ${storeChip("luna", "Amazon")}
        </div>
        <button type="button" class="btn primary lg full" data-view="accounts">${esc(t("start.accountBtn"))}</button>
      </aside>
      <div class="start-foot">
        <p class="start-hint">${esc(t("start.addOneHint"))}</p>
        <button type="button" class="start-skip" data-act="start-skip">${esc(t("start.skip"))}</button>
      </div>
    </section>`;
}
