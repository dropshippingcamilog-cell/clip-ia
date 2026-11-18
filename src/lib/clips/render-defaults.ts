import type { ClipRenderOptions } from "@/lib/db/schema";

export type RenderImprovementContext = {
  contentMode?: ClipRenderOptions["contentMode"];
  busyScene?: boolean;
  kickStreamerProfile?: ClipRenderOptions["kickStreamerProfile"];
};

/**
 * Editing defaults for one final clip, by framing and use. These only fill options that are not already set by the
 * creator. Specialized modes deliberately opt out of generic talking-head effects which would change their rhythm.
 */
export function defaultImprovements(layout: ClipRenderOptions["layout"], context: RenderImprovementContext = {}): Partial<ClipRenderOptions> {
  const { contentMode, busyScene, kickStreamerProfile } = context;

  // A chronological story or an original-scene highlight must not jump ahead, punch in on every line,
  // or split a scene. The narration/highlight mix remains the mode's defining edit.
  if (contentMode === "movie_story" || contentMode === "movie_highlights") {
    return { autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never", captionKeywords: false };
  }

  // Music and Hook keep their source cadence and their fixed two-part composition.
  if (contentMode === "music" || contentMode === "hook") {
    return { autoZoom: false, coldOpen: false, smoothCamera: true, splitMode: "never" };
  }

  // A campaign clip can switch between the play and its reaction, but must not add talking-head punch-ins.
  if (contentMode === "king_league_italy") {
    return { autoZoom: false, captionKeywords: true, coldOpen: true, smoothCamera: true, splitMode: "auto" };
  }

  // Humor's meme timing is authored by humorDefaults; generic hooks and sentence zooms would spoil its setup.
  if (contentMode === "humor") return {};

  if (layout === "exterior") return { smoothCamera: true, busyScene: true, splitMode: "never" };

  if (layout === "follow" && busyScene) {
    return { autoZoom: false, captionKeywords: true, coldOpen: true, smoothCamera: true, splitMode: "never" };
  }

  // Talking (podcasts, interviews): follow the active speaker in one frame by default. Split composition
  // remains available as an explicit editor choice when the creator wants both participants shown.
  if (layout === "follow") return { autoZoom: true, captionKeywords: true, coldOpen: true, splitMode: "never" };
  // Action (sports): smoother motion at 60 fps when the source has it.
  if (layout === "motion") return { fps60: true, captionKeywords: true, coldOpen: true };
  // Gameplay streams: webcam on top and game below, 60 fps and a calmer camera.
  if (layout === "kick_streamer") return {
    streamerLayout: true,
    fps60: true,
    captionKeywords: true,
    smoothCamera: true,
    coldOpen: true,
    ...(kickStreamerProfile === "gtavi" ? { autoZoom: false } : {}),
  };
  return {};
}
