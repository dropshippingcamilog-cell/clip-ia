import { cropKeyPositionAt, toSourceX, toSourceY } from "@/lib/video/reframe";

type Span = { start: number; end: number };
type Box = { x1: number; y1: number; x2: number; y2: number };
type Scan = {
  sourceWidth: number;
  sourceHeight: number;
  duration: number;
  fps: number;
  times: number[];
  faces: Array<Array<Box & { score: number }>>;
  motion: Array<{ actions: Array<{ cx: number; cy?: number; energy: number }> }>;
};
type Camera = {
  keys: Array<{ t: number; x: number }>;
  cropWidth: number;
  fullShots?: Span[];
  wide?: { shots: Span[] } | null;
  split?: { shots: Span[] } | null;
  scoreboardArea?: { rect: Box; spans: Span[] } | null;
};
/** `yShare` (share of the output height) is set only for the extra «high» lane used when collision avoidance is on. */
export type CaptionTopSpan = Span & { position: "top"; yShare?: number };
export type CaptionPlacementPlan = { topSpans: CaptionTopSpan[]; crowdedSamples: number; captionSamples: number };
type Lane = "top" | "bottom" | "high";

const TOP_LANE: Box = { x1: 0.08, x2: 0.92, y1: 0.14, y2: 0.32 };
const BOTTOM_LANE: Box = { x1: 0.08, x2: 0.92, y1: 0.64, y2: 0.84 };
/** Extra lane above the usual top one: only used (opt-in) when both usual lanes are covered by faces, play or scoreboard. */
const HIGH_LANE: Box = { x1: 0.08, x2: 0.92, y1: 0.04, y2: 0.13 };
const HIGH_LANE_Y_SHARE = 0.045;
const CROWDED_COST = 0.55;
const HIGH_LANE_MARGIN = 0.3;

const intersectionShare = (first: Box, second: Box) => {
  const width = Math.max(0, Math.min(first.x2, second.x2) - Math.max(first.x1, second.x1));
  const height = Math.max(0, Math.min(first.y2, second.y2) - Math.max(first.y1, second.y1));
  const area = Math.max(0.001, (second.x2 - second.x1) * (second.y2 - second.y1));
  return width * height / area;
};
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const mapBoxToOutput = (box: Box, cameraX: number | null, sourceWidth: number, sourceHeight: number, cropWidth: number): Box => {
  const x1 = cameraX == null ? box.x1 : (box.x1 * sourceWidth - cameraX) / cropWidth;
  const x2 = cameraX == null ? box.x2 : (box.x2 * sourceWidth - cameraX) / cropWidth;
  return { x1: clamp(x1), x2: clamp(x2), y1: clamp(box.y1), y2: clamp(box.y2) };
};

/**
 * Selects a top caption lane only when sampled image content makes it safer than the established bottom placement.
 * It uses source-face, action and scoreboard evidence; it never changes the crop or clip selection.
 */
export function planCaptionPlacement(
  scan: Scan | null,
  camera: Camera | null,
  options: { layout: "follow" | "exterior" | "motion" | "crop" | "blur" | "kick_streamer"; duration: number; captions?: Span[]; splitSpans?: Span[]; avoidCollisions?: boolean },
): CaptionPlacementPlan {
  if (!scan || scan.sourceWidth <= 0 || scan.sourceHeight <= 0 || scan.fps <= 0 || options.duration <= 0) {
    return { topSpans: [], crowdedSamples: 0, captionSamples: 0 };
  }
  const step = 0.5;
  const intervals = Math.ceil(Math.min(options.duration, scan.duration) / step);
  const topSpans: CaptionTopSpan[] = [];
  let lane: Lane = "bottom";
  let pending: Lane | null = null;
  let pendingCount = 0;
  let crowdedSamples = 0;
  let captionSamples = 0;
  let openTop: number | null = null;
  let openLane: Lane = "top";
  const closeOpen = (at: number) => {
    if (openTop !== null) {
      topSpans.push(openLane === "high" ? { start: openTop, end: at, position: "top", yShare: HIGH_LANE_Y_SHARE } : { start: openTop, end: at, position: "top" });
      openTop = null;
    }
  };
  const inSpan = (time: number, spans: Span[] = []) => spans.some((span) => time >= span.start && time < span.end);
  const weights = options.layout === "motion"
    ? { face: 1.5, action: 4, scoreboard: 4 }
    : options.layout === "follow" || options.layout === "exterior" || options.layout === "kick_streamer"
      ? { face: 4, action: 1, scoreboard: 4 }
      : { face: 3, action: 2, scoreboard: 4 };

  for (let index = 0; index < intervals; index += 1) {
    const start = index * step;
    const end = Math.min(options.duration, start + step);
    const time = (start + end) / 2;
    if (options.captions?.length && !inSpan(time, options.captions)) continue;
    captionSamples += 1;
    // Split layouts already put captions on the seam. Do not fight the mode's deliberate placement.
    if (inSpan(time, options.splitSpans) || camera?.split?.shots.some((shot) => time >= shot.start && time < shot.end)) {
      pending = null;
      pendingCount = 0;
      lane = "bottom";
      closeOpen(start);
      continue;
    }
    const sampleIndex = Math.min(scan.times.length - 1, Math.max(0, Math.round(time * scan.fps)));
    if (sampleIndex < 0 || !scan.times.length) continue;
    const sourceWidth = scan.sourceWidth;
    const sourceHeight = scan.sourceHeight;
    const inFullShot = camera?.fullShots?.some((shot) => time >= shot.start && time < shot.end) ?? false;
    const inWideShot = camera?.wide?.shots.some((shot) => time >= shot.start && time < shot.end) ?? false;
    // The wide path has its own crop expression; without its coordinates use source-space positions conservatively.
    const cropWidth = inFullShot || inWideShot ? sourceWidth : Math.max(1, camera?.cropWidth ?? sourceWidth);
    const cropX = camera?.keys.length && !inFullShot && !inWideShot
      ? Math.max(0, Math.min(sourceWidth - cropWidth, cropKeyPositionAt(camera.keys, time)))
      : null;
    const obstacles: Array<{ box: Box; kind: "face" | "action" | "scoreboard" }> = [];

    for (const face of scan.faces[sampleIndex] ?? []) {
      if (face.score < 0.62) continue;
      const sourceBox = {
        x1: toSourceX(face.x1, sourceWidth, sourceHeight), y1: toSourceY(face.y1, sourceWidth, sourceHeight),
        x2: toSourceX(face.x2, sourceWidth, sourceHeight), y2: toSourceY(face.y2, sourceWidth, sourceHeight),
      };
      const box = mapBoxToOutput(sourceBox, cropX, sourceWidth, sourceHeight, cropWidth);
      if (box.x2 > box.x1 && box.y2 > box.y1) obstacles.push({ box, kind: "face" });
    }

    if (options.layout === "motion") {
      const scale = Math.min(160 / sourceWidth, 120 / sourceHeight);
      const content = {
        left: (160 - sourceWidth * scale) / 2,
        top: (120 - sourceHeight * scale) / 2,
        width: sourceWidth * scale,
        height: sourceHeight * scale,
      };
      for (const action of (scan.motion[sampleIndex]?.actions ?? []).filter((item) => item.energy >= 400).slice(0, 5)) {
        const sourceBox = {
          x1: (content.left + (action.cx - 0.11) * content.width) / 160,
          x2: (content.left + (action.cx + 0.11) * content.width) / 160,
          y1: (content.top + ((action.cy ?? 0.5) - 0.1) * content.height) / 120,
          y2: (content.top + ((action.cy ?? 0.5) + 0.1) * content.height) / 120,
        };
        obstacles.push({ box: mapBoxToOutput(sourceBox, cropX, sourceWidth, sourceHeight, cropWidth), kind: "action" });
      }
    }

    const scoreboard = camera?.scoreboardArea;
    if (scoreboard && inSpan(time, scoreboard.spans)) obstacles.push({ box: mapBoxToOutput(scoreboard.rect, cropX, sourceWidth, sourceHeight, cropWidth), kind: "scoreboard" });

    const cost = (target: Box) => obstacles.reduce((sum, item) => sum + intersectionShare(item.box, target) * weights[item.kind], 0);
    const topCost = cost(TOP_LANE);
    const bottomCost = cost(BOTTOM_LANE);
    const crowded = topCost >= CROWDED_COST && bottomCost >= CROWDED_COST;
    if (crowded) crowdedSamples += 1;

    let desired: Lane | null = topCost + 0.18 < bottomCost ? "top" : bottomCost + 0.24 < topCost ? "bottom" : null;
    if (options.avoidCollisions === true) {
      if (crowded && cost(HIGH_LANE) + HIGH_LANE_MARGIN < Math.min(topCost, bottomCost)) desired = "high";
      // Leave the extra lane as soon as one of the usual lanes is free again.
      else if (lane === "high" && !crowded) desired = bottomCost < CROWDED_COST ? "bottom" : "top";
    }
    if (desired && desired !== lane) {
      if (pending === desired) pendingCount += 1;
      else { pending = desired; pendingCount = 1; }
      // Change lanes only after sustained evidence so short detection glitches do not make captions jump.
      if (pendingCount >= 2 || index === 0) { lane = desired; pending = null; pendingCount = 0; }
    } else { pending = null; pendingCount = 0; }

    if (lane === "top" || lane === "high") {
      if (openTop !== null && openLane !== lane) closeOpen(start);
      if (openTop === null) { openTop = start; openLane = lane; }
    } else closeOpen(start);
  }
  closeOpen(Math.min(options.duration, scan.duration));
  return { topSpans: topSpans.filter((span) => span.end > span.start), crowdedSamples, captionSamples };
}
