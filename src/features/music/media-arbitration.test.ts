import { describe, expect, it } from "vitest";
import {
  computeAutoPauseTargets,
  selectActiveCandidate,
  type MediaCandidate,
} from "./media-arbitration";

function item(source: MediaCandidate["source"], live: boolean, title = "Track"): MediaCandidate {
  return { source, live, title };
}

describe("selectActiveCandidate", () => {
  it("hands the card to a newly audible source over an already playing one", () => {
    const all = [item("spotify", true, "Song A"), item("youtube", true, "Video B")];
    const { next, nextLiveBefore } = selectActiveCandidate(all, "spotify", {
      spotify: true,
      ytmusic: false,
      youtube: false,
    });
    expect(next?.source).toBe("youtube");
    expect(nextLiveBefore).toEqual({ spotify: true, ytmusic: false, youtube: true });
  });

  it("keeps the current source while both stay audible", () => {
    const all = [item("ytmusic", true, "Mix"), item("youtube", true, "Clip")];
    const { next } = selectActiveCandidate(all, "ytmusic", {
      spotify: false,
      ytmusic: true,
      youtube: true,
    });
    expect(next?.source).toBe("ytmusic");
  });

  it("keeps the paused current card when nothing is live", () => {
    const all = [item("spotify", false, "Paused A"), item("ytmusic", false, "Paused B")];
    const { next } = selectActiveCandidate(all, "ytmusic", {
      spotify: false,
      ytmusic: false,
      youtube: false,
    });
    expect(next?.source).toBe("ytmusic");
  });

  it("returns null when no candidate has a title", () => {
    const { next } = selectActiveCandidate([item("youtube", false, "")], null, {
      spotify: false,
      ytmusic: false,
      youtube: false,
    });
    expect(next).toBeNull();
  });
});

describe("computeAutoPauseTargets", () => {
  it("pauses both YouTube services when Spotify wins", () => {
    const targets = computeAutoPauseTargets("spotify", {
      spotifyPageLive: false,
      spotifyReceiverLive: true,
      ytmusicLive: true,
      youtubeLive: true,
    });
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: false,
      pauseServices: ["ytmusic", "youtube"],
    });
  });

  it("pauses Spotify receiver when both Spotify engines play at once", () => {
    const targets = computeAutoPauseTargets("spotify", {
      spotifyPageLive: true,
      spotifyReceiverLive: true,
      ytmusicLive: false,
      youtubeLive: false,
    });
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: true,
      pauseServices: [],
    });
  });

  it("pauses YouTube Music and Spotify when YouTube wins", () => {
    const targets = computeAutoPauseTargets("youtube", {
      spotifyPageLive: true,
      spotifyReceiverLive: false,
      ytmusicLive: true,
      youtubeLive: true,
    });
    expect(targets).toEqual({
      pauseSpotifyPage: true,
      pauseSpotifyReceiver: false,
      pauseServices: ["ytmusic"],
    });
  });

  it("pauses YouTube and Spotify when YouTube Music wins", () => {
    const targets = computeAutoPauseTargets("ytmusic", {
      spotifyPageLive: false,
      spotifyReceiverLive: true,
      ytmusicLive: true,
      youtubeLive: true,
    });
    expect(targets).toEqual({
      pauseSpotifyPage: false,
      pauseSpotifyReceiver: true,
      pauseServices: ["youtube"],
    });
  });
});
