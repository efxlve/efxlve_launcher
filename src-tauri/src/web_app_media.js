// Published by the embedded Apple Music / Twitch / Kick pages.
//
// The sites already expose the two things the launcher needs: an HTML media
// element for transport and (usually) the Media Session metadata for title,
// artist and artwork. The state leaves through the URL fragment with
// `history.replaceState`, so the page never navigates and never needs the
// launcher's IPC bridge.
//
// Everything here is defensive: a renamed selector or a site without Media
// Session metadata loses the rich card, never the page itself.
(() => {
  const host = location.hostname.replace(/^www\./, "");
  const isTwitch = host === "twitch.tv" || host.endsWith(".twitch.tv");
  const isKick = host === "kick.com" || host.endsWith(".kick.com");
  const isApple = host === "music.apple.com";
  if (!isTwitch && !isKick && !isApple) return;
  if (window.__efxlveWebAppMediaBooted) return;
  window.__efxlveWebAppMediaBooted = true;

  let lastRaw = "";
  let lastPublishAt = 0;

  const siteLabel = isApple ? "Apple Music" : isTwitch ? "Twitch" : "Kick";

  /** The largest media element (the main player, not a sidebar preview). */
  const mainMedia = () => {
    const nodes = [...document.querySelectorAll("video, audio")].filter(
      (el) => el.readyState > 0 || el.currentSrc || el.src,
    );
    if (!nodes.length) return null;
    return nodes.sort((a, b) => {
      // Size first: a paused main player outranks a small autoplay preview.
      const area = (el) => (el.clientWidth || 0) * (el.clientHeight || 0);
      const byArea = area(b) - area(a);
      if (byArea) return byArea;
      return Number(!b.paused && !b.ended) - Number(!a.paused && !a.ended);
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

  const channel = () => {
    const first = location.pathname.split("/").filter(Boolean)[0] || "";
    return first && first !== "directory" && first !== "search" ? first : "";
  };

  const metadata = () => {
    const session = navigator.mediaSession && navigator.mediaSession.metadata;
    if (session && (session.title || session.artist)) {
      const art = session.artwork && session.artwork.length
        ? safeArt(session.artwork[session.artwork.length - 1].src)
        : "";
      return {
        title: String(session.title || ""),
        artist: String(session.artist || ""),
        album: String(session.album || ""),
        art,
      };
    }
    const og = document.querySelector('meta[property="og:image"]');
    const title = String(document.title || "")
      .replace(/\s*[|·-]\s*(Twitch|Kick|Apple Music)\s*$/i, "")
      .trim();
    return {
      title: title || siteLabel,
      artist: isTwitch || isKick ? channel() : "",
      album: "",
      art: safeArt(og ? og.content : ""),
    };
  };

  const snapshot = () => {
    const el = mainMedia();
    const meta = metadata();
    const sessionPlaying =
      navigator.mediaSession && navigator.mediaSession.playbackState === "playing";
    const playing = el ? !el.paused && !el.ended : Boolean(sessionPlaying);
    const duration = el && Number.isFinite(el.duration) ? el.duration * 1000 : 0;
    const liveNow = Boolean(
      el && (!Number.isFinite(el.duration) || el.duration === Infinity) && playing,
    );
    return {
      hasMedia: Boolean(el),
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      art: meta.art,
      playing,
      positionMs: el && Number.isFinite(el.currentTime) ? el.currentTime * 1000 : 0,
      durationMs: duration,
      isLive: liveNow,
      volumePercent: el ? Math.round((el.muted ? 0 : el.volume) * 100) : 100,
      muted: Boolean(el && el.muted),
      rate: el && Number.isFinite(el.playbackRate) ? el.playbackRate : 1,
      url: location.href.split("#")[0],
    };
  };

  /** The fragment this script owns, if any; a site's own hash is left alone. */
  const ownsFragment = () => location.hash.slice(1).startsWith("efxlve-webapp=");
  const foreignFragment = () => Boolean(location.hash) && !ownsFragment();

  const publish = (force) => {
    const now = Date.now();
    if (!force && now - lastPublishAt < 900) return;
    lastPublishAt = now;
    // Never replace an auth token or a deep link in the site's own fragment.
    if (foreignFragment()) return;
    let snapshotValue = null;
    try {
      snapshotValue = snapshot();
    } catch {
      return;
    }
    // A page that has never had a media element stays untouched; only a state
    // this script already published needs a "nothing playing" update.
    if (!snapshotValue.hasMedia && !ownsFragment()) return;
    let raw = "";
    try {
      raw = JSON.stringify(snapshotValue);
    } catch {
      return;
    }
    if (raw === lastRaw) return;
    lastRaw = raw;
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

  const control = (action, value) => {
    const el = mainMedia();
    const number = Number(value);
    switch (action) {
      case "play":
        if (el && el.play) el.play().catch(() => {});
        break;
      case "pause":
        if (el && el.pause) el.pause();
        break;
      case "playpause":
        if (!el) break;
        if (el.paused) el.play().catch(() => {});
        else el.pause();
        break;
      case "seek":
        if (el && Number.isFinite(number) && Number.isFinite(el.duration) && el.duration > 0) {
          el.currentTime = Math.max(0, Math.min(1, number)) * el.duration;
        }
        break;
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
        const pattern = action === "next"
          ? /next|sonraki|suivant|nächster|siguiente|successivo/i
          : /previous|önceki|précédent|vorheriger|anterior|precedente/i;
        const button = [...document.querySelectorAll("button, [role='button']")].find(
          (node) =>
            pattern.test(
              String(node.getAttribute("aria-label") || node.getAttribute("title") || ""),
            ),
        );
        if (button) button.click();
        break;
      }
      default:
        break;
    }
    window.setTimeout(() => publish(true), 150);
  };

  window.__efxlveWebAppMediaControl = control;
  window.__efxlveWebAppMediaPublish = () => publish(true);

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
  document.addEventListener("visibilitychange", () => publish(true));
  window.setInterval(() => publish(false), 1000);
  publish(true);
})();
