/**
 * Per-game pinned achievements.
 *
 * A pin keeps one goal at the top of the game page's achievement list and in
 * the overlay's Achievements tab, so the player can follow a few targets while
 * browsing. Pins are local display choices and never touch the store. The
 * profile showcase is a separate (snapshot) feature in achievement-showcase.ts.
 */

/** Six rows match Steam's pinned section and fit above the achievement sets. */
export const MAX_ACHIEVEMENT_PINS = 6;

const STORAGE_KEY = "efxlve-ach-game-pins";
/** The overlay used to keep a locked-only tracker under this key. */
const LEGACY_TRACKER_KEY = "efxlve-overlay-ach-tracker";

type PinMap = Record<string, string[]>;

let cache: PinMap | null = null;

function cleanNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
    seen.add(entry);
    names.push(entry);
    if (names.length >= MAX_ACHIEVEMENT_PINS) break;
  }
  return names;
}

function readLegacyTracker(): PinMap {
  try {
    const raw = localStorage.getItem(LEGACY_TRACKER_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const map: PinMap = {};
    for (const [appName, names] of Object.entries(parsed)) {
      const clean = cleanNames(names);
      if (appName && clean.length > 0) map[appName] = clean;
    }
    return map;
  } catch {
    return {};
  }
}

function readMap(): PinMap {
  if (cache) return cache;
  if (typeof localStorage === "undefined") {
    cache = {};
    return cache;
  }
  let map: PinMap | null = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        map = {};
        for (const [appName, names] of Object.entries(parsed)) {
          const clean = cleanNames(names);
          if (appName && clean.length > 0) map[appName] = clean;
        }
      }
    }
  } catch {
    map = null;
  }
  if (!map) {
    // One-time move from the overlay's old locked-only tracker; it used the
    // same localStorage profile, so a player keeps the goals already picked.
    map = readLegacyTracker();
    cache = map;
    if (Object.keys(map).length > 0) persist(map);
  } else {
    cache = map;
  }
  try {
    localStorage.removeItem(LEGACY_TRACKER_KEY);
  } catch {
    // A read-only storage profile still keeps the new key.
  }
  return cache;
}

function persist(map: PinMap): void {
  cache = map;
  if (typeof localStorage === "undefined") return;
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // A full quota must not break the achievement page.
  }
}

if (typeof window !== "undefined") {
  // The launcher and the overlay are separate webviews on one profile; a pin
  // taken in one window must be visible in the other.
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY || event.key === LEGACY_TRACKER_KEY) cache = null;
  });
}

/** Pinned achievement names for one game, in display order. */
export function pinnedAchievements(appName: string): string[] {
  if (!appName) return [];
  return [...(readMap()[appName] ?? [])];
}

export function isAchievementPinned(appName: string, achievement: string): boolean {
  if (!appName || !achievement) return false;
  return (readMap()[appName] ?? []).includes(achievement);
}

export type AchievementPinToggle = "pinned" | "unpinned" | "full";

/**
 * Pins or unpins one achievement. A sixth pin is refused instead of silently
 * dropping a goal the player chose.
 */
export function toggleAchievementPin(
  appName: string,
  achievement: string,
): AchievementPinToggle {
  if (!appName || !achievement) return "unpinned";
  const map = readMap();
  const current = map[appName] ?? [];
  if (current.includes(achievement)) {
    const next = current.filter((name) => name !== achievement);
    const updated = { ...map };
    if (next.length > 0) updated[appName] = next;
    else delete updated[appName];
    persist(updated);
    return "unpinned";
  }
  if (current.length >= MAX_ACHIEVEMENT_PINS) return "full";
  persist({ ...map, [appName]: [...current, achievement] });
  return "pinned";
}

/** Moves a pinned goal up (-1) or down (+1) in the pinned section. */
export function moveAchievementPin(
  appName: string,
  achievement: string,
  direction: -1 | 1,
): boolean {
  const map = readMap();
  const current = map[appName] ?? [];
  const idx = current.indexOf(achievement);
  if (idx < 0) return false;
  const target = idx + direction;
  if (target < 0 || target >= current.length) return false;
  const next = [...current];
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  persist({ ...map, [appName]: next });
  return true;
}
