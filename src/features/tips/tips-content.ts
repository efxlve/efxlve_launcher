/**
 * The tips page content.
 *
 * Groups are ordered by what a player is doing, not by where the control lives.
 * Every card points at an existing launcher command; the page adds no new
 * navigation or backend surface.
 */

import type { IconName } from "../../core/icons";

export interface Tip {
  icon: IconName;
  titleKey: string;
  bodyKey: string;
  /** Attributes for the small "Open" button; omitted when there is nowhere to go. */
  actionAttrs?: string;
  /** Extra search words, including the English names of the feature. */
  keywords: string;
}

export interface TipGroup {
  titleKey: string;
  tips: Tip[];
}

export interface TipShortcut {
  labelKey: string;
  keys: string[];
  keywords: string;
}

export const TIP_GROUPS: TipGroup[] = [
  {
    titleKey: "tips.groupLibrary",
    tips: [
      {
        icon: "store",
        titleKey: "tips.stores.title",
        bodyKey: "tips.stores.body",
        actionAttrs: 'data-view="accounts"',
        keywords: "stores accounts epic gog amazon steam xbox battlenet ubisoft ea riot magaza hesap",
      },
      {
        icon: "search",
        titleKey: "tips.search.title",
        bodyKey: "tips.search.body",
        actionAttrs: 'data-act="open-palette"',
        keywords: "search palette command arama komut",
      },
      {
        icon: "dots",
        titleKey: "tips.cardMenu.title",
        bodyKey: "tips.cardMenu.body",
        actionAttrs: 'data-view="library"',
        keywords: "context menu right click collection hide cover metadata kart menu sag tik koleksiyon kapak",
      },
      {
        icon: "sliders",
        titleKey: "tips.filters.title",
        bodyKey: "tips.filters.body",
        actionAttrs: 'data-view="library"',
        keywords: "filters collections genre year score filtre koleksiyon tur yil puan",
      },
    ],
  },
  {
    titleKey: "tips.groupDownloads",
    tips: [
      {
        icon: "download",
        titleKey: "tips.downloads.title",
        bodyKey: "tips.downloads.body",
        actionAttrs: 'data-view="downloads"',
        keywords: "downloads queue server speed pause indirme kuyruk sunucu hiz duraklat",
      },
    ],
  },
  {
    titleKey: "tips.groupGamePage",
    tips: [
      {
        icon: "layout-grid",
        titleKey: "tips.gamePage.title",
        bodyKey: "tips.gamePage.body",
        actionAttrs: 'data-view="library"',
        keywords: "game page tabs overview achievements dlc screenshots notes specs oyun sayfasi sekme",
      },
      {
        icon: "cloud",
        titleKey: "tips.cloud.title",
        bodyKey: "tips.cloud.body",
        actionAttrs: 'data-view="settings" data-settings-section="cloud"',
        keywords: "cloud saves backup webdav rclone google drive bulut kayit yedek",
      },
    ],
  },
  {
    titleKey: "tips.groupInGame",
    tips: [
      {
        icon: "layers",
        titleKey: "tips.overlay.title",
        bodyKey: "tips.overlay.body",
        actionAttrs: 'data-view="settings" data-settings-section="appearance"',
        keywords: "overlay ingame friends audio performance notes shift tab oyun ici arkadas ses performans",
      },
      {
        icon: "gamepad-2",
        titleKey: "tips.controller.title",
        bodyKey: "tips.controller.body",
        actionAttrs: 'data-view="settings" data-settings-section="controller"',
        keywords: "controller gamepad tv mode couch kumanda kol televizyon",
      },
    ],
  },
  {
    titleKey: "tips.groupAppearance",
    tips: [
      {
        icon: "palette",
        titleKey: "tips.themes.title",
        bodyKey: "tips.themes.body",
        actionAttrs: 'data-view="settings" data-settings-section="themes"',
        keywords: "themes appearance colors background custom css tema gorunum renk arka plan",
      },
      {
        icon: "clapperboard",
        titleKey: "tips.media.title",
        bodyKey: "tips.media.body",
        actionAttrs: 'data-view="settings" data-settings-section="screenshots"',
        keywords: "screenshots clips gallery capture share ekran goruntusu klip galeri paylas",
      },
    ],
  },
];

export const TIP_SHORTCUTS: TipShortcut[] = [
  { labelKey: "tips.shortcutSearch", keys: ["Ctrl", "K"], keywords: "search palette arama" },
  { labelKey: "nav.store", keys: ["Ctrl", "1"], keywords: "store magaza" },
  { labelKey: "nav.library", keys: ["Ctrl", "2"], keywords: "library kutuphane" },
  { labelKey: "nav.downloads", keys: ["Ctrl", "3"], keywords: "downloads indirmeler" },
  { labelKey: "nav.settings", keys: ["Ctrl", ","], keywords: "settings ayarlar" },
  { labelKey: "tips.shortcutBack", keys: ["Alt", "←", "→"], keywords: "back forward geri ileri" },
  { labelKey: "tips.shortcutOverlay", keys: ["Shift", "Tab"], keywords: "overlay shift tab" },
];
