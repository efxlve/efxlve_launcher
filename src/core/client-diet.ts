/**
 * Store clients the launcher found running, read out in the page header.
 *
 * This is the visible half of the client diet. A launch hands a game to its
 * store client, and the header says which clients are still up, so a session
 * never leaves one running unseen. The readout is read-only: the launcher
 * closes a client only when its own launch started it.
 *
 * A process scan is not a paint-time cost, so the answer is cached for 15 s and
 * a failed read keeps the previous one instead of turning the header into an
 * error surface.
 */

import { companionRunningClients } from "../companion";
import { t } from "../i18n";

const LABELS: Record<string, string> = {
  ubisoft: "Ubisoft Connect",
  ea: "EA App",
  battlenet: "Battle.net",
  epic: "Epic Games",
  gog: "GOG Galaxy",
  riot: "Riot Client",
  amazon: "Amazon Games",
};

const REFRESH_MS = 15_000;
const SHOWN_NAMES = 2;

let cached: string[] | null = null;
let lastRead = 0;
let reading = false;
let wired = false;

/** The first answer must arrive before the header claims anything. */
function wire(): void {
  if (wired) return;
  wired = true;
  // Coming back to the launcher after a launch is the moment the readout
  // changes most, so a focus read beats the cache.
  window.addEventListener("focus", () => {
    lastRead = 0;
    const el = document.getElementById("page-clients");
    if (el && !el.hidden) paintClientDiet(true);
  });
}

/** Up to two brand names, plus how many the label left out. */
export function clientDietNames(keys: string[]): { shown: string; rest: number } {
  const names = keys.map((key) => LABELS[key] ?? key);
  return { shown: names.slice(0, SHOWN_NAMES).join(", "), rest: Math.max(0, names.length - SHOWN_NAMES) };
}

export function clientDietLabel(keys: string[]): string {
  if (keys.length === 0) return t("lib.noClient");
  const { shown, rest } = clientDietNames(keys);
  return rest > 0 ? `${shown} +${rest}` : shown;
}

function paint(keys: string[] | null): void {
  const el = document.getElementById("page-clients");
  if (!el || keys === null) return;
  const label = clientDietLabel(keys);
  if (el.textContent !== label) el.textContent = label;
  const title = keys.length ? t("lib.clientsOpen") : "";
  if (el.title !== title) el.title = title;
  el.classList.toggle("is-idle", keys.length === 0);
}

/**
 * Paint the header readout. `visible` follows the game counter, so the badge
 * only appears on the library and never over a modal.
 */
export function paintClientDiet(visible: boolean): void {
  const el = document.getElementById("page-clients");
  if (!el) return;
  wire();
  if (!visible) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  paint(cached);
  const fresh = Date.now() - lastRead < REFRESH_MS;
  if (fresh || reading) return;
  reading = true;
  companionRunningClients()
    .then((keys) => {
      cached = keys;
    })
    .catch(() => {
      // Keep the last answer; the header is not an error surface.
    })
    .finally(() => {
      lastRead = Date.now();
      reading = false;
      const current = document.getElementById("page-clients");
      if (current && !current.hidden) paint(cached);
    });
}
