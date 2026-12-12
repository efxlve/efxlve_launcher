/**
 * Pure presentation helpers shared across the overlay music modules.
 *
 * Leaf module: zero mutable state, never imports another overlay-music file.
 */

import { appFor, appLabel, type AnyWebAppId } from "../../core/apps";
import type { IconName } from "../../core/icons";
import type { MediaSource } from "../../core/page-visibility";
import { t } from "../../i18n";

/** Every source the overlay media card can show. */
export type OverlaySource = MediaSource | AnyWebAppId;

export function sourceLabel(source: OverlaySource): string {
  if (source === "spotify") return t("overlay.tabSpotify");
  if (source === "ytmusic") return t("music.youtubeMusic");
  if (source === "youtube") return t("music.youtube");
  if (source === "applemusic") return t("apps.appleMusic");
  if (source === "twitch") return t("apps.twitch");
  if (source === "kick") return t("apps.kick");
  const custom = appFor(source);
  return custom ? appLabel(custom) : source;
}

export function sourceIcon(source: OverlaySource): IconName {
  if (source === "spotify") return "spotify";
  if (source === "ytmusic") return "youtube-music";
  if (source === "youtube") return "youtube";
  if (source === "applemusic") return "applemusic";
  if (source === "twitch") return "twitch";
  if (source === "kick") return "kick";
  return appFor(source)?.icon ?? "globe";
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
