/**
 * Toast notification helper.
 *
 * Renders a short-lived message into the `#toasts` container. Errors stay a
 * little longer than confirmations and are capped at three visible entries so
 * a burst of failures cannot flood the screen. A click dismisses early.
 */

import { localizeMessage, t } from "../i18n";

function toastContainer(): HTMLElement | null {
  return document.getElementById("toasts");
}

export interface ProgressToast {
  update(message: string): void;
  close(): void;
}

/**
 * A toast with no timer, for work whose length is not known. The caller updates
 * the text and closes it when the work finishes; a click dismisses it early.
 */
export function progressToast(msg: string): ProgressToast {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = localizeMessage(msg);
  el.addEventListener("click", () => el.remove());
  toastContainer()?.appendChild(el);
  return {
    update(message: string) {
      el.textContent = localizeMessage(message);
    },
    close() {
      el.remove();
    },
  };
}

/** Show a toast. `kind` selects the visual state (ok/err/neutral). */
export function toast(msg: string, kind: "ok" | "err" | "" = ""): void {
  // A dead Ubisoft session is a persistent state, not a failed action: the
  // Accounts and Integrations rows report it once. Repeating it as a toast on
  // every Ubisoft game page is noise the player cannot act on there.
  if (msg.startsWith("@t:accounts.ubiSessionConflict") || msg === t("accounts.ubiSessionConflict")) return;
  const host = toastContainer();
  if (!host) return;
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = localizeMessage(msg);
  const life = kind === "err" ? 6000 : 3500;
  const timer = window.setTimeout(() => el.remove(), life);
  el.addEventListener("click", () => {
    window.clearTimeout(timer);
    el.remove();
  });
  host.appendChild(el);
  if (kind === "err") {
    const errs = host.querySelectorAll(".toast.err");
    while (errs.length > 3) errs[0]?.remove();
  }
}
