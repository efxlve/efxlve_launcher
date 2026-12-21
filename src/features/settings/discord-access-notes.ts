/**
 * Warning blocks under Settings → Social → Discord access.
 *
 * Backend failures arrive as complete localized sentences (`@t:` descriptors);
 * raw/legacy strings still use the short "could not start" wrapper. The
 * restart reminder waits until any download/verification has finished.
 */

import { icon } from "../../core/icons";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { localizeMessage, t } from "../../i18n";

/** Formats the Discord access warning line for the Social settings row. */
export function formatDiscordAccessError(raw: string): string {
  if (!raw) return "";
  return raw.startsWith("@t:")
    ? localizeMessage(raw)
    : t("settings.discordAccessError").replace("{0}", raw);
}

/** Busy indicator, restart reminder with Restart button, connection test and inline error with Repair. */
export function renderDiscordAccessNotices(): string {
  const needsRestart = !S.discordAccessBusy && S.discordAccessEnabled !== S.discordAccessActive;
  const repairButton = S.discordAccessActive
    ? ""
    : ` <button type="button" class="btn ghost small" data-act="repair-discord-access"${S.discordAccessBusy ? " disabled" : ""}>${icon("download", 12)} <span>${esc(t("settings.discordAccessRepair"))}</span></button>`;
  const actions: string[] = [];
  if (needsRestart) {
    const tone = S.discordAccessError ? "ghost" : "primary";
    actions.push(
      `<button type="button" class="btn ${tone} small" data-act="restart-launcher">${icon("refresh", 12)} <span>${esc(t("settings.discordAccessRestartBtn"))}</span></button>`,
    );
  }
  if (S.discordAccessEnabled && !S.discordAccessError && !S.discordAccessBusy) {
    actions.push(
      `<button type="button" class="btn ghost small" data-act="reprobe-discord-access">${icon("wifi", 12)} <span>${esc(t("settings.discordAccessRetest"))}</span></button>`,
    );
  }
  const actionRow = actions.length > 0
    ? `<div class="settings-note-actions">${actions.join("")}</div>`
    : "";
  return (
    (S.discordAccessBusy
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessTesting"))}</div>`
      : "") +
    (needsRestart
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessRestart"))}</div>`
      : "") +
    (S.discordAccessEnabled && S.discordAccessError
      ? `<div class="settings-note-warn">${esc(formatDiscordAccessError(S.discordAccessError))}${repairButton}</div>`
      : "") +
    actionRow
  );
}
