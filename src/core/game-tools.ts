/**
 * Contextual game-tool deep links for the built-in Tools web apps.
 *
 * Keeps a single source of truth for resolving a game (title + optional Steam
 * AppID) to its exact or search page on PCGamingWiki, SteamDB, HowLongToBeat
 * and Nexus Mods so both the Game Page and the in-game Overlay Home open the
 * same verified URLs.
 */

import type { WebAppId } from "./apps";
import type { IconName } from "./icons";
import { modSourceLinks } from "./mod-sources";

export type GameToolAppId = Extract<WebAppId, "pcgamingwiki" | "steamdb" | "hltb" | "nexusmods">;

export interface GameToolTarget {
  title: string;
  steamAppId?: string | null;
}

export interface GameToolLink {
  app: GameToolAppId;
  /** Short proper-noun label for chips and buttons. */
  label: string;
  /** Short badge label for compact overlay chips. */
  shortLabel: string;
  icon: IconName;
  url: string;
  /** True when the link lands on the game's own page rather than a search/index. */
  exact: boolean;
}

function cleanSteamId(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  return /^\d+$/.test(trimmed) ? trimmed : "";
}

/** Resolves all four contextual tool URLs for a game without any network call. */
export function gameToolLinks(game: GameToolTarget): GameToolLink[] {
  const title = game.title.trim();
  const query = encodeURIComponent(title);
  const steamId = cleanSteamId(game.steamAppId);

  const nexus = modSourceLinks({ title, steamAppId: steamId }).find((link) => link.key === "nexus");

  return [
    {
      app: "pcgamingwiki",
      label: "PCGamingWiki",
      shortLabel: "PCGamingWiki",
      icon: "pcgamingwiki",
      url: steamId
        ? `https://www.pcgamingwiki.com/api/appid.php?appid=${steamId}`
        : `https://www.pcgamingwiki.com/w/index.php?search=${query}`,
      exact: Boolean(steamId),
    },
    {
      app: "hltb",
      label: "HowLongToBeat",
      shortLabel: "HLTB",
      icon: "hltb",
      url: title ? `https://howlongtobeat.com/?q=${query}` : "https://howlongtobeat.com/",
      exact: false,
    },
    {
      app: "steamdb",
      label: "SteamDB",
      shortLabel: "SteamDB",
      icon: "steamdb",
      url: steamId
        ? `https://steamdb.info/app/${steamId}/`
        : `https://steamdb.info/search/?a=app&q=${query}`,
      exact: Boolean(steamId),
    },
    {
      app: "nexusmods",
      label: "Nexus Mods",
      shortLabel: "Nexus Mods",
      icon: "nexusmods",
      url: nexus?.url ?? "https://www.nexusmods.com/games",
      exact: Boolean(nexus?.exact),
    },
  ];
}
