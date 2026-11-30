/**
 * First-run welcome panel for an empty library.
 *
 * It replaces the plain "connect an account" empty state only while no store
 * account is connected and no game exists. Skipping it restores that empty
 * state and is remembered on this machine; there is no second variant of the
 * library page to keep in sync.
 */

import { START_PANEL_SKIPPED_KEY } from "../../core/constants";
import { icon, type IconName } from "../../core/icons";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

/** True once the user chose "Skip for now". */
export function startPanelSkipped(): boolean {
  return localStorage.getItem(START_PANEL_SKIPPED_KEY) === "true";
}

/** Remember the skip so the welcome panel does not return on every boot. */
export function skipStartPanel(): void {
  localStorage.setItem(START_PANEL_SKIPPED_KEY, "true");
}

/** One explanation row: icon, title, sentence and the actions for it. */
function actionRow(
  iconName: IconName,
  title: string,
  desc: string,
  actions: string,
): string {
  return `
    <div class="start-row">
      <span class="start-row-icon" aria-hidden="true">${icon(iconName, 16)}</span>
      <div class="start-row-main">
        <div class="start-row-title">${esc(title)}</div>
        <div class="start-row-desc">${esc(desc)}</div>
      </div>
      <div class="start-row-actions">${actions}</div>
    </div>`;
}

/**
 * The welcome card. Every action is an existing launcher command, so the panel
 * adds no new navigation or backend surface of its own.
 */
export function startPanelHtml(): string {
  return `
    <section class="start-panel" aria-labelledby="start-panel-title">
      <div class="start-head">
        <span class="start-mark" aria-hidden="true">${icon("sparkles", 24)}</span>
        <div class="start-head-text">
          <h2 id="start-panel-title">${esc(t("start.title"))}</h2>
          <p>${esc(t("start.sub"))}</p>
        </div>
      </div>
      <div class="start-list">
        ${actionRow(
          "user",
          t("start.accountTitle"),
          t("start.accountDesc"),
          `<button type="button" class="btn primary small" data-view="accounts">${esc(t("start.accountBtn"))}</button>`,
        )}
        ${actionRow(
          "folder",
          t("start.customTitle"),
          t("start.customDesc"),
          `<button type="button" class="btn ghost small" data-act="import-custom-games-folder">${esc(t("start.customFolderBtn"))}</button>
           <button type="button" class="btn ghost small" data-act="open-add-custom-game-modal">${esc(t("start.customOneBtn"))}</button>`,
        )}
        ${actionRow(
          "store",
          t("start.storeTitle"),
          t("start.storeDesc"),
          `<button type="button" class="btn ghost small" data-act="open-store">${esc(t("start.storeBtn"))}</button>`,
        )}
      </div>
      <div class="start-foot">
        <p class="start-hint">${icon("info", 14)}<span>${esc(t("start.gamePageHint"))}</span></p>
        <button type="button" class="start-skip" data-act="start-skip">${esc(t("start.skip"))}</button>
      </div>
    </section>`;
}
