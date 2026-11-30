/**
 * The Windows service warning shared by the Xbox account card and the Xbox
 * achievements tab. The check is read-only; the button only opens Services.
 */

import { icon } from "../../core/icons";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";

/** The warning box, or an empty string when the service is healthy. */
export function xboxServiceNotice(): string {
  const service = S.xboxService;
  if (!service?.supported || !service.needsAttention) return "";
  return `<div class="xbox-service-note">
    <span class="xbox-service-note-icon">${icon("alert-triangle", 15)}</span>
    <div class="xbox-service-note-copy">
      <strong>${t("xbox.serviceTitle")}</strong>
      <p>${t("xbox.serviceBody", { service: esc(service.displayName) })}</p>
    </div>
    <button class="btn ghost small" data-act="xbox-open-services">${icon("external", 13)} ${t("xbox.serviceOpen")}</button>
  </div>`;
}
