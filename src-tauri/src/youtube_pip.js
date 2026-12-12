// Injected into the floating multi-service Picture-in-Picture window
// (YouTube, YouTube Music, Twitch, Kick, Apple Music).
//
// The window itself loads the site directly, so the video is the window's main
// webview and cannot be hidden behind a separate host chrome layer. This script
// mounts the 28 px control bar using pure DOM APIs (zero raw HTML string
// assignment so strict Trusted Types CSP on YouTube never rejects it), strips
// surrounding page clutter so the player fills the frame below the bar,
// publishes rich live state in `#efxlve=<json>` via `history.replaceState`
// (never navigating during boot), exposes `__efxlvePipControl` /
// `__efxlvePipSeek` for the overlay & sidebar miniplayer, and routes explicit
// bar actions through cancelled `efxlve.local` navigations.
(() => {
  if (window.__efxlvePipBooted) {
    window.__efxlvePipMount?.();
    return;
  }
  window.__efxlvePipBooted = true;

  const detectService = () => {
    const h = location.hostname.toLowerCase().replace(/^www\./, "");
    if (h === "music.youtube.com") return "ytmusic";
    if (h === "youtube.com" || h === "m.youtube.com") return "youtube";
    if (h === "twitch.tv" || h.endsWith(".twitch.tv")) return "twitch";
    if (h === "kick.com" || h.endsWith(".kick.com")) return "kick";
    if (h === "music.apple.com" || h === "beta.music.apple.com") return "applemusic";
    return "";
  };

  const serviceLabel = (svc) => {
    if (svc === "ytmusic") return "YouTube Music";
    if (svc === "youtube") return "YouTube";
    if (svc === "twitch") return "Twitch";
    if (svc === "kick") return "Kick";
    if (svc === "applemusic") return "Apple Music";
    return "PiP";
  };

  let leaving = false;
  let lastFragment = "";
  let clickThrough = false;
  let opacityPercent = 100;
  let userInteracted = false;
  let barHovered = false;
  let hoverHideTimer = 0;
  let unlockHint = false;
  let unlockPeek = false;
  let lastUnlockAt = 0;

  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!leaving) return;
      leaving = false;
      event.stopImmediatePropagation();
    },
    true,
  );

  const fake = (path, params) => {
    leaving = true;
    const query = new URLSearchParams(params).toString();
    location.href = "https://efxlve.local/" + path + (query ? "?" + query : "");
    window.setTimeout(() => {
      leaving = false;
    }, 1500);
  };

  const visible = (el) => Boolean(el && el.getClientRects && el.getClientRects().length);

  const safeArt = (value) => {
    if (!value) return "";
    try {
      const url = new URL(String(value), location.href);
      return /^https?:$/.test(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };

  const deepQueryAll = (selector, root = document, depth = 0) => {
    const out = [];
    if (!root || depth > 5) return out;
    try {
      out.push(...root.querySelectorAll(selector));
    } catch {}
    if (detectService() !== "applemusic") return out;
    try {
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) {
          out.push(...deepQueryAll(selector, el.shadowRoot, depth + 1));
        }
      }
    } catch {}
    return out;
  };

  const musicKit = () => {
    if (detectService() !== "applemusic") return null;
    try {
      const mk = window.MusicKit;
      if (mk && typeof mk.getInstance === "function") return mk.getInstance();
    } catch {}
    return null;
  };

  const mainMedia = () => {
    const svc = detectService();
    if (svc === "youtube" || svc === "ytmusic") {
      const ytVid = document.querySelector("#movie_player video, #song-video video");
      if (ytVid) return ytVid;
    }
    const nodes = deepQueryAll("video, audio").filter(
      (el) => el.readyState > 0 || el.currentSrc || el.src,
    );
    if (!nodes.length) return document.querySelector("video, audio");
    return nodes.sort((a, b) => {
      const area = (el) => (el.clientWidth || 0) * (el.clientHeight || 0);
      const byArea = area(b) - area(a);
      if (byArea) return byArea;
      return Number(!b.paused && !b.ended) - Number(!a.paused && !a.ended);
    })[0];
  };

  const currentVideoId = () => {
    const svc = detectService();
    if (svc !== "youtube" && svc !== "ytmusic") return "";
    try {
      const parsed = new URL(location.href);
      const fromQuery = parsed.searchParams.get("v");
      if (fromQuery) return fromQuery;
      const pathMatch = parsed.pathname.match(/^\/(?:shorts|live)\/([^/?#]+)/);
      if (pathMatch && pathMatch[1]) return pathMatch[1];
    } catch {}
    const player = document.getElementById("movie_player");
    try {
      const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
      if (data && data.video_id) return String(data.video_id);
    } catch {}
    return "";
  };

  const textOf = (selectors) => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const txt = el && el.textContent ? el.textContent.trim() : "";
      if (txt) return txt;
    }
    return "";
  };

  const imgSrcOf = (selectors) => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const src = el && (el.currentSrc || el.src || el.getAttribute("src"));
      const clean = safeArt(src);
      if (clean) return clean;
    }
    return "";
  };

  const NON_CHANNEL = new Set([
    "directory",
    "search",
    "settings",
    "subscriptions",
    "inventory",
    "drops",
    "wallet",
    "downloads",
    "jobs",
    "turbo",
    "videos",
    "following",
    "browse",
    "categories",
    "transactions",
    "dashboard",
    "clips",
  ]);

  const channelFromPath = () => {
    const seg = location.pathname.split("/").filter(Boolean)[0] || "";
    if (!seg || NON_CHANNEL.has(seg.toLowerCase())) return "";
    return seg;
  };

  const isVodOrClip = () => {
    const p = location.pathname.toLowerCase();
    if (location.hostname.toLowerCase().startsWith("clips.")) return true;
    return (
      p.startsWith("/videos/") ||
      p.includes("/clip/") ||
      p.includes("/clips/") ||
      p.includes("/video/") ||
      new URLSearchParams(location.search).has("clip")
    );
  };

  const currentMetadata = (svc, videoId) => {
    if (svc === "applemusic") {
      const mk = musicKit();
      if (mk && mk.nowPlayingItem && mk.nowPlayingItem.attributes) {
        const a = mk.nowPlayingItem.attributes;
        const artUrl = a.artwork && a.artwork.url
          ? safeArt(String(a.artwork.url).replace(/\{w\}/g, "300").replace(/\{h\}/g, "300"))
          : "";
        return {
          title: String(a.name || ""),
          artist: String(a.artistName || ""),
          album: String(a.albumName || ""),
          art: artUrl,
        };
      }
    }

    const session = navigator.mediaSession && navigator.mediaSession.metadata;
    if (session && (session.title || session.artist)) {
      const art =
        session.artwork && session.artwork.length
          ? safeArt(session.artwork[session.artwork.length - 1].src)
          : "";
      const fallbackArt =
        !art && svc === "youtube" && videoId
          ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
          : "";
      return {
        title: String(session.title || "").trim(),
        artist: String(session.artist || "").trim(),
        album: String(session.album || "").trim(),
        art: art || fallbackArt,
      };
    }

    if (svc === "youtube" || svc === "ytmusic") {
      const player = document.getElementById("movie_player");
      let title = "";
      let artist = "";
      try {
        const data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
        if (data && data.title) title = String(data.title).trim();
        if (data && data.author) artist = String(data.author).trim();
      } catch {}
      if (!title) {
        const stripped = (document.title || "")
          .replace(/\s*-\s*YouTube(\s+Music)?\s*$/i, "")
          .trim();
        if (stripped !== "YouTube" && stripped !== "YouTube Music") title = stripped;
      }
      const art =
        svc === "youtube" && videoId
          ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
          : "";
      return { title, artist, album: "", art };
    }

    if (svc === "twitch") {
      const creator =
        textOf([".channel-info-content h1", '[data-a-target="user-channel-header-item"] h1', "h1.tw-title"]) ||
        channelFromPath();
      const streamTitle = textOf([
        '[data-a-target="stream-title"]',
        'h2[data-a-target="stream-title"]',
        'p[data-a-target="stream-title"]',
      ]);
      const category = textOf(['[data-a-target="stream-game-link"]']);
      const art = imgSrcOf([
        ".channel-info-content img.tw-image-avatar",
        '[data-a-target="user-channel-header-item"] img',
      ]);
      const docTitle = (document.title || "").replace(/\s*[|·-]\s*Twitch\s*$/i, "").trim();
      return {
        title: streamTitle || (docTitle !== "Twitch" ? docTitle : "") || creator,
        artist: creator,
        album: category,
        art,
      };
    }

    if (svc === "kick") {
      const creator =
        textOf(['[data-testid="channel-username"]', "#channel-username"]) || channelFromPath();
      const streamTitle = textOf(['[data-testid="stream-title"]', "#channel-content h1", "main h1"]);
      const art = imgSrcOf([
        'img[src*="files.kick.com/images/user/"]',
        '[data-testid="channel-avatar"] img',
      ]);
      const docTitle = (document.title || "").replace(/\s*[|·-]\s*Kick\s*$/i, "").trim();
      return {
        title: streamTitle || (docTitle !== "Kick" ? docTitle : "") || creator,
        artist: creator,
        album: "",
        art,
      };
    }

    const cleanDoc = (document.title || "")
      .replace(/\s*[|·-]\s*(Apple Music|YouTube|Twitch|Kick)\s*$/i, "")
      .trim();
    return { title: cleanDoc, artist: "", album: "", art: "" };
  };

  const detectLive = (svc, el) => {
    if (svc === "applemusic" || svc === "ytmusic") return false;
    if (svc === "youtube") {
      const player = document.getElementById("movie_player");
      try {
        if (player && typeof player.getVideoData === "function" && player.getVideoData()?.isLive) {
          return true;
        }
      } catch {}
      const badge = document.querySelector("#movie_player.ytp-live .ytp-live-badge");
      if (visible(badge)) return true;
      return Boolean(el && el.readyState > 0 && el.duration === Infinity);
    }
    if (isVodOrClip()) return false;
    if (el && el.readyState > 0 && el.duration === Infinity) return true;
    if (svc === "twitch") {
      return visible(
        document.querySelector(
          '[data-a-target="animated-channel-viewers-count"], .tw-channel-status-text-indicator, .live-indicator-container',
        ),
      );
    }
    if (svc === "kick") {
      if (visible(document.querySelector('[data-testid="live-badge"], [data-testid="viewer-count"]'))) {
        return true;
      }
      return Boolean(channelFromPath() && el && el.readyState > 0 && (!Number.isFinite(el.duration) || el.duration === 0));
    }
    return false;
  };

  const currentPositionMs = () => {
    const mk = musicKit();
    if (mk && mk.nowPlayingItem && Number.isFinite(mk.currentPlaybackTime) && mk.currentPlaybackTime > 0) {
      return Math.floor(mk.currentPlaybackTime * 1000);
    }
    const el = mainMedia();
    return el && Number.isFinite(el.currentTime) && el.currentTime > 0
      ? Math.floor(el.currentTime * 1000)
      : 0;
  };

  const skipAdButton = () => {
    const btn = document.querySelector(
      ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern",
    );
    return visible(btn) ? btn : null;
  };

  const buildSnapshot = () => {
    const svc = detectService();
    const videoId = currentVideoId();
    const meta = currentMetadata(svc, videoId);
    const mk = musicKit();
    const el = mainMedia();

    let playing = false;
    let positionMs = 0;
    let durationMs = 0;
    let volumePercent = 100;
    let muted = false;
    let rate = 1;
    let isLive = false;

    if (mk && mk.nowPlayingItem) {
      playing = Boolean(mk.isPlaying);
      positionMs = Number.isFinite(mk.currentPlaybackTime)
        ? Math.max(0, Math.round(mk.currentPlaybackTime * 1000))
        : 0;
      const itemDur = mk.nowPlayingItem.attributes?.durationInMillis || 0;
      durationMs =
        Number.isFinite(mk.currentPlaybackDuration) && mk.currentPlaybackDuration > 0
          ? Math.round(mk.currentPlaybackDuration * 1000)
          : itemDur;
      const vol = Number.isFinite(mk.volume) ? mk.volume : 1;
      muted = Boolean(mk.mute);
      volumePercent = Math.round((muted ? 0 : vol) * 100);
    } else if (el) {
      playing = Boolean(!el.paused && !el.ended && el.readyState > 1);
      positionMs = Number.isFinite(el.currentTime) ? Math.max(0, Math.round(el.currentTime * 1000)) : 0;
      isLive = detectLive(svc, el);
      durationMs =
        !isLive && Number.isFinite(el.duration) && el.duration > 0
          ? Math.round(el.duration * 1000)
          : 0;
      muted = Boolean(el.muted);
      volumePercent = Math.round((muted ? 0 : el.volume) * 100);
      rate = Number.isFinite(el.playbackRate) && el.playbackRate > 0 ? el.playbackRate : 1;
    }

    const isAd = Boolean(
      document.querySelector(
        "#movie_player.ad-showing, ytmusic-player.ad-showing, .html5-video-player.ad-showing",
      ),
    );
    return {
      service: svc,
      videoId,
      title: meta.title || serviceLabel(svc),
      artist: meta.artist,
      album: meta.album,
      art: meta.art,
      playing,
      positionMs,
      durationMs,
      volumePercent,
      muted,
      rate,
      isLive,
      isAd,
      canSkipAd: Boolean(skipAdButton()),
      url: location.href.split("#")[0],
    };
  };

  const publishState = () => {
    const svc = detectService();
    if (!svc || !document.body) return;
    const snap = buildSnapshot();
    const titleEl = document.getElementById("efxlve-pip-title");
    if (titleEl && snap.title) {
      titleEl.textContent =
        snap.artist && (svc === "twitch" || svc === "kick") && snap.title !== snap.artist
          ? snap.artist + " — " + snap.title
          : snap.title;
    }
    const payload = JSON.stringify(snap);
    const nextHash = "#efxlve=" + encodeURIComponent(payload);
    if (nextHash !== lastFragment) {
      lastFragment = nextHash;
      try {
        history.replaceState(history.state, "", location.pathname + location.search + nextHash);
      } catch {
        /* ignore cross-origin history edge cases */
      }
    }
  };

  // --- Transport bridge (called by overlay & sidebar miniplayer) -------------

  const seekRatio = (ratio) => {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    const mk = musicKit();
    if (mk && mk.nowPlayingItem) {
      const dur = Number.isFinite(mk.currentPlaybackDuration)
        ? mk.currentPlaybackDuration
        : (mk.nowPlayingItem.attributes?.durationInMillis || 0) / 1000;
      if (dur > 0) {
        try {
          void mk.seekToTime?.(clamped * dur);
        } catch {}
      }
      return;
    }
    const el = mainMedia();
    if (el && Number.isFinite(el.duration) && el.duration > 0) {
      el.currentTime = clamped * el.duration;
    }
  };

  const clickButtonMatching = (pattern) => {
    const btn = deepQueryAll("button, [role='button']").find((node) =>
      pattern.test(String(node.getAttribute("aria-label") || node.getAttribute("title") || "")),
    );
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  };

  window.__efxlvePipSeek = (ratio) => {
    seekRatio(ratio);
    window.setTimeout(publishState, 150);
  };

  window.__efxlvePipControl = (action, value) => {
    const svc = detectService();
    const mk = musicKit();
    const el = mainMedia();
    const num = Number(value);

    if (mk && mk.nowPlayingItem) {
      try {
        switch (action) {
          case "play":
            void mk.play?.();
            break;
          case "pause":
            mk.pause?.();
            break;
          case "playpause":
            if (mk.isPlaying) mk.pause?.();
            else void mk.play?.();
            break;
          case "next":
            void mk.skipToNextItem?.();
            break;
          case "previous":
            void mk.skipToPreviousItem?.();
            break;
          case "seek":
            seekRatio(num);
            break;
          case "volume":
            if (Number.isFinite(num)) {
              const pct = Math.max(0, Math.min(100, num)) / 100;
              mk.volume = pct;
              if (pct > 0 && mk.mute) mk.mute = false;
            }
            break;
          case "mute":
            mk.mute = !mk.mute;
            break;
          default:
            break;
        }
        window.setTimeout(publishState, 150);
        return;
      } catch {
        /* fall back to media element */
      }
    }

    const ytPlayer =
      svc === "youtube" || svc === "ytmusic"
        ? document.querySelector("#movie_player, ytmusic-player")
        : null;

    switch (action) {
      case "play":
        if (ytPlayer && typeof ytPlayer.playVideo === "function") {
          try {
            ytPlayer.playVideo();
            break;
          } catch {}
        }
        if (el && el.play) {
          el.play().catch(() => {
            if (svc === "twitch") {
              document.querySelector('[data-a-target="player-play-pause-button"]')?.click();
            }
          });
        }
        break;
      case "pause":
        if (ytPlayer && typeof ytPlayer.pauseVideo === "function") {
          try {
            ytPlayer.pauseVideo();
          } catch {}
        }
        if (el && el.pause) el.pause();
        break;
      case "playpause":
        if (el && !el.paused) {
          window.__efxlvePipControl("pause", null);
        } else {
          window.__efxlvePipControl("play", null);
        }
        return;
      case "next":
        if (svc === "youtube" || svc === "ytmusic") {
          document.querySelector(".ytp-next-button, ytmusic-player-bar .next-button")?.click();
        } else {
          clickButtonMatching(/next|sonraki|suivant|nächster|siguiente/i);
        }
        break;
      case "previous":
        if (svc === "youtube" || svc === "ytmusic") {
          document.querySelector(".ytp-prev-button, ytmusic-player-bar .previous-button")?.click();
        } else {
          clickButtonMatching(/previous|önceki|précédent|vorheriger|anterior/i);
        }
        break;
      case "seek":
        seekRatio(num);
        break;
      case "volume": {
        if (!Number.isFinite(num)) break;
        const pct = Math.max(0, Math.min(100, Math.round(num)));
        if (ytPlayer && typeof ytPlayer.setVolume === "function") {
          try {
            ytPlayer.setVolume(pct);
            if (pct > 0 && typeof ytPlayer.unMute === "function") ytPlayer.unMute();
          } catch {}
        }
        if (el) {
          el.volume = pct / 100;
          el.muted = pct <= 0;
        }
        break;
      }
      case "mute": {
        const nextMuted = el ? !el.muted : true;
        if (ytPlayer) {
          try {
            if (nextMuted && typeof ytPlayer.mute === "function") ytPlayer.mute();
            else if (!nextMuted && typeof ytPlayer.unMute === "function") ytPlayer.unMute();
          } catch {}
        }
        if (el) el.muted = nextMuted;
        break;
      }
      case "rate":
        if (el && Number.isFinite(num)) {
          el.playbackRate = Math.max(0.25, Math.min(2, num));
        }
        break;
      case "skipad":
        skipAdButton()?.click();
        break;
      case "like":
        document
          .querySelector(
            "#segmented-like-button button, ytd-toggle-button-renderer#like-button button, ytmusic-like-button-renderer #button-shape-like button",
          )
          ?.click();
        break;
      default:
        break;
    }
    window.setTimeout(publishState, 150);
  };

  // --- Twitch / Kick dynamic stage detection ---------------------------------
  // Twitch and Kick frequently rename utility classes; locating the live player
  // wrapper dynamically around the main <video> keeps the video + controls
  // pinned below our 28 px bar even across site redesigns.

  const clearStageMarkers = () => {
    document.querySelectorAll("[data-efxlve-pip-stage]").forEach((el) => {
      el.removeAttribute("data-efxlve-pip-stage");
    });
    document.querySelectorAll("[data-efxlve-pip-ancestor]").forEach((el) => {
      el.removeAttribute("data-efxlve-pip-ancestor");
    });
  };

  const findStreamStage = (svc) => {
    if (svc === "twitch") {
      if (!channelFromPath() && !isVodOrClip()) return null;
      const direct = document.querySelector(
        '[data-a-target="video-player"], .video-player__container, .video-player',
      );
      if (direct && direct.querySelector("video")) return direct;
    }
    if (svc === "kick") {
      if (!channelFromPath() && !isVodOrClip()) return null;
      const direct = document.querySelector(
        '[data-testid="video-player"], #video-player, .video-js',
      );
      if (direct && direct.querySelector("video")) return direct;
    }
    if (svc !== "twitch" && svc !== "kick") return null;
    if (!channelFromPath() && !isVodOrClip()) return null;
    const vid = mainMedia();
    if (!vid || vid.tagName !== "VIDEO") return null;
    // Walk up 1–4 wrappers to include the site's native player controls overlay.
    let best = vid.parentElement;
    let cur = vid.parentElement;
    for (let i = 0; i < 4 && cur && cur !== document.body; i += 1) {
      if (cur.querySelector("button")) {
        best = cur;
        if (cur.clientHeight > 0 && cur.clientHeight <= window.innerHeight * 1.1) {
          break;
        }
      }
      cur = cur.parentElement;
    }
    return best;
  };

  const markPipStage = () => {
    const svc = detectService();
    if (document.documentElement) {
      document.documentElement.setAttribute("data-efxlve-pip-service", svc);
    }
    if (svc !== "twitch" && svc !== "kick") return;
    const stage = findStreamStage(svc);
    if (!stage) {
      document.documentElement?.removeAttribute("data-efxlve-pip-has-stage");
      return;
    }
    if (stage.getAttribute("data-efxlve-pip-stage") !== "1") {
      clearStageMarkers();
      stage.setAttribute("data-efxlve-pip-stage", "1");
    }
    // Neutralize any ancestor transform/contain/overflow that would trap
    // `position: fixed` on the player stage.
    let parent = stage.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      if (parent.getAttribute("data-efxlve-pip-ancestor") !== "1") {
        parent.setAttribute("data-efxlve-pip-ancestor", "1");
      }
      parent = parent.parentElement;
    }
    document.documentElement?.setAttribute("data-efxlve-pip-has-stage", "1");
  };

  const kickAutoplay = () => {
    const svc = detectService();
    if (!svc) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      if (userInteracted) {
        window.clearInterval(timer);
        return;
      }
      const el = mainMedia();
      if (el) {
        if (el.paused) {
          if (svc === "youtube" || svc === "ytmusic") {
            const player = document.getElementById("movie_player");
            try {
              if (player && typeof player.playVideo === "function") player.playVideo();
            } catch {}
          }
          void el.play?.().catch(() => undefined);
        }
        if (!el.paused) window.clearInterval(timer);
      }
      tries += 1;
      if (tries > 12) window.clearInterval(timer);
    }, 700);
  };

  // --- Styles ----------------------------------------------------------------

  const barCss = `
    #efxlve-pip-bar {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      right: 0 !important;
      height: 34px !important;
      box-sizing: border-box !important;
      z-index: 2147483647 !important;
      display: flex !important;
      align-items: center !important;
      gap: 4px !important;
      padding: 0 7px 2px 10px !important;
      background: linear-gradient(180deg, rgba(10, 11, 17, 0.90) 0%, rgba(10, 11, 17, 0.64) 70%, rgba(10, 11, 17, 0) 100%) !important;
      color: #e6e9f2 !important;
      font: 500 11px system-ui, -apple-system, "Segoe UI", sans-serif !important;
      user-select: none !important;
      cursor: grab !important;
      opacity: 0 !important;
      transform: translateY(-6px) !important;
      pointer-events: none !important;
      transition: opacity 180ms ease, transform 180ms ease !important;
    }
    html[data-efxlve-pip-hover="1"]:not([data-efxlve-pip-locked="1"]) #efxlve-pip-bar {
      opacity: 1 !important;
      transform: translateY(0) !important;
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
      text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85) !important;
    }
    #efxlve-pip-bar .efxlve-pip-title span {
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    #efxlve-pip-bar .efxlve-pip-hint {
      flex: 0 0 auto !important;
      font-size: 10px !important;
      font-weight: 600 !important;
      font-variant-numeric: tabular-nums !important;
      color: #f5c451 !important;
      background: rgba(14, 16, 24, 0.72) !important;
      border: 1px solid rgba(245, 196, 81, 0.28) !important;
      border-radius: 999px !important;
      padding: 1px 6px !important;
      line-height: 15px !important;
    }
    #efxlve-pip-bar .efxlve-pip-hint[hidden] {
      display: none !important;
    }
    #efxlve-pip-bar button {
      width: 24px !important;
      height: 24px !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 6px !important;
      background: rgba(15, 17, 26, 0.56) !important;
      color: #d6dae6 !important;
      display: grid !important;
      place-items: center !important;
      cursor: pointer !important;
      flex: 0 0 auto !important;
      backdrop-filter: blur(8px) !important;
      transition: background 120ms ease, color 120ms ease !important;
    }
    #efxlve-pip-bar button:hover {
      background: rgba(255, 255, 255, 0.18) !important;
      color: #fff !important;
    }
    #efxlve-pip-bar button[data-active="1"] {
      background: rgba(245, 196, 81, 0.22) !important;
      color: #f5c451 !important;
    }
    #efxlve-pip-bar svg {
      pointer-events: none !important;
      flex: 0 0 auto !important;
    }
    #efxlve-pip-unlock-pill {
      position: fixed !important;
      top: 6px !important;
      left: 50% !important;
      z-index: 2147483647 !important;
      height: 26px !important;
      padding: 0 11px !important;
      border-radius: 999px !important;
      border: 1px solid rgba(245, 196, 81, 0.48) !important;
      background: rgba(12, 14, 22, 0.86) !important;
      color: #f5c451 !important;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.52) !important;
      backdrop-filter: blur(10px) !important;
      display: inline-flex !important;
      align-items: center !important;
      gap: 5px !important;
      font: 600 11px system-ui, -apple-system, "Segoe UI", sans-serif !important;
      letter-spacing: 0.01em !important;
      white-space: nowrap !important;
      user-select: none !important;
      opacity: 0 !important;
      transform: translate(-50%, -8px) !important;
      pointer-events: none !important;
      transition: opacity 150ms ease, transform 150ms ease, background 120ms ease, border-color 120ms ease, color 120ms ease !important;
    }
    html[data-efxlve-pip-locked="1"][data-efxlve-pip-unlock-hint="1"] #efxlve-pip-unlock-pill {
      opacity: 1 !important;
      transform: translate(-50%, 0) !important;
    }
    html[data-efxlve-pip-locked="1"][data-efxlve-pip-unlock-peek="1"] #efxlve-pip-unlock-pill {
      opacity: 1 !important;
      transform: translate(-50%, 0) !important;
      pointer-events: auto !important;
      cursor: pointer !important;
      background: rgba(245, 196, 81, 0.24) !important;
      border-color: #f5c451 !important;
      color: #fff !important;
    }
    #efxlve-pip-unlock-pill svg {
      pointer-events: none !important;
      flex: 0 0 auto !important;
    }
  `;

  const rootAlphaCss = `
    html:root, html:root body {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
    }
    html:root {
      isolation: isolate !important;
      opacity: var(--efxlve-pip-alpha, 1) !important;
      transition: opacity 120ms ease !important;
    }
    html:root::before {
      content: "" !important;
      position: fixed !important;
      inset: 0 !important;
      background: #000 !important;
      z-index: -1 !important;
      pointer-events: none !important;
    }
  `;

  const youtubeCss = `
    html, body {
      overflow: hidden !important;
      margin: 0 !important;
      padding: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
    }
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
      top: 0 !important;
      left: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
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
      top: 0 !important;
      left: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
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

  const streamCss = `
    html[data-efxlve-pip-has-stage="1"],
    html[data-efxlve-pip-has-stage="1"] body {
      overflow: hidden !important;
      margin: 0 !important;
      padding: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
    }
    html[data-efxlve-pip-has-stage="1"] nav.top-nav,
    html[data-efxlve-pip-has-stage="1"] [data-a-target="top-nav-container"],
    html[data-efxlve-pip-has-stage="1"] .side-nav,
    html[data-efxlve-pip-has-stage="1"] [data-a-target="side-nav-bar"],
    html[data-efxlve-pip-has-stage="1"] .right-column,
    html[data-efxlve-pip-has-stage="1"] .channel-root__right-column,
    html[data-efxlve-pip-has-stage="1"] [data-a-target="right-column-chat-bar"],
    html[data-efxlve-pip-has-stage="1"] .channel-info-content,
    html[data-efxlve-pip-has-stage="1"] .channel-root__info,
    html[data-efxlve-pip-has-stage="1"] .channel-panels,
    html[data-efxlve-pip-has-stage="1"] .whispers-threads-box,
    html[data-efxlve-pip-has-stage="1"] #channel-chatroom,
    html[data-efxlve-pip-has-stage="1"] [data-testid="chatroom"],
    html[data-efxlve-pip-has-stage="1"] #sidebar-wrapper,
    html[data-efxlve-pip-has-stage="1"] aside {
      display: none !important;
    }
    html[data-efxlve-pip-has-stage="1"] [data-efxlve-pip-ancestor="1"] {
      transform: none !important;
      filter: none !important;
      perspective: none !important;
      contain: none !important;
      overflow: visible !important;
      z-index: auto !important;
    }
    html[data-efxlve-pip-has-stage="1"] [data-efxlve-pip-stage="1"] {
      position: fixed !important;
      top: 0 !important;
      left: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      max-width: none !important;
      max-height: none !important;
      min-width: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      background: #000 !important;
      z-index: 2147483000 !important;
    }
    html[data-efxlve-pip-has-stage="1"] [data-efxlve-pip-stage="1"] video {
      position: absolute !important;
      top: 0 !important;
      left: 0 !important;
      width: 100% !important;
      height: 100% !important;
      max-width: none !important;
      max-height: none !important;
      object-fit: contain !important;
    }
  `;

  const appleMusicCss = `
    html, body {
      margin: 0 !important;
      padding-top: 0 !important;
      box-sizing: border-box !important;
    }
  `;

  const cssForService = (svc) => {
    if (svc === "youtube" || svc === "ytmusic") return youtubeCss + rootAlphaCss + barCss;
    if (svc === "twitch" || svc === "kick") return streamCss + rootAlphaCss + barCss;
    if (svc === "applemusic") return appleMusicCss + rootAlphaCss + barCss;
    return rootAlphaCss + barCss;
  };

  const style = document.createElement("style");
  style.id = "efxlve-pip-style";

  // --- Pure DOM Bar Builder (Trusted Types safe) -----------------------------

  const SVG_NS = "http://www.w3.org/2000/svg";

  const svgEl = (tag, attrs) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      el.setAttribute(key, value);
    }
    return el;
  };

  const makeLogo = (svc) => {
    const svg = svgEl("svg", {
      width: "12",
      height: "12",
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
    });
    if (svc === "twitch") {
      svg.appendChild(
        svgEl("path", {
          d: "M4 3h17v11l-4 4h-4l-3 3v-3H4V3z",
          fill: "#9146ff",
        }),
      );
      svg.appendChild(svgEl("rect", { x: "10", y: "7", width: "2", height: "5", fill: "#fff" }));
      svg.appendChild(svgEl("rect", { x: "15", y: "7", width: "2", height: "5", fill: "#fff" }));
      return svg;
    }
    if (svc === "kick") {
      svg.appendChild(
        svgEl("rect", { x: "2", y: "2", width: "20", height: "20", rx: "4", fill: "#53fc18" }),
      );
      svg.appendChild(
        svgEl("path", { d: "M7 6h3v5l4-5h3.5L13 12l4.5 6H14l-4-5v5H7V6z", fill: "#0b0d0e" }),
      );
      return svg;
    }
    if (svc === "applemusic") {
      svg.appendChild(
        svgEl("rect", { x: "2", y: "2", width: "20", height: "20", rx: "5", fill: "#fa243c" }),
      );
      svg.appendChild(
        svgEl("path", {
          d: "M16 7v7.5a2 2 0 1 1-1.5-1.94V9.5l-5 1.1v5.9a2 2 0 1 1-1.5-1.94V8.5L16 7z",
          fill: "#fff",
        }),
      );
      return svg;
    }
    if (svc === "ytmusic") {
      svg.appendChild(svgEl("circle", { cx: "12", cy: "12", r: "10", fill: "#ff0033" }));
      svg.appendChild(svgEl("path", { d: "M10 8.5l6 3.5-6 3.5z", fill: "#fff" }));
      return svg;
    }
    svg.appendChild(
      svgEl("rect", { x: "2", y: "5", width: "20", height: "14", rx: "4", fill: "#ff0033" }),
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

  const applyOpacityStyle = () => {
    const root = document.documentElement;
    if (!root) return;
    const alpha = String(opacityPercent / 100);
    root.style.setProperty("--efxlve-pip-alpha", alpha);
    root.style.setProperty("background", "transparent", "important");
    root.style.setProperty("background-color", "transparent", "important");
    root.style.setProperty("opacity", alpha, "important");
    if (document.body) {
      document.body.style.setProperty("background", "transparent", "important");
      document.body.style.setProperty("background-color", "transparent", "important");
    }
  };

  const setHoverVisible = (on) => {
    const root = document.documentElement;
    if (!root) return;
    if (on && !clickThrough) {
      root.setAttribute("data-efxlve-pip-hover", "1");
    } else {
      root.removeAttribute("data-efxlve-pip-hover");
    }
  };

  const clearHoverTimer = () => {
    if (hoverHideTimer) {
      window.clearTimeout(hoverHideTimer);
      hoverHideTimer = 0;
    }
  };

  const revealBarBriefly = (ms = 2200) => {
    if (clickThrough) return;
    setHoverVisible(true);
    clearHoverTimer();
    if (!barHovered) {
      hoverHideTimer = window.setTimeout(() => {
        hoverHideTimer = 0;
        if (!barHovered) setHoverVisible(false);
      }, ms);
    }
  };

  const syncUnlockAttrs = () => {
    const root = document.documentElement;
    if (!root) return;
    if (clickThrough) {
      root.setAttribute("data-efxlve-pip-locked", "1");
      if (unlockHint) root.setAttribute("data-efxlve-pip-unlock-hint", "1");
      else root.removeAttribute("data-efxlve-pip-unlock-hint");
      if (unlockPeek) root.setAttribute("data-efxlve-pip-unlock-peek", "1");
      else root.removeAttribute("data-efxlve-pip-unlock-peek");
    } else {
      root.removeAttribute("data-efxlve-pip-locked");
      root.removeAttribute("data-efxlve-pip-unlock-hint");
      root.removeAttribute("data-efxlve-pip-unlock-peek");
    }
  };

  const paintStatusBadges = () => {
    applyOpacityStyle();
    syncUnlockAttrs();
    const hint = document.getElementById("efxlve-pip-hint");
    const lockBtn = document.querySelector('#efxlve-pip-bar [data-pip="click-through"]');
    const opBtn = document.querySelector('#efxlve-pip-bar [data-pip="opacity"]');
    if (lockBtn) lockBtn.setAttribute("data-active", clickThrough ? "1" : "0");
    if (opBtn) {
      opBtn.setAttribute("data-active", opacityPercent < 100 ? "1" : "0");
      opBtn.title = "Opacity (" + opacityPercent + "%)";
    }
    if (!hint) return;
    if (opacityPercent < 100) {
      hint.hidden = false;
      hint.textContent = opacityPercent + "%";
    } else {
      hint.hidden = true;
      hint.textContent = "";
    }
  };

  window.__efxlvePipClickThrough = (on) => {
    const wasLocked = clickThrough;
    clickThrough = on === true;
    if (!clickThrough) {
      unlockHint = false;
      unlockPeek = false;
    } else {
      barHovered = false;
      clearHoverTimer();
      setHoverVisible(false);
    }
    paintStatusBadges();
    if (wasLocked && !clickThrough) {
      revealBarBriefly(2600);
    }
  };

  window.__efxlvePipUnlockState = (hintOn, peekOn) => {
    unlockHint = hintOn === true;
    unlockPeek = peekOn === true;
    syncUnlockAttrs();
  };

  window.__efxlvePipOpacity = (pct) => {
    const n = Number(pct);
    opacityPercent = Number.isFinite(n) ? Math.max(30, Math.min(100, Math.round(n))) : 100;
    applyOpacityStyle();
    paintStatusBadges();
  };

  const ensureStyle = () => {
    applyOpacityStyle();
    const host = document.head || document.documentElement;
    if (!host) return;
    const expected = cssForService(detectService());
    if (style.textContent !== expected) style.textContent = expected;
    if (!style.isConnected) {
      host.appendChild(style);
    } else if (document.head && style.parentNode !== document.head) {
      document.head.appendChild(style);
    }
  };

  const ensureUnlockPill = () => {
    if (!document.body || document.getElementById("efxlve-pip-unlock-pill")) return;
    const pill = document.createElement("button");
    pill.type = "button";
    pill.id = "efxlve-pip-unlock-pill";
    pill.title = "Unlock PiP (Ctrl+Shift+P)";
    pill.setAttribute("aria-label", "Unlock PiP");
    pill.appendChild(
      makeIcon([
        ["rect", { x: "5", y: "11", width: "14", height: "10", rx: "2" }],
        ["path", { d: "M8 11V7a4 4 0 0 1 7.6-1.7" }],
      ]),
    );
    const pillText = document.createElement("span");
    pillText.textContent = "Unlock";
    pill.appendChild(pillText);
    const triggerUnlock = (event) => {
      if ("button" in event && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const now = Date.now();
      if (now - lastUnlockAt < 350) return;
      lastUnlockAt = now;
      clickThrough = false;
      unlockHint = false;
      unlockPeek = false;
      paintStatusBadges();
      revealBarBriefly(2600);
      fake("pip-unlock", {});
    };
    pill.addEventListener("mousedown", triggerUnlock, true);
    pill.addEventListener("click", triggerUnlock, true);
    document.body.appendChild(pill);
  };

  const ensureBar = () => {
    ensureStyle();
    markPipStage();
    ensureUnlockPill();
    if (!document.body || document.getElementById("efxlve-pip-bar")) {
      paintStatusBadges();
      return;
    }
    const svc = detectService();
    const bar = document.createElement("div");
    bar.id = "efxlve-pip-bar";

    const titleWrap = document.createElement("span");
    titleWrap.className = "efxlve-pip-title";
    titleWrap.appendChild(makeLogo(svc));

    const titleText = document.createElement("span");
    titleText.id = "efxlve-pip-title";
    titleText.textContent = serviceLabel(svc);
    titleWrap.appendChild(titleText);

    const hint = document.createElement("span");
    hint.className = "efxlve-pip-hint";
    hint.id = "efxlve-pip-hint";
    hint.hidden = true;

    const opacityBtn = makeButton("opacity", "Opacity (100%)", [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["path", { d: "M12 3a9 9 0 0 1 0 18z", fill: "currentColor", stroke: "none" }],
    ]);
    const clickThroughBtn = makeButton("click-through", "Click-through (Ctrl+Shift+P)", [
      ["rect", { x: "5", y: "11", width: "14", height: "10", rx: "2" }],
      ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }],
    ]);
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

    bar.append(titleWrap, hint, opacityBtn, clickThroughBtn, cornerBtn, returnBtn, closeBtn);
    document.body.appendChild(bar);
    bar.addEventListener("mouseenter", () => {
      barHovered = true;
      clearHoverTimer();
      setHoverVisible(true);
    });
    bar.addEventListener("mouseleave", () => {
      barHovered = false;
      revealBarBriefly(1400);
    });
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
            service: detectService(),
            videoId: currentVideoId(),
            url: location.href.split("#")[0],
            positionMs: String(currentPositionMs()),
          });
          return;
        }
        if (act === "opacity") {
          opacityPercent = opacityPercent === 100 ? 80 : opacityPercent === 80 ? 55 : 100;
          paintStatusBadges();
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

    paintStatusBadges();
    revealBarBriefly(2400);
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

  const onPointerActivity = (event) => {
    if (clickThrough) return;
    if (detectService() === "applemusic") {
      if (barHovered || (typeof event.clientY === "number" && event.clientY <= 56)) {
        revealBarBriefly(2200);
      } else {
        clearHoverTimer();
        setHoverVisible(false);
      }
      return;
    }
    revealBarBriefly(2200);
  };

  document.addEventListener("pointermove", onPointerActivity, true);
  document.addEventListener("mousemove", onPointerActivity, true);
  document.documentElement?.addEventListener("mouseenter", onPointerActivity);
  document.documentElement?.addEventListener("mouseleave", () => {
    barHovered = false;
    clearHoverTimer();
    setHoverVisible(false);
  });
  window.addEventListener("blur", () => {
    barHovered = false;
    clearHoverTimer();
    setHoverVisible(false);
  });

  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("#efxlve-pip-bar") && !target?.closest("#efxlve-pip-unlock-pill")) {
        userInteracted = true;
      }
    },
    true,
  );
  document.addEventListener("yt-navigate-finish", () => {
    userInteracted = false;
    mount();
    revealBarBriefly(2400);
    kickAutoplay();
  });
  document.addEventListener("pause", publishState, true);
  document.addEventListener("play", publishState, true);
  document.addEventListener("seeked", publishState, true);
  document.addEventListener("loadedmetadata", publishState, true);
  document.addEventListener("volumechange", publishState, true);
  window.addEventListener("popstate", mount);

  window.__efxlvePipMount = mount;
  // At document_start, only attach the stylesheet; wait until DOMContentLoaded
  // (or an existing body) before mutating DOM or history so initial page loads
  // are never interrupted.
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
  window.setTimeout(mount, 3500);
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
