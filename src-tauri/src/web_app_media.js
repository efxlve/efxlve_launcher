// Published by the embedded Apple Music / Twitch / Kick pages.
//
// The sites already expose what the launcher needs: MusicKit on Apple Music,
// HTML media elements on Twitch and Kick, and Media Session / live DOM
// metadata for title, artist/channel and artwork. State leaves through the URL
// fragment with `history.replaceState`, so the page never navigates and never
// needs the launcher's IPC bridge.
//
// Everything here is defensive: a renamed selector or a site without Media
// Session metadata loses the rich card, never the page itself.
(() => {
  const host = location.hostname.replace(/^www\./, "");
  const isTwitch = host === "twitch.tv" || host.endsWith(".twitch.tv");
  const isKick = host === "kick.com" || host.endsWith(".kick.com");
  const isApple = host === "music.apple.com" || host.endsWith(".music.apple.com");
  const isWhatsApp = host === "web.whatsapp.com";
  const isTelegram = host === "web.telegram.org";
  // A streaming service page plays a movie or an episode, not a live stream.
  // Its media element can report an infinite duration while the MSE pipeline
  // boots, which flipped the card to "Live" for a VOD.
  const SVOD_HOSTS = [
    "netflix.com",
    "primevideo.com",
    "disneyplus.com",
    "hbomax.com",
    "max.com",
    "crunchyroll.com",
    "tv.apple.com",
  ];
  const isSvodSite = () =>
    SVOD_HOSTS.some((domain) => host === domain || host.endsWith("." + domain));
  if (!/^https?:$/.test(location.protocol) || !host) return;
  if (window.__efxlveWebAppMediaBooted) return;
  window.__efxlveWebAppMediaBooted = true;

  let lastRaw = "";
  let lastPublishAt = 0;
  let lastUnread = 0;

  const parseUnreadCount = () => {
    const match = String(document.title || "").match(/^\(\s*(\d+)\s*\)/);
    if (!match) return 0;
    const count = Number.parseInt(match[1], 10);
    return Number.isFinite(count) && count > 0 ? Math.min(9999, count) : 0;
  };

  const reportUnread = () => {
    if (!isWhatsApp && !isTelegram) return;
    const count = parseUnreadCount();
    if (count === lastUnread) return;
    lastUnread = count;
    try {
      location.href = `https://efxlve.local/webapp-unread?count=${count}`;
    } catch {}
  };

  const siteLabel = isApple
    ? "Apple Music"
    : isTwitch
      ? "Twitch"
      : isKick
        ? "Kick"
        : host.endsWith("netflix.com")
          ? "Netflix"
          : host.endsWith("primevideo.com")
            ? "Prime Video"
            : host.endsWith("disneyplus.com")
              ? "Disney+"
              : host.endsWith("hbomax.com") || host.endsWith("max.com")
                ? "HBO Max"
                : host.endsWith("crunchyroll.com")
                  ? "Crunchyroll"
                  : host === "tv.apple.com" || host.endsWith(".tv.apple.com")
                    ? "Apple TV+"
                    : host.endsWith("plex.tv") || host.endsWith("plex.direct")
                      ? "Plex"
                      : host.endsWith("soundcloud.com")
                        ? "SoundCloud"
                        : host.endsWith("tidal.com")
                          ? "Tidal"
                          : host.endsWith("deezer.com")
                            ? "Deezer"
                            : host.endsWith("whatsapp.com")
                              ? "WhatsApp"
                              : host.endsWith("telegram.org") || host === "t.me"
                                ? "Telegram"
                                : host === "x.com" || host.endsWith(".x.com") || host.endsWith("twitter.com")
                                  ? "X"
                                  : host.endsWith("reddit.com")
                                    ? "Reddit"
                                    : host.endsWith("geforcenow.com")
                                      ? "GeForce NOW"
                                      : host.endsWith("xbox.com") || host.endsWith("xboxlive.com")
                                        ? "Xbox Cloud Gaming"
                                        : host.endsWith("steamdb.info")
                                          ? "SteamDB"
                                          : host.endsWith("howlongtobeat.com")
                                            ? "HowLongToBeat"
                                            : host.endsWith("pcgamingwiki.com")
                                              ? "PCGamingWiki"
                                              : host.endsWith("nexusmods.com")
                                                ? "Nexus Mods"
                                                : host;

  const visible = (el) => Boolean(el && el.getClientRects && el.getClientRects().length);

  /** Traverses open shadow roots (Apple Music puts controls in web components). */
  const APPLE_SHADOW_HOSTS =
    "amp-chrome-player, amp-lcd, amp-playback-controls, apple-music-player, audio-player, [data-testid*='player']";
  const deepQueryAll = (selector, root = document, depth = 0) => {
    const out = [];
    if (!root || depth > 4) return out;
    try {
      out.push(...root.querySelectorAll(selector));
    } catch {}
    if (!isApple) return out;
    try {
      const hosts = depth === 0 ? root.querySelectorAll(APPLE_SHADOW_HOSTS) : root.querySelectorAll("*");
      for (const el of hosts) {
        if (el.shadowRoot) {
          out.push(...deepQueryAll(selector, el.shadowRoot, depth + 1));
        }
      }
      if (depth === 0 && out.length === 0) {
        for (const el of root.querySelectorAll("*")) {
          if (el.shadowRoot) {
            out.push(...deepQueryAll(selector, el.shadowRoot, 1));
          }
        }
      }
    } catch {}
    return out;
  };

  /** Apple Music exposes its player state & transport directly via MusicKit. */
  const musicKit = () => {
    if (!isApple) return null;
    try {
      const mk = window.MusicKit;
      if (mk && typeof mk.getInstance === "function") return mk.getInstance();
    } catch {}
    return null;
  };

  const formatAppleArt = (raw) => {
    if (!raw) return "";
    return safeArt(String(raw).replace(/\{w\}/g, "300").replace(/\{h\}/g, "300"));
  };

  /** The largest media element (the main player, not a sidebar preview). */
  const mainMedia = () => {
    const nodes = deepQueryAll("video, audio").filter(
      (el) => el.readyState > 0 || el.currentSrc || el.src,
    );
    if (!nodes.length) return null;
    return nodes.sort((a, b) => {
      const playingDiff = Number(!b.paused && !b.ended) - Number(!a.paused && !a.ended);
      const area = (el) => (el.clientWidth || 0) * (el.clientHeight || 0);
      const byArea = area(b) - area(a);
      if (byArea) return byArea;
      return playingDiff;
    })[0];
  };

  const safeArt = (value) => {
    if (!value) return "";
    try {
      const url = new URL(String(value), location.href);
      return /^https?:$/.test(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };

  /**
   * A media element's length in seconds. An MSE player can leave `duration`
   * at Infinity for a VOD too; its seekable range still knows the real length,
   * so the card gets a timeline instead of "Live" and 0:00.
   */
  const mediaDuration = (el) => {
    if (!el) return 0;
    if (Number.isFinite(el.duration) && el.duration > 0) return el.duration;
    try {
      const ranges = el.seekable;
      if (ranges && ranges.length) {
        const start = ranges.start(0);
        const end = ranges.end(ranges.length - 1);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) return end - start;
      }
    } catch {}
    return 0;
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

  const NON_CHANNEL_ROUTES = new Set([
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
    "terms-of-service",
    "privacy-policy",
    "community-guidelines",
  ]);

  const channel = () => {
    const segs = location.pathname.split("/").filter(Boolean);
    const first = segs[0] || "";
    if (!first || NON_CHANNEL_ROUTES.has(first.toLowerCase())) return "";
    return first;
  };

  const isVodOrClipUrl = () => {
    const p = location.pathname.toLowerCase();
    if (host.startsWith("clips.")) return true;
    return (
      p.startsWith("/videos/") ||
      p.includes("/clip/") ||
      p.includes("/clips/") ||
      p.includes("/video/") ||
      new URLSearchParams(location.search).has("clip")
    );
  };

  const twitchMetadata = () => {
    const streamTitle = textOf([
      '[data-a-target="stream-title"]',
      'h2[data-a-target="stream-title"]',
      'p[data-a-target="stream-title"]',
    ]);
    const creator =
      textOf([
        ".channel-info-content h1",
        '[data-a-target="user-channel-header-item"] h1',
        "h1.tw-title",
      ]) || channel();
    const category = textOf(['[data-a-target="stream-game-link"]']);
    const art = imgSrcOf([
      ".channel-info-content img.tw-image-avatar",
      '[data-a-target="user-channel-header-item"] img',
      ".channel-header-info img",
    ]);
    const cleanDoc = String(document.title || "")
      .replace(/\s*[|·-]\s*Twitch\s*$/i, "")
      .trim();
    return {
      title: streamTitle || cleanDoc || creator || siteLabel,
      artist: creator,
      album: category,
      art,
    };
  };

  const kickMetadata = () => {
    const creator =
      textOf([
        '[data-testid="channel-username"]',
        "#channel-username",
        "a[href^='/'] h1",
      ]) || channel();
    const streamTitle = textOf([
      '[data-testid="stream-title"]',
      "#channel-content h1",
      "main h1",
    ]);
    const cleanDoc = String(document.title || "")
      .replace(/\s*[|·-]\s*Kick\s*$/i, "")
      .trim();
    const art = imgSrcOf([
      'img[src*="files.kick.com/images/user/"]',
      '[data-testid="channel-avatar"] img',
      "main img.rounded-full",
    ]);
    return {
      title: streamTitle || cleanDoc || creator || siteLabel,
      artist: creator,
      album: "",
      art,
    };
  };

  const metadata = () => {
    const mk = musicKit();
    if (mk && mk.nowPlayingItem && mk.nowPlayingItem.attributes) {
      const a = mk.nowPlayingItem.attributes;
      return {
        title: String(a.name || ""),
        artist: String(a.artistName || ""),
        album: String(a.albumName || ""),
        art: formatAppleArt(a.artwork && a.artwork.url),
      };
    }
    const session = navigator.mediaSession && navigator.mediaSession.metadata;
    if (session && (session.title || session.artist)) {
      const art =
        session.artwork && session.artwork.length
          ? safeArt(session.artwork[session.artwork.length - 1].src)
          : "";
      const siteExtra = isTwitch ? twitchMetadata() : isKick ? kickMetadata() : null;
      return {
        title: String(session.title || siteExtra?.title || ""),
        artist: String(session.artist || siteExtra?.artist || ""),
        album: String(session.album || siteExtra?.album || ""),
        art: art || (siteExtra ? siteExtra.art : ""),
      };
    }
    if (isTwitch) {
      const tm = twitchMetadata();
      if (!tm.art) {
        const og = document.querySelector('meta[property="og:image"]');
        tm.art = safeArt(og ? og.content : "");
      }
      return tm;
    }
    if (isKick) {
      const km = kickMetadata();
      if (!km.art) {
        const og = document.querySelector('meta[property="og:image"]');
        km.art = safeArt(og ? og.content : "");
      }
      return km;
    }
    const og = document.querySelector('meta[property="og:image"]');
    const title = String(document.title || "")
      .replace(/\s*[|·-]\s*(Twitch|Kick|Apple Music)\s*$/i, "")
      .trim();
    return {
      title: title || siteLabel,
      artist: "",
      album: "",
      art: safeArt(og ? og.content : ""),
    };
  };

  const detectLive = (el) => {
    if (isApple) return false;
    if (isSvodSite()) return false;
    if (isVodOrClipUrl()) return false;
    if (el && el.readyState > 0 && el.duration === Infinity) return true;
    if (isTwitch) {
      const indicator = document.querySelector(
        '[data-a-target="animated-channel-viewers-count"], .tw-channel-status-text-indicator, .live-indicator-container',
      );
      return visible(indicator);
    }
    if (isKick) {
      const indicator = document.querySelector(
        '[data-testid="live-badge"], [data-testid="viewer-count"]',
      );
      if (visible(indicator)) return true;
      // A Kick channel page playing an HLS stream without a finite VOD duration is live.
      if (channel() && el && el.readyState > 0 && (!Number.isFinite(el.duration) || el.duration === 0)) {
        return true;
      }
    }
    return false;
  };

  /** The page URL without the launcher's state fragment or an OAuth hash token. */
  const pageUrl = () => {
    const h = location.hash.slice(1);
    if (h.startsWith("efxlve-webapp=")) return location.href.split("#")[0];
    if (
      !/^[!/@]/.test(h) &&
      /(?:^|&)(?:access_token|refresh_token|id_token|token|code|state|error)=/i.test(h)
    ) {
      return location.href.split("#")[0];
    }
    return location.href;
  };

  const snapshot = () => {
    const mk = musicKit();
    // Skip expensive Shadow DOM walks on Apple Music whenever MusicKit already
    // owns playback metadata and transport state.
    if (mk && mk.nowPlayingItem) {
      const meta = metadata();
      const itemDur = mk.nowPlayingItem.attributes?.durationInMillis || 0;
      const curDur =
        Number.isFinite(mk.currentPlaybackDuration) && mk.currentPlaybackDuration > 0
          ? Math.round(mk.currentPlaybackDuration * 1000)
          : itemDur;
      const curPos =
        Number.isFinite(mk.currentPlaybackTime) && mk.currentPlaybackTime > 0
          ? Math.round(mk.currentPlaybackTime * 1000)
          : 0;
      const vol = Number.isFinite(mk.volume) ? mk.volume : 1;
      const muted = Boolean(mk.mute);
      return {
        hasMedia: true,
        title: meta.title || siteLabel,
        artist: meta.artist,
        album: meta.album,
        art: meta.art,
        playing: Boolean(mk.isPlaying),
        positionMs: curPos,
        durationMs: curDur,
        isLive: false,
        volumePercent: Math.round((muted ? 0 : vol) * 100),
        muted,
        rate: 1,
        url: pageUrl(),
      };
    }

    const el = mainMedia();
    const meta = metadata();

    const sessionPlaying =
      navigator.mediaSession && navigator.mediaSession.playbackState === "playing";
    const playing = el ? !el.paused && !el.ended : Boolean(sessionPlaying);
    const liveNow = detectLive(el);
    const duration = !liveNow ? Math.round(mediaDuration(el) * 1000) : 0;
    return {
      hasMedia: Boolean(el || (isApple && meta.title && meta.title !== siteLabel && sessionPlaying)),
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      art: meta.art,
      playing,
      positionMs: el && Number.isFinite(el.currentTime) ? Math.round(el.currentTime * 1000) : 0,
      durationMs: duration,
      isLive: liveNow,
      volumePercent: el ? Math.round((el.muted ? 0 : el.volume) * 100) : 100,
      muted: Boolean(el && el.muted),
      rate: el && Number.isFinite(el.playbackRate) ? el.playbackRate : 1,
      url: pageUrl(),
    };
  };

  /** The fragment this script owns; leave SPA routes (#/, #!/, #@) and OAuth hashes untouched. */
  const ownsFragment = () => location.hash.slice(1).startsWith("efxlve-webapp=");
  const foreignFragment = () => {
    const h = location.hash.slice(1);
    return Boolean(h && !h.startsWith("efxlve-webapp="));
  };

  // The navigation bridge below uses a fake URL; sites that guard unsaved
  // state with beforeunload must not see that internal navigation.
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!window.__efxlveWebAppLeaving) return;
      window.__efxlveWebAppLeaving = false;
      event.stopImmediatePropagation();
    },
    true,
  );

  const publish = (force) => {
    if (!document.body) return;
    const now = Date.now();
    const interval = foreignFragment() ? 2000 : 900;
    if (!force && now - lastPublishAt < interval) return;
    lastPublishAt = now;
    let snapshotValue = null;
    try {
      snapshotValue = snapshot();
    } catch {
      return;
    }
    // A page that has never had a media element stays untouched; only a state
    // this script already published needs a "nothing playing" update.
    if (!snapshotValue.hasMedia && !ownsFragment() && !lastRaw) return;
    let raw = "";
    try {
      raw = JSON.stringify(snapshotValue);
    } catch {
      return;
    }
    if (raw === lastRaw) return;
    lastRaw = raw;
    if (foreignFragment()) {
      // Do not replace the site's own hash route (Plex, custom SPA pages).
      // Send the state through the intercepted navigation bridge instead.
      const token = (window.__efxlveWebAppLeaveSeq || 0) + 1;
      window.__efxlveWebAppLeaveSeq = token;
      window.__efxlveWebAppLeaving = true;
      try {
        location.href = `https://efxlve.local/webapp-media?data=${encodeURIComponent(raw)}`;
      } catch {
        window.__efxlveWebAppLeaving = false;
      }
      window.setTimeout(() => {
        if (window.__efxlveWebAppLeaveSeq === token) window.__efxlveWebAppLeaving = false;
      }, 1000);
      return;
    }
    try {
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search + "#efxlve-webapp=" + encodeURIComponent(raw),
      );
    } catch {
      // A page with a locked history entry simply misses a tick.
    }
  };

  const clickMatchingButton = (pattern) => {
    const button = deepQueryAll("button, [role='button']").find((node) =>
      pattern.test(
        String(node.getAttribute("aria-label") || node.getAttribute("title") || ""),
      ),
    );
    if (button) {
      button.click();
      return true;
    }
    return false;
  };

  const clickPlayPauseFallback = () => {
    if (isTwitch) {
      document.querySelector('[data-a-target="player-play-pause-button"]')?.click();
      return;
    }
    if (isKick) {
      document
        .querySelector('.vjs-play-control, [data-testid="play-pause-button"], button[aria-label*="Play" i], button[aria-label*="Pause" i]')
        ?.click();
    }
  };

  const control = (action, value) => {
    const mk = musicKit();
    const number = Number(value);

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
          case "seek": {
            const dur = Number.isFinite(mk.currentPlaybackDuration)
              ? mk.currentPlaybackDuration
              : (mk.nowPlayingItem.attributes?.durationInMillis || 0) / 1000;
            if (Number.isFinite(number) && dur > 0) {
              void mk.seekToTime?.(Math.max(0, Math.min(1, number)) * dur);
            }
            break;
          }
          case "volume":
            if (Number.isFinite(number)) {
              const clamped = Math.max(0, Math.min(1, number));
              mk.volume = clamped;
              if (clamped > 0 && mk.mute) mk.mute = false;
            }
            break;
          case "mute":
            mk.mute = !mk.mute;
            break;
          case "queueindex":
            if (Number.isFinite(number) && typeof mk.changeToMediaAtIndex === "function") {
              void mk.changeToMediaAtIndex(Math.max(0, Math.floor(number)));
            }
            break;
          default:
            break;
        }
        window.setTimeout(() => publish(true), 150);
        return;
      } catch {
        /* fall back to media element / button control */
      }
    }

    const el = mainMedia();

    switch (action) {
      case "play":
        if (el && el.play) {
          el.play().catch(clickPlayPauseFallback);
        } else {
          clickPlayPauseFallback();
        }
        break;
      case "pause":
        if (el && el.pause) el.pause();
        break;
      case "playpause":
        if (!el) {
          clickPlayPauseFallback();
          break;
        }
        if (el.paused) {
          el.play().catch(clickPlayPauseFallback);
        } else {
          el.pause();
        }
        break;
      case "seek": {
        const length = mediaDuration(el);
        if (el && Number.isFinite(number) && length > 0) {
          el.currentTime = Math.max(0, Math.min(1, number)) * length;
        }
        break;
      }
      case "seekby":
        if (el && Number.isFinite(number)) {
          const next = el.currentTime + number;
          const length = mediaDuration(el);
          el.currentTime = length > 0 ? Math.max(0, Math.min(length, next)) : Math.max(0, next);
        }
        break;
      case "skipintro": {
        const direct = document.querySelector(
          [
            '[data-uia="player-skip-intro"]',
            '[data-uia="player-skip-recap"]',
            ".atvwebplayersdk-skipelement-button",
            ".skip__button",
            '[data-testid="skip"]',
            '[data-testid="skipIntroText"]',
            'button[class*="skip-intro" i]',
            'button[class*="SkipButton" i]',
          ].join(", "),
        );
        if (direct instanceof HTMLElement) {
          direct.click();
        } else {
          clickMatchingButton(
            /skip\s+(intro|recap|opening|credits|preview)|girişi\s+atla|özeti\s+atla|intro\s+überspringen|passer\s+l'intro|saltar\s+intro/i,
          );
        }
        break;
      }
      case "volume":
        if (el && Number.isFinite(number)) {
          el.volume = Math.max(0, Math.min(1, number));
          el.muted = el.volume <= 0;
        }
        break;
      case "mute":
        if (el) el.muted = !el.muted;
        break;
      case "rate":
        if (el && Number.isFinite(number)) {
          el.playbackRate = Math.max(0.25, Math.min(4, number));
        }
        break;
      case "next":
      case "previous": {
        const pattern =
          action === "next"
            ? /next|sonraki|suivant|nächster|siguiente|successivo/i
            : /previous|önceki|précédent|vorheriger|anterior|precedente/i;
        clickMatchingButton(pattern);
        break;
      }
      default:
        break;
    }
    window.setTimeout(() => publish(true), 150);
  };

  /** Reads live followed channels (Twitch/Kick) or Up Next queue (Apple Music). */
  const collectBrowseItems = () => {
    const out = [];
    if (isApple) {
      const mk = musicKit();
      const items = mk && mk.queue && Array.isArray(mk.queue.items) ? mk.queue.items : [];
      const pos = mk && mk.queue && Number.isFinite(mk.queue.position) ? mk.queue.position : -1;
      const start = Math.max(0, pos > 0 ? pos : 0);
      for (let i = start; i < items.length && out.length < 15; i += 1) {
        const it = items[i];
        const a = it && it.attributes;
        if (!a || !a.name) continue;
        out.push({
          kind: "track",
          index: i,
          title: String(a.name).slice(0, 90),
          subtitle: String(a.artistName || a.albumName || "").slice(0, 70),
          art: formatAppleArt(a.artwork && a.artwork.url),
          active: i === pos,
        });
      }
      return out;
    }

    if (isTwitch) {
      const seen = new Set();
      const cards = document.querySelectorAll('[data-a-target="side-nav-card"]');
      for (const card of cards) {
        if (out.length >= 12) break;
        const link = card.matches("a[href]") ? card : card.querySelector("a[href]");
        const href = link && link.getAttribute("href");
        if (!href) continue;
        const seg = href.replace(/^\/+/, "").split(/[/?#]/)[0] || "";
        if (!seg || NON_CHANNEL_ROUTES.has(seg.toLowerCase()) || seen.has(seg.toLowerCase())) continue;
        const liveStatus = card.querySelector('[data-a-target="side-nav-live-status"]');
        const liveText = liveStatus && liveStatus.textContent ? liveStatus.textContent.trim() : "";
        if (!liveText || /offline|çevrimdışı/i.test(liveText)) continue;
        seen.add(seg.toLowerCase());
        const nameEl = card.querySelector('[data-a-target="side-nav-title"]');
        const gameEl = card.querySelector('[data-a-target="side-nav-game-title"]');
        const img = card.querySelector("img");
        out.push({
          kind: "channel",
          title: String((nameEl && nameEl.textContent) || seg).trim().slice(0, 60),
          subtitle: String((gameEl && gameEl.textContent) || "").trim().slice(0, 60),
          viewers: liveText.slice(0, 24),
          url: `https://www.twitch.tv/${encodeURIComponent(seg)}`,
          art: safeArt(img && (img.currentSrc || img.src)),
        });
      }
      return out;
    }

    if (isKick) {
      const seen = new Set();
      const links = document.querySelectorAll('aside a[href^="/"], nav a[href^="/"]');
      for (const link of links) {
        if (out.length >= 12) break;
        const href = link.getAttribute("href") || "";
        const seg = href.replace(/^\/+/, "").split(/[/?#]/)[0] || "";
        if (!seg || seg.length < 2 || NON_CHANNEL_ROUTES.has(seg.toLowerCase()) || seen.has(seg.toLowerCase())) {
          continue;
        }
        const img = link.querySelector("img");
        if (!img) continue;
        const rawText = String(link.textContent || "").trim();
        const viewerMatch = rawText.match(/(\d[\d.,]*[KkMm]?)\s*$/);
        if (!viewerMatch) continue;
        seen.add(seg.toLowerCase());
        const title = rawText.slice(0, viewerMatch.index).trim() || seg;
        out.push({
          kind: "channel",
          title: title.slice(0, 60),
          subtitle: "",
          viewers: viewerMatch[1].slice(0, 20),
          url: `https://kick.com/${encodeURIComponent(seg)}`,
          art: safeArt(img.currentSrc || img.src),
        });
      }
      return out;
    }

    return out;
  };

  window.__efxlveWebAppBrowse = (reqId) => {
    let payload = "[]";
    try {
      const items = collectBrowseItems();
      payload = JSON.stringify(items);
      if (payload.length > 14000) payload = JSON.stringify(items.slice(0, 6));
    } catch {
      payload = "[]";
    }
    try {
      location.href = `https://efxlve.local/webapp-browse?id=${encodeURIComponent(String(reqId))}&data=${encodeURIComponent(payload)}`;
    } catch {}
  };

  window.__efxlveWebAppMediaControl = control;
  window.__efxlveWebAppMediaPublish = () => publish(true);

  const boot = () => {
    for (const event of [
      "play",
      "pause",
      "timeupdate",
      "loadedmetadata",
      "loadeddata",
      "durationchange",
      "volumechange",
      "ratechange",
    ]) {
      document.addEventListener(event, () => publish(false), true);
    }
    document.addEventListener("visibilitychange", () => {
      publish(true);
      reportUnread();
    });
    window.addEventListener("popstate", () => publish(true));
    if (isWhatsApp || isTelegram) {
      const titleEl = document.querySelector("title");
      if (titleEl && typeof MutationObserver !== "undefined") {
        new MutationObserver(reportUnread).observe(titleEl, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
      reportUnread();
    }
    window.setInterval(() => {
      publish(false);
      reportUnread();
    }, 1000);
    publish(true);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
