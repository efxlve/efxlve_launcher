/**
 * Inline SVG icon system and the platinum trophy artwork.
 *
 * The project forbids raw OS emojis in the UI (see AGENTS.md zero-emoji
 * policy). All icons are crisp, scalable inline SVG vectors with a single
 * stroke width so they render identically on Windows 10/11 and Linux.
 */

import type { Icons } from "lucide";

/** Allowed icon identifiers (Lucide-style names). */
export type IconName =
  | "heart"
  | "dots"
  | "play"
  | "download"
  | "folder"
  | "external"
  | "trash"
  | "x"
  | "circle"
  | "triangle"
  | "trophy"
  | "sparkles"
  | "palette"
  | "lock"
  | "check"
  | "shield"
  | "layers"
  | "eye"
  | "eye-off"
  | "refresh"
  | "cpu"
  | "server"
  | "hard-drive"
  | "monitor"
  | "globe"
  | "calendar"
  | "settings"
  | "zap"
  | "cloud"
  | "upload"
  | "terminal"
  | "pause"
  | "chevron-up"
  | "chevron-down"
  | "chevron-left"
  | "arrow-left"
  | "chevron-right"
  | "volume-2"
  | "volume-x"
  | "crosshair"
  | "mic"
  | "mic-off"
  | "search"
  | "gamepad-2"
  | "ghost"
  | "info"
  | "edit"
  | "clock"
  | "image"
  | "rows"
  | "layout-grid"
  | "list"
  | "menu"
  | "package"
  | "hash"
  | "shield-check"
  | "timer"
  | "rocket"
  | "wifi"
  | "wifi-off"
  | "star"
  | "check-circle"
  | "arrow-down-a-z"
  | "crown"
  | "plus"
  | "copy"
  | "camera"
  | "keyboard"
  | "maximize-2"
  | "minimize-2"
  | "link"
  | "share-2"
  | "users"
  | "bell"
  | "bell-off"
  | "alert-triangle"
  | "check-check"
  | "github"
  | "twitter"
  | "mail"
  | "arrow-right"
  | "square"
  | "clipboard"
  | "user"
  | "qr-code"
  | "arrow-left-right"
  | "battery"
  | "battery-charging"
  | "sliders"
  | "pin"
  | "activity"
  | "skip-back"
  | "skip-forward"
  | "shuffle"
  | "repeat"
  | "music"
  | "headphones"
  | "spotify"
  | "discord"
  | "applemusic"
  | "twitch"
  | "kick"
  | "netflix"
  | "primevideo"
  | "disneyplus"
  | "hbomax"
  | "crunchyroll"
  | "appletv"
  | "plex"
  | "soundcloud"
  | "tidal"
  | "deezer"
  | "whatsapp"
  | "telegram"
  | "reddit"
  | "geforcenow"
  | "xboxcloud"
  | "steamdb"
  | "hltb"
  | "pcgamingwiki"
  | "nexusmods"
  | "unlock"
  | "home"
  | "store"
  | "youtube"
  | "youtube-music"
  | "video"
  | "clapperboard"
  | "panel-left"
  | "trash";

/** SVG path bodies keyed by icon name. */
const ICON_PATHS: Record<string, string> = {
  clapperboard:
    '<path d="m12.296 3.464 3.02 3.956"/><path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m6.18 5.276 3.1 3.899"/>',
  "panel-left":
    '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  pin: '<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>',
  "arrow-right":
    '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  square: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" stroke-width="0"/>',
  "skip-back":
    '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
  "skip-forward":
    '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  shuffle:
    '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.8-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>',
  repeat:
    '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  music:
    '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  headphones:
    '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  clipboard:
    '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  mail:
    '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  github:
    '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"/><path d="M9 18c-4.51 2-5-2-7-2"/>',
  twitter:
    '<path d="M4 4l11.733 16h4.267l-11.733 -16z"/><path d="M4 20l6.768 -6.768m2.46 -2.46l6.772 -6.772"/>',
  camera:
    '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  keyboard:
    '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/>',
  "maximize-2":
    '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
  "minimize-2":
    '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/>',
  link:
    '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  "share-2":
    '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.41" x2="8.59" y1="6.51" y2="10.49"/>',
  users:
    '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  user:
    '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  "qr-code":
    '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/>',
  "arrow-left-right":
    '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  sliders:
    '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/><line x1="2" x2="6" y1="14" y2="14"/><line x1="10" x2="14" y1="8" y2="8"/><line x1="18" x2="22" y1="16" y2="16"/>',
  bell:
    '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  "bell-off":
    '<path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5"/><path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/><line x1="2" x2="22" y1="2" y2="22"/>',
  "alert-triangle":
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  "check-check":
    '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  "arrow-down-a-z":
    '<path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="M20 8h-5"/><path d="M15 10V6.5a2.5 2.5 0 0 1 5 0V10"/><path d="M15 14h5l-5 6h5"/>',
  image:
    '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  rows: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
  "layout-grid":
    '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
  package:
    '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  hash:
    '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
  "shield-check":
    '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/>',
  timer:
    '<line x1="10" x2="14" y1="2" y2="2"/><line x1="12" x2="15" y1="14" y2="11"/><circle cx="12" cy="14" r="8"/>',
  rocket:
    '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="16" y2="12"/><line x1="12" x2="12.01" y1="8" y2="8"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" x2="16.65" y1="21" y2="16.65"/>',
  "gamepad-2": '<line x1="6" x2="10" y1="12" y2="12"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="15" x2="15.01" y1="13" y2="13"/><line x1="18" x2="18.01" y1="11" y2="11"/><rect width="20" height="12" x="2" y="6" rx="2"/>',
  ghost:
    '<path d="M9 10h.01"/><path d="M15 10h.01"/><path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  dots: '<circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3" fill="currentColor" stroke="none"/>',
  pause: '<rect width="4" height="16" x="6" y="4"/><rect width="4" height="16" x="14" y="4"/>',
  "chevron-up": '<polyline points="18 15 12 9 6 15"/>',
  "chevron-down": '<polyline points="6 9 12 15 18 9"/>',
  "chevron-left": '<polyline points="15 18 9 12 15 6"/>',
  "arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  "chevron-right": '<polyline points="9 18 15 12 9 6"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  external:
    '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  circle: '<circle cx="12" cy="12" r="8.5" fill="none" stroke-width="2"/>',
  triangle: '<path d="M12 5.5 19.5 18h-15z" fill="none" stroke-width="2" stroke-linejoin="round"/>',
  trophy:
    '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  crown:
    '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14v2H5z"/>',
  copy:
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  sparkles:
    '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/><path d="M5 3v4"/><path d="M19 17v4"/><path d="M3 5h4"/><path d="M17 19h4"/>',
  palette:
    '<path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"/><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/>',
  lock:
    '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock:
    '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  home:
    '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  store:
    '<path d="M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"/><path d="M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"/><path d="M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"/>',
  video:
    '<path d="m22 8-6 4 6 4V8Z"/><rect width="14" height="12" x="2" y="6" rx="2" ry="2"/>',
  check:
    '<polyline points="20 6 9 17 4 12"/>',
  "check-circle":
    '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  shield:
    '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  layers:
    '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  eye:
    '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off":
    '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>',
  refresh:
    '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 21h5v-5"/>',
  cpu:
    '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  server:
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  "hard-drive":
    '<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>',
  monitor:
    '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  zap:
    '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  cloud:
    '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  upload:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  terminal:
    '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  calendar:
    '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  "volume-2":
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  "volume-x":
    '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
  crosshair:
    '<circle cx="12" cy="12" r="10"/><line x1="22" x2="18" y1="12" y2="12"/><line x1="6" x2="2" y1="12" y2="12"/><line x1="12" x2="12" y1="6" y2="2"/><line x1="12" x2="12" y1="22" y2="18"/>',
  mic:
    '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  "mic-off":
    '<line x1="2" x2="22" y1="2" y2="22"/><path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2"/><path d="M5 10v2a7 7 0 0 0 12 5"/><path d="M15 9.34V5a3 3 0 0 0-5.68-1.33"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12"/><line x1="12" x2="12" y1="19" y2="22"/>',
  wifi:
    '<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.859a10 10 0 0 1 14 0"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/>',
  "wifi-off":
    '<path d="M12 20h.01"/><path d="M8.5 16.429a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M2 8.82a15 15 0 0 1 4.177-2.643"/><path d="M22 8.82a15 15 0 0 0-11.288-3.764"/><line x1="2" x2="22" y1="2" y2="22"/>',
  star:
    '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  battery:
    '<rect width="16" height="10" x="2" y="7" rx="2" ry="2"/><line x1="22" x2="22" y1="11" y2="13"/>',
  "battery-charging":
    '<path d="m11 7-3 5h4l-3 5"/><rect width="16" height="10" x="2" y="7" rx="2" ry="2"/><line x1="22" x2="22" y1="11" y2="13"/>',
};

/** Render an inline SVG icon. */
export function icon(name: IconName, size = 15, className?: string): string {
  const cls = className ? ` class="${className}"` : "";
  const body = ICON_PATHS[name] ?? brandBody(name);
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${cls}>${body}</svg>`;
}

/** Brand names `icon()` can render from the filled marks below. */
const BRAND_ALIASES: Record<string, string> = {
  spotify: "Spotify",
  discord: "Discord",
  applemusic: "AppleMusic",
  twitch: "Twitch",
  kick: "Kick",
  youtube: "Youtube",
  "youtube-music": "YoutubeMusic",
  netflix: "Netflix",
  primevideo: "PrimeVideo",
  disneyplus: "DisneyPlus",
  hbomax: "HboMax",
  crunchyroll: "Crunchyroll",
  appletv: "AppleTv",
  plex: "Plex",
  soundcloud: "SoundCloud",
  tidal: "Tidal",
  deezer: "Deezer",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  reddit: "Reddit",
  geforcenow: "GeForceNow",
  xboxcloud: "XboxCloud",
  steamdb: "SteamDb",
  hltb: "Hltb",
  pcgamingwiki: "PcGamingWiki",
  nexusmods: "NexusMods",
};

/** Serializes one of the filled `BRAND_ICONS` into an SVG body string. */
function brandBody(name: string): string {
  const key = BRAND_ALIASES[name];
  if (!key) return "";
  return (BRAND_ICONS[key] ?? [])
    .map(([tag, attrs]) => {
      const serialized = Object.entries(attrs)
        .map(([attr, value]) => `${attr}="${String(value)}"`)
        .join(" ");
      return `<${tag} ${serialized}/>`;
    })
    .join("");
}

/**
 * Filled brand marks for the sidebar teasers, rendered by lucide's
 * `createIcons` next to its own icons. Each path overrides lucide's stroke
 * defaults so the logos stay solid and follow the sidebar's text color.
 */
export const BRAND_ICONS: Icons = {
  AppleMusic: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M23.994 6.124a9.23 9.23 0 00-.24-2.19c-.317-1.31-1.062-2.31-2.18-3.043a5.022 5.022 0 00-1.877-.726 10.496 10.496 0 00-1.564-.15c-.04-.003-.083-.01-.124-.013H5.986c-.152.01-.303.017-.455.026-.747.043-1.49.123-2.193.4-1.336.53-2.3 1.452-2.865 2.78-.192.448-.292.925-.363 1.408-.056.392-.088.785-.1 1.18 0 .032-.007.062-.01.093v12.223c.01.14.017.283.027.424.05.815.154 1.624.497 2.373.65 1.42 1.738 2.353 3.234 2.801.42.127.856.187 1.293.228.555.053 1.11.06 1.667.06h11.03a12.5 12.5 0 001.57-.1c.822-.106 1.596-.35 2.295-.81a5.046 5.046 0 001.88-2.207c.186-.42.293-.87.37-1.324.113-.675.138-1.358.137-2.04-.002-3.8 0-7.595-.003-11.393zm-6.423 3.99v5.712c0 .417-.058.827-.244 1.206-.29.59-.76.962-1.388 1.14-.35.1-.706.157-1.07.173-.95.045-1.773-.6-1.943-1.536a1.88 1.88 0 011.038-2.022c.323-.16.67-.25 1.018-.324.378-.082.758-.153 1.134-.24.274-.063.457-.23.51-.516a.904.904 0 00.02-.193c0-1.815 0-3.63-.002-5.443a.725.725 0 00-.026-.185c-.04-.15-.15-.243-.304-.234-.16.01-.318.035-.475.066-.76.15-1.52.303-2.28.456l-2.325.47-1.374.278c-.016.003-.032.01-.048.013-.277.077-.377.203-.39.49-.002.042 0 .086 0 .13-.002 2.602 0 5.204-.003 7.805 0 .42-.047.836-.215 1.227-.278.64-.77 1.04-1.434 1.233-.35.1-.71.16-1.075.172-.96.036-1.755-.6-1.92-1.544-.14-.812.23-1.685 1.154-2.075.357-.15.73-.232 1.108-.31.287-.06.575-.116.86-.177.383-.083.583-.323.6-.714v-.15c0-2.96 0-5.922.002-8.882 0-.123.013-.25.042-.37.07-.285.273-.448.546-.518.255-.066.515-.112.774-.165.733-.15 1.466-.296 2.2-.444l2.27-.46c.67-.134 1.34-.27 2.01-.403.22-.043.442-.088.663-.106.31-.025.523.17.554.482.008.073.012.148.012.223.002 1.91.002 3.822 0 5.732z",
      },
    ],
  ],
  Twitch: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z",
      },
    ],
  ],
  Kick: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M1.333 0h8v5.333H12V2.667h2.667V0h8v8H20v2.667h-2.667v2.666H20V16h2.667v8h-8v-2.667H12v-2.666H9.333V24h-8Z",
      },
    ],
  ],
  Spotify: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z",
      },
    ],
  ],
  Discord: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z",
      },
    ],
  ],
  Youtube: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
      },
    ],
  ],
  YoutubeMusic: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 2.6a7.4 7.4 0 1 1 0 14.8 7.4 7.4 0 0 1 0-14.8Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M9.8 8.3 16.4 12l-6.6 3.7Z",
      },
    ],
  ],
  Netflix: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M5.398 0v24l4.575-1.186V9.208l4.054 11.797L18.602 24V0h-4.575v13.947L9.973 0H5.398z",
      },
    ],
  ],
  PrimeVideo: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M9.5 4.2 17.8 9.2a.85.85 0 0 1 0 1.46l-8.3 5A.85.85 0 0 1 8.2 14.9V4.95a.85.85 0 0 1 1.3-.75Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M2.6 17.4c3.1 2.4 7.2 3.5 11.1 3.1 2.5-.26 4.8-1.12 6.8-2.44.32-.22.64.15.37.45-2.1 2.38-5.3 3.92-8.9 4.18-3.8.27-7.6-.88-10.1-3.36-.35-.34.05-1.15.73-.93Zm17.1-1.35c.82-.15 2.02.1 2.25.43.22.34-.08 1.75-.74 2.75-.22.32-.6.18-.47-.18.23-.65.43-1.63.26-1.91-.18-.28-1.18-.35-1.75-.32-.36.02-.43-.62.45-.77Z",
      },
    ],
  ],
  DisneyPlus: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M2.1 13.6C4.2 7.5 10.6 3.7 16.9 5.3c2.4.6 4.4 2.1 5.6 4.1.25.42-.26.86-.65.58-1.55-1.12-3.4-1.85-5.5-2.06-5.2-.5-10.3 2.1-12.5 6.8-.25.54-1.95-.52-1.7-1.12ZM16.8 11.4h2.1v2.8h2.8v2.1h-2.8v2.8h-2.1v-2.8H14v-2.1h2.8v-2.8ZM4.4 13.2h3.4c3.1 0 5.1 1.7 5.1 4.4s-2 4.4-5.1 4.4H4.4v-8.8Zm2.4 2v4.8h1c1.7 0 2.7-.9 2.7-2.4s-1-2.4-2.7-2.4h-1Z",
      },
    ],
  ],
  SoundCloud: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M1.1 13.5c-.3 0-.6.3-.6.8v2.4c0 .5.3.8.6.8s.6-.3.6-.8v-2.4c0-.5-.3-.8-.6-.8Zm2.1-1.9c-.35 0-.65.35-.65.85v4.3c0 .5.3.85.65.85s.65-.35.65-.85v-4.3c0-.5-.3-.85-.65-.85Zm2.2-1.2c-.35 0-.65.35-.65.85v5.5c0 .5.3.85.65.85s.65-.35.65-.85v-5.5c0-.5-.3-.85-.65-.85Zm2.2.5c-.35 0-.65.35-.65.85v5c0 .5.3.85.65.85s.65-.35.65-.85v-5c0-.5-.3-.85-.65-.85Zm2.2-2.6c-.4 0-.7.35-.7.9v7.5c0 .5.3.9.7.9h10.2c2 0 3.5-1.5 3.5-3.4 0-1.85-1.45-3.35-3.3-3.4-.35-2.6-2.55-4.6-5.25-4.6-1.9 0-3.6 1-4.55 2.5-.2-.2-.4-.4-.6-.4Z",
      },
    ],
  ],
  WhatsApp: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm5.76 14.02c-.24.68-1.41 1.3-1.95 1.38-.5.07-1.14.1-1.84-.12-.42-.14-.97-.32-1.67-.62-2.94-1.27-4.86-4.24-5.01-4.44-.14-.2-1.2-1.59-1.2-3.03s.76-2.15 1.03-2.44c.27-.29.59-.37.79-.37h.56c.18 0 .42-.07.66.5.24.59.83 2.04.9 2.18.08.15.13.32.02.52-.1.2-.15.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.31-.13.6.17.29.76 1.26 1.64 2.04 1.13 1 2.08 1.32 2.37 1.46.29.15.46.13.64-.07.17-.2.74-.86.93-1.15.2-.29.39-.24.66-.15.27.1 1.72.81 2.01.96.29.15.49.22.56.34.08.12.08.71-.16 1.39Z",
      },
    ],
  ],
  Reddit: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm5.8 11.33c.03.22.05.45.05.67 0 2.94-2.62 5.33-5.85 5.33s-5.85-2.39-5.85-5.33c0-.23.02-.45.05-.67a1.5 1.5 0 1 1 1.66-2.37c1.05-.72 2.48-1.18 4.06-1.23l.77-3.63a.36.36 0 0 1 .43-.28l2.53.54a1.1 1.1 0 1 1-.14.71l-2.2-.47-.65 3.1c1.56.06 2.98.52 4.01 1.23a1.5 1.5 0 1 1 1.12 2.37ZM9.5 13a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm5 0a1.1 1.1 0 1 0 0 2.2 1.1 1.1 0 0 0 0-2.2Zm-5.15 3.55c-.15-.15-.15-.4 0-.55.15-.15.4-.15.55 0 .58.58 1.4.85 2.1.85s1.52-.27 2.1-.85c.15-.15.4-.15.55 0 .15.15.15.4 0 .55-.76.76-1.75 1.1-2.65 1.1s-1.89-.34-2.65-1.1Z",
      },
    ],
  ],
  GeForceNow: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M10.4 8.2V6.6c.5-.04 1.03-.06 1.6-.06 4.4 0 7.7 2.55 9.2 5.46-1.65 3.05-4.85 5.4-9.2 5.4-.62 0-1.15-.05-1.6-.13v-1.7c.48.1 1.02.16 1.6.16 3.35 0 5.95-1.75 7.25-3.73-1.2-1.9-3.65-3.8-7.25-3.8-.58 0-1.1.04-1.6.1Zm-1.5 7.2V8.6C6.1 9.15 4.2 10.6 3.1 12c1.1 1.4 3 2.85 5.8 3.4Zm0-8.65V5.1C5.1 5.65 2.25 8.15.8 12c1.45 3.85 4.3 6.35 8.1 6.9v-1.65C5.9 16.7 3.6 14.7 2.35 12c1.25-2.7 3.55-4.7 6.55-5.25ZM12 10.1a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8Z",
      },
    ],
  ],
  HboMax: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M0.8 7.5H3v3.5h2.4V7.5h2.2v9H5.4V13H3v3.5H0.8v-9Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M8.4 7.5h3.2c1.55 0 2.65.9 2.65 2.25 0 .9-.48 1.6-1.25 1.95.98.3 1.55 1.1 1.55 2.15 0 1.5-1.15 2.65-2.85 2.65H8.4v-9Zm2.1 1.8v1.65h1c.52 0 .85-.32.85-.82s-.33-.83-.85-.83h-1Zm0 3.35v2.05h1.15c.6 0 .98-.38.98-1.02s-.38-1.03-.98-1.03h-1.15Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M19.3 7.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4Zm0 2.1a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2Z",
      },
    ],
    [
      "circle",
      {
        fill: "currentColor",
        stroke: "none",
        cx: "19.3",
        cy: "12",
        r: "1.15",
      },
    ],
  ],
  Crunchyroll: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1.3 2.5a6.7 6.7 0 1 0 0 13.4 6.7 6.7 0 0 0 0-13.4Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M14.1 7.8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm1.7.7a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2Z",
      },
    ],
  ],
  AppleTv: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M1.2 9.4h1.6V7h2.1v2.4h1.9v1.85H4.9v3.55c0 .7.35 1 1 1h.9v1.85H5.4c-1.75 0-2.6-.85-2.6-2.6v-3.8H1.2V9.4Zm6.2 0h2.25l1.65 5.45 1.65-5.45h2.25l-2.8 8.25h-2.2L7.4 9.4Zm11.2-.8h1.8v2.6h2.6v1.8h-2.6v2.6h-1.8V13H16v-1.8h2.6V8.6Z",
      },
    ],
  ],
  Plex: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M6.5 2h5.2L19 12l-7.3 10H6.5L13.8 12 6.5 2Z",
      },
    ],
  ],
  Tidal: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M4.5 5 8 8.5 4.5 12 1 8.5 4.5 5Zm7.5 0 3.5 3.5L12 12 8.5 8.5 12 5Zm7.5 0L23 8.5 19.5 12 16 8.5 19.5 5ZM12 12.5 15.5 16 12 19.5 8.5 16 12 12.5Z",
      },
    ],
  ],
  Deezer: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M2 17.5h4v2.1H2v-2.1Zm5.5 0h4v2.1h-4v-2.1Zm0-3.2h4v2.1h-4v-2.1ZM13 17.5h4v2.1h-4v-2.1Zm0-3.2h4v2.1h-4v-2.1Zm0-3.2h4v2.1h-4v-2.1Zm5.5 6.4h4v2.1h-4v-2.1Zm0-3.2h4v2.1h-4v-2.1Zm0-3.2h4v2.1h-4v-2.1Zm0-3.2h4V10h-4V7.9Zm0-3.2h4v2.1h-4V4.7Z",
      },
    ],
  ],
  XboxCloud: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M6.24 4.07A9.8 9.8 0 0 1 17.76 4.07C15.8 4.45 13.8 5.4 12 6.85 10.2 5.4 8.2 4.45 6.24 4.07ZM4.49 18.3A9.8 9.8 0 0 1 5.07 5.07C6.7 6.05 8.4 7.7 9.75 9.6 7.3 12.2 5.2 15.4 4.49 18.3Zm14.44-13.23A9.8 9.8 0 0 1 19.51 18.3C18.8 15.4 16.7 12.2 14.25 9.6 15.6 7.7 17.3 6.05 18.93 5.07Zm-.9 14.65A9.8 9.8 0 0 1 5.97 19.72C7.2 16.4 9.5 13.3 12 11.4c2.5 1.9 4.8 5 6.03 8.32Z",
      },
    ],
  ],
  Telegram: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M21.9 3.6c.4-.15.8.2.72.62l-3.15 15.1c-.12.56-.74.84-1.22.52l-4.7-3.46-2.36 2.27c-.27.26-.72.12-.78-.25l-.45-3.95 8.8-7.95c.2-.18-.04-.47-.27-.32l-10.9 6.86-4.55-1.42c-.55-.17-.58-.93-.04-1.14L21.9 3.6Z",
      },
    ],
  ],
  SteamDb: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M12 3C7.03 3 3 4.57 3 6.5S7.03 10 12 10s9-1.57 9-3.5S16.97 3 12 3ZM3 9.2v4c0 1.93 4.03 3.5 9 3.5s9-1.57 9-3.5v-4c-1.85 1.38-5.18 2.2-9 2.2s-7.15-.82-9-2.2Zm0 6.3v2C3 19.43 7.03 21 12 21s9-1.57 9-3.5v-2c-1.85 1.38-5.18 2.2-9 2.2s-7.15-.82-9-2.2Z",
      },
    ],
  ],
  Hltb: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M9 2h6v2H9V2Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M12 5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Zm0 2.4a6.1 6.1 0 1 0 0 12.2 6.1 6.1 0 0 0 0-12.2Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M11.1 9h1.8v4.1l3 1.75-.9 1.55-3.9-2.25V9Z",
      },
    ],
  ],
  PcGamingWiki: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M4 3.5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2Zm2.4 3.3h2l1.2 4.6L11 6.8h2l1.4 4.6 1.2-4.6h2l-2.1 7.4h-2L12 9.5l-1.5 4.7h-2L6.4 6.8Z",
      },
    ],
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        d: "M10.5 17.5h3v1.6h3v1.7H7.5v-1.7h3v-1.6Z",
      },
    ],
  ],
  NexusMods: [
    [
      "path",
      {
        fill: "currentColor",
        stroke: "none",
        "fill-rule": "evenodd",
        d: "M12 2 3.34 7v10L12 22l8.66-5V7L12 2ZM7.8 16.6V7.4h2.3l3.8 5.2V7.4h2.3v9.2h-2.3l-3.8-5.2v5.2H7.8Z",
      },
    ],
  ],
};

/**
 * Standard empty state (docs/DESIGN_SYSTEM.md §4): muted icon, one title, an
 * optional sentence and optional action markup. `title`/`desc` must already be
 * escaped or trusted translation strings.
 */
export function emptyState(name: IconName, title: string, desc = "", actions = ""): string {
  return `<div class="empty-state"><span class="empty-state-mark">${icon(name, 26)}</span><h3>${title}</h3>${desc ? `<p>${desc}</p>` : ""}${actions ? `<div class="page-actions">${actions}</div>` : ""}</div>`;
}

/**
 * Empty state that sits inside a panel or a tab card: the same icon, title and
 * sentence as `emptyState`, with the icon in a token-coloured tile so it keeps
 * its shape in every theme (docs/DESIGN_SYSTEM.md §4).
 */
export function emptyPanel(name: IconName, title: string, desc = "", actions = ""): string {
  return `<div class="empty-panel">
    <span class="empty-panel-mark">${icon(name, 24)}</span>
    <h4 class="empty-panel-title">${title}</h4>
    ${desc ? `<p class="empty-panel-desc">${desc}</p>` : ""}
    ${actions ? `<div class="empty-panel-actions">${actions}</div>` : ""}
  </div>`;
}

/** Centered spinner with a short status label for lazily loaded panels. */
export function loadingState(label: string): string {
  return `<div class="empty-state"><span class="spinner"></span><p>${label}</p></div>`;
}

/**
 * Master Championship Trophy Cup artwork for 100% completions / Platinum achievements.
 *
 * Symmetric platinum cup: attached handles, mastery star, stem and tiered base.
 * The gradient runs vertically on purpose — a diagonal one dimmed the right
 * half and made the cup read as crooked at 18 px.
 *
 * One gradient definition is mounted in the document shell (and the overlay
 * shell); a fresh id per icon made every re-render produce different markup.
 */
export const PLATINUM_GRADIENT_ID = "epPlatCupGradient";

export function epicPlatinumIcon(size = 18): string {
  const gradient = PLATINUM_GRADIENT_ID;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" class="epic-plat-cup-svg">
    <!-- Handles: C curves attached to both sides of the cup -->
    <path d="M6.8 6.4C4.7 6.4 3.3 7.6 3.3 9.1s1.4 2.7 3.5 2.7" stroke="url(#${gradient})" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M17.2 6.4c2.1 0 3.5 1.2 3.5 2.7s-1.4 2.7-3.5 2.7" stroke="url(#${gradient})" stroke-width="1.5" stroke-linecap="round"/>
    <!-- Cup body -->
    <path d="M6.8 3.4h10.4v6c0 2.9-2.3 5.2-5.2 5.2S6.8 12.3 6.8 9.4v-6z" fill="url(#${gradient})"/>
    <!-- Rim highlight -->
    <path d="M6.2 3.4h11.6" stroke="#ffffff" stroke-width="1.2" stroke-linecap="round"/>
    <!-- Center mastery star -->
    <path d="M12 6.55L12.47 7.75L13.76 7.83L12.76 8.65L13.09 9.9L12 9.2L10.91 9.9L11.24 8.65L10.24 7.83L11.53 7.75Z" fill="#0f172a"/>
    <!-- Stem and tiered base -->
    <path d="M12 14.7v3.2" stroke="url(#${gradient})" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M8.8 19.1h6.4" stroke="url(#${gradient})" stroke-width="1.7" stroke-linecap="round"/>
    <path d="M6.8 21.1h10.4" stroke="url(#${gradient})" stroke-width="2.2" stroke-linecap="round"/>
  </svg>`;
}

/**
 * Solid tournament cup for the achievements tab of a completed set. The
 * platinum artwork is white; at 14px on a light tab it vanished, so the tab
 * uses this currentColor silhouette instead.
 */
export function filledTrophy(size = 14): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="trophy-filled-svg" aria-hidden="true">
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/>
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/>
    <path d="M4 22h16"/>
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/>
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/>
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" fill="currentColor"/>
  </svg>`;
}

/**
 * The platinum cup and its one-shot celebration: one ring, sparkles and a
 * monochrome particle burst around the cup, plus a shine sweep. Without `shine`
 * every effect stays inert, so a static card carries no motion. The glow is
 * drawn with the current accent, keeping it legible in White, Gloss and Blades.
 */
export function platinumCup(size = 28, shine = false): string {
  const sparkBig = size >= 36 ? 12 : 10;
  const sparkSmall = size >= 36 ? 10 : 8;
  const particles: Array<[number, number, number]> = [
    [-26, -16, 0],
    [24, -20, 35],
    [-30, 10, 60],
    [28, 14, 25],
    [0, -32, 45],
    [3, 30, 75],
    [-18, 24, 50],
    [20, 22, 15],
  ];
  const burstScale = Math.max(0.75, size / 40);
  const burst = particles
    .map(([dx, dy, delay]) => {
      const x = Math.round(dx * burstScale);
      const y = Math.round(dy * burstScale);
      return `<span style="--dx:${x}px;--dy:${y}px;--delay:${delay}ms"></span>`;
    })
    .join("");
  return `<span class="plat-cup${shine ? " shine" : ""}" aria-hidden="true">
    <span class="plat-ring"></span>
    <span class="plat-burst">${burst}</span>
    ${epicPlatinumIcon(size)}
    <span class="plat-spark s1">${icon("sparkles", sparkBig)}</span>
    <span class="plat-spark s2">${icon("sparkles", sparkSmall)}</span>
    <span class="plat-shine"></span>
  </span>`;
}
