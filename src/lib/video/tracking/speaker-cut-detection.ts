import type { CutMarks, FaceBox } from "../framing/geometry";

type FaceShape = Pick<FaceBox, "x1" | "y1" | "x2" | "y2">;
type FacePoint = { x: number; y: number; height: number; area: number };

function facePoint(face: FaceShape): FacePoint {
  return {
    x: (face.x1 + face.x2) / 2,
    y: (face.y1 + face.y2) / 2,
    height: face.y2 - face.y1,
    area: (face.x2 - face.x1) * (face.y2 - face.y1),
  };
}

function dominantFace(faces: FaceShape[]): FacePoint | null {
  if (!faces.length) return null;
  return faces.map(facePoint).sort((a, b) => b.area - a.area)[0] ?? null;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function distance(a: FacePoint, b: FacePoint) {
  return Math.hypot(a.x - b.x, (a.y - b.y) * 0.75);
}

function stableWideLayout(frames: FaceShape[][]) {
  for (let index = 1; index < frames.length; index += 1) {
    const previous = frames[index - 1].map(facePoint);
    const current = frames[index].map(facePoint);
    if (previous.length < 2 || current.length < 2) return false;
    const farthestPrevious = Math.max(...previous.map((point) => Math.min(...current.map((other) => distance(point, other)))));
    const farthestCurrent = Math.max(...current.map((point) => Math.min(...previous.map((other) => distance(point, other)))));
    if (Math.max(farthestPrevious, farthestCurrent) > 0.1) return false;
  }
  return true;
}

/**
 * Adds a shot boundary when a stable multi-face view abruptly becomes a stable close-up.
 * This is used only by the plain automatic speaker-follow path; other framing modes keep
 * the shared scan's existing cut marks.
 */
export function inferSpeakerFollowCutMarks(
  faces: FaceShape[][],
  times: number[],
  cuts: CutMarks,
  samplesPerSecond: number,
): CutMarks {
  const inferred = faces.map((_, index) => cuts[index] ?? null);
  const rate = Number.isFinite(samplesPerSecond) && samplesPerSecond > 0 ? samplesPerSecond : 8;
  const contextSamples = Math.max(3, Math.ceil(rate * 0.3));
  const confirmSamples = contextSamples;

  for (let index = contextSamples; index + confirmSamples <= faces.length; index += 1) {
    if (cuts[index] != null) continue;
    const from = index - contextSamples;
    const to = index + confirmSamples;
    if (inferred.slice(from, to).some((cut) => cut != null)) continue;

    const previous = faces.slice(from, index);
    const next = faces.slice(index, to);
    if (previous.some((frame) => frame.length < 2) || !stableWideLayout(previous)) continue;
    if (next.some((frame) => frame.length === 0 || frame.length > 2)) continue;

    const nextDominants = next.map(dominantFace).filter((face): face is FacePoint => face != null);
    const previousHeights = previous.map((frame) => Math.max(...frame.map((face) => face.y2 - face.y1)));
    const nextHeights = nextDominants.map((face) => face.height);
    if (nextDominants.length !== confirmSamples || !previousHeights.length || !nextHeights.length) continue;

    const firstCloseUp = nextDominants[0];
    const previousFaces = previous.at(-1)!.map(facePoint);
    const nearestPrevious = Math.min(...previousFaces.map((face) => distance(firstCloseUp, face)));
    const previousHeight = median(previousHeights);
    const nextHeight = median(nextHeights);
    const smallestNextHeight = Math.min(...nextHeights);
    const largestNextHeight = Math.max(...nextHeights);
    const newViewIsStable = nextDominants.every((face) => distance(face, firstCloseUp) <= 0.08)
      && smallestNextHeight > 0
      && largestNextHeight / smallestNextHeight <= 1.5;

    // Requiring both a large, persistent face change and a stable prior two-person layout
    // avoids treating a brief detector dropout or a speaker walking across the set as a cut.
    if (nearestPrevious < 0.2 || previousHeight <= 0 || nextHeight / previousHeight < 1.3 || !newViewIsStable) continue;
    inferred[index] = times[index] ?? null;
    index += confirmSamples - 1;
  }

  return inferred;
}
