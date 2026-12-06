/**
 * itch.io through the official butler daemon.
 *
 * The Rust side owns the daemon, the login database and the install/cave
 * records. These wrappers only expose the account and library surface the UI
 * needs; install progress arrives as `itch-progress` events.
 */

import { invoke } from "@tauri-apps/api/core";

export interface ItchUser {
  id: number;
  username: string;
  displayName?: string | null;
  coverUrl?: string | null;
  url?: string | null;
}

export interface SavedItchAccount {
  profileId: number;
  user: ItchUser;
  lastUsed: number;
}

export interface ItchStatus {
  binary: boolean;
  loggedIn: boolean;
  user: ItchUser | null;
  profileId: number | null;
  butlerVersion: string | null;
  accounts: SavedItchAccount[];
}

export interface ItchGame {
  id: number;
  title: string;
  url?: string | null;
  coverUrl?: string | null;
  stillCoverUrl?: string | null;
  shortText?: string | null;
  classification?: string | null;
  developer?: string | null;
  /** `windows` / `linux` / `osx` → truthy when the game has a build. */
  platforms: Record<string, unknown>;
  installed: boolean;
  installFolder?: string | null;
  installedSize: number;
  caveId?: string | null;
  version?: string | null;
  platform?: string | null;
  secondsRun: number;
  updateAvailable: boolean;
}

export interface ItchProgressEvent {
  /** Composite library id (`itch::<game id>`). */
  id: string;
  percent: number;
  downloaded: number;
  total: number;
  /** Bytes per second. */
  speed: number;
  /** Seconds, null until butlerd has an estimate. */
  eta: number | null;
  done: boolean;
}

export const itchStatus = () => invoke<ItchStatus>("itch_status");

export const itchLoginApiKey = (apiKey: string) =>
  invoke<ItchUser>("itch_login_api_key", { apiKey });

export const itchLogout = () => invoke<void>("itch_logout");

/** Switches to another saved itch.io profile. */
export const itchSwitchAccount = (profileId: number) =>
  invoke<void>("itch_switch_account", { profileId });

/** Forgets one saved profile; the backend picks the next active account. */
export const itchRemoveAccount = (profileId: number) =>
  invoke<void>("itch_remove_account", { profileId });

/** `sync: false` returns the cached library; `true` refreshes from itch.io. */
export const itchLibrary = (sync = false) =>
  invoke<ItchGame[]>("itch_library", { sync });

export const itchCachedLibrary = () => invoke<ItchGame[]>("itch_cached_library");

/** Starts an install; progress arrives as `itch-progress` events. */
export const itchInstall = (
  gameId: number,
  platform?: string | null,
  path?: string | null,
) =>
  invoke<string>("itch_install", {
    gameId,
    platform: platform ?? null,
    path: path ?? null,
  });

export const itchUpdate = (gameId: number) =>
  invoke<void>("itch_update", { gameId });

/** Re-runs the installed upload into the same cave (repair). */
export const itchRepair = (gameId: number) =>
  invoke<void>("itch_repair", { gameId });

export const itchUninstall = (gameId: number, deleteFiles = true) =>
  invoke<void>("itch_uninstall", { gameId, deleteFiles });

export const itchCancel = () => invoke<void>("itch_cancel");

/** Imports games the official itch.io app installed under `path`. */
export const itchImportScan = (path: string) =>
  invoke<number>("itch_import_scan", { path });

/** Installed game ids with a newer upload on itch.io. */
export const itchCheckUpdates = () =>
  invoke<number[]>("itch_check_updates");

/** Resolves when the game exits; status changes arrive as `game-status` events. */
export const itchLaunch = (gameId: number) =>
  invoke<void>("itch_launch", { gameId });

export const itchStop = (gameId: number) =>
  invoke<void>("itch_stop", { gameId });

export const itchGetInstallDir = () =>
  invoke<string | null>("itch_get_install_dir");

export const itchSetInstallDir = (dir: string) =>
  invoke<void>("itch_set_install_dir", { dir });

export const itchDefaultInstallDir = () =>
  invoke<string>("itch_default_install_dir");

export const itchButlerVersion = () =>
  invoke<string | null>("itch_butler_version");

/** Composite library key for one itch.io game id. */
export function itchKey(id: number | string): string {
  return `itch::${id}`;
}

/** The itch.io page URL, when the library cache has one. */
export function itchStoreUrl(game: ItchGame | undefined): string | null {
  return game?.url ?? null;
}
