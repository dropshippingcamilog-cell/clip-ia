import { analyseFrames } from "@/lib/video/tracking/frames";

type MovieHighlightRange = { startSeconds: number; endSeconds: number };

const EDGE_SCAN_RADIUS_SECONDS = 1.25;
const MAX_INWARD_SNAP_SECONDS = 0.7;
const MAX_ALIGNED_CLIPS = 20;

async function nearbyShotCuts(sourcePath: string, edgeSeconds: number, mediaDuration: number | null) {
  const scanStart = Math.max(0, edgeSeconds - EDGE_SCAN_RADIUS_SECONDS);
  const scanEnd = Math.min(mediaDuration ?? edgeSeconds + EDGE_SCAN_RADIUS_SECONDS, edgeSeconds + EDGE_SCAN_RADIUS_SECONDS);
  const scanDuration = scanEnd - scanStart;
  if (scanDuration < 0.4) return [];
  try {
    const relativeCuts = await analyseFrames(sourcePath, scanStart, scanDuration, async () => undefined, {
      width: 64,
      height: 48,
      fps: 4,
      pixelFormat: "gray",
    });
    return relativeCuts.map((cut) => scanStart + cut);
  } catch {
    // Shot-boundary alignment is a refinement only; unreadable intervals keep their original cut.
    return [];
  }
}

/** Nudge only clip edges that are just inside a detected shot cut; never extend or join a scene. */
export async function alignMovieHighlightShotCuts<T extends MovieHighlightRange>(
  sourcePath: string,
  clips: T[],
  bounds: { min: number; max: number },
  mediaDuration: number | null,
) {
  const output = [...clips];
  const count = Math.min(MAX_ALIGNED_CLIPS, clips.length);
  for (let index = 0; index < count; index += 1) {
    const clip = clips[index];
    const [startCuts, endCuts] = await Promise.all([
      nearbyShotCuts(sourcePath, clip.startSeconds, mediaDuration),
      nearbyShotCuts(sourcePath, clip.endSeconds, mediaDuration),
    ]);
    const startCut = startCuts
      .filter((cut) => cut > clip.startSeconds && cut - clip.startSeconds <= MAX_INWARD_SNAP_SECONDS)
      .sort((a, b) => a - b)[0];
    const endCut = endCuts
      .filter((cut) => cut < clip.endSeconds && clip.endSeconds - cut <= MAX_INWARD_SNAP_SECONDS)
      .sort((a, b) => b - a)[0];
    const startSeconds = startCut === undefined ? clip.startSeconds : Math.min(clip.endSeconds, startCut + 0.08);
    const endSeconds = endCut === undefined ? clip.endSeconds : Math.max(startSeconds, endCut - 0.08);
    const duration = endSeconds - startSeconds;
    if (duration < bounds.min || duration > bounds.max) continue;
    output[index] = { ...clip, startSeconds, endSeconds };
  }
  return output;
}
