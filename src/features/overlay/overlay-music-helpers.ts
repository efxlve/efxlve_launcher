/**
 * Pure presentation helpers shared across the overlay music modules.
 *
 * Leaf module: zero mutable state, never imports another overlay-music file.
 */

import type { MediaSource } from "../../core/page-visibility";
import { t } from "../../i18n";

export function sourceLabel(source: MediaSource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "ytmusic") return t("music.youtubeMusic");
  return t("music.youtube");
}

export function sourceIcon(source: MediaSource): "spotify" | "youtube-music" | "youtube" {
  if (source === "spotify") return "spotify";
  if (source === "ytmusic") return "youtube-music";
  return "youtube";
}

/** Shimmering rows while a library pane loads. */
export function skeletonHtml(): string {
  return `<div class="ov-sp-skeleton">${Array.from(
    { length: 5 },
    (_, index) => `
    <div class="ov-sp-skel-row">
      <span class="ov-sp-skel-art"></span>
      <span class="ov-sp-skel-lines">
        <span class="ov-sp-skel-line" style="width:${72 - index * 9}%"></span>
        <span class="ov-sp-skel-line short" style="width:${38 - index * 4}%"></span>
      </span>
    </div>`,
  ).join("")}</div>`;
}
