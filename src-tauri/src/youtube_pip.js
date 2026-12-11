// Injected into the small always-on-top YouTube PiP window.
//
// YouTube's own chrome is hidden with CSS; a slim bar carries close and
// "back to Player". Both actions use the same fake `efxlve.local` navigation
// as the overlay bridge, and the host turns them into window/navigation calls.
(() => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (window.__efxlvePipBooted) {
    window.__efxlvePipMount?.();
    return;
  }
  window.__efxlvePipBooted = true;

  let leaving = false;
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
    location.href = "https://efxlve.local/" + path + "?" + query;
    window.setTimeout(() => {
      leaving = false;
    }, 1500);
  };

  const close = () => fake("pip-close", {});

  const backToPlayer = () => {
    const video = document.querySelector("video");
    const time =
      video && Number.isFinite(video.currentTime) ? Math.floor(video.currentTime) : 0;
    fake("pip-return", {
      url: location.href.split("#")[0],
      t: String(time),
      service: service(),
    });
  };

  const css = document.createElement("style");
  css.id = "efxlve-pip-style";
  css.textContent = `
    html, body { overflow: hidden !important; background: #000 !important; }
    ytd-masthead, #masthead-container, #secondary, #comments, #related,
    ytd-watch-metadata, #below, #chat, ytd-live-chat-frame, #panels,
    ytd-watch-next-secondary-results-renderer, ytd-merch-shelf-renderer,
    ytd-engagement-panel-section-list-renderer, .ytp-chrome-top,
    .ytp-gradient-top, .ytp-pause-overlay, .ytp-ad-overlay-slot,
    .ytp-fullscreen-grid, .ytp-endscreen-content, .ytp-ce-element {
      display: none !important;
    }
    #columns, #primary, #primary-inner, ytd-watch-flexy {
      margin: 0 !important;
      padding: 0 !important;
      max-width: none !important;
      width: 100% !important;
    }
    #movie_player, .html5-video-player {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
    }
    #movie_player video {
      width: 100% !important;
      height: 100% !important;
      object-fit: contain !important;
    }
    #efxlve-pip-bar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 34px;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 0 8px;
      background: linear-gradient(180deg, rgba(0,0,0,0.88), rgba(0,0,0,0.25));
      color: #fff;
      font: 12px/1.2 system-ui, sans-serif;
      -webkit-app-region: drag;
      pointer-events: auto;
    }
    #efxlve-pip-bar button {
      -webkit-app-region: no-drag;
      border: 0;
      border-radius: 7px;
      padding: 5px 9px;
      background: rgba(255,255,255,0.14);
      color: #fff;
      font: inherit;
      cursor: pointer;
    }
    #efxlve-pip-bar button:hover { background: rgba(255,255,255,0.24); }
    #efxlve-pip-bar .efx-pip-close { background: rgba(239,68,68,0.75); }
    #efxlve-pip-bar .efx-pip-label {
      opacity: 0.7;
      font-size: 11px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      -webkit-app-region: drag;
    }
  `;

  const mount = () => {
    const host = document.body;
    if (!host) return;
    if (!document.getElementById("efxlve-pip-style")) {
      (document.head || document.documentElement).appendChild(css);
    }
    if (document.getElementById("efxlve-pip-bar")) return;
    const bar = document.createElement("div");
    bar.id = "efxlve-pip-bar";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "efx-pip-back";
    back.textContent = "← Player";
    const label = document.createElement("span");
    label.className = "efx-pip-label";
    label.textContent = "PiP";
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "efx-pip-close";
    closeButton.textContent = "×";
    back.addEventListener("click", backToPlayer);
    closeButton.addEventListener("click", close);
    bar.append(back, label, closeButton);
    host.appendChild(bar);
  };

  document.addEventListener("DOMContentLoaded", mount);
  document.addEventListener("yt-navigate-finish", mount);
  window.__efxlvePipMount = mount;
  mount();
  window.setTimeout(mount, 1000);
  window.setTimeout(mount, 4000);
  if (document.body) {
    new MutationObserver(() => {
      window.__efxlvePipMount?.();
    }).observe(document.body, { childList: true });
  }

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

  // The page was opened from a user click, but autoplay can still start paused.
  let tries = 0;
  const autoplay = window.setInterval(() => {
    const video = document.querySelector("video");
    if (video) {
      if (video.paused) void video.play().catch(() => undefined);
      if (!video.paused) window.clearInterval(autoplay);
    }
    tries += 1;
    if (tries > 12) window.clearInterval(autoplay);
  }, 700);
})();
