import { describe, expect, it } from "vitest";
import { defaultImprovements } from "./render-defaults";

describe("improvements new clips start with", () => {
  it("depends on the kind of video", () => {
    expect(defaultImprovements("follow")).toEqual({ autoZoom: true, captionKeywords: true, coldOpen: true, splitMode: "never" });
    expect(defaultImprovements("motion")).toEqual({ fps60: true, captionKeywords: true, coldOpen: true });
    expect(defaultImprovements("kick_streamer")).toEqual({ streamerLayout: true, fps60: true, captionKeywords: true, smoothCamera: true, coldOpen: true });
    expect(defaultImprovements("crop")).toEqual({});
    expect(defaultImprovements("blur")).toEqual({});
  });

  it("keeps a busy speaker scene steady instead of adding sentence zooms", () => {
    expect(defaultImprovements("follow", { busyScene: true })).toEqual({
      autoZoom: false,
      captionKeywords: true,
      coldOpen: true,
      smoothCamera: true,
      splitMode: "never",
    });
  });

  it("uses the stable, contextual exterior-camera policy", () => {
    expect(defaultImprovements("exterior")).toEqual({ smoothCamera: true, busyScene: true, splitMode: "never" });
  });

  it("preserves the music and Hook compositions without a flash-forward", () => {
    for (const contentMode of ["music", "hook"] as const) {
      expect(defaultImprovements("follow", { contentMode })).toEqual({
        autoZoom: false,
        coldOpen: false,
        smoothCamera: true,
        splitMode: "never",
      });
    }
  });

  it("keeps film edits chronological and avoids generic talking-head effects", () => {
    for (const contentMode of ["movie_story", "movie_highlights"] as const) {
      expect(defaultImprovements("follow", { contentMode })).toEqual({
        autoZoom: false,
        coldOpen: false,
        smoothCamera: true,
        splitMode: "never",
        captionKeywords: false,
      });
    }
  });

  it("keeps King League camera movement calm while allowing useful split scenes", () => {
    expect(defaultImprovements("follow", { contentMode: "king_league_italy" })).toEqual({
      autoZoom: false,
      captionKeywords: true,
      coldOpen: true,
      smoothCamera: true,
      splitMode: "auto",
    });
  });

  it("leaves Humor's setup and punchline timing to its dedicated renderer", () => {
    expect(defaultImprovements("follow", { contentMode: "humor" })).toEqual({});
  });

  it("keeps GTAVI's stacked game composition free of speaker punch-ins", () => {
    expect(defaultImprovements("kick_streamer", { kickStreamerProfile: "gtavi" })).toEqual({
      streamerLayout: true,
      fps60: true,
      captionKeywords: true,
      smoothCamera: true,
      coldOpen: true,
      autoZoom: false,
    });
  });

  it("never turns on pause trimming or wide-shot faces", () => {
    for (const layout of ["follow", "motion", "kick_streamer", "crop", "blur"] as const) {
      expect(defaultImprovements(layout).tightenPauses).toBeUndefined();
      expect(defaultImprovements(layout).wideShotFaces).toBeUndefined();
    }
  });
});
