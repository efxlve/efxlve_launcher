/**
 * Safe launcher-accent synchronization for the in-game overlay.
 *
 * The overlay intentionally keeps a deep, neutral obsidian surface so bright
 * or wallpaper-heavy launcher themes never blind the player over a game. When
 * accent sync is enabled (default), this module reads the launcher's lightweight
 * `efxlve-boot-theme` snapshot from localStorage and adopts ONLY its accent
 * color — verified for WCAG >= 4.5:1 contrast on `#111216`. Dark accents from
 * light themes fall back cleanly to crisp neutral white.
 */

export const OVERLAY_SYNC_ACCENT_KEY = "efxlve-overlay-sync-accent";
const BOOT_THEME_KEY = "efxlve-boot-theme";

const OVERLAY_PLATE_LUMINANCE = relativeLuminance(0x11, 0x12, 0x16);

export interface ResolvedOverlayAccent {
  accent: string;
  onAccent: string;
  accentTint: string;
  accentBorder: string;
  synced: boolean;
}

const NEUTRAL_ACCENT: ResolvedOverlayAccent = {
  accent: "#ffffff",
  onAccent: "#090a0d",
  accentTint: "rgba(255, 255, 255, 0.12)",
  accentBorder: "rgba(255, 255, 255, 0.28)",
  synced: false,
};

function parseHexRgb(raw: unknown): [number, number, number] | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const short = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (short) {
    const h = short[1];
    return [
      parseInt(h[0] + h[0], 16),
      parseInt(h[1] + h[1], 16),
      parseInt(h[2] + h[2], 16),
    ];
  }
  const full = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (!full) return null;
  const h = full[1];
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrast(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function isOverlayAccentSyncEnabled(): boolean {
  try {
    return localStorage.getItem(OVERLAY_SYNC_ACCENT_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setOverlayAccentSyncEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(OVERLAY_SYNC_ACCENT_KEY, String(enabled));
  } catch {
    /* private/quota fallback */
  }
  applyOverlayAccent();
}

/** Pure resolver so tests can verify contrast fallback without DOM/storage. */
export function resolveOverlayAccent(
  bootThemeRaw: string | null,
  syncEnabled: boolean,
): ResolvedOverlayAccent {
  if (!syncEnabled || !bootThemeRaw) return NEUTRAL_ACCENT;
  try {
    const parsed = JSON.parse(bootThemeRaw) as {
      accent?: unknown;
      tokens?: Record<string, unknown>;
    };
    const candidate = parsed?.tokens?.["--accent"] ?? parsed?.accent;
    const rgb = parseHexRgb(candidate);
    if (!rgb) return NEUTRAL_ACCENT;
    const [r, g, b] = rgb;
    const lum = relativeLuminance(r, g, b);
    // Reject dark/low-contrast accents (e.g. black accent from a light theme).
    if (contrast(lum, OVERLAY_PLATE_LUMINANCE) < 4.5) {
      return NEUTRAL_ACCENT;
    }
    const hex = toHex(r, g, b);
    const isNeutralWhite = r >= 245 && g >= 245 && b >= 245;
    return {
      accent: hex,
      onAccent: lum > 0.34 ? "#090a0d" : "#ffffff",
      accentTint: `rgba(${r}, ${g}, ${b}, ${isNeutralWhite ? "0.12" : "0.15"})`,
      accentBorder: `rgba(${r}, ${g}, ${b}, ${isNeutralWhite ? "0.28" : "0.38"})`,
      synced: !isNeutralWhite,
    };
  } catch {
    return NEUTRAL_ACCENT;
  }
}

export function applyOverlayAccent(): ResolvedOverlayAccent {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(BOOT_THEME_KEY);
  } catch {
    raw = null;
  }
  const resolved = resolveOverlayAccent(raw, isOverlayAccentSyncEnabled());
  if (typeof document !== "undefined") {
    const root = document.documentElement.style;
    root.setProperty("--accent", resolved.accent);
    root.setProperty("--on-accent", resolved.onAccent);
    root.setProperty("--accent-tint", resolved.accentTint);
    root.setProperty("--accent-border", resolved.accentBorder);
  }
  return resolved;
}

let accentListenerAttached = false;

export function initOverlayAccentSync(): void {
  applyOverlayAccent();
  if (accentListenerAttached || typeof window === "undefined") return;
  accentListenerAttached = true;
  window.addEventListener("storage", (event) => {
    if (
      event.key === BOOT_THEME_KEY ||
      event.key === OVERLAY_SYNC_ACCENT_KEY ||
      event.key === null
    ) {
      applyOverlayAccent();
    }
  });
}
