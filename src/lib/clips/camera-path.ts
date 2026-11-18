import type { ManualCameraShot, ManualEditSettings, ManualSplitShot, ManualStreamerCamera } from "./manual-edit";

// The camera path a clip was rendered with, and how it becomes editable points in the manual editor.
// Without it the editor ran a fresh analysis, which missed the corrections the render made after reviewing
// its own output, and thinned long paths so evenly that the jumps at shot changes turned into slow pans.

/** One camera position: crop centre as a fraction of the source width, at a clip-relative time. */
export type CameraPathPoint = { t: number; center: number; linear?: boolean };

/** The camera a finished render used, saved so the manual editor starts from exactly what the clip shows. */
export type RenderedCameraPath = {
  /** Clip range (source seconds) and framing it belongs to; any other range or mode makes it stale. */
  start: number;
  end: number;
  layout: "crop" | "follow" | "exterior" | "motion" | "kick_streamer";
  motionTarget?: "auto" | "ball" | "action";
  points: CameraPathPoint[];
  cuts: number;
  splits?: ManualSplitShot[];
  target?: string;
  /** Streamer layout: the webcam box shown on top (the points then move the game panel), and where it moved to later. */
  streamer?: { camera: ManualStreamerCamera; cameraShots?: ManualCameraShot[] };
};

type PixelPanel = { x: number; y: number; width: number; height: number };

/**
 * The automatic streamer panels (source pixels) as the manual editor's webcam box and game position. When the webcam
 * changed place during the clip (`shots`), the first place is the base box, the later ones become webcam shots, and the
 * game position jumps at each change.
 */
export function cameraPathFromStreamerPanels(panels: {
  camera: PixelPanel;
  game: PixelPanel;
  gameKeys?: Array<{ t: number; x: number; linear?: boolean }> | null;
  shots?: Array<{ start: number; end: number; camera: PixelPanel; game: PixelPanel; gameKeys?: Array<{ t: number; x: number; linear?: boolean }> | null }> | null;
}, sourceWidth: number, sourceHeight: number) {
  const width = Math.max(1, sourceWidth);
  const height = Math.max(1, sourceHeight);
  const boxOf = (panel: PixelPanel): ManualStreamerCamera => ({
    cx: round(clamp01((panel.x + panel.width / 2) / width), 4),
    cy: round(clamp01((panel.y + panel.height / 2) / height), 4),
    height: round(Math.max(0.05, Math.min(1, panel.height / height)), 4),
  });
  const centerOf = (panel: PixelPanel) => round(clamp01((panel.x + panel.width / 2) / width), 4);
  const pointsOf = (panel: PixelPanel, keys?: Array<{ t: number; x: number; linear?: boolean }> | null): CameraPathPoint[] => (keys?.length ? keys : [{ t: 0, x: panel.x }]).map((key) => ({
    t: round(Math.max(0, key.t), 3),
    center: round(clamp01((key.x + panel.width / 2) / width), 4),
    ...(key.linear ? { linear: true } : {}),
  }));
  const shots = panels.shots && panels.shots.length > 1 ? panels.shots : null;
  const camera = boxOf(shots ? shots[0].camera : panels.camera);
  if (!shots) return { points: pointsOf(panels.game, panels.gameKeys), streamer: { camera } };
  const points: CameraPathPoint[] = pointsOf(shots[0].game, shots[0].gameKeys);
  const cameraShots: ManualCameraShot[] = [];
  shots.slice(1).forEach((shot) => {
    const box = boxOf(shot.camera);
    if (box.cx !== camera.cx || box.cy !== camera.cy || box.height !== camera.height) cameraShots.push({ start: round(shot.start, 3), end: round(shot.end, 3), ...box });
    // The game panel jumps at the change: it holds its last place until just before and moves right after.
    const last = points[points.length - 1];
    const transition = round(Math.max(last.t, shot.start - 0.04), 3);
    const start = round(Math.max(transition, shot.start), 3);
    const next = pointsOf(shot.game, shot.gameKeys).filter((point) => point.t >= shot.start && point.t < shot.end);
    points.push({ t: transition, center: last.center }, { t: start, center: next[0]?.center ?? centerOf(shot.game) }, ...next.slice(1));
  });
  return { points, streamer: { camera, ...(cameraShots.length ? { cameraShots } : {}) } };
}

type TrackedCrop = {
  keys: Array<{ t: number; x: number; linear?: boolean }>;
  sourceWidth: number;
  cropWidth: number;
  split?: { shots: Array<{ start: number; end: number }>; top: { centers?: Array<{ t: number; cx: number; cy: number }> }; bottom: { centers?: Array<{ t: number; cx: number; cy: number }> } } | null;
};

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const round = (value: number, digits: number) => Number(value.toFixed(digits));

/** Points and split screens of a tracked crop, in the form the manual editor uses. */
export function cameraPathFromTracking(tracking: TrackedCrop) {
  const points: CameraPathPoint[] = tracking.keys.map((key) => ({
    t: round(Math.max(0, key.t), 3),
    center: round(clamp01((key.x + tracking.cropWidth / 2) / Math.max(1, tracking.sourceWidth)), 4),
    ...(key.linear ? { linear: true } : {}),
  }));
  const centerAt = (centers: Array<{ t: number; cx: number; cy: number }> | undefined, time: number) => {
    if (!centers?.length) return { cx: 0.5, cy: 0.5 };
    const nearest = centers.reduce((best, point) => (Math.abs(point.t - time) < Math.abs(best.t - time) ? point : best));
    return { cx: round(clamp01(nearest.cx), 4), cy: round(clamp01(nearest.cy), 4) };
  };
  const splits: ManualSplitShot[] = (tracking.split?.shots ?? []).slice(0, 20).map((shot) => {
    const midpoint = (shot.start + shot.end) / 2;
    return { start: shot.start, end: shot.end, top: centerAt(tracking.split?.top.centers, midpoint), bottom: centerAt(tracking.split?.bottom.centers, midpoint) };
  });
  return { points, splits };
}

/** Whether a saved path still describes this clip as it is now (same range and framing). */
export function renderedPathMatches(path: RenderedCameraPath | null | undefined, clip: { start: number; end: number; layout: string; motionTarget?: string }) {
  if (!path?.points.length) return false;
  const same = (a: number, b: number) => Math.abs(a - b) < 0.002;
  return same(path.start, clip.start) && same(path.end, clip.end) && path.layout === clip.layout
    && (clip.layout !== "motion" || (path.motionTarget ?? "auto") === (clip.motionTarget ?? "auto"));
}

/** Automatic paths import at most this many points, leaving room for manual corrections (limit 240). */
export const MAX_IMPORTED_KEYFRAMES = 200;

// A shot change: the camera jumps in a fraction of a second.
const isJump = (from: CameraPathPoint, to: CameraPathPoint) => to.t - from.t <= 0.12 && Math.abs(to.center - from.center) >= 0.02;

/** Position the renderer draws between two points (smoothstep unless the later point is linear). */
function between(from: CameraPathPoint, to: CameraPathPoint, time: number) {
  const progress = clamp01((time - from.t) / Math.max(0.001, to.t - from.t));
  const eased = to.linear ? progress : progress * progress * (3 - 2 * progress);
  return from.center + (to.center - from.center) * eased;
}

/** Keeps the fewest points that redraw the path within `tolerance`; every jump keeps both of its points. */
function simplify(points: CameraPathPoint[], tolerance: number, fixed: number[] = []) {
  const keep = new Set<number>([0, points.length - 1, ...fixed]);
  points.forEach((point, index) => {
    if (index > 0 && isJump(points[index - 1], point)) { keep.add(index - 1); keep.add(index); }
  });
  const anchors = [...keep].sort((a, b) => a - b);
  const refine = (first: number, last: number) => {
    let worst = -1;
    let worstError = tolerance;
    for (let index = first + 1; index < last; index += 1) {
      const error = Math.abs(points[index].center - between(points[first], points[last], points[index].t));
      if (error > worstError) { worst = index; worstError = error; }
    }
    if (worst < 0) return;
    keep.add(worst);
    refine(first, worst);
    refine(worst, last);
  };
  for (let index = 1; index < anchors.length; index += 1) refine(anchors[index - 1], anchors[index]);
  return [...keep].sort((a, b) => a - b).map((index) => points[index]);
}

/** Editable keyframes for a camera path: every point when it fits, otherwise a faithful simplification. */
export function manualKeyframesFromPath(rawPoints: CameraPathPoint[], duration: number, max = MAX_IMPORTED_KEYFRAMES): ManualEditSettings["keyframes"] {
  const points = rawPoints
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.center))
    .map((point) => ({ ...point, t: Math.max(0, Math.min(Math.max(0, duration), point.t)), center: clamp01(point.center) }))
    .sort((a, b) => a.t - b.t);
  if (!points.length) return [];
  // The path's own first and last points stay, so the opening and closing moves end where the clip's do.
  const fixed: number[] = [];
  if (points[0].t > 0) { points.unshift({ t: 0, center: points[0].center }); fixed.push(1); }
  if (points[points.length - 1].t < duration) { points.push({ t: duration, center: points[points.length - 1].center }); fixed.push(points.length - 2); }
  let chosen = points;
  // Tolerances in fractions of the source width: 0.2 % is invisible, 6 % is a rough outline.
  for (const tolerance of [0.002, 0.004, 0.008, 0.015, 0.03, 0.06]) {
    if (chosen.length <= max) break;
    chosen = simplify(points, tolerance, fixed);
  }
  if (chosen.length > max) {
    // Only a path with more than `max` shot changes gets here: keep evenly spaced points.
    chosen = Array.from({ length: max }, (_, index) => chosen[Math.round(index * (chosen.length - 1) / (max - 1))]);
  }
  // Rounding must never push the last point past the clip's end, or saving rejects it as outside the clip.
  return chosen.map((point) => ({ t: Math.min(Math.max(0, duration), round(point.t, 3)), cx: point.center, cy: 0.5, ...(point.linear ? { linear: true } : {}) }));
}
