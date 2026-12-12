import { describe, expect, it } from "vitest";
import {
  computeAutoPauseTargets,
  selectActiveCandidate,
  type LiveSourceSnapshot,
  type MediaCandidate,
} from "./media-arbitration";

function item(source: MediaCandidate["source"], live: boolean, title = "Track"): MediaCandidate {
  return { source, live, title };
}

const quiet = (): Partial<Record<MediaCandidate["source"], boolean>> => ({
  spotify: false,
  ytmusic: false,
  youtube: false,
  applemusic: false,
  twitch: false,
  kick: false,
});

const state = (live: Partial<LiveSourceSnapshot>): LiveSourceSnapshot => ({
  spotifyPageLive: false,
  spotifyReceiverLive: false,
  ytmusicLive: false,
  youtubeLive: false,
  applemusicLive: false,
  twitchLive: false,
  kickLive: false,
  ...live,
});

describe("selectActiveCandidate", () => {
  it("hands the card to a newly audible source over an already playing one", () => {
    const all = [item("spotify", true, "Song A"), item("youtube", true, "Video B")];
    const liveBefore = quiet();
    liveBefore.spotify = true;
    const { next, nextLiveBefore } = selectActiveCandidate(all, "spotify", liveBefore);
    expect(next?.source).toBe("youtube");
    expect(nextLiveBefore).toEqual({ ...liveBefore, youtube: true });
  });

  it("keeps the current source while both stay audible", () => {
    const all = [item("ytmusic", true, "Mix"), item("youtube", true, "Clip")];
    const liveBefore = quiet();
    liveBefore.ytmusic = true;
    liveBefore.youtube = true;
    const { next } = selectActiveCandidate(all, "ytmusic", liveBefore);
    expect(next?.source).toBe("ytmusic");
  });

  it("keeps the paused current card when nothing is live", () => {
    const all = [item("spotify", false, "Paused A"), item("ytmusic", false, "Paused B")];
    const { next } = selectActiveCandidate(all, "ytmusic", quiet());
    expect(next?.source).toBe("ytmusic");
  });

  it("returns null when no candidate has a title", () => {
    const { next } = selectActiveCandidate([item("youtube", false, "")], null, quiet());
    expect(next).toBeNull();
  });

  it("hands the card to a newly audible web app", () => {
    const all = [item("applemusic", true, "Track"), item("spotify", true, "Song")];
    const liveBefore = quiet();
    liveBefore.spotify = true;
    const { next, nextLiveBefore } = selectActiveCandidate(all, "spotify", liveBefore);
    expect(next?.source).toBe("applemusic");
    expect(nextLiveBefore.applemusic).toBe(true);
  });
});

describe("computeAutoPauseTargets", () => {
  it("pauses both YouTube services when Spotify wins", () => {
    const targets = computeAutoPauseTargets(
      "spotify",
      state({ spotifyReceiverLive: true, ytmusicLive: true, youtubeLive: true }),
    );
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: false,
      pauseServices: ["ytmusic", "youtube"],
      pauseWebApps: [],
    });
  });

  it("pauses Spotify receiver when both Spotify engines play at once", () => {
    const targets = computeAutoPauseTargets(
      "spotify",
      state({ spotifyPageLive: true, spotifyReceiverLive: true }),
    );
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: true,
      pauseServices: [],
      pauseWebApps: [],
    });
  });

  it("pauses YouTube Music and Spotify when YouTube wins", () => {
    const targets = computeAutoPauseTargets(
      "youtube",
      state({ spotifyPageLive: true, ytmusicLive: true }),
    );
    expect(targets).toEqual({
      pauseSpotifyPage: true,
      pauseSpotifyReceiver: false,
      pauseServices: ["ytmusic"],
      pauseWebApps: [],
    });
  });

  it("pauses YouTube and Spotify when YouTube Music wins", () => {
    const targets = computeAutoPauseTargets(
      "ytmusic",
      state({ spotifyReceiverLive: true, youtubeLive: true }),
    );
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: true,
      pauseServices: ["youtube"],
      pauseWebApps: [],
    });
  });

  it("pauses the other web apps and Spotify when Twitch wins", () => {
    const targets = computeAutoPauseTargets(
      "twitch",
      state({
        spotifyPageLive: true,
        applemusicLive: true,
        twitchLive: true,
        kickLive: true,
      }),
    );
    expect(targets).toEqual({
      pauseSpotifyPage: true,
      pauseSpotifyReceiver: false,
      pauseServices: [],
      pauseWebApps: ["applemusic", "kick"],
    });
  });

  it("pauses a web app when a media page wins", () => {
    const targets = computeAutoPauseTargets(
      "youtube",
      state({ youtubeLive: true, applemusicLive: true }),
    );
    expect(targets.pauseWebApps).toEqual(["applemusic"]);
  });
});
