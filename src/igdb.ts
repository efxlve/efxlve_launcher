/**
 * IGDB (Twitch) client wrappers.
 *
 * The credentials live in Rust — the secret is sealed with DPAPI on this
 * machine and never reaches the front end again — so these wrappers only carry
 * the settings row and the game pages' requests. Every call is cached by the
 * Rust side (and rate-limited to the API's 4 requests/second).
 */

import { invoke } from "@tauri-apps/api/core";

export interface IgdbSearchHit {
  id: number;
  name: string;
  year: number | null;
  coverId: string;
  rating: number | null;
  /** IGDB's URL name; `igdb.com/games/<slug>` is the link that works. */
  slug: string;
}

export interface IgdbGame {
  id: number;
  name: string;
  summary: string;
  url: string;
  /** `yyyy-mm-dd`, empty when IGDB has no date. */
  releaseDate: string;
  releaseYear: number | null;
  /** The PC release, which is the one this launcher should show. */
  pcReleaseDate: string;
  pcReleaseYear: number | null;
  /** IGDB's own 0-100 rating. */
  rating: number | null;
  genres: string[];
  themes: string[];
  modes: string[];
  developer: string;
  publisher: string;
  /** IGDB collections ("series") the game belongs to. */
  collections: string[];
  franchises: string[];
  coverId: string;
  screenshots: string[];
  /** Wide key art; the game page uses the first one when the store has no banner. */
  artworks: string[];
  similar: IgdbSearchHit[];
  /** Add-ons IGDB lists; the store's own DLC list stays the install surface. */
  dlcs?: IgdbSearchHit[];
  expansions?: IgdbSearchHit[];
  website: string;
  /** Community channels: kind is official, wikipedia, twitter, reddit or discord. */
  links: { kind: string; url: string }[];
  /** ESRB/PEGI-style ratings. */
  ageRatings: { organization: string; rating: string }[];
}

/** One cover-picker row: portrait cover plus key art. */
export interface IgdbCoverHit {
  id: number;
  name: string;
  year: number | null;
  coverId: string;
  artworks: string[];
  screenshots: string[];
}

export interface IgdbStatus {
  configured: boolean;
  clientId: string;
  /** `direct` (own Twitch app) | `proxy` (the shared server) | `off`. */
  mode: "direct" | "proxy" | "off";
  proxyUrl: string;
}

export interface IgdbTestResult {
  mode: "direct" | "proxy";
  name: string;
}

export interface IgdbProxyProbe {
  url: string;
  reachable: boolean;
}

/** Slim metadata read from `<app_data>/igdb/` on boot with zero network calls. */
export interface IgdbCachedSummary {
  id: number;
  name: string;
  normalizedTitle: string;
  lookupKeys: string[];
  externalKeys: string[];
  /** Library keys the player matched by hand. */
  appKeys?: string[];
  rating: number | null;
  releaseYear: number | null;
  developer: string;
  genres: string[];
  themes?: string[];
  /** IGDB collections ("series"), the direct series first. */
  collections: string[];
  franchises: string[];
  /** Cache schema the summary was read from; schema < 7 lacks split series fields. */
  schema?: number;
}

export const igdbStatus = () => invoke<IgdbStatus>("igdb_status");

/** Whether the shared proxy answers with JSON (i.e. the function is deployed). */
export const igdbProbeProxy = () => invoke<IgdbProxyProbe>("igdb_probe_proxy");

export const igdbSetCredentials = (clientId: string, clientSecret: string) =>
  invoke<void>("igdb_set_credentials", { clientId, clientSecret });

/** The shared proxy address; an empty string restores the default. */
export const igdbSetProxyUrl = (url: string) =>
  invoke<void>("igdb_set_proxy_url", { url });

export const igdbClearCredentials = () => invoke<void>("igdb_clear_credentials");

export const igdbTest = () => invoke<IgdbTestResult>("igdb_test");

export const igdbSearch = (query: string, limit?: number) =>
  invoke<IgdbSearchHit[]>("igdb_search", { query, limit: limit ?? null });

export const igdbGame = (id: number) => invoke<IgdbGame>("igdb_game", { id });

export const igdbCovers = (query: string, limit?: number) =>
  invoke<IgdbCoverHit[]>("igdb_covers", { query, limit: limit ?? null });

export const igdbEnrich = (
  title: string,
  year?: number | null,
  external?: { category: number; uid: string } | null,
  appName?: string | null,
) =>
  invoke<IgdbGame | null>("igdb_enrich", {
    title,
    year: year ?? null,
    externalCategory: external?.category ?? null,
    externalUid: external?.uid ?? null,
    appName: appName ?? null,
  });

/** Stores the IGDB entry the player picked for one game. */
export const igdbChooseMatch = (appName: string, id: number) =>
  invoke<IgdbGame>("igdb_choose_match", { appName, id });

/** Returns one game to the automatic IGDB match. */
export const igdbClearMatch = (appName: string) =>
  invoke<void>("igdb_clear_match", { appName });

/** What the player chose by hand; absent fields mean automatic. */
export interface GameMatchChoice {
  igdbId?: number | null;
  hltb?: {
    id: number;
    name: string;
    year?: number | null;
    main_story?: number | null;
    main_extra?: number | null;
    completionist?: number | null;
  } | null;
}

export const gameMatchGet = (appName: string) =>
  invoke<GameMatchChoice>("game_match_get", { appName });

export const igdbCachedLibrary = () =>
  invoke<IgdbCachedSummary[]>("igdb_cached_library");

export const igdbEnrichExternalBatch = (category: number, uids: string[]) =>
  invoke<IgdbCachedSummary[]>("igdb_enrich_external_batch", { category, uids });

/**
 * The exact external id IGDB knows a library key by. Steam/GOG/Amazon keys
 * carry their store id, which beats any fuzzy title match; Epic app names and
 * companion keys have none.
 */
export function igdbExternalId(appName: string): { category: number; uid: string } | null {
  if (appName.startsWith("steam::")) return { category: 1, uid: appName.slice(7) };
  if (appName.startsWith("gog::")) return { category: 5, uid: appName.slice(5) };
  if (appName.startsWith("amazon::")) return { category: 20, uid: appName.slice(8) };
  return null;
}

/** `images.igdb.com` size templates; full `http(s)` URLs from Steam/GOG pass through unchanged. */
export function igdbImage(
  imageId: string,
  size:
    | "thumb"
    | "cover_small"
    | "cover_big"
    | "cover_big_2x"
    | "screenshot_big"
    | "screenshot_huge"
    | "720p"
    | "1080p" = "cover_big",
): string {
  if (!imageId) return "";
  if (/^https?:\/\//i.test(imageId)) return imageId;
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${imageId}.jpg`;
}
