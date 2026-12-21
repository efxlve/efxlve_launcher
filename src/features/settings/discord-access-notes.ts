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

/** Busy indicator, restart reminder, connection test button and inline error with Repair. */
export function renderDiscordAccessNotices(): string {
  const repairButton = S.discordAccessActive
    ? ""
    : ` <button type="button" class="btn ghost small" data-act="repair-discord-access"${S.discordAccessBusy ? " disabled" : ""}>${icon("download", 12)} <span>${esc(t("settings.discordAccessRepair"))}</span></button>`;
  const retestAction = S.discordAccessEnabled && !S.discordAccessError && !S.discordAccessBusy
    ? `<div class="settings-note-actions"><button type="button" class="btn ghost small" data-act="reprobe-discord-access">${icon("refresh", 12)} <span>${esc(t("settings.discordAccessRetest"))}</span></button></div>`
    : "";
  return (
    (S.discordAccessBusy
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessTesting"))}</div>`
      : "") +
    (!S.discordAccessBusy && S.discordAccessEnabled !== S.discordAccessActive
      ? `<div class="settings-note-warn">${esc(t("settings.discordAccessRestart"))}</div>`
      : "") +
    (S.discordAccessEnabled && S.discordAccessError
      ? `<div class="settings-note-warn">${esc(formatDiscordAccessError(S.discordAccessError))}${repairButton}</div>`
      : "") +
    retestAction
  );
}
