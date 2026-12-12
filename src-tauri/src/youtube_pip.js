// Injected into the floating YouTube / YouTube Music PiP window.
//
// The window itself loads the watch page, so the video is the window's main
// webview and cannot be hidden behind a host chrome layer (the old host+child
// design left the video black behind `pip.html`). This script injects the
// 28 px control bar into the page, strips the site chrome, keeps the URL
// fragment updated for the return hand-off, and wires the bar actions through
// cancelled `efxlve.local` navigations handled by `youtube_pip.rs`.
(() => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (window.__efxlvePipBooted) {
    window.__efxlvePipMount?.();
    return;
  }
  window.__efxlvePipBooted = true;

  let leaving = false;
  let lastFragment = "";
  let lastSentMeta = "";
  let clickThrough = false;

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
    const titleEl = document.getElementById("efxlve-pip-title");
    if (titleEl && title) titleEl.textContent = title;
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

  const style = document.createElement("style");
  style.id = "efxlve-pip-style";
  style.textContent = `
    html, body {
      overflow: hidden !important;
      background: #000 !important;
      margin: 0 !important;
      padding: 0 !important;
    }
    /* The injected bar owns the top 28 px; the player starts below it. */
    ytd-masthead, #masthead-container, #secondary, #comments, #related,
    ytd-watch-metadata, #below, #chat, ytd-live-chat-frame, #panels,
    ytd-watch-next-secondary-results-renderer, ytd-merch-shelf-renderer,
    ytd-engagement-panel-section-list-renderer, .ytp-chrome-top,
    .ytp-gradient-top, .ytp-pause-overlay, .ytp-ad-overlay-slot,
    .ytp-fullscreen-grid, .ytp-endscreen-content, .ytp-ce-element,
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
      height: calc(100vh - 28px) !important;
      margin-top: 28px !important;
      background: #000 !important;
    }
    #movie_player, .html5-video-player {
      position: fixed !important;
      top: 28px !important;
      left: 0 !important;
      width: 100vw !important;
      height: calc(100vh - 28px) !important;
      z-index: 10 !important;
    }
    #movie_player video, #song-video video {
      width: 100% !important;
      height: 100% !important;
      object-fit: contain !important;
    }
    #song-image {
      position: fixed !important;
      top: 28px !important;
      left: 0 !important;
      width: 100vw !important;
      height: calc(100vh - 28px) !important;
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
    #efxlve-pip-bar {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      height: 28px !important;
      z-index: 2147483647 !important;
      display: flex !important;
      align-items: center !important;
      gap: 4px !important;
      padding: 0 4px 0 10px !important;
      background: #13141c !important;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07) !important;
      color: #c8ccd6 !important;
      font: 11px system-ui, -apple-system, "Segoe UI", sans-serif !important;
      user-select: none !important;
    }
    #efxlve-pip-bar .efxlve-pip-title {
      flex: 1 1 auto !important;
      min-width: 0 !important;
      display: flex !important;
      align-items: center !important;
      gap: 6px !important;
      overflow: hidden !important;
      white-space: nowrap !important;
      text-overflow: ellipsis !important;
    }
    #efxlve-pip-bar .efxlve-pip-title span {
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    #efxlve-pip-bar .efxlve-pip-hint {
      flex: 0 0 auto !important;
      font-size: 10px !important;
      color: #f5c451 !important;
    }
    #efxlve-pip-bar .efxlve-pip-hint[hidden] {
      display: none !important;
    }
    #efxlve-pip-bar button {
      width: 22px !important;
      height: 22px !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 4px !important;
      background: transparent !important;
      color: #8b90a0 !important;
      display: grid !important;
      place-items: center !important;
      cursor: pointer !important;
    }
    #efxlve-pip-bar button:hover {
      background: #242633 !important;
      color: #fff !important;
    }
    #efxlve-pip-bar svg {
      pointer-events: none !important;
    }
  `;

  const icon = (body) =>
    `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

  const applyClickThrough = (on) => {
    clickThrough = on === true;
    const hint = document.getElementById("efxlve-pip-hint");
    if (!hint) return;
    hint.hidden = !clickThrough;
    hint.textContent = clickThrough ? "Ctrl+Shift+P" : "";
  };
  window.__efxlvePipClickThrough = applyClickThrough;

  const ensureBar = () => {
    const head = document.head || document.documentElement;
    if (head && !document.getElementById("efxlve-pip-style")) {
      head.appendChild(style);
    }
    if (!document.body || document.getElementById("efxlve-pip-bar")) {
      applyClickThrough(clickThrough);
      return;
    }
    const bar = document.createElement("div");
    bar.id = "efxlve-pip-bar";
    bar.innerHTML = `
      <span class="efxlve-pip-title">
        <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="4" fill="#ff0033"/><path d="M10 9l6 3-6 3z" fill="#fff"/></svg>
        <span id="efxlve-pip-title">${service() === "ytmusic" ? "YouTube Music" : "YouTube"}</span>
      </span>
      <span class="efxlve-pip-hint" id="efxlve-pip-hint" hidden></span>
      <button type="button" data-pip="corner" title="Corner" aria-label="Corner">${icon('<polyline points="9 3 3 3 3 9"></polyline><polyline points="15 21 21 21 21 15"></polyline><line x1="3" y1="3" x2="10" y2="10"></line><line x1="21" y1="21" x2="14" y2="14"></line>')}</button>
      <button type="button" data-pip="return" title="Return" aria-label="Return">${icon('<polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line>')}</button>
      <button type="button" data-pip="close" title="Close" aria-label="Close">${icon('<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>')}</button>
    `;
    document.body.appendChild(bar);
    bar.addEventListener(
      "click",
      (event) => {
        const act = event.target.closest?.("[data-pip]")?.dataset.pip;
        if (!act) return;
        event.preventDefault();
        event.stopPropagation();
        fake("pip-" + act, {});
      },
      true,
    );
    bar.addEventListener(
      "mousedown",
      (event) => {
        if (event.button !== 0 || event.target.closest?.("button")) return;
        event.preventDefault();
        event.stopPropagation();
        fake("pip-drag", {});
      },
      true,
    );
    applyClickThrough(clickThrough);
  };

  const mount = () => {
    ensureBar();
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
  window.setInterval(() => {
    ensureBar();
    publishState();
  }, 1000);
  kickAutoplay();

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        fake("pip-close", {});
      }
    },
    true,
  );
})();
