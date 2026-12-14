// Page script for the overlay's YouTube and YouTube Music library/search.
//
// The launcher does not use the public Data API (quota, OAuth) and never grants
// the remote page access to Tauri IPC. Instead this script asks the page's own
// same-origin InnerTube endpoints with the page's session, turns the response
// into a flat list and sends it back through a fake `efxlve.local` navigation
// that `youtube_host.rs` intercepts. The current video keeps playing.
//
// The parser walks the response tree instead of hard-coding one renderer path:
// Google moves renderers around, and a renamed wrapper must only lose one
// section, not the whole pane.

(() => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) return;
  if (window.__efxlveMediaLibraryBooted) return;
  window.__efxlveMediaLibraryBooted = true;

  const isMusic = location.hostname === "music.youtube.com";
  const pending = new Set();
  const MAX_ITEMS = 60;

  // The answer leaves through a fake `efxlve.local` navigation that the host
  // cancels. YouTube installs a `beforeunload` guard while media is loaded and
  // that guard would otherwise raise the browser's "Leave site?" dialog for
  // our internal navigation. This capture listener runs first and only skips
  // the guard for the one navigation the bridge starts.
  window.addEventListener(
    "beforeunload",
    (event) => {
      if (!window.__efxlveMediaLeaving) return;
      window.__efxlveMediaLeaving = false;
      event.stopImmediatePropagation();
    },
    true,
  );

  const text = (value) => {
    if (value == null) return "";
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return value.map(text).join("");
    if (typeof value === "object") {
      if (typeof value.simpleText === "string") return value.simpleText;
      if (typeof value.content === "string") return value.content;
      if (Array.isArray(value.runs)) return value.runs.map(text).join("");
      if (typeof value.text === "string") return value.text;
    }
    return "";
  };

  const config = () => {
    const cfg = window.ytcfg;
    return (cfg && cfg.data_) || {};
  };

  /** SAPISIDHASH for signed-in InnerTube calls; invalidates on cookie change. */
  let authCache = { at: 0, cookie: "", value: "" };
  const authorization = async () => {
    const now = Date.now();
    try {
      const match = document.cookie.match(
        /(?:^|;\s*)(?:__Secure-3PAPISID|SAPISID)=([^;]+)/,
      );
      if (!match) {
        authCache = { at: 0, cookie: "", value: "" };
        return "";
      }
      const rawCookie = match[1];
      if (authCache.value && authCache.cookie === rawCookie && now - authCache.at < 60_000) {
        return authCache.value;
      }
      const stamp = Math.floor(now / 1000);
      const payload = new TextEncoder().encode(
        `${stamp} ${decodeURIComponent(rawCookie)} ${location.origin}`,
      );
      const digest = await crypto.subtle.digest("SHA-1", payload);
      const hash = [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      authCache = { at: now, cookie: rawCookie, value: `SAPISIDHASH ${stamp}_${hash}` };
      return authCache.value;
    } catch {
      return "";
    }
  };

  const ready = async () => {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      if (config().INNERTUBE_API_KEY && config().INNERTUBE_CONTEXT) return true;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  };

  const firstThumb = (node) => {
    let found = "";
    const walk = (value) => {
      if (!value || typeof value !== "object" || found) return;
      if (Array.isArray(value.thumbnails) && value.thumbnails.length > 0) {
        const last = value.thumbnails[value.thumbnails.length - 1];
        if (last && last.url) found = String(last.url);
      }
      if (!found && Array.isArray(value.sources) && value.sources.length > 0) {
        const last = value.sources[value.sources.length - 1];
        if (last && last.url) found = String(last.url);
      }
      for (const child of Object.values(value)) walk(child);
    };
    walk(node);
    return found;
  };

  const durationMs = (node) => {
    const fixed =
      node && Array.isArray(node.fixedColumns)
        ? node.fixedColumns
            .map((column) =>
              text(column && column.musicResponsiveListItemFixedColumnRenderer && column.musicResponsiveListItemFixedColumnRenderer.text),
            )
            .join(" ")
        : "";
    const raw = text(node && (node.lengthText || node.durationText)) || fixed;
    const match = raw.match(/(\d+):(\d{2})(?::(\d{2}))?/);
    if (!match) return 0;
    const first = Number(match[1]);
    const second = Number(match[2]);
    const third = match[3] == null ? null : Number(match[3]);
    return (third == null ? first * 60 + second : first * 3600 + second * 60 + third) * 1000;
  };

  const videoIdOf = (node) =>
    (node && (node.videoId || (node.playlistItemData && node.playlistItemData.videoId))) ||
    (node &&
      node.navigationEndpoint &&
      node.navigationEndpoint.watchEndpoint &&
      node.navigationEndpoint.watchEndpoint.videoId) ||
    "";

  const browseIdOf = (node) =>
    (node &&
      node.navigationEndpoint &&
      node.navigationEndpoint.browseEndpoint &&
      node.navigationEndpoint.browseEndpoint.browseId) ||
    "";

  const videoItem = (node) => {
    const id = videoIdOf(node);
    if (!id) return null;
    return {
      kind: "video",
      id: String(id),
      videoId: String(id),
      title: text(node.title) || text(node.headline),
      subtitle:
        text(node.ownerText) ||
        text(node.longBylineText) ||
        text(node.shortBylineText) ||
        text(node.subtitle),
      artUrl: firstThumb(node.thumbnail),
      durationMs: durationMs(node),
    };
  };

  const playlistItem = (node, browseOverride = "") => {
    const raw =
      (node && node.playlistId) ||
      browseOverride.replace(/^VL/, "") ||
      browseIdOf(node).replace(/^VL/, "");
    if (!raw) return null;
    const browse = browseOverride || browseIdOf(node) || "VL" + raw;
    return {
      kind: "playlist",
      id: String(raw),
      playlistId: String(raw),
      browseId: String(browse.startsWith("VL") ? browse : "VL" + browse),
      title: text(node.title),
      subtitle:
        text(node.videoCountText) ||
        text(node.shortBylineText) ||
        text(node.ownerText) ||
        text(node.subtitle),
      artUrl: firstThumb(node.thumbnail),
    };
  };

  const flexText = (node) => {
    if (!node || !Array.isArray(node.flexColumns)) return [];
    return node.flexColumns
      .map((column) =>
        text(column && column.musicResponsiveListItemFlexColumnRenderer && column.musicResponsiveListItemFlexColumnRenderer.text),
      )
      .filter(Boolean);
  };

  const musicListItem = (node) => {
    const id = videoIdOf(node);
    const flex = flexText(node);
    if (id) {
      return {
        kind: "video",
        id: String(id),
        videoId: String(id),
        title: flex[0] || text(node.title),
        subtitle: flex.slice(1).join(" · "),
        artUrl: firstThumb(node.thumbnail),
        durationMs: durationMs(node),
      };
    }
    const browse = browseIdOf(node);
    if (!browse) return null;
    const pageType =
      node.navigationEndpoint &&
      node.navigationEndpoint.browseEndpoint &&
      node.navigationEndpoint.browseEndpoint.browseEndpointContextMusicConfig &&
      node.navigationEndpoint.browseEndpoint.browseEndpointContextMusicConfig.pageType;
    const playlist = String(pageType || "").includes("PLAYLIST") || browse.startsWith("VL");
    return {
      kind: playlist ? "playlist" : browse.startsWith("MPRE") ? "album" : browse.startsWith("UC") ? "artist" : "playlist",
      id: String(browse),
      browseId: String(browse),
      playlistId: playlist ? String(browse.replace(/^VL/, "")) : undefined,
      title: flex[0] || text(node.title),
      subtitle: flex.slice(1).join(" · "),
      artUrl: firstThumb(node.thumbnail),
    };
  };

  const browseItem = (node) => {
    const browse = browseIdOf(node);
    if (!browse) {
      const video = videoItem(node);
      return video;
    }
    const pageType =
      node.navigationEndpoint &&
      node.navigationEndpoint.browseEndpoint &&
      node.navigationEndpoint.browseEndpoint.browseEndpointContextMusicConfig &&
      node.navigationEndpoint.browseEndpoint.browseEndpointContextMusicConfig.pageType;
    const playlist = String(pageType || "").includes("PLAYLIST") || browse.startsWith("VL");
    return {
      kind: playlist ? "playlist" : browse.startsWith("MPRE") ? "album" : browse.startsWith("UC") ? "artist" : "playlist",
      id: String(browse),
      browseId: String(browse),
      playlistId: playlist ? String(browse.replace(/^VL/, "")) : undefined,
      title: text(node.title) || text(node.headline),
      subtitle: text(node.subtitle) || text(node.ownerText) || text(node.flexColumns),
      artUrl: firstThumb(node.thumbnailRenderer || node.thumbnail),
    };
  };

  const channelItem = (node) => {
    const browse = browseIdOf(node) || (node && node.channelId) || "";
    if (!browse) return null;
    return {
      kind: "channel",
      id: String(browse),
      browseId: String(browse),
      title: text(node.title),
      subtitle: text(node.subscriberCountText) || text(node.videoCountText),
      artUrl: firstThumb(node.thumbnail),
    };
  };

  const lockupSubtitle = (meta) => {
    const rows =
      meta &&
      meta.metadata &&
      meta.metadata.contentMetadataViewModel &&
      meta.metadata.contentMetadataViewModel.metadataRows;
    if (!Array.isArray(rows)) return text(meta && meta.subtitle);
    const parts = [];
    for (const row of rows) {
      for (const part of (row && row.metadataParts) || []) {
        const value = text(part && part.text);
        if (value && !parts.includes(value)) parts.push(value);
      }
      // The first row carries the labels a player can act on ("Private",
      // "Playlist", channel, views, date). Later rows only repeat the card's
      // call to action, e.g. "View full playlist", so stop there.
      if (parts.length) break;
    }
    return parts.slice(0, 3).join(" · ");
  };

  const lockupItem = (node) => {
    const meta = node && node.metadata && node.metadata.lockupMetadataViewModel;
    const title = text(meta && meta.title);
    const type = String((node && node.contentType) || "");
    const contentId = String((node && node.contentId) || "");
    if (!title || !contentId) return null;
    const video = type.includes("VIDEO");
    const playlist = type.includes("PLAYLIST");
    if (!video && !playlist) return null;
    return {
      kind: video ? "video" : "playlist",
      id: contentId,
      videoId: video ? contentId : undefined,
      playlistId: playlist ? contentId.replace(/^VL/, "") : undefined,
      browseId: playlist ? (contentId.startsWith("VL") ? contentId : "VL" + contentId) : undefined,
      title,
      subtitle: lockupSubtitle(meta),
      artUrl: firstThumb(node && node.contentImage),
    };
  };

  const collect = (root) => {
    const out = [];
    const seen = new Set();
    let notice = "";
    const push = (item) => {
      if (!item || !item.id || out.length >= MAX_ITEMS) return;
      const key = item.kind + ":" + item.id;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };
    const walk = (value) => {
      if (!value || typeof value !== "object") return;
      if (!notice && value.messageRenderer) {
        notice = text(value.messageRenderer.text).slice(0, 200);
      }
      if (value.videoRenderer) push(videoItem(value.videoRenderer));
      if (value.gridVideoRenderer) push(videoItem(value.gridVideoRenderer));
      if (value.compactVideoRenderer) push(videoItem(value.compactVideoRenderer));
      if (value.playlistVideoRenderer) push(videoItem(value.playlistVideoRenderer));
      if (value.playlistPanelVideoRenderer) push(videoItem(value.playlistPanelVideoRenderer));
      if (value.playlistRenderer) push(playlistItem(value.playlistRenderer));
      if (value.gridPlaylistRenderer) push(playlistItem(value.gridPlaylistRenderer));
      if (value.musicTwoRowItemRenderer) push(browseItem(value.musicTwoRowItemRenderer));
      if (value.musicResponsiveListItemRenderer) push(musicListItem(value.musicResponsiveListItemRenderer));
      if (value.channelRenderer) push(channelItem(value.channelRenderer));
      if (value.lockupViewModel) push(lockupItem(value.lockupViewModel));
      for (const child of Object.values(value)) walk(child);
    };
    walk(root);
    return { items: out, notice };
  };

  /** Merges two result lists, keeping the first occurrence of each row. */
  const mergeItems = (lists) => {
    const out = [];
    const seen = new Set();
    for (const list of lists) {
      for (const item of list.items) {
        if (!item || !item.id || out.length >= MAX_ITEMS) continue;
        const key = item.kind + ":" + item.id;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  };

  const innertube = async (endpoint, payload) => {
    if (!(await ready())) throw new Error("YouTube is still loading");
    const cfg = config();
    const auth = cfg.AUTHORIZATION ? String(cfg.AUTHORIZATION) : await authorization();
    const url =
      "/youtubei/v1/" +
      endpoint +
      "?key=" +
      encodeURIComponent(String(cfg.INNERTUBE_API_KEY || "")) +
      "&prettyPrint=false";
    const response = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-Origin": location.origin,
        ...(auth ? { Authorization: String(auth) } : {}),
        ...(cfg.SESSION_INDEX != null
          ? { "X-Goog-AuthUser": String(cfg.SESSION_INDEX) }
          : {}),
        ...(cfg.DELEGATED_SESSION_ID
          ? { "X-Goog-PageId": String(cfg.DELEGATED_SESSION_ID) }
          : {}),
        ...(cfg.INNERTUBE_CONTEXT_CLIENT_NAME
          ? { "X-Youtube-Client-Name": String(cfg.INNERTUBE_CONTEXT_CLIENT_NAME) }
          : {}),
        ...(cfg.INNERTUBE_CLIENT_VERSION
          ? { "X-Youtube-Client-Version": String(cfg.INNERTUBE_CLIENT_VERSION) }
          : {}),
      },
      body: JSON.stringify({ context: cfg.INNERTUBE_CONTEXT, ...payload }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const status = body && body.error && body.error.status;
      throw new Error(
        status === "UNAUTHENTICATED"
          ? "Sign in required"
          : "YouTube answered " + response.status,
      );
    }
    const json = await response.json();
    if (json && json.error) {
      const status = String((json.error && json.error.status) || "");
      throw new Error(status === "UNAUTHENTICATED" ? "Sign in required" : status || "YouTube error");
    }
    return json;
  };

  const libraryBrowseId = (section) => {
    if (isMusic) {
      return (
        {
          playlists: "FEmusic_library_landing",
          liked: "VLML",
          history: "FEmusic_history",
        }[section] || "FEmusic_library_landing"
      );
    }
    return (
      {
        playlists: "FEplaylist_aggregation",
        liked: "VLLL",
        "watch-later": "VLWL",
        subscriptions: "FEsubscriptions",
      }[section] || "FEplaylist_aggregation"
    );
  };

  // Serialize bridge answers so two concurrent requests never cancel each
  // other's intercepted navigation, and cap payload size so no WebView URL
  // parser truncates the query string.
  const MAX_ENCODED_BYTES = 24_000;
  const responseQueue = [];
  let flushingQueue = false;

  const trimPayload = (payload) => {
    let encoded = encodeURIComponent(JSON.stringify(payload));
    if (encoded.length <= MAX_ENCODED_BYTES || !Array.isArray(payload.items)) {
      return encoded;
    }
    let count = payload.items.length;
    while (count > 1 && encoded.length > MAX_ENCODED_BYTES) {
      count = Math.max(1, Math.floor(count * 0.75));
      encoded = encodeURIComponent(
        JSON.stringify({ ...payload, items: payload.items.slice(0, count) }),
      );
    }
    return encoded;
  };

  const flushResponses = () => {
    if (flushingQueue) return;
    flushingQueue = true;
    const step = () => {
      const next = responseQueue.shift();
      if (!next) {
        flushingQueue = false;
        window.setTimeout(() => {
          if (!flushingQueue && responseQueue.length === 0) {
            window.__efxlveMediaLeaving = false;
          }
        }, 600);
        return;
      }
      // `youtube_host.rs` cancels this navigation and reads the payload. The
      // document never leaves the page and the current video keeps playing.
      window.__efxlveMediaLeaving = true;
      location.href =
        "https://efxlve.local/media-result?id=" +
        next.id +
        "&data=" +
        next.encoded +
        "&t=" +
        Date.now();
      window.setTimeout(step, 90);
    };
    step();
  };

  const respond = (id, payload) => {
    responseQueue.push({ id, encoded: trimPayload(payload) });
    flushResponses();
    window.setTimeout(() => pending.delete(id), 25_000);
  };

  window.__efxlveMediaRequest = (id, kind, arg) => {
    if (pending.has(id)) return;
    pending.add(id);
    void (async () => {
      try {
        let result = { items: [], notice: "" };
        if (kind === "search") {
          const query = String((arg && arg.query) || "").trim();
          if (!query) throw new Error("Empty search");
          // YouTube's unfiltered search returns videos; playlists only come
          // back through the playlist filter. Music search already mixes them.
          if (isMusic) {
            result = collect(await innertube("search", { query }));
          } else {
            const [general, lists] = await Promise.all([
              innertube("search", { query }),
              // JSON POST expects raw base64 (`EgIQAw==`), not URL-encoded.
              innertube("search", { query, params: "EgIQAw==" }).catch(() => ({})),
            ]);
            const first = collect(general);
            const second = collect(lists);
            result = {
              items: mergeItems([first, second]),
              notice: first.notice || second.notice,
            };
          }
        } else if (kind === "items") {
          const browseId = String((arg && arg.browseId) || "").trim();
          if (!browseId) throw new Error("Empty playlist");
          const json = await innertube("browse", { browseId });
          result = collect(json);
          // A playlist or album page also shows related shelves; keep the
          // tracks. An artist/channel page keeps its rows but starts with songs.
          const rowKind = String((arg && arg.kind) || "");
          if (rowKind === "playlist" || rowKind === "album") {
            result.items = result.items.filter((item) => item.kind === "video");
          } else {
            result.items = [
              ...result.items.filter((item) => item.kind === "video"),
              ...result.items.filter((item) => item.kind !== "video"),
            ];
          }
        } else {
          const section = String((arg && arg.section) || "playlists");
          const json = await innertube("browse", { browseId: libraryBrowseId(section) });
          result = collect(json);
          if (isMusic && section === "playlists") {
            result.items = result.items.filter((item) => item.kind === "playlist");
          }
        }
        respond(id, {
          items: result.items,
          notice: result.notice,
          signedIn: Boolean(config().LOGGED_IN),
        });
      } catch (error) {
        const message = String((error && error.message) || error);
        respond(id, {
          error: message,
          signedIn: message === "Sign in required" ? false : Boolean(config().LOGGED_IN),
        });
      }
    })();
  };
})();
