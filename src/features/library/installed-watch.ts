/**
 * Installed-game process watch for the stores that do not report themselves.
 *
 * Steam has its own registry flag (`steam_watch_running`); every other store is
 * watched by folder: the Rust side checks whether one of a game's executables is
 * open, so a game started from its own client (or a shortcut) still shows as
 * Running and lands in Recently played.
 */

import { isTauri } from "../../core/constants";
import { S } from "../../core/state";
import { gameWatchInstalled, type InstalledWatchGame } from "../../game-watch";

let lastSignature = "";

function installedGames(): InstalledWatchGame[] {
  const out: InstalledWatchGame[] = [];
  const push = (id: string, path: string | null | undefined, title: string): void => {
    if (!id || !path || id.startsWith("steam::")) return;
    out.push({ id, path, title });
  };
  for (const s of S.epicSummaries) if (s.installed) push(s.appName, s.installPath, s.title);
  for (const g of S.gogSummaries) if (g.installed) push(g.key, g.installPath, g.title);
  for (const g of S.amazonSummaries) if (g.installed) push(g.key, g.installPath, g.title);
  for (const g of S.itchSummaries) if (g.installed) push(g.key, g.installPath, g.title);
  for (const g of S.companionSummaries) {
    if (!g.installed) continue;
    // Launcher packages (the Minecraft Launcher) stay in the library and launch
    // normally, but their background tray process is not a running game.
    if (g.source === "xbox" && /launcher$/i.test(g.title.trim())) continue;
    push(g.key, g.installPath, g.title);
  }
  // Custom games can be started outside the launcher too; the process watcher
  // gives them the same Running state and local playtime as a shortcut launch.
  for (const g of S.customSummaries) if (g.installed) push(g.key, g.installPath, g.title);
  return out;
}

/** Pushes the installed list to the watcher whenever it changed. */
export function syncInstalledWatch(): void {
  if (!isTauri) return;
  // The signature is rebuilt from every installed game in the library. A hidden
  // window gains nothing from that: the next visible tick catches up.
  if (document.hidden) return;
  const list = installedGames();
  // The title travels with the path: a renamed game must reach the watcher too,
  // or its Running state and its notifications keep the old name.
  const signature = list.map((g) => `${g.id}\u001f${g.path}\u001f${g.title}`).join("\u001e");
  if (signature === lastSignature) return;
  lastSignature = signature;
  void gameWatchInstalled(list).catch(() => {});
}

// A change made while the window was hidden lands on the first visible frame
// instead of waiting for the 20 s tick.
if (isTauri) {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncInstalledWatch();
  });
}
