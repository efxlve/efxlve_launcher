/**
 * The pictures the game page and the library paint come from the network (IGDB,
 * the store CDNs), and every source that carries data already caches its answers
 * on disk. This is the same idea for images: ask Rust once for a batch of URLs,
 * get each picture back as a `data:` URL, and paint from that after.
 *
 * Deliberately not a file path plus Tauri's asset protocol: the first version
 * worked that way and the protocol (with a prefetch that ran at boot) is the
 * prime suspect for the window closing seconds after start on some machines.
 * Nothing here runs at boot either — the warm pass waits for an idle moment.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./constants";
import { epicWideArt, summaryOf } from "./selectors";
import { S } from "./state";

interface CachedImage {
  url: string;
  dataUrl: string;
}

/** URL → `data:` URL, for the pictures already on disk. */
const cachedPictures = new Map<string, string>();
/** Keep the decoded data URLs bounded; a long session must not grow forever. */
const PICTURE_CACHE_LIMIT = 96;
/** Strings are UTF-16; a 16 MB payload is roughly 32 MB of JS memory. */
const PICTURE_CACHE_BYTES_LIMIT = 16 * 1024 * 1024;
let cachedBytes = 0;
/** URLs asked for in this session, so a repaint does not ask twice. */
const requested = new Set<string>();
/** Cache-only reads in flight, so a second render does not repeat the IPC. */
const priming = new Set<string>();

/** Standard renditions: the CSS size and the cache request must not drift. */
export const IMAGE_HERO_WIDTH = 1600;
export const IMAGE_SHOT_WIDTH = 640;
export const IMAGE_COVER_WIDTH = 480;
export const IMAGE_THUMB_WIDTH = 240;

function pictureKey(url: string, width: number): string {
  return `${width}|${url}`;
}

/** The source to paint: the cached picture when there is one, the URL otherwise. */
export function cachedImage(url: string | null | undefined, width = 0): string {
  if (!url) return "";
  return cachedPictures.get(pictureKey(url, width)) ?? url;
}

function rememberPicture(url: string, width: number, dataUrl: string): void {
  const key = pictureKey(url, width);
  const previous = cachedPictures.get(key);
  if (previous) cachedBytes -= previous.length;
  cachedPictures.set(key, dataUrl);
  cachedBytes += dataUrl.length;
  while (
    cachedPictures.size > PICTURE_CACHE_LIMIT ||
    cachedBytes > PICTURE_CACHE_BYTES_LIMIT
  ) {
    const oldest = cachedPictures.keys().next().value;
    if (!oldest) break;
    cachedBytes -= cachedPictures.get(oldest)?.length ?? 0;
    cachedPictures.delete(oldest);
  }
}

/**
 * Frees the original-size logos. They are only painted on the game page, and a
 * transparent PNG can be several megabytes; keeping them after the page closes
 * made the next library repaint pay for the WebView's major collection.
 */
export function releaseLogoImages(): void {
  for (const [key, value] of [...cachedPictures]) {
    if (!key.startsWith("0|")) continue;
    cachedBytes -= value.length;
    cachedPictures.delete(key);
  }
}

/**
 * Asks for a batch of pictures in the background and swaps whatever is on screen
 * when the answers land. Safe to call with duplicates, `null`s and data URLs.
 * `width` chooses a resized rendition; zero keeps the original.
 */
export function warmImages(
  urls: Array<string | null | undefined>,
  width = 0,
): void {
  if (!isTauri || S.offlineMode) return;
  const wanted: string[] = [];
  for (const url of urls) {
    if (!url || !url.startsWith("http")) continue;
    const key = pictureKey(url, width);
    if (cachedPictures.has(key) || requested.has(key)) continue;
    requested.add(key);
    wanted.push(url);
  }
  if (wanted.length === 0) return;
  void invoke<CachedImage[]>("cache_images", { urls: wanted, maxWidth: width })
    .then((entries) => {
      let landed = false;
      for (const entry of entries) {
        if (entry.dataUrl) {
          rememberPicture(entry.url, width, entry.dataUrl);
          // The memory map can evict the picture later; a later warm may read
          // the same file from disk again instead of calling the network.
          requested.delete(pictureKey(entry.url, width));
          landed = true;
        }
      }
      if (landed) swapPaintedImages();
    })
    .catch(() => {
      // A cache miss is not an error: the network URL stays on screen.
      for (const url of wanted) requested.delete(pictureKey(url, width));
    });
}

/**
 * Reads pictures the disk cache already holds, without a network request. The
 * library calls this before its first paint, so a cover the player has seen in
 * an earlier session is painted local even when the connection is slow.
 */
export async function primeCachedImages(
  urls: Array<string | null | undefined>,
  width = 0,
): Promise<number> {
  if (!isTauri) return 0;
  const wanted: string[] = [];
  for (const url of urls) {
    if (!url || !url.startsWith("http")) continue;
    const key = pictureKey(url, width);
    if (cachedPictures.has(key) || priming.has(key)) continue;
    priming.add(key);
    wanted.push(url);
  }
  if (wanted.length === 0) return 0;
  let landed = 0;
  try {
    const entries = await invoke<CachedImage[]>("cached_images", { urls: wanted, maxWidth: width });
    for (const entry of entries) {
      if (!entry.dataUrl) continue;
      rememberPicture(entry.url, width, entry.dataUrl);
      landed += 1;
    }
    if (landed > 0) swapPaintedImages();
    return landed;
  } catch {
    return 0;
  } finally {
    for (const url of wanted) priming.delete(pictureKey(url, width));
  }
}

/**
 * Repaints every element that asked for a URL, now that some are local. The
 * hero paints its picture twice (an `<img>` over a blurred backdrop), and a
 * backdrop left on the network URL would download again on every open.
 */
function swapPaintedImages(): void {
  document.querySelectorAll<HTMLElement>("[data-img-url]").forEach((node) => {
    const url = node.dataset.imgUrl;
    if (!url) return;
    const width = Number(node.dataset.imgWidth ?? "0") || 0;
    const local =
      cachedPictures.get(pictureKey(url, width)) ??
      cachedPictures.get(pictureKey(url, 0));
    if (!local) return;
    if (node instanceof HTMLImageElement) {
      if (node.src !== local) node.src = local;
      return;
    }
    node.style.backgroundImage = `url("${local}")`;
  });
}

/** How much room the picture cache takes on disk, in bytes. */
export const imageCacheSize = () => invoke<number>("image_cache_size");

/** Empties the picture cache; returns the bytes it held. */
export async function clearImageCache(): Promise<number> {
  const bytes = await invoke<number>("clear_image_cache");
  cachedPictures.clear();
  requested.clear();
  cachedBytes = 0;
  return bytes;
}

/**
 * Warms the hero art of the recently played games, once the window is idle.
 *
 * It used to run at boot, which is where the first version hurt: on a slow
 * connection a burst of downloads started while the app was still painting.
 * Nothing here is needed for the first paint — by the time the user clicks a
 * game, its picture is on disk and the page never waits for the network.
 */
export function prefetchRecentPicturesWhenIdle(): void {
  const run = (): void => {
    const urls: string[] = [];
    for (const appName of S.epicRecent.slice(0, 8)) {
      const summary = summaryOf(appName);
      const art = summary ? epicWideArt(summary) || summary.cover : "";
      if (art) urls.push(art);
    }
    warmImages(urls, IMAGE_HERO_WIDTH);
  };
  const idleHost = window as Window & { requestIdleCallback?: (cb: () => void) => number };
  if (typeof idleHost.requestIdleCallback === "function") idleHost.requestIdleCallback(run);
  else window.setTimeout(run, 4000);
}
