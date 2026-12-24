/**
 * Changelog modal view.
 *
 * Entries carry locale keys instead of their own text, so release notes follow
 * every launcher language. The 1.0 release starts a fresh history: the previous
 * beta entries were retired with the beta itself.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DISCORD_INVITE_URL, isTauri } from "../../core/constants";
import { changelogRoot } from "../../core/dom";
import { icon } from "../../core/icons";
import { overlayThemeStyle } from "../../core/overlay-theme";
import { S } from "../../core/state";
import { esc } from "../../core/utils";
import { t } from "../../i18n";
import { embeddedContentShown, holdStoreOverlay, releaseStoreOverlay } from "../store/store-view";

export interface ChangelogRelease {
  version: string;
  date: string;
  /** Keys are translated at render time, so one list serves all 16 languages. */
  items?: string[];
  added?: string[];
  improved?: string[];
  fixed?: string[];
}

const GITHUB_ISSUES_URL = "https://github.com/efxlve/efxlve_launcher/issues";
const CONTACT_EMAIL_URL = "mailto:hi@efxlve.com";

export const CHANGELOG_DATA: ChangelogRelease[] = [
  {
    version: "1.0.15",
    date: "2026-12-24",
    improved: [
      "changelog.release115.improved1",
      "changelog.release115.improved2",
    ],
    fixed: [
      "changelog.release115.fixed1",
      "changelog.release115.fixed2",
      "changelog.release115.fixed3",
    ],
  },
  {
    version: "1.0.14",
    date: "2026-12-21",
    added: ["changelog.release114.added1"],
    improved: ["changelog.release114.improved1"],
    fixed: [
      "changelog.release114.fixed1",
      "changelog.release114.fixed2",
      "changelog.release114.fixed3",
    ],
  },
  {
    version: "1.0.13",
    date: "2026-12-21",
    added: [
      "changelog.release113.added1",
      "changelog.release113.added2",
      "changelog.release113.added3",
      "changelog.release113.added4",
    ],
    fixed: ["changelog.release113.fixed1"],
  },
  {
    version: "1.0.12",
    date: "2026-12-19",
    fixed: [
      "changelog.release112.fixed1",
      "changelog.release112.fixed2",
    ],
  },
  {
    version: "1.0.11",
    date: "2026-12-19",
    fixed: [
      "changelog.release111.fixed1",
      "changelog.release111.fixed2",
      "changelog.release111.fixed3",
      "changelog.release111.fixed4",
    ],
  },
  {
    version: "1.0.10",
    date: "2026-12-19",
    added: ["changelog.release110.added1"],
    fixed: [
      "changelog.release110.fixed1",
      "changelog.release110.fixed2",
      "changelog.release110.fixed3",
    ],
  },
  {
    version: "1.0.9",
    date: "2026-12-18",
    added: [
      "changelog.release109.added1",
      "changelog.release109.added2",
    ],
    improved: ["changelog.release109.improved1"],
    fixed: [
      "changelog.release109.fixed1",
      "changelog.release109.fixed2",
    ],
  },
  {
    version: "1.0.8",
    date: "2026-12-15",
    added: [
      "changelog.release108.added1",
      "changelog.release108.added2",
    ],
    improved: [
      "changelog.release108.improved1",
      "changelog.release108.improved2",
    ],
    fixed: ["changelog.release108.fixed1"],
  },
  {
    version: "1.0.7",
    date: "2026-12-14",
    added: [
      "changelog.release107.added1",
      "changelog.release107.added2",
    ],
    improved: [
      "changelog.release107.improved1",
      "changelog.release107.improved2",
    ],
    fixed: ["changelog.release107.fixed1"],
  },
  {
    version: "1.0.6",
    date: "2026-12-09",
    fixed: [
      "changelog.release106.fixed1",
      "changelog.release106.fixed2",
    ],
  },
  {
    version: "1.0.5",
    date: "2026-12-08",
    added: [
      "changelog.release105.added1",
      "changelog.release105.added2",
    ],
    fixed: [
      "changelog.release105.fixed1",
      "changelog.release105.fixed2",
      "changelog.release105.fixed3",
    ],
  },
  {
    version: "1.0.4",
    date: "2026-12-07",
    added: [
      "changelog.release104.added1",
      "changelog.release104.added2",
    ],
    improved: ["changelog.release104.improved1"],
    fixed: [
      "changelog.release104.fixed1",
      "changelog.release104.fixed2",
    ],
  },
  {
    version: "1.0.3",
    date: "2026-12-06",
    added: ["changelog.release103.added1"],
    improved: ["changelog.release103.improved1"],
    fixed: [
      "changelog.release103.fixed1",
      "changelog.release103.fixed2",
    ],
  },
  {
    version: "1.0.2",
    date: "2026-12-05",
    fixed: [
      "changelog.release102.fixed1",
      "changelog.release102.fixed2",
    ],
  },
  {
    version: "1.0.1",
    date: "2026-12-04",
    added: ["changelog.release101.added1"],
    improved: ["changelog.release101.improved1"],
    fixed: [
      "changelog.release101.fixed1",
      "changelog.release101.fixed2",
    ],
  },
  {
    version: "1.0.0",
    date: "2026-12-03",
    added: [
      "changelog.release100.added1",
      "changelog.release100.added2",
    ],
    improved: ["changelog.release100.improved1"],
    fixed: ["changelog.release100.fixed1"],
  },
];

function renderGroup(title: string | undefined, keys: string[] | undefined): string {
  if (!keys || keys.length === 0) return "";
  return `
    <div class="changelog-group">
      ${title ? `<span class="changelog-group-label">${esc(title)}</span>` : ""}
      <ul class="changelog-list">
        ${keys.map((key) => `<li>${esc(t(key))}</li>`).join("")}
      </ul>
    </div>`;
}

/**
 * The storefront and the Spotify page are native children: there the card goes
 * into the same child host the notifications dropdown uses, so the page stays
 * visible behind it. Everywhere else the plain in-page modal is used.
 */
export function openChangelogModal(): void {
  if (embeddedContentShown()) {
    void presentChangelogOverlay();
    return;
  }
  void holdStoreOverlay("changelog");
  renderChangelogModal();
}

export function closeChangelogModal(): void {
  if (changelogRoot) changelogRoot.innerHTML = "";
  if (changelogOverlayOn) {
    changelogOverlayOn = false;
    // The host is shared with the notifications dropdown.
    if (isTauri) void invoke("hide_notif_overlay").catch(() => undefined);
  }
  releaseStoreOverlay("changelog");
}

/** True while the card floats in the child host instead of the DOM. */
let changelogOverlayOn = false;

/** Sizes the host to the card and centers it over the embedded page. */
async function presentChangelogOverlay(): Promise<void> {
  if (!isTauri) {
    void holdStoreOverlay("changelog");
    renderChangelogModal();
    return;
  }

  // Measure the real card first: the host is sized to it and carries the same
  // stylesheet, so both render at the same size.
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:-4000px;top:0;width:720px;visibility:hidden;";
  holder.innerHTML = changelogModalHtml();
  document.body.appendChild(holder);
  const card = holder.querySelector<HTMLElement>(".changelog-dialog");
  const width = Math.min(card?.offsetWidth ?? 640, window.innerWidth - 16);
  const height = Math.min(card?.offsetHeight ?? 640, Math.round(window.innerHeight * 0.9));
  holder.remove();

  // Centered on the launcher window, exactly where the in-page modal sits.
  const x = Math.max(8, Math.round((window.innerWidth - width) / 2));
  const y = Math.max(8, Math.round((window.innerHeight - height) / 2));
  changelogOverlayOn = true;
  try {
    await invoke("show_notif_overlay", {
      x,
      y,
      width,
      height,
      html: overlayThemeStyle() + changelogModalHtml(),
    });
  } catch {
    // No child host available: fall back to the in-page modal.
    changelogOverlayOn = false;
    void holdStoreOverlay("changelog");
    renderChangelogModal();
  }
}

/** Clicking the page behind the card closes it, like any modal. */
if (isTauri) {
  void listen<{ act?: string; id?: string }>("notif-overlay-act", (event) => {
    const act = event.payload?.act;
    const id = event.payload?.id;
    if (act === "overlay-close" && changelogOverlayOn) {
      closeChangelogModal();
    } else if (act === "open-external-url" && changelogOverlayOn && id) {
      // The child host carries the URL in `data-id`; data attributes are not
      // sent across the overlay event.
      void openUrl(id).catch(() => undefined);
    }
  });
}

/** The card markup: one source for the DOM modal and the child host. */
function changelogModalHtml(): string {
  const currentVersion = S.appVersion || "1.0.0";

  const releasesHtml = CHANGELOG_DATA.map((rel) => {
    // "This version" belongs to the running build only. Marking the newest
    // changelog row as well made the modal claim two current versions while an
    // update was waiting in the bell.
    const isCurrent = rel.version === currentVersion;
    return `
      <div class="changelog-release">
        <div class="changelog-rel-header">
          <div class="changelog-rel-title">
            <span class="changelog-ver">v${esc(rel.version)}</span>
            ${isCurrent ? `<span class="changelog-tag current">${esc(t("changelog.current"))}</span>` : ""}
          </div>
          <span class="changelog-date">${esc(rel.date)}</span>
        </div>
        ${renderGroup(undefined, rel.items)}
        ${renderGroup(t("changelog.added"), rel.added)}
        ${renderGroup(t("changelog.improved"), rel.improved)}
        ${renderGroup(t("changelog.fixed"), rel.fixed)}
      </div>`;
  }).join("");

  return `
    <div class="modal-backdrop changelog-backdrop" data-act="changelog-backdrop">
      <div class="modal-box changelog-dialog" role="dialog" aria-modal="true" data-changelog-dialog>
        <div class="changelog-head">
          <div class="changelog-head-text">
            <h2>${esc(t("changelog.title"))}</h2>
            <div class="changelog-head-links">
              <button type="button" class="changelog-head-link" data-act="open-external-url" data-url="${GITHUB_ISSUES_URL}" data-id="${GITHUB_ISSUES_URL}" title="${esc(t("settings.feedbackOpen"))}" aria-label="${esc(t("settings.feedbackOpen"))}">
                ${icon("github", 15)}
              </button>
              <button type="button" class="changelog-head-link" data-act="open-external-url" data-url="${DISCORD_INVITE_URL}" data-id="${DISCORD_INVITE_URL}" title="${esc(t("settings.aboutDiscord"))}" aria-label="${esc(t("settings.aboutDiscord"))}">
                ${icon("discord", 15)}
              </button>
              <button type="button" class="changelog-head-link" data-act="open-external-url" data-url="${CONTACT_EMAIL_URL}" data-id="${CONTACT_EMAIL_URL}" title="${esc(t("settings.aboutEmail"))}" aria-label="${esc(t("settings.aboutEmail"))}">
                ${icon("mail", 15)}
              </button>
            </div>
          </div>
          <button type="button" class="col-modal-close" data-act="close-changelog-modal" title="${esc(t("common.close"))}">
            ${icon("x", 16)}
          </button>
        </div>
        <div class="changelog-body">
          ${releasesHtml}
        </div>
      </div>
    </div>`;
}

export function renderChangelogModal(): void {
  if (!changelogRoot) return;
  changelogRoot.innerHTML = changelogModalHtml();
}
