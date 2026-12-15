/**
 * Recovers library covers whose first URL 404s.
 *
 * Steam's flat capsule path is missing for a lot of newer games. Those images
 * walk a short CDN list, then one batched store lookup, then the header.
 * Epic vertical-cover rewrites fall back to the original key image. Anything
 * still broken becomes the plain placeholder instead of an empty black tile.
 */

import { icon } from "../../core/icons";
import { cachedImage, IMAGE_COVER_WIDTH, warmImages } from "../../core/picture-cache";
import {
  cachedSteamCover,
  cachedSteamHero,
  forgetSteamCover,
  rememberSteamCover,
  rememberSteamHero,
  steamHeaderPortrait,
} from "../../core/steam-art-cache";
import { steamLibraryArt } from "../../steam";

const pendingImgs = new Map<string, HTMLImageElement[]>();
const queued = new Set<string>();
const inflight = new Set<string>();
let flushTimer = 0;
let installed = false;

function showPlaceholder(img: HTMLImageElement): void {
  const ph = document.createElement("div");
  // Keep the image's own classes: the profile thumbs size the placeholder and
  // the library covers switch to the plain `.pcover` tile.
  ph.className = img.className ? `${img.className} pcover` : "pcover";
  ph.innerHTML = icon("gamepad-2", 32);
  // Keep the artwork source so a later connectivity change can restore the
  // picture instead of leaving a permanent placeholder.
  for (const attr of [...img.attributes]) {
    if (attr.name.startsWith("data-")) ph.setAttribute(attr.name, attr.value);
  }
  img.replaceWith(ph);
}

function paintResolvedImage(img: HTMLImageElement, url: string): void {
  img.dataset.imgUrl = url;
  img.dataset.imgWidth = String(IMAGE_COVER_WIDTH);
  const source = cachedImage(url, IMAGE_COVER_WIDTH);
  if (img.getAttribute("src") !== source) img.src = source;
  if (source === url) warmImages([url], IMAGE_COVER_WIDTH);
}

function applyResolved(appId: string, url: string): void {
  const imgs = document.querySelectorAll<HTMLImageElement>(`img[data-steam-app="${appId}"]`);
  if (!url) {
    const header = steamHeaderPortrait(appId);
    imgs.forEach((img) => {
      img.dataset.artStep = "header";
      img.removeAttribute("data-art-pending");
      paintResolvedImage(img, header);
    });
    return;
  }
  imgs.forEach((img) => {
    img.dataset.artStep = "resolved";
    img.removeAttribute("data-art-pending");
    paintResolvedImage(img, url);
  });
}

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = 0;
    void flush();
  }, 80);
}

async function flush(): Promise<void> {
  const ids = [...queued].slice(0, 40);
  if (ids.length === 0) return;
  for (const id of ids) {
    queued.delete(id);
    inflight.add(id);
  }
  try {
    const map = await steamLibraryArt(ids);
    for (const id of ids) {
      const art = map[id];
      const cover = art?.cover || "";
      const hero = art?.hero || "";
      rememberSteamCover(id, cover);
      rememberSteamHero(id, hero);
      applyResolved(id, cover || hero);
      inflight.delete(id);
      pendingImgs.delete(id);
    }
  } catch {
    for (const id of ids) {
      inflight.delete(id);
      pendingImgs.delete(id);
      applyResolved(id, "");
    }
  }
  if (queued.size > 0) scheduleFlush();
}

function queueSteamResolve(appId: string, img: HTMLImageElement): void {
  const known = cachedSteamCover(appId);
  if (known !== undefined) {
    applyResolved(appId, known);
    return;
  }
  img.dataset.artPending = "1";
  const list = pendingImgs.get(appId) ?? [];
  list.push(img);
  pendingImgs.set(appId, list);
  if (inflight.has(appId) || queued.has(appId)) return;
  queued.add(appId);
  scheduleFlush();
}

function onArtError(ev: Event): void {
  const img = ev.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.dataset.artPending === "1") return;

  const fallback = img.dataset.artFallback;
  if (fallback) {
    delete img.dataset.artFallback;
    paintResolvedImage(img, fallback);
    return;
  }

  const appId = img.dataset.steamApp;
  if (!appId || !/^\d+$/.test(appId)) {
    // `data-cover-art` covers list thumbs that reuse the library markup
    // (downloads, hidden games); without it a 404 leaves an empty box.
    if (img.closest("[data-card-art], .lrow-art, [data-cover-art]")) showPlaceholder(img);
    return;
  }

  const step = img.dataset.artStep || "0";
  if (step === "0" && img.src.includes("library_600x900_2x.jpg")) {
    img.dataset.artStep = "1x";
    const next = img.src.replace("library_600x900_2x.jpg", "library_600x900.jpg");
    paintResolvedImage(img, next);
    return;
  }
  if (step === "header") {
    rememberSteamCover(appId, "");
    showPlaceholder(img);
    return;
  }
  if (step === "resolved") {
    // A remembered URL can go stale when Steam republishes the capsule. Drop it
    // and ask the store once; the old path only walked hero/header and could
    // stay a placeholder for the rest of the session.
    forgetSteamCover(appId);
    if (img.dataset.artRetried !== "1") {
      img.dataset.artRetried = "1";
      queueSteamResolve(appId, img);
      return;
    }
    const hero = cachedSteamHero(appId);
    if (hero) {
      img.dataset.artStep = "hero";
      paintResolvedImage(img, hero);
      return;
    }
    img.dataset.artStep = "header";
    paintResolvedImage(img, steamHeaderPortrait(appId));
    return;
  }
  if (step === "hero") {
    img.dataset.artStep = "header";
    paintResolvedImage(img, steamHeaderPortrait(appId));
    return;
  }

  queueSteamResolve(appId, img);
}

function onArtLoad(ev: Event): void {
  const img = ev.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.naturalWidth > 0) return;
  if (!img.closest("[data-card-art], .lrow-art, [data-cover-art]")) return;
  onArtError(ev);
}

/** One capture-phase listener. Image errors do not bubble. */
export function installArtFallback(): void {
  if (installed) return;
  installed = true;
  document.addEventListener("error", onArtError, true);
  document.addEventListener("load", onArtLoad, true);
}
