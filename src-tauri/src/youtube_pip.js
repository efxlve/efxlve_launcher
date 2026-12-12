// Injected into the floating YouTube / YouTube Music PiP window.
//
// The window itself loads the watch page, so the video is the window's main
// webview and cannot be hidden behind a host chrome layer (the old host+child
// design left the video black behind `pip.html`). This script injects the
// 28 px control bar into the page using pure DOM APIs (YouTube enforces
// Trusted Types CSP, which rejects raw HTML string assignment), strips the
// site chrome, keeps the URL fragment updated for the return hand-off, and
// wires the bar actions through cancelled `efxlve.local` navigations handled
// by `youtube_pip.rs`.
(() => {
  if (window.__efxlvePipBooted) {
    window.__efxlvePipMount?.();
    return;
  }
  window.__efxlvePipBooted = true;

  const isPlayerHost = () =>
    location.hostname === "www.youtube.com" ||
    location.hostname === "music.youtube.com" ||
    location.hostname === "m.youtube.com";

  let leaving = false;
  let lastFragment = "";
  let clickThrough = false;
  let userInteracted = false;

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

  const currentPositionMs = () => {
    const video = document.querySelector("#movie_player video, video");
    return video && Number.isFinite(video.currentTime) && video.currentTime > 0
      ? Math.floor(video.currentTime * 1000)
      : 0;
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
    const stripped = (document.title || "")
      .replace(/\s*-\s*YouTube(\s+Music)?\s*$/i, "")
      .trim();
    if (stripped === "YouTube" || stripped === "YouTube Music") return "";
    return stripped;
  };

  const publishState = () => {
    if (!isPlayerHost() || !document.body) return;
    const posMs = currentPositionMs();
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
  };

  const kickAutoplay = () => {
    if (!isPlayerHost()) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      if (userInteracted) {
        window.clearInterval(timer);
        return;
      }
      const video = document.querySelector("#movie_player video, video");
      if (video) {
        if (video.paused) {
          const player = document.getElementById("movie_player");
          try {
            if (player && typeof player.playVideo === "function") {
              player.playVideo();
            }
          } catch {
            /* fall back to the video element */
          }
          void video.play().catch(() => undefined);
        }
        if (!video.paused) window.clearInterval(timer);
      }
      tries += 1;
      if (tries > 12) window.clearInterval(timer);
    }, 700);
  };

  const barCss = `
    #efxlve-pip-bar {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      height: 28px !important;
      box-sizing: border-box !important;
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
      cursor: grab !important;
      pointer-events: auto !important;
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
      flex: 0 0 auto !important;
    }
  `;

  const playerCss = `
    html, body {
      overflow: hidden !important;
      background: #000 !important;
      margin: 0 !important;
      padding: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
    }
    /* The injected bar owns the top 28 px; the player starts below it. */
    ytd-masthead, #masthead-container, #secondary, #comments, #related,
    ytd-watch-metadata, #below, #chat, ytd-live-chat-frame, #panels,
    ytd-watch-next-secondary-results-renderer, ytd-merch-shelf-renderer,
    ytd-engagement-panel-section-list-renderer, ytd-miniplayer,
    #inline-preview-player, #cinematics,
    .ytp-chrome-top, .ytp-gradient-top, .ytp-cards-button, .ytp-cards-teaser,
    .ytp-miniplayer-button, .ytp-size-button,
    .ytp-pause-overlay, .ytp-ad-overlay-slot,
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
      height: 100vh !important;
      background: #000 !important;
    }
    #movie_player, #song-video .html5-video-player {
      position: fixed !important;
      top: 28px !important;
      left: 0 !important;
      width: 100vw !important;
      height: calc(100vh - 28px) !important;
      max-width: none !important;
      max-height: none !important;
      background: #000 !important;
      z-index: 10 !important;
    }
    /* YouTube's stylesheet gives .html5-video-container no explicit height
       (its child <video> is position: absolute), so overriding <video> with
       height: 100% collapses it to 0 px unless the container is also 100%. */
    #movie_player .html5-video-container,
    #song-video .html5-video-container {
      position: relative !important;
      top: 0 !important;
      left: 0 !important;
      width: 100% !important;
      height: 100% !important;
    }
    #movie_player video, #song-video video {
      position: absolute !important;
      top: 0 !important;
      left: 0 !important;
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
      align-items: center !important;
      justify-content: center !important;
      background: #000 !important;
      z-index: 5 !important;
    }
    #song-image:not([hidden]) {
      display: flex !important;
    }
    ytmusic-player[video-mode] #song-image {
      display: none !important;
    }
    #song-image img {
      max-width: 100% !important;
      max-height: 100% !important;
      object-fit: contain !important;
    }
  `;

  const style = document.createElement("style");
  style.id = "efxlve-pip-style";
  style.textContent = (isPlayerHost() ? playerCss : "") + barCss;

  const SVG_NS = "http://www.w3.org/2000/svg";

  const svgEl = (tag, attrs) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      el.setAttribute(key, value);
    }
    return el;
  };

  const makeLogo = () => {
    const svg = svgEl("svg", {
      width: "12",
      height: "12",
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
    });
    svg.appendChild(
      svgEl("rect", {
        x: "2",
        y: "5",
        width: "20",
        height: "14",
        rx: "4",
        fill: "#ff0033",
      }),
    );
    svg.appendChild(svgEl("path", { d: "M10 9l6 3-6 3z", fill: "#fff" }));
    return svg;
  };

  const makeIcon = (shapes) => {
    const svg = svgEl("svg", {
      width: "11",
      height: "11",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2.2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    });
    for (const [tag, attrs] of shapes) {
      svg.appendChild(svgEl(tag, attrs));
    }
    return svg;
  };

  const makeButton = (act, label, shapes) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.pip = act;
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.appendChild(makeIcon(shapes));
    return btn;
  };

  const applyClickThrough = (on) => {
    clickThrough = on === true;
    const hint = document.getElementById("efxlve-pip-hint");
    if (!hint) return;
    hint.hidden = !clickThrough;
    hint.textContent = clickThrough ? "Ctrl+Shift+P" : "";
  };
  window.__efxlvePipClickThrough = applyClickThrough;

  const ensureStyle = () => {
    const host = document.head || document.documentElement;
    if (!host) return;
    const expected = (isPlayerHost() ? playerCss : "") + barCss;
    if (style.textContent !== expected) style.textContent = expected;
    if (!style.isConnected) {
      host.appendChild(style);
    } else if (document.head && style.parentNode !== document.head) {
      document.head.appendChild(style);
    }
  };

  const ensureBar = () => {
    ensureStyle();
    if (!document.body || document.getElementById("efxlve-pip-bar")) {
      applyClickThrough(clickThrough);
      return;
    }
    const bar = document.createElement("div");
    bar.id = "efxlve-pip-bar";

    const titleWrap = document.createElement("span");
    titleWrap.className = "efxlve-pip-title";
    titleWrap.appendChild(makeLogo());

    const titleText = document.createElement("span");
    titleText.id = "efxlve-pip-title";
    titleText.textContent = service() === "ytmusic" ? "YouTube Music" : "YouTube";
    titleWrap.appendChild(titleText);

    const hint = document.createElement("span");
    hint.className = "efxlve-pip-hint";
    hint.id = "efxlve-pip-hint";
    hint.hidden = true;

    const cornerBtn = makeButton("corner", "Corner", [
      ["polyline", { points: "9 3 3 3 3 9" }],
      ["polyline", { points: "15 21 21 21 21 15" }],
      ["line", { x1: "3", y1: "3", x2: "10", y2: "10" }],
      ["line", { x1: "21", y1: "21", x2: "14", y2: "14" }],
    ]);
    const returnBtn = makeButton("return", "Return", [
      ["polyline", { points: "15 3 21 3 21 9" }],
      ["polyline", { points: "9 21 3 21 3 15" }],
      ["line", { x1: "21", y1: "3", x2: "14", y2: "10" }],
      ["line", { x1: "3", y1: "21", x2: "10", y2: "14" }],
    ]);
    const closeBtn = makeButton("close", "Close", [
      ["line", { x1: "18", y1: "6", x2: "6", y2: "18" }],
      ["line", { x1: "6", y1: "6", x2: "18", y2: "18" }],
    ]);

    bar.append(titleWrap, hint, cornerBtn, returnBtn, closeBtn);
    document.body.appendChild(bar);
    bar.addEventListener(
      "click",
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const act = target?.closest("[data-pip]")?.dataset.pip;
        if (!act) return;
        event.preventDefault();
        event.stopPropagation();
        if (act === "return") {
          publishState();
          fake("pip-return", {
            service: service(),
            videoId: currentVideoId(),
            positionMs: String(currentPositionMs()),
          });
          return;
        }
        fake("pip-" + act, {});
      },
      true,
    );
    bar.addEventListener(
      "mousedown",
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (event.button !== 0 || target?.closest("button")) return;
        event.preventDefault();
        event.stopPropagation();
        fake("pip-drag", {});
      },
      true,
    );
    applyClickThrough(clickThrough);
  };

  const mount = () => {
    try {
      ensureBar();
    } catch {
      /* never block state publishing */
    }
    try {
      publishState();
    } catch {
      /* never block the next tick */
    }
  };

  document.addEventListener("pointerdown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("#efxlve-pip-bar")) userInteracted = true;
  }, true);
  document.addEventListener("yt-navigate-finish", () => {
    userInteracted = false;
    mount();
    kickAutoplay();
  });
  document.addEventListener("pause", publishState, true);
  document.addEventListener("seeked", publishState, true);
  document.addEventListener("loadedmetadata", publishState, true);

  window.__efxlvePipMount = mount;
  // At document_start, only attach the stylesheet; wait until DOMContentLoaded
  // (or an existing body) before mutating the DOM or history state so initial
  // document loading is never disturbed.
  try {
    ensureStyle();
  } catch {
    /* retry on DOMContentLoaded */
  }
  if (document.readyState !== "loading" && document.body) {
    mount();
    kickAutoplay();
  } else {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        mount();
        kickAutoplay();
      },
      { once: true },
    );
  }
  window.setTimeout(mount, 1000);
  window.setTimeout(mount, 4000);
  window.setInterval(mount, 1000);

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
