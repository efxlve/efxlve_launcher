// Page script for the embedded YouTube and YouTube Music players
// (`youtube_host.rs`).
//
// YouTube and YouTube Music play through a plain HTML5 <video> element inside
// the webview, so the launcher needs no extra player engine: this script only
// reports what the page is doing and forwards the launcher's transport
// commands back to the page.
//
// State leaves the page through the URL fragment (`#efxlve=<json>`), the same
// channel the Spotify page uses: it needs no navigation and no Tauri IPC
// (remote pages must not be able to call launcher commands). Every tick
// rewrites the fragment with `history.replaceState`, so the page keeps
// playing.
//
// Everything here is defensive: a renamed component or selector only loses
// the affected readout, never playback.

(() => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (window.__efxlveMediaBooted) return;
  window.__efxlveMediaBooted = true;

  const isMusic = location.hostname === "music.youtube.com";
  let lastRaw = "";
  let lastPublishAt = 0;
  let lastQuality = "";
  let isParkedQuality = false;
  let lastPlayingAt = 0;
  let lastUserInteractAt = 0;

  const visible = (el) => Boolean(el && el.getClientRects().length);

  // YouTube Music keeps its player inside a Polymer shadow root in some
  // builds; the deep helpers reach the same elements without a full tree walk
  // on every tick.
  const PLAYER_HOSTS = "ytmusic-player, ytmusic-app, ytd-app";
  const deepOne = (selector, root = document) => {
    const direct = root.querySelector(selector);
    if (direct) return direct;
    for (const host of root.querySelectorAll(PLAYER_HOSTS)) {
      if (host.shadowRoot) {
        const found = host.shadowRoot.querySelector(selector);
        if (found) return found;
      }
    }
    return null;
  };
  const deepAll = (selector, root = document) => {
    const list = Array.from(root.querySelectorAll(selector));
    for (const host of root.querySelectorAll(PLAYER_HOSTS)) {
      if (host.shadowRoot) list.push(...host.shadowRoot.querySelectorAll(selector));
    }
    return list;
  };

  const allVideos = () => deepAll("video");
  const mainVideo = () => {
    const list = allVideos();
    return list.find((video) => !video.paused && !video.ended) || list[0] || null;
  };

  const sessionMeta = () => {
    const session = navigator.mediaSession;
    const meta = (session && session.metadata) || null;
    if (!meta) return null;
    return {
      title: meta.title || "",
      artist: meta.artist || "",
      album: meta.album || "",
      art:
        meta.artwork && meta.artwork.length
          ? meta.artwork[meta.artwork.length - 1].src || ""
          : "",
    };
  };

  const text = (el) => (el && el.textContent ? el.textContent.trim() : "");

  /** Title/artist fallbacks for the moments before Media Session updates. */
  const domMeta = () => {
    if (isMusic) {
      return {
        title: text(deepOne("ytmusic-player-bar .title")),
        artist: text(deepOne("ytmusic-player-bar .byline")),
        album: "",
        art: "",
      };
    }
    return {
      title: text(
        deepOne(
          "ytd-watch-metadata #title h1 yt-formatted-string, #title h1 yt-formatted-string",
        ),
      ),
      artist: text(
        deepOne(
          "ytd-watch-metadata #owner #channel-name a, #owner #channel-name a",
        ),
      ),
      album: "",
      art: "",
    };
  };

  const skipButton = () => {
    const button = deepOne(
      ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern",
    );
    return visible(button) ? button : null;
  };

  const adShowing = () =>
    Boolean(
      document.querySelector(
        "#movie_player.ad-showing, ytmusic-player.ad-showing, .html5-video-player.ad-showing",
      ),
    );

  const liveBadge = () => {
    const player = deepOne("#movie_player");
    if (player && typeof player.getVideoData === "function") {
      try {
        if (player.getVideoData()?.isLive) return true;
      } catch {}
    }
    const badge = deepOne(
      "#movie_player.ytp-live .ytp-live-badge, .html5-video-player.ytp-live .ytp-live-badge",
    );
    return visible(badge);
  };

  const snapshot = () => {
    const video = mainVideo();
    const meta = sessionMeta() || domMeta();
    const duration =
      video && Number.isFinite(video.duration) && video.duration > 0
        ? Math.round(video.duration * 1000)
        : 0;
    const videoId = (() => {
      try {
        const parsed = new URL(location.href);
        const current = parsed.searchParams.get("v");
        if (current) return current;
        const pathMatch = parsed.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/);
        if (pathMatch && pathMatch[1]) return pathMatch[1];
      } catch {}
      const player = document.querySelector("#movie_player");
      if (player && typeof player.getVideoData === "function") {
        try {
          const id = player.getVideoData()?.video_id;
          if (id) return id;
        } catch {}
      }
      const link = document.querySelector(
        'ytmusic-player-bar a[href*="watch?v="], .ytp-title-link[href*="watch?v="]',
      );
      if (link) {
        try {
          const id = new URL(link.href).searchParams.get("v");
          if (id) return id;
        } catch {}
      }
      const canonical = document.querySelector('link[rel="canonical"]');
      if (canonical) {
        try {
          const id = new URL(canonical.href).searchParams.get("v");
          if (id) return id;
        } catch {}
      }
      return "";
    })();
    const art =
      meta.art ||
      (videoId && !isMusic ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg` : "");
    return {
      title: meta.title || (video && video.title) || "",
      artist: meta.artist || "",
      album: meta.album || "",
      art,
      playing: Boolean(
        video && !video.paused && !video.ended && video.readyState > 1,
      ),
      positionMs: video ? Math.max(0, Math.round(video.currentTime * 1000)) : 0,
      durationMs: duration,
      videoId,
      volumePercent: video ? Math.round(video.volume * 100) : 100,
      muted: Boolean(video && video.muted),
      rate: video ? video.playbackRate : 1,
      isLive:
        Boolean(video && video.readyState > 0 && video.duration === Infinity) ||
        liveBadge(),
      isAd: adShowing(),
      canSkipAd: Boolean(skipButton()),
      url: location.href.split("#")[0],
    };
  };

  /** Publishes the page state in the fragment; no navigation, no audio stop. */
  const publish = (force) => {
    const next = snapshot();
    const raw = JSON.stringify(next);
    if (!force && raw === lastRaw) return;
    lastRaw = raw;
    lastPublishAt = Date.now();
    try {
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search + "#efxlve=" + encodeURIComponent(raw),
      );
    } catch {
      // Browsers throttle very frequent URL updates; the next tick retries.
    }
  };

  // --- "Are you still watching?" -------------------------------------------
  // A long game session pauses the video behind the panel and opens a single-
  // button confirmation dialog (`ytmusic-you-there-renderer` or a cancel-less
  // `yt-confirm-dialog-renderer`). Never click generic confirmation dialogs
  // (delete playlist, unsubscribe, sign out), which carry a visible cancel
  // button or open right after a user click.
  const answered = new WeakSet();

  const answerIdlePrompt = () => {
    const video = mainVideo();
    if (!video) return;
    const now = Date.now();
    if (!video.paused && !video.ended) {
      lastPlayingAt = now;
      return;
    }
    // Only auto-resume when playback stopped recently without a user gesture.
    if (now - lastPlayingAt > 15_000 || now - lastUserInteractAt < 4_000) return;

    const musicPrompt = deepOne("ytmusic-you-there-renderer");
    let dialog = visible(musicPrompt) ? musicPrompt : null;
    if (!dialog) {
      const candidate = deepOne("yt-confirm-dialog-renderer");
      if (candidate && visible(candidate)) {
        const cancelBtn = candidate.querySelector("#cancel-button");
        // Destructive dialogs (delete, unsubscribe, sign out) always show a
        // cancel button; the idle "Continue watching?" prompt hides it.
        if (!visible(cancelBtn)) dialog = candidate;
      }
    }
    if (!dialog || answered.has(dialog)) return;
    const button = dialog.querySelector(
      "#confirm-button button, #confirm-button, yt-button-shape button, button",
    );
    if (!button || !visible(button)) return;
    answered.add(dialog);
    button.click();
    window.setTimeout(() => publish(true), 250);
  };

  // --- Transport --------------------------------------------------------------

  const click = (selector) => {
    const node = deepOne(selector);
    if (!node) return false;
    node.click();
    return true;
  };

  const pause = () => {
    const player = deepOne("#movie_player, ytmusic-player");
    if (player && typeof player.pauseVideo === "function") {
      try {
        player.pauseVideo();
      } catch {}
    }
    const video = mainVideo();
    if (video && !video.paused) video.pause();
  };

  const play = () => {
    const video = mainVideo();
    if (!video) return;
    const player = deepOne("#movie_player, ytmusic-player");
    if (player && typeof player.playVideo === "function") {
      player.playVideo();
      return;
    }
    void video.play().catch(() => undefined);
  };

  const seekRatio = (ratio) => {
    const video = mainVideo();
    const value = Math.max(0, Math.min(1, Number(ratio) || 0));
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    video.currentTime = value * video.duration;
  };

  const clamp = (value, min, max) =>
    Math.max(min, Math.min(max, Number(value) || 0));

  window.__efxlveMediaControl = (action, value) => {
    const video = mainVideo();
    switch (action) {
      case "playpause":
        if (video && !video.paused) pause();
        else play();
        break;
      case "play":
        play();
        break;
      case "pause":
        pause();
        break;
      case "next":
        if (!click(".ytp-next-button, ytmusic-player-bar .next-button")) {
          // The player bar may still be rebuilding after a wake.
          window.setTimeout(
            () => click(".ytp-next-button, ytmusic-player-bar .next-button"),
            350,
          );
        }
        break;
      case "previous":
        if (!click(".ytp-prev-button, ytmusic-player-bar .previous-button")) {
          window.setTimeout(
            () => click(".ytp-prev-button, ytmusic-player-bar .previous-button"),
            350,
          );
        }
        break;
      case "seek":
        seekRatio(value);
        break;
      case "volume": {
        const pct = Math.round(clamp(value, 0, 100));
        const player = deepOne("#movie_player");
        if (player && typeof player.setVolume === "function") {
          try {
            player.setVolume(pct);
            if (pct > 0 && typeof player.unMute === "function") player.unMute();
          } catch {}
        }
        if (video) {
          video.volume = pct / 100;
          if (video.volume > 0) video.muted = false;
        }
        break;
      }
      case "mute": {
        const player = deepOne("#movie_player");
        const nextMuted = video ? !video.muted : true;
        if (player) {
          try {
            if (nextMuted && typeof player.mute === "function") player.mute();
            else if (!nextMuted && typeof player.unMute === "function") player.unMute();
          } catch {}
        }
        if (video) video.muted = nextMuted;
        break;
      }
      case "rate":
        if (video) video.playbackRate = clamp(value, 0.25, 2);
        break;
      case "skipad": {
        const button = skipButton();
        if (button) button.click();
        break;
      }
      case "like":
        click(
          '#segmented-like-button button, ytd-toggle-button-renderer#like-button button, ytmusic-like-button-renderer #button-shape-like button, ytmusic-like-button-renderer #like-button',
        );
        break;
      default:
        break;
    }
    window.setTimeout(() => publish(true), 150);
  };

  window.__efxlveMediaSeek = (ratio) => {
    seekRatio(ratio);
    window.setTimeout(() => publish(true), 150);
  };

  // --- Background playback ----------------------------------------------------
  // The launcher parks the page off-screen while a video keeps playing. A 4K
  // decode behind a game wastes the GPU, so the video stream drops to 144p
  // while parked; the DASH audio stream is separate and stays untouched.
  window.__efxlveMediaPark = (parked) => {
    if (isMusic) return;
    const player = deepOne("#movie_player");
    if (!player) return;
    try {
      if (parked) {
        // Do not overwrite `lastQuality` on a repeated park call, or the
        // player would remember "tiny" and stay locked at 144p on return.
        if (!isParkedQuality) {
          const current =
            typeof player.getPlaybackQuality === "function"
              ? player.getPlaybackQuality() || ""
              : "";
          if (current && current !== "tiny" && current !== "small") {
            lastQuality = current;
          } else {
            lastQuality = "";
          }
          isParkedQuality = true;
        }
        if (typeof player.setPlaybackQualityRange === "function") {
          player.setPlaybackQualityRange("tiny", "small");
        }
      } else {
        if (!isParkedQuality) return;
        isParkedQuality = false;
        const restore = lastQuality;
        lastQuality = "";
        if (typeof player.setPlaybackQualityRange === "function") {
          if (restore && restore !== "auto") {
            player.setPlaybackQualityRange(restore, restore);
          } else {
            player.setPlaybackQualityRange("tiny", "highres");
          }
        }
        if (restore && restore !== "auto" && typeof player.setPlaybackQuality === "function") {
          player.setPlaybackQuality(restore);
        }
      }
    } catch {
      // A player API change only costs the quality switch, not playback.
    }
  };

  // --- Boot -------------------------------------------------------------------

  const tick = () => {
    answerIdlePrompt();
    const now = Date.now();
    const video = mainVideo();
    const playing = Boolean(video && !video.paused && !video.ended);
    if (!playing && now - lastPublishAt < 3000) return;
    publish(false);
  };

  const boot = () => {
    const markInteract = () => {
      lastUserInteractAt = Date.now();
    };
    document.addEventListener("pointerdown", markInteract, true);
    document.addEventListener("keydown", markInteract, true);
    // Media events do not bubble, but they still reach a capture listener on
    // the document; they make the launcher react to a press within a frame.
    for (const event of [
      "play",
      "pause",
      "ended",
      "seeked",
      "volumechange",
      "ratechange",
    ]) {
      document.addEventListener(event, () => publish(true), true);
    }
    // YouTube's router replaces the URL (and drops the fragment) on every
    // internal navigation; republish right after it settles.
    document.addEventListener("yt-navigate-finish", () => publish(true));
    document.addEventListener("yt-page-data-updated", () => publish(false));
    window.addEventListener("popstate", () => publish(true));
    document.addEventListener("visibilitychange", () => publish(true));
    window.setInterval(tick, 1000);
    publish(true);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
