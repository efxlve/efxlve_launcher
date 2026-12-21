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
import { hasConnection, offlineReady } from "./offline";
import { epicWideArt, summaryOf } from "./selectors";
import { S } from "./state";

interface CachedImage {
  url: string;
  dataUrl: string;
}

/** URL → `data:` URL, for the pictures already on disk. */
const cachedPictures = new Map<string, string>();
/** `url` → `width` → `data:` URL, so a fallback lookup never scans the LRU. */
const cachedByUrl = new Map<string, Map<number, string>>();
/** Keep the decoded data URLs bounded; a long session must not grow forever. */
const PICTURE_CACHE_LIMIT = 160;
/** Strings are UTF-16; a 20 MB payload is roughly 40 MB of JS memory. */
const PICTURE_CACHE_BYTES_LIMIT = 20 * 1024 * 1024;
let cachedBytes = 0;
/** Network cache requests in flight, so a repaint does not ask twice. */
const requested = new Set<string>();
/** Cache-only reads in flight, so a second render does not repeat the IPC. */
const priming = new Set<string>();
/** URLs whose last fetch failed; retried after a cooldown or a connection change. */
const failedAt = new Map<string, number>();
const RETRY_AFTER_MS = 30_000;
/** Rust accepts at most 64 URLs per call; small chunks also keep a batch below
    the base64 memory budget and let every answer swap painted cards at once. */
const MAX_BATCH_URLS = 16;
/** Only two cache batches run at once; a large grid queues the rest instead of
    firing dozens of IPC calls and base64 decodes together. */
const MAX_IN_FLIGHT_BATCHES = 2;
interface PendingImageBatch {
  urls: string[];
  width: number;
}
let activeImageBatches = 0;
let cacheGeneration = 0;
const pendingImageBatches: PendingImageBatch[] = [];
/** A 1x1 transparent GIF: what an uncached image paints while offline, so the
    WebView never reaches for its network URL behind the offline gate. */
const BLANK_IMAGE =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** Standard renditions: the CSS size and the cache request must not drift. */
export const IMAGE_HERO_WIDTH = 1600;
export const IMAGE_SHOT_WIDTH = 640;
export const IMAGE_COVER_WIDTH = 480;
export const IMAGE_THUMB_WIDTH = 240;

function pictureKey(url: string, width: number): string {
  return `${width}|${url}`;
}

function remoteImagesAllowed(): boolean {
  return !S.offlineMode && hasConnection();
}

/**
 * The local copy of a URL, if this session holds one. Any cached rendition is
 * acceptable as a fallback (a cover painted at 480 can fill a hero slot while
 * the hero rendition is still being fetched or when the network is gone).
 */
export function localImage(url: string | null | undefined, width = 0): string | null {
  if (!url) return null;
  if (!url.startsWith("http")) return url;
  const widths = cachedByUrl.get(url);
  if (!widths) return null;
  const exact = widths.get(width);
  if (exact) return exact;
  const original = widths.get(0);
  if (original) return original;
  let bestWidth = -1;
  let best: string | null = null;
  for (const [cachedWidth, data] of widths) {
    if (cachedWidth > bestWidth) {
      bestWidth = cachedWidth;
      best = data;
    }
  }
  return best;
}

/**
 * The source to paint: the cached picture when there is one, the URL otherwise.
 * Offline (the switch or the OS connection) an uncached picture stays blank
 * instead of falling back to a network request.
 */
export function cachedImage(url: string | null | undefined, width = 0): string {
  if (!url) return "";
  if (!url.startsWith("http")) return url;
  const local = localImage(url, width);
  if (local) return local;
  return remoteImagesAllowed() ? url : BLANK_IMAGE;
}

function rememberPicture(url: string, width: number, dataUrl: string): void {
  const key = pictureKey(url, width);
  const previous = cachedPictures.get(key);
  if (previous) cachedBytes -= previous.length;
  cachedPictures.set(key, dataUrl);
  cachedBytes += dataUrl.length;
  let byUrl = cachedByUrl.get(url);
  if (!byUrl) {
    byUrl = new Map();
    cachedByUrl.set(url, byUrl);
  }
  byUrl.set(width, dataUrl);
  while (
    cachedPictures.size > PICTURE_CACHE_LIMIT ||
    cachedBytes > PICTURE_CACHE_BYTES_LIMIT
  ) {
    const oldest = cachedPictures.keys().next().value;
    if (!oldest) break;
    cachedBytes -= cachedPictures.get(oldest)?.length ?? 0;
    cachedPictures.delete(oldest);
    const sep = oldest.indexOf("|");
    if (sep >= 0) {
      const oldUrl = oldest.slice(sep + 1);
      const oldWidth = Number(oldest.slice(0, sep));
      const widths = cachedByUrl.get(oldUrl);
      if (widths) {
        widths.delete(oldWidth);
        if (widths.size === 0) cachedByUrl.delete(oldUrl);
      }
    }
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
    const url = key.slice(2);
    const widths = cachedByUrl.get(url);
    if (widths) {
      widths.delete(0);
      if (widths.size === 0) cachedByUrl.delete(url);
    }
  }
}

/** A failed `<img>` became a `.pcover` placeholder; restore it when a
 * connection change gives the picture another chance. */
function restorePlaceholder(node: HTMLElement, src: string): void {
  const img = document.createElement("img");
  img.className = node.className.replace(/\bpcover\b/g, "").trim();
  img.alt = "";
  img.decoding = "async";
  const loading = node.getAttribute("loading");
  if (loading) img.setAttribute("loading", loading);
  for (const attr of [...node.attributes]) {
    if (attr.name.startsWith("data-")) img.setAttribute(attr.name, attr.value);
  }
  img.src = src;
  node.replaceWith(img);
}

function rememberFailure(key: string): void {
  failedAt.set(key, Date.now());
  if (failedAt.size > 512) {
    const oldest = failedAt.keys().next().value;
    if (oldest !== undefined) failedAt.delete(oldest);
  }
}

function cssUrl(value: string): string {
  return value.replace(/["'\\\n\r]/g, (ch) => `\\${ch}`);
}

/** Writes one local answer into the DOM and returns true when it was painted. */
function paintLocal(node: HTMLElement, local: string): boolean {
  if (node instanceof HTMLImageElement) {
    const current = node.getAttribute("src") || "";
    if (current === local) return true;
    // The WebView already fetched and decoded this cover from its network URL:
    // overwriting `src` with the base64 copy would throw that texture away and
    // decode the same picture a second time. The local copy stays in the
    // memory cache for future mounts, and the offline switch repaints load it
    // through refreshPaintedImages.
    if (remoteImagesAllowed() && node.complete && node.naturalWidth > 0 && current.startsWith("http")) {
      return false;
    }
    node.src = local;
    return true;
  }
  if (node.classList.contains("pcover") && node.dataset.imgUrl) {
    restorePlaceholder(node, local);
    return true;
  }
  if (!node.style.backgroundImage.includes(cssUrl(local))) {
    node.style.backgroundImage = `url("${cssUrl(local)}")`;
  }
  return true;
}

function paintRemote(node: HTMLElement, url: string): void {
  if (node instanceof HTMLImageElement) {
    const current = node.getAttribute("src") || "";
    // A data URL may be a cache hit that has since left the bounded memory map;
    // keeping it avoids reloading a picture that is already on screen.
    if (!current || current === BLANK_IMAGE) node.src = url;
    return;
  }
  if (node.classList.contains("pcover") && node.dataset.imgUrl) {
    restorePlaceholder(node, url);
    return;
  }
  const current = node.style.backgroundImage || "";
  if (!current || current === "none") node.style.backgroundImage = `url("${cssUrl(url)}")`;
}

function paintBlank(node: HTMLElement): void {
  if (node instanceof HTMLImageElement) {
    const current = node.getAttribute("src") || "";
    if (!current.startsWith("data:")) node.src = BLANK_IMAGE;
    return;
  }
  const current = node.style.backgroundImage || "";
  const isLocal = current.includes('url("data:') || current.includes("url('data:");
  if (!isLocal) node.style.backgroundImage = "none";
}

/** Applies the best currently allowed source to one painted node. */
function applyPaintedImage(node: HTMLElement, url: string, width: number): void {
  const local = localImage(url, width);
  if (local) {
    paintLocal(node, local);
    return;
  }
  if (remoteImagesAllowed()) paintRemote(node, url);
  else paintBlank(node);
}

/**
 * Repaints every element that asked for a URL, now that some are local. The
 * hero paints its picture twice (an `<img>` over a blurred backdrop), and a
 * backdrop left on the network URL would download again on every open.
 */
function swapPaintedImages(urls?: ReadonlySet<string>): void {
  document.querySelectorAll<HTMLElement>("[data-img-url]").forEach((node) => {
    const url = node.dataset.imgUrl;
    if (!url || !url.startsWith("http")) return;
    if (urls && !urls.has(url)) return;
    const width = Number(node.dataset.imgWidth ?? "0") || 0;
    applyPaintedImage(node, url, width);
  });
}

let pendingSwapUrls = new Set<string>();
let swapTimer = 0;
/** Optional caller-supplied pause (the library holds swaps while it scrolls). */
let swapHold: (() => boolean) | null = null;

/**
 * Registers a check that pauses DOM image swaps while it returns true. Memory
 * cache entries are still updated immediately; only the `src` rewrite waits,
 * so covers that mount later already paint the local copy from markup.
 */
export function setImageSwapHold(check: (() => boolean) | null): void {
  swapHold = check;
}

/** Applies pending swaps now unless the hold is active (then retries shortly). */
export function flushPaintedSwaps(): void {
  if (swapTimer) {
    window.clearTimeout(swapTimer);
    swapTimer = 0;
  }
  if (pendingSwapUrls.size === 0) return;
  if (swapHold?.()) {
    swapTimer = window.setTimeout(flushPaintedSwaps, 150);
    return;
  }
  const urls = pendingSwapUrls;
  pendingSwapUrls = new Set();
  swapPaintedImages(urls);
}

/**
 * Schedules the DOM half of a warm batch. Rewriting `src` decodes another image;
 * doing that in the IPC promise callback can land in the middle of a scroll
 * frame, so it runs on a short timer and pauses while the grid is scrolling.
 */
function schedulePaintedSwap(urls: ReadonlySet<string>): void {
  for (const url of urls) pendingSwapUrls.add(url);
  if (swapTimer) return;
  swapTimer = window.setTimeout(flushPaintedSwaps, 50);
}

/** Applies swaps immediately unless the caller paused painting (library scroll). */
function requestPaintedSwap(urls: ReadonlySet<string>): void {
  if (!swapHold?.()) {
    swapPaintedImages(urls);
    return;
  }
  schedulePaintedSwap(urls);
}

/**
 * Applies a connectivity change to everything currently painted: turns remote
 * sources blank when offline, restores and warms them when the connection or
 * the offline switch returns. Pictured cards carried their original URL in
 * `data-img-url`, so a toggle does not need a full library rebuild.
 */
export function refreshPaintedImages(): void {
  const missing = new Map<number, Set<string>>();
  document.querySelectorAll<HTMLElement>("[data-img-url]").forEach((node) => {
    const url = node.dataset.imgUrl;
    if (!url || !url.startsWith("http")) return;
    const width = Number(node.dataset.imgWidth ?? "0") || 0;
    applyPaintedImage(node, url, width);
    // A fallback rendition paints something now, but the requested width is
    // still worth downloading once back online.
    if (!cachedPictures.has(pictureKey(url, width))) {
      let group = missing.get(width);
      if (!group) {
        group = new Set();
        missing.set(width, group);
      }
      group.add(url);
    }
  });
  for (const [width, urls] of missing) {
    if (remoteImagesAllowed()) warmImages([...urls], width);
    else void primeCachedImages([...urls], width);
  }
}

/** Clears failure cooldowns and re-syncs painted pictures after a switch or an
 * OS online/offline event. */
export function handleImageConnectivityChange(): void {
  failedAt.clear();
  refreshPaintedImages();
}

/**
 * Runs queued warm batches with bounded concurrency. Offline, a queued batch
 * switches to the cache-only command so it never starts a download after the
 * connection or offline switch changed.
 */
function drainImageBatches(): void {
  while (activeImageBatches < MAX_IN_FLIGHT_BATCHES && pendingImageBatches.length > 0) {
    const batch = pendingImageBatches.shift();
    if (!batch) break;
    activeImageBatches += 1;
    const { urls: chunk, width } = batch;
    const generation = cacheGeneration;
    const command = remoteImagesAllowed() ? "cache_images" : "cached_images";
    void invoke<CachedImage[]>(command, { urls: chunk, maxWidth: width })
      .then((entries) => {
        // clearImageCache() ran while this answer was in flight; do not
        // repopulate memory with pictures from the cleared cache.
        if (generation !== cacheGeneration) return;
        const returned = new Map<string, string>();
        for (const entry of entries) returned.set(entry.url, entry.dataUrl || "");
        let painted = false;
        const paintedUrls = new Set<string>();
        for (const url of chunk) {
          const key = pictureKey(url, width);
          const data = returned.get(url) || "";
          if (data) {
            rememberPicture(url, width, data);
            failedAt.delete(key);
            painted = true;
            paintedUrls.add(url);
          } else {
            // A miss may be a dropped connection: keep it retryable instead
            // of latching the URL for the rest of the session.
            rememberFailure(key);
          }
          requested.delete(key);
        }
        // One pass per batch, touching only the URLs this batch added. The DOM
        // swap is scheduled so it cannot decode mid-scroll (see schedulePaintedSwap).
        if (painted) schedulePaintedSwap(paintedUrls);
      })
      .catch(() => {
        if (generation !== cacheGeneration) return;
        for (const url of chunk) {
          const key = pictureKey(url, width);
          requested.delete(key);
          rememberFailure(key);
        }
      })
      .finally(() => {
        activeImageBatches -= 1;
        drainImageBatches();
      });
  }
}

/**
 * True while warm batches are queued or in flight. Background preloaders use
 * this to pace themselves instead of piling dozens of IPC batches on top of
 * each other while the player is interacting with the library.
 */
export function imageWarmBusy(): boolean {
  return activeImageBatches > 0 || pendingImageBatches.length > 0;
}

/**
 * Asks for a batch of pictures in the background and swaps whatever is on screen
 * when the answers land. Safe to call with duplicates, `null`s and data URLs.
 * `width` chooses a resized rendition; zero keeps the original.
 *
 * Offline, this only reads what the disk cache already holds (`cached_images`),
 * so a page opened while offline still paints its cached hero. When connected,
 * misses are downloaded once and kept for the next launch.
 */
export function warmImages(
  urls: Array<string | null | undefined>,
  width = 0,
): void {
  if (!isTauri) return;
  const list = [...urls];
  void offlineReady().then(() => {
    if (!remoteImagesAllowed()) {
      void primeCachedImages(list, width);
      return;
    }
    const wanted: string[] = [];
    const seen = new Set<string>();
    const now = Date.now();
    for (const url of list) {
      if (!url || !url.startsWith("http")) continue;
      const key = pictureKey(url, width);
      if (cachedPictures.has(key) || requested.has(key) || seen.has(key)) continue;
      const failed = failedAt.get(key);
      if (failed !== undefined && now - failed < RETRY_AFTER_MS) continue;
      seen.add(key);
      requested.add(key);
      wanted.push(url);
    }
    if (wanted.length === 0) return;

    for (let start = 0; start < wanted.length; start += MAX_BATCH_URLS) {
      pendingImageBatches.push({ urls: wanted.slice(start, start + MAX_BATCH_URLS), width });
    }
    drainImageBatches();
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
  const seen = new Set<string>();
  for (const url of urls) {
    if (!url || !url.startsWith("http")) continue;
    const key = pictureKey(url, width);
    if (cachedPictures.has(key) || priming.has(key) || seen.has(key)) continue;
    seen.add(key);
    priming.add(key);
    wanted.push(url);
  }
  if (wanted.length === 0) return 0;
  const generation = cacheGeneration;

  let landed = 0;
  try {
    for (let start = 0; start < wanted.length; start += MAX_BATCH_URLS) {
      const chunk = wanted.slice(start, start + MAX_BATCH_URLS);
      try {
        const entries = await invoke<CachedImage[]>("cached_images", { urls: chunk, maxWidth: width });
        if (generation !== cacheGeneration) return landed;
        let painted = false;
        const paintedUrls = new Set<string>();
        for (const entry of entries) {
          if (!entry.dataUrl) continue;
          rememberPicture(entry.url, width, entry.dataUrl);
          painted = true;
          paintedUrls.add(entry.url);
          landed += 1;
        }
        // The swap goes through the same hold-aware queue as warm batches, so a
        // disk answer arriving mid-scroll cannot decode covers during the scroll.
        if (painted) requestPaintedSwap(paintedUrls);
      } catch {
        // A cache miss is not an error.
      } finally {
        for (const url of chunk) priming.delete(pictureKey(url, width));
      }
    }
    return landed;
  } finally {
    for (const url of wanted) priming.delete(pictureKey(url, width));
  }
}

/** How much room the picture cache takes on disk, in bytes. */
export const imageCacheSize = () => invoke<number>("image_cache_size");

/** Empties the picture cache; returns the bytes it held. */
export async function clearImageCache(): Promise<number> {
  const bytes = await invoke<number>("clear_image_cache");
  cacheGeneration += 1;
  pendingImageBatches.length = 0;
  pendingSwapUrls.clear();
  if (swapTimer) {
    window.clearTimeout(swapTimer);
    swapTimer = 0;
  }
  cachedPictures.clear();
  cachedByUrl.clear();
  requested.clear();
  failedAt.clear();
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
