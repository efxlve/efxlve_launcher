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
  const targets = list.filter((game) => {
    const id = game.steamAppId?.trim() || "";
    if (!/^\d+$/.test(id)) return false;
    if (isSteamPlaceholderName(game.title)) return true;
    return [game.coverUrl, game.headerUrl, game.heroUrl].some((url) => missingOrFlat(url, id));
  });
  if (targets.length === 0) return [];

  const ids = [...new Set(targets.map((game) => game.steamAppId!.trim()))];
  let art: Record<string, SteamLibraryArt>;
  try {
    art = await steamLibraryArt(ids);
  } catch {
    art = {};
  }

  // Only a placeholder title needs a name, and the store answers it in one call.
  const names = new Map<string, string>();
  await Promise.all(
    ids.map(async (id) => {
      const needsName = targets.some(
        (game) => game.steamAppId!.trim() === id && isSteamPlaceholderName(game.title),
      );
      if (!needsName) return;
      const details = await customGamesSteamDetails(id).catch(() => null);
      const name = details?.name?.trim() ?? "";
      if (name && !isSteamPlaceholderName(name)) names.set(id, name);
    }),
  );

  const repaired: string[] = [];
  for (const game of targets) {
    const id = game.steamAppId!.trim();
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
    }
    if (dirty && found) {
      // The same official art the Steam library uses; remembering it lets that
      // view and the cover picker paint without another lookup.
      rememberSteamCover(id, found.cover);
      rememberSteamHero(id, found.hero);
    }
    const name = names.get(id);
    if (name && isSteamPlaceholderName(game.title)) {
      game.title = name;
      dirty = true;
    }
    if (!dirty) continue;
    repaired.push(game.id);
    void customGamesEdit(game).catch(() => {});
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
      scheduleRender();
      if (S.currentModalAppName && repaired.includes(S.currentModalAppName)) {
        openEpicModal(S.currentModalAppName, false, false);
      }
    });
  } catch (e) {
    console.error("Failed to load custom games library:", e);
  }
}
