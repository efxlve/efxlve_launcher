/**
 * Persisted settings for game-aware media and memory automation.
 *
 * Syncs with the Rust `media_bus` so starting or closing any tracked game can
 * pause background videos (outside PiP), duck music volume and restore it on
 * exit, or immediately release hidden silent webviews to free RAM.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./constants";

const STORAGE_KEY = "efxlve_game_automation_v1";

export interface GameAutomationConfig {
  pauseVideoOnGame: boolean;
  duckMusicOnGame: boolean;
  duckVolumePercent: number;
  unloadIdleOnGame: boolean;
}

export const DEFAULT_GAME_AUTOMATION: GameAutomationConfig = {
  pauseVideoOnGame: false,
  duckMusicOnGame: false,
  duckVolumePercent: 35,
  unloadIdleOnGame: true,
};

export function sanitizeGameAutomation(raw: unknown): GameAutomationConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_GAME_AUTOMATION };
  const obj = raw as Record<string, unknown>;
  const pctRaw = typeof obj.duckVolumePercent === "number" && Number.isFinite(obj.duckVolumePercent)
    ? Math.round(obj.duckVolumePercent)
    : DEFAULT_GAME_AUTOMATION.duckVolumePercent;
  return {
    pauseVideoOnGame:
      typeof obj.pauseVideoOnGame === "boolean"
        ? obj.pauseVideoOnGame
        : DEFAULT_GAME_AUTOMATION.pauseVideoOnGame,
    duckMusicOnGame:
      typeof obj.duckMusicOnGame === "boolean"
        ? obj.duckMusicOnGame
        : DEFAULT_GAME_AUTOMATION.duckMusicOnGame,
    duckVolumePercent: Math.max(10, Math.min(80, pctRaw)),
    unloadIdleOnGame:
      typeof obj.unloadIdleOnGame === "boolean"
        ? obj.unloadIdleOnGame
        : DEFAULT_GAME_AUTOMATION.unloadIdleOnGame,
  };
}

export function loadGameAutomation(): GameAutomationConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? sanitizeGameAutomation(JSON.parse(raw)) : { ...DEFAULT_GAME_AUTOMATION };
  } catch {
    return { ...DEFAULT_GAME_AUTOMATION };
  }
}

export function updateGameAutomation(
  patch: Partial<GameAutomationConfig>,
): GameAutomationConfig {
  const next = sanitizeGameAutomation({ ...loadGameAutomation(), ...patch });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Full storage quota must not break Settings toggles.
  }
  syncGameAutomationToBackend(next);
  return next;
}

export function syncGameAutomationToBackend(config = loadGameAutomation()): void {
  if (!isTauri) return;
  void invoke("apps_set_game_automation", { config }).catch(() => undefined);
}
