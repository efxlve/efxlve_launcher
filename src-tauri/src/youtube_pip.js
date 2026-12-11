// Injected into the child webview of the floating YouTube / YouTube Music PiP window.
//
// The window chrome (drag strip, corner cycle, click-through, return to Player,
// close) lives in `pip.html`. This script strips YouTube and YouTube Music page
// chrome so the video or album artwork fills the frame, keeps the URL fragment
// `#efxlve=...` updated with the live video id and playback second for a clean
// return hand-off, and notifies the host bar when the track title changes.
(() => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (window.__efxlvePipBooted) {
    window.__efxlvePipMount?.();
    return;
  }
  window.__efxlvePipBooted = true;

  let leaving = false;
  let observerAttached = false;
  let lastFragment = "";
  let lastSentMeta = "";

  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!leaving) return;
      leaving = false;
      event.stopImmediatePropagation();
    },
    true,
  );

  const service = () =>
    location.hostname === "music.youtube.com" ? "ytmusic" : "youtube";

  const fake = (path, params) => {
    leaving = true;
    const query = new URLSearchParams(params).toString();
    location.href = "https://efxlve.local/" + path + (query ? "?" + query : "");
    window.setTimeout(() => {
      leaving = false;
    }, 1500);
  };

  const close = () => fake("pip-close", {});

  const css = document.createElement("style");
  css.id = "efxlve-pip-style";
  css.textContent = `
    html, body {
      overflow: hidden !important;
      background: #000 !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    /* YouTube desktop watch chrome */
    ytd-masthead, #masthead-container, #secondary, #comments, #related,
    ytd-watch-metadata, #below, #chat, ytd-live-chat-frame, #panels,
    ytd-watch-next-secondary-results-renderer, ytd-merch-shelf-renderer,
    ytd-engagement-panel-section-list-renderer, .ytp-chrome-top,
    .ytp-gradient-top, .ytp-pause-overlay, .ytp-ad-overlay-slot,
    .ytp-fullscreen-grid, .ytp-endscreen-content, .ytp-ce-element,
    /* YouTube Music chrome */
    ytmusic-nav-bar, ytmusic-player-bar, ytmusic-guide-renderer,
    #guide-wrapper, #mini-guide, #side-panel, .side-panel,
    ytmusic-player-page #av-id, ytmusic-player-page #player-page-header,
    .top-row-buttons {
      display: none !important;
    }
    #columns, #primary, #primary-inner, ytd-watch-flexy,
    ytmusic-app, ytmusic-app-layout, ytmusic-player-page,
    ytmusic-player-page #main-panel, ytmusic-player-page .content,
    ytmusic-player-page #player, ytmusic-player {
      margin: 0 !important;
      padding: 0 !important;
      max-width: none !important;
      width: 100vw !important;
      height: 100vh !important;
      inset: 0 !important;
      background: #000 !important;
    }
    #movie_player, .html5-video-player {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      z-index: 10 !important;
    }
    #movie_player video, #song-video video {
      width: 100% !important;
      height: 100% !important;
      object-fit: contain !important;
    }
    /* Audio-only YouTube Music tracks display cover art when video is absent */
    #song-image {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      background: #000 !important;
    }
    #song-image img {
      max-width: 100% !important;
      max-height: 100% !important;
      object-fit: contain !important;
    }
  `;

  const currentVideoId = () => {
    try {
      const fromQuery = new URL(location.href).searchParams.get("v");
      if (fromQuery) return fromQuery;
    } catch {
      /* ignore */
    }
    const player = document.getElementById("movie_player");
    try {
      const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
      if (data && data.video_id) return String(data.video_id);
    } catch {
      /* ignore */
    }
    return "";
  };

  const currentTitle = () => {
    const metaTitle = navigator.mediaSession?.metadata?.title;
    if (metaTitle && metaTitle.trim()) return metaTitle.trim();
    const player = document.getElementById("movie_player");
    try {
      const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
      if (data && data.title) return String(data.title).trim();
    } catch {
      /* ignore */
    }
    return (document.title || "")
      .replace(/\s*-\s*YouTube(\s+Music)?\s*$/i, "")
      .trim();
  };

  const publishState = () => {
    const video = document.querySelector("video");
    const posMs =
      video && Number.isFinite(video.currentTime) && video.currentTime > 0
        ? Math.floor(video.currentTime * 1000)
        : 0;
    const svc = service();
    const title = currentTitle();
    const videoId = currentVideoId();
    const payload = JSON.stringify({
      service: svc,
      videoId,
      positionMs: posMs,
      title,
    });
    const nextHash = "#efxlve=" + encodeURIComponent(payload);
    if (nextHash !== lastFragment) {
      lastFragment = nextHash;
      try {
        history.replaceState(history.state, "", location.pathname + location.search + nextHash);
      } catch {
        /* ignore cross-origin history edge cases */
      }
    }
    const metaKey = svc + "|" + title;
    if (title && metaKey !== lastSentMeta) {
      lastSentMeta = metaKey;
      fake("pip-meta", { service: svc, title: title.slice(0, 140) });
    }
  };

  const kickAutoplay = () => {
    let tries = 0;
    const timer = window.setInterval(() => {
      const video = document.querySelector("video");
      if (video) {
        if (video.paused) void video.play().catch(() => undefined);
        if (!video.paused) window.clearInterval(timer);
      }
      tries += 1;
      if (tries > 12) window.clearInterval(timer);
    }, 700);
  };

  const mount = () => {
    const head = document.head || document.documentElement;
    if (head && !document.getElementById("efxlve-pip-style")) {
      head.appendChild(css);
    }
    if (!observerAttached && document.body) {
      observerAttached = true;
      new MutationObserver(() => {
        if (!document.getElementById("efxlve-pip-style")) {
          (document.head || document.documentElement)?.appendChild(css);
        }
      }).observe(document.body, { childList: true });
    }
    publishState();
  };

  document.addEventListener("DOMContentLoaded", mount);
  document.addEventListener("yt-navigate-finish", () => {
    mount();
    kickAutoplay();
  });
  document.addEventListener("pause", publishState, true);
  document.addEventListener("seeked", publishState, true);
  document.addEventListener("loadedmetadata", publishState, true);

  window.__efxlvePipMount = mount;
  mount();
  window.setTimeout(mount, 1000);
  window.setTimeout(mount, 4000);
  window.setInterval(publishState, 1000);
  kickAutoplay();

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    },
    true,
  );
})();
