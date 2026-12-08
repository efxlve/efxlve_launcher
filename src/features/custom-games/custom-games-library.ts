import { fetchAndRenderAchievements } from "../drawer/drawer-view";
import { isTauri } from "../../core/constants";
import { S } from "../../core/state";
import { setCustomSummaries } from "../../core/selectors";
import { openEpicModal, scheduleRender } from "../../core/render";
import { rememberSteamCover, rememberSteamHero, isFlatSteamArt } from "../../core/steam-art-cache";
import { customGamesEdit, customGamesList, customGamesSteamDetails, customGameToLibraryItem, type CustomGame } from "../../custom-games";
import { steamLibraryArt, type SteamLibraryArt } from "../../steam";
import { isSteamPlaceholderName } from "../library/steam-library";
import { syncInstalledWatch } from "../library/installed-watch";

/**
 * A missing picture, or the flat CDN path older builds saved. Newer titles only
 * publish the hashed `store_item_assets` path, so a flat URL 404s and no
 * picture can be cached. A URL on another host, or an uploaded `data:` cover,
 * is the user's own choice and is never rewritten.
 */
function missingOrFlat(url: string | undefined, appId: string): boolean {
  if (!url) return true;
  if (url.startsWith("data:")) return false;
  return isFlatSteamArt(url) && url.includes(`/steam/apps/${appId}/`);
}

/**
 * True when a custom game's title is only the app id: `appid_637650`,
 * `app_id 637650`, or the game's own id as a bare number.
 *
 * A bare number that is not this app's id is a real title ("140", "2048") and is
 * left alone; otherwise every launch would ask the store for a name it never
 * gets.
 */
function isAppIdTitle(game: CustomGame): boolean {
  const title = game.title.trim();
  if (!isSteamPlaceholderName(title)) return false;
  const id = game.steamAppId?.trim() || "";
  if (!id) return false;
  if (title === id) return true;
  return /^app/i.test(title);
}

/**
 * A custom game added from a Steam search used to keep 404 URLs, so its cover
 * and hero stayed broken and the image cache had nothing to store. Resolve the
 * published asset URLs once and save them, so the next boot paints from disk.
 *
 * The same pass heals a title that is only an app id (`appid_637650`): Steam
 * writes that into a manifest while it cannot resolve a name, and a copy of it
 * was never meant to be a game title. The store's own name replaces it.
 * Returns the ids that actually changed.
 */
async function repairSteamMeta(list: CustomGame[]): Promise<string[]> {
  // Every lookup here is a store request; offline is the "show what is on disk"
  // mode and must not wait on a timeout per game.
  if (S.offlineMode) return [];
  const appIdOf = (game: CustomGame): string => game.steamAppId?.trim() || "";
  const artNeeded = (game: CustomGame): boolean => {
    const id = appIdOf(game);
    return /^\d+$/.test(id) &&
      [game.coverUrl, game.headerUrl, game.heroUrl].some((url) => missingOrFlat(url, id));
  };
  const nameNeeded = (game: CustomGame): boolean =>
    /^\d+$/.test(appIdOf(game)) && isAppIdTitle(game);

  const targets = list.filter((game) => artNeeded(game) || nameNeeded(game));
  if (targets.length === 0) return [];

  const artIds = [...new Set(targets.filter(artNeeded).map(appIdOf))];
  let art: Record<string, SteamLibraryArt> = {};
  if (artIds.length > 0) {
    try {
      art = await steamLibraryArt(artIds);
    } catch {
      art = {};
    }
  }

  // Only an app-id title needs a name, and the store answers it in one call each.
  const names = new Map<string, string>();
  for (const id of new Set(targets.filter(nameNeeded).map(appIdOf))) {
    const details = await customGamesSteamDetails(id).catch(() => null);
    const name = details?.name?.trim() ?? "";
    if (name && !isSteamPlaceholderName(name)) names.set(id, name);
  }

  const repaired: string[] = [];
  for (const game of targets) {
    // A later reload owns the state now: writing this snapshot would undo an
    // edit the player made while the store answers were in flight.
    if (S.customGames !== list) return repaired;
    const id = appIdOf(game);
    const found = art[id];
    let dirty = false;
    if (found) {
      if (missingOrFlat(game.coverUrl, id) && found.cover) {
        game.coverUrl = found.cover;
        dirty = true;
      }
      if (missingOrFlat(game.headerUrl, id) && found.header) {
        game.headerUrl = found.header;
        dirty = true;
      }
      if (missingOrFlat(game.heroUrl, id) && found.hero) {
        game.heroUrl = found.hero;
        dirty = true;
      }
      if (dirty) {
        // The same official art the Steam library uses; remembering it lets that
        // view and the cover picker paint without another lookup.
        rememberSteamCover(id, found.cover);
        rememberSteamHero(id, found.hero);
      }
    }
    const name = names.get(id);
    if (name && isAppIdTitle(game)) {
      game.title = name;
      dirty = true;
    }
    if (!dirty) continue;
    repaired.push(game.id);
    // One save at a time: the backend reads, edits and rewrites the whole file
    // without a lock, so two parallel saves would lose one of them.
    await customGamesEdit(game).catch(() => {});
  }
  return repaired;
}

export async function loadCustomGamesLibrary(): Promise<void> {
  if (!isTauri) return;
  try {
    const list = await customGamesList();
    S.customGames = list;
    const items = list.map(customGameToLibraryItem);
    setCustomSummaries(items);
    syncInstalledWatch();
    // The list often lands after the first library paint; the empty state must
    // give way to the cards once it does.
    scheduleRender();
    for (const g of list) {
      if (g.steamAppId) {
        void fetchAndRenderAchievements(g.id);
      }
    }
    void repairSteamMeta(list).then((repaired) => {
      // A later reload owns the state now; its own repair covers these games.
      if (repaired.length === 0 || S.customGames !== list) return;
      setCustomSummaries(list.map(customGameToLibraryItem));
      // The process watcher carries the title too: a healed name must reach it,
      // or the Running state and its notifications keep the placeholder.
      syncInstalledWatch();
      scheduleRender();
      if (S.currentModalAppName && repaired.includes(S.currentModalAppName)) {
        openEpicModal(S.currentModalAppName, false, false);
      }
    });
  } catch (e) {
    console.error("Failed to load custom games library:", e);
  }
}
