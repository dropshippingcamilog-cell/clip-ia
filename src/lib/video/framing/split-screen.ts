// Split screens: when two people are shown stacked, and which person goes in each half.

import { cropExpression, cropKeyPositionAt, fillGaps, medianSmooth, planCrop } from "./crop-path";
import { type CropKey, type CutMarks, faceAppearanceSimilarity, type FaceBox, type ManualFaceTarget, type SpeakerInterval, toSourceX, toSourceY } from "./geometry";

/** A shot shown as a split screen: the left person on top, the right one below, each followed in its own window. */
export type SplitShot = { start: number; end: number };
export type SplitPlan = {
  shots: SplitShot[];
  /** Size of each person's window in the source (aspect 9:8, two of them stacked make 9:16). */
  windowWidth: number;
  windowHeight: number;
  /** Window positions (source pixels) as FFmpeg expressions of t. */
  top: { x: string; y: string; width?: number; height?: number; centers?: Array<{ t: number; cx: number; cy: number }> };
  bottom: { x: string; y: string; width?: number; height?: number; centers?: Array<{ t: number; cx: number; cy: number }> };
};
export type SplitScreenRules = {
  maxOverlapFraction: number;
  keepFaceOutOfOtherPanel: boolean;
  /** Extra breathing room around faces in automatic speaker-follow splits. */
  faceMarginFraction?: number;
  /** Reject a split when either face would fill too much of its panel. */
  maxFaceHeightFraction?: number;
  /** Headroom multiplier used to size automatic windows around faces. */
  headroomMultiplier?: number;
};

/** Speaker with the most non-overlapping speaking time in this clip. */
export function choosePrimarySpeaker(speakers: SpeakerInterval[]) {
  const bySpeaker = new Map<string, Array<{ start: number; end: number }>>();
  for (const { start, end, speaker } of speakers) {
    if (!speaker || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const intervals = bySpeaker.get(speaker) ?? [];
    intervals.push({ start, end });
    bySpeaker.set(speaker, intervals);
  }
  let primary: string | null = null;
  let longest = 0;
  for (const [speaker, intervals] of bySpeaker) {
    intervals.sort((a, b) => a.start - b.start);
    let start = intervals[0]?.start;
    let end = intervals[0]?.end;
    let total = 0;
    for (const interval of intervals.slice(1)) {
      if (interval.start <= end!) end = Math.max(end!, interval.end);
      else {
        total += end! - start!;
        start = interval.start;
        end = interval.end;
      }
    }
    if (start !== undefined && end !== undefined) total += end - start;
    if (total > longest) {
      primary = speaker;
      longest = total;
    }
  }
  return primary;
}

/** Keeps split-screen over meaningful guest turns while bridging short silences and handoff jitters. */
export function planSpeakerSplitScreen(plan: SplitPlan | null, speakers: SpeakerInterval[], primarySpeaker: string | null, visualOtherTurns: SplitShot[] = [], mergeGap = 1.3, minimumTurn = 1.15, minimumSpeech = Math.min(0.9, minimumTurn)) {
  if (!plan) return null;
  const diarizedTurns = primarySpeaker ? speakers
    .filter((item) => item.speaker !== primarySpeaker && Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .map(({ start, end }) => ({ start, end })) : [];
  // Visual turns carry the changing lead/secondary roles. Use diarization as a fallback when visual
  // speech cannot be identified at all; mixing fixed diarization roles back in would undo role changes.
  const turns = (visualOtherTurns.length ? visualOtherTurns : diarizedTurns)
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start);
  if (!turns.length) return null;
  const otherTurns: Array<SplitShot & { intervals: SplitShot[] }> = [];
  for (const turn of turns) {
    const previous = otherTurns[otherTurns.length - 1];
    if (previous && turn.start <= previous.end + mergeGap) {
      previous.end = Math.max(previous.end, turn.end);
      previous.intervals.push({ start: turn.start, end: turn.end });
    } else otherTurns.push({ ...turn, intervals: [{ start: turn.start, end: turn.end }] });
  }
  const substantialTurns = otherTurns.filter((turn) => {
    if (turn.end - turn.start < minimumTurn) return false;
    // Diarization often splits one sentence into several word groups. Count their union, not the
    // silence between them, so two tiny acknowledgements cannot qualify just because they are far apart.
    let spoken = 0;
    let intervalStart = turn.intervals[0]?.start;
    let intervalEnd = turn.intervals[0]?.end;
    for (const interval of turn.intervals.slice(1)) {
      if (interval.start <= (intervalEnd ?? interval.start)) intervalEnd = Math.max(intervalEnd ?? interval.end, interval.end);
      else {
        spoken += (intervalEnd ?? intervalStart ?? interval.start) - (intervalStart ?? interval.start);
        intervalStart = interval.start;
        intervalEnd = interval.end;
      }
    }
    if (intervalStart !== undefined && intervalEnd !== undefined) spoken += intervalEnd - intervalStart;
    return spoken >= minimumSpeech;
  });
  if (!substantialTurns.length) return null;
  const shots: SplitShot[] = [];
  for (const wideShot of plan.shots) for (const turn of substantialTurns) {
    const start = Math.max(wideShot.start, turn.start);
    const end = Math.min(wideShot.end, turn.end);
    if (end <= start) continue;
    const previous = shots[shots.length - 1];
    if (previous && start <= previous.end + mergeGap) previous.end = Math.max(previous.end, end);
    else shots.push({ start, end });
  }
  const sustainedShots = shots.filter((shot) => shot.end - shot.start >= minimumTurn);
  return sustainedShots.length ? { ...plan, shots: sustainedShots } : null;
}

/**
 * Finds the shots that show two people side by side too far apart to fit one 9:16 frame (a wide interview or
 * podcast shot). Telling who talks there is unreliable (small, turned faces), so those shots become a split screen
 * that shows both. Small faces (an overlaid phone video, people in the background) do not count.
 */
export function planSplitScreen(frames: FaceBox[][], times: number[], cuts: CutMarks, sourceWidth: number, sourceHeight: number, cropWidth: number, duration: number, sampleRate = 5, preferredTargets: ManualFaceTarget[] = [], rules?: SplitScreenRules): SplitPlan | null {
  const minSeparation = (cropWidth / sourceWidth) * 0.84;
  const leaveSeparation = minSeparation * 0.86;
  const enterSamples = Math.max(2, Math.ceil(sampleRate * 0.9));
  const leaveSamples = Math.max(2, Math.ceil(sampleRate * 0.7));
  const minimumSplitSamples = enterSamples;
  const sampleInterval = times.length > 1 ? times[1] - times[0] : 1 / sampleRate;
  const shotStarts = [0, ...cuts.map((cut, index) => (cut != null && index > 0 ? index : -1)).filter((index) => index > 0)];
  const shotAt: number[] = [];
  let shotId = 0;
  for (let index = 0; index < times.length; index += 1) {
    if (index > 0 && cuts[index] != null) shotId += 1;
    shotAt[index] = shotId;
  }
  type Pair = { index: number; left: FaceBox; right: FaceBox; separation: number };
  type ShotRegion = { from: number; to: number; cameraFrom: number; cameraTo: number; cameraStart: number; cameraEnd: number; pairs: Pair[] };
  const preferredTracks = preferredTargets.slice(0, 2).map((target) => {
    let anchorIndex = 0;
    for (let index = 1; index < times.length; index += 1) if (Math.abs(times[index] - target.t) < Math.abs(times[anchorIndex] - target.t)) anchorIndex = index;
    return { target, anchorIndex, shot: shotAt[anchorIndex], box: null as FaceBox | null, anchorBox: null as FaceBox | null, lastSeen: -1, velocityX: 0, velocityY: 0 };
  });
  const pairAt: Array<Pair | null> = frames.map((frame, index) => {
    const reserved = new Set<FaceBox>();
    const markedFaces: FaceBox[] = [];
    for (const preferred of preferredTracks) {
      if (index < preferred.anchorIndex) continue;
      const crossedCut = shotAt[index] !== preferred.shot;
      let candidate: FaceBox | undefined;
      if (index === preferred.anchorIndex) {
        candidate = [...frame].filter((face) => !reserved.has(face)).sort((a, b) => Math.hypot((a.x1 + a.x2) / 2 - preferred.target.cx, (a.y1 + a.y2) / 2 - preferred.target.cy)
          - Math.hypot((b.x1 + b.x2) / 2 - preferred.target.cx, (b.y1 + b.y2) / 2 - preferred.target.cy))[0];
        if (candidate && Math.hypot((candidate.x1 + candidate.x2) / 2 - preferred.target.cx, (candidate.y1 + candidate.y2) / 2 - preferred.target.cy) > 0.16) candidate = undefined;
      } else {
        if (crossedCut && preferred.anchorBox) {
          // Prefer the marked position after a cut so a nearby listener cannot take over that panel.
          candidate = frame.map((face) => {
            const sizeRatio = Math.min(face.x2 - face.x1, preferred.anchorBox!.x2 - preferred.anchorBox!.x1) / Math.max(face.x2 - face.x1, preferred.anchorBox!.x2 - preferred.anchorBox!.x1);
            const distance = Math.hypot((face.x1 + face.x2) / 2 - preferred.target.cx, ((face.y1 + face.y2) / 2 - preferred.target.cy) * 0.75);
            const similarity = faceAppearanceSimilarity(preferred.anchorBox!.appearance, face.appearance);
            return { face, sizeRatio, distance, similarity, score: distance + (similarity === null ? 0 : (1 - similarity) * 0.6) };
          }).filter((match) => !reserved.has(match.face)
            && match.sizeRatio >= (match.similarity !== null && match.similarity >= 0.62 ? 0.25 : 0.35)
            && (match.distance <= 0.18 || (match.similarity !== null && match.similarity >= 0.62)))
            .sort((a, b) => a.score - b.score)[0]?.face;
        }
        if (!candidate && preferred.box) {
        const gap = index - preferred.lastSeen;
          const reach = Math.min(0.22, 0.1 + gap * 0.012);
          const predictedX = (preferred.box.x1 + preferred.box.x2) / 2 + Math.max(-reach * 0.55, Math.min(reach * 0.55, preferred.velocityX * gap));
          const predictedY = (preferred.box.y1 + preferred.box.y2) / 2 + Math.max(-reach * 0.55, Math.min(reach * 0.55, preferred.velocityY * gap));
        candidate = frame.map((face) => {
          const sizeRatio = Math.min(face.x2 - face.x1, preferred.box!.x2 - preferred.box!.x1) / Math.max(face.x2 - face.x1, preferred.box!.x2 - preferred.box!.x1);
            const cx = (face.x1 + face.x2) / 2;
            const cy = (face.y1 + face.y2) / 2;
            const distance = Math.hypot(cx - predictedX, (cy - predictedY) * 0.75);
            const anchorDistance = Math.hypot(cx - preferred.target.cx, (cy - preferred.target.cy) * 0.75);
            const similarity = faceAppearanceSimilarity(preferred.anchorBox?.appearance, face.appearance);
            return { face, sizeRatio, distance, anchorDistance, similarity, score: distance + anchorDistance * 4 + (similarity === null ? 0 : (1 - similarity) * 0.75) };
        }).filter((match) => !reserved.has(match.face)
          && match.sizeRatio >= (crossedCut ? 0.5 : 0.4)
            && (match.distance <= (crossedCut ? 0.13 : reach * 1.15) || (match.similarity !== null && match.similarity >= 0.62)))
            .sort((a, b) => a.score - b.score)[0]?.face;
        }
      }
      if (crossedCut) {
        if (!candidate) continue;
        preferred.shot = shotAt[index];
      }
      if (candidate && !reserved.has(candidate)) {
        if (preferred.box && preferred.lastSeen >= 0) {
          const gap = Math.max(1, index - preferred.lastSeen);
          const observedX = ((candidate.x1 + candidate.x2) - preferred.box.x1 - preferred.box.x2) / 2 / gap;
          const observedY = ((candidate.y1 + candidate.y2) - preferred.box.y1 - preferred.box.y2) / 2 / gap;
          preferred.velocityX = crossedCut ? 0 : Math.max(-0.04, Math.min(0.04, preferred.velocityX * 0.35 + observedX * 0.65));
          preferred.velocityY = crossedCut ? 0 : Math.max(-0.04, Math.min(0.04, preferred.velocityY * 0.35 + observedY * 0.65));
        }
        preferred.box = candidate;
        preferred.anchorBox ??= candidate;
        preferred.lastSeen = index;
        reserved.add(candidate);
        markedFaces.push(candidate);
      }
    }
    const markedPairIsActive = preferredTracks.length === 2
      && preferredTracks.every((preferred) => preferred.shot === shotAt[index] && index >= preferred.anchorIndex);
    if (markedPairIsActive && markedFaces.length === 2) {
      const [first, second] = markedFaces;
      const cx = (face: FaceBox) => toSourceX((face.x1 + face.x2) / 2, sourceWidth, sourceHeight);
      const [left, right] = cx(first) < cx(second) ? [first, second] : [second, first];
      return { index, left, right, separation: Math.abs(cx(first) - cx(second)) };
    }
    if (markedPairIsActive) return null;
    const faces = [...frame].sort((a, b) => (b.x2 - b.x1) - (a.x2 - a.x1));
    if (faces.length < 2) return null;
    const [first, second] = faces;
    // Both must be main faces: the second at least 60% of the first's width.
    if ((second.x2 - second.x1) < 0.6 * (first.x2 - first.x1)) return null;
    const cx = (face: FaceBox) => toSourceX((face.x1 + face.x2) / 2, sourceWidth, sourceHeight);
    const firstX = cx(first);
    const secondX = cx(second);
    const [left, right] = firstX < secondX ? [first, second] : [second, first];
    return { index, left, right, separation: Math.abs(firstX - secondX) };
  });
  let chosen: ShotRegion[] = [];
  const appendRegion = (camera: { from: number; to: number; start: number; end: number }, from: number, to: number) => {
    if (to - from + 1 < minimumSplitSamples) return;
    const pairs = pairAt.slice(from, to + 1).filter((pair): pair is Pair => pair !== null);
    if (!pairs.length) return;
    chosen.push({ from, to, cameraFrom: camera.from, cameraTo: camera.to, cameraStart: camera.start, cameraEnd: camera.end, pairs });
  };
  for (let shotIndex = 0; shotIndex < shotStarts.length; shotIndex += 1) {
    const from = shotStarts[shotIndex];
    const to = (shotStarts[shotIndex + 1] ?? frames.length) - 1;
    if (from >= frames.length || to < from) continue;
    const camera = {
      from,
      to,
      start: from === 0 ? 0 : (cuts[from] ?? times[from]),
      end: shotIndex + 1 < shotStarts.length ? (cuts[shotStarts[shotIndex + 1]] ?? times[shotStarts[shotIndex + 1]]) : duration,
    };
    let splitStart = -1;
    let pendingEnter = -1;
    let pendingLeave = -1;
    for (let index = from; index <= to; index += 1) {
      const pair = pairAt[index];
      if (splitStart < 0) {
        if (pair && pair.separation >= minSeparation) {
          if (pendingEnter < 0) pendingEnter = index;
          if (index - pendingEnter + 1 >= enterSamples) splitStart = pendingEnter;
        } else pendingEnter = -1;
        continue;
      }
      if (pair && pair.separation >= leaveSeparation) {
        pendingLeave = -1;
      } else {
        if (pendingLeave < 0) pendingLeave = index;
        if (index - pendingLeave + 1 >= leaveSamples) {
          appendRegion(camera, splitStart, pendingLeave - 1);
          splitStart = -1;
          pendingEnter = -1;
          pendingLeave = -1;
        }
      }
    }
    if (splitStart >= 0) appendRegion(camera, splitStart, to);
  }
  if (!chosen.length) return null;

  // One window size for the whole clip (FFmpeg's crop size is fixed): head and shoulders of the bigger face.
  const faceHeights = chosen.flatMap((shot) => shot.pairs.flatMap((pair) => [pair.left, pair.right].map((face) => (toSourceY(face.y2, sourceWidth, sourceHeight) - toSourceY(face.y1, sourceWidth, sourceHeight)) * sourceHeight)));
  // A slightly upper-median size prevents a closer face from being clipped by a window sized to smaller shots.
  const headroomMultiplier = rules?.headroomMultiplier ?? 3.8;
  const faceHeightPercentile = rules?.headroomMultiplier ? 0.8 : 0.65;
  const faceHeight = [...faceHeights].sort((a, b) => a - b)[Math.floor((faceHeights.length - 1) * faceHeightPercentile)] ?? sourceHeight * 0.15;
  let windowHeight = Math.min(sourceHeight, Math.max(sourceHeight * 0.32, faceHeight * headroomMultiplier));
  let windowWidth = windowHeight * 9 / 8;
  if (windowWidth > sourceWidth / 2) { windowWidth = sourceWidth / 2; windowHeight = windowWidth * 8 / 9; }
  windowWidth = Math.floor(windowWidth / 2) * 2;
  windowHeight = Math.floor(windowHeight / 2) * 2;

  if (rules) {
    const maximumOverlap = Math.max(0, Math.min(0.5, rules.maxOverlapFraction));
    const pairLimits = (pair: Pair) => {
      const leftCenter = toSourceX((pair.left.x1 + pair.left.x2) / 2, sourceWidth, sourceHeight) * sourceWidth;
      const rightCenter = toSourceX((pair.right.x1 + pair.right.x2) / 2, sourceWidth, sourceHeight) * sourceWidth;
      const leftFaceRight = toSourceX(pair.left.x2, sourceWidth, sourceHeight) * sourceWidth;
      const rightFaceLeft = toSourceX(pair.right.x1, sourceWidth, sourceHeight) * sourceWidth;
      const leftFaceWidth = (toSourceX(pair.left.x2, sourceWidth, sourceHeight) - toSourceX(pair.left.x1, sourceWidth, sourceHeight)) * sourceWidth;
      const rightFaceWidth = (toSourceX(pair.right.x2, sourceWidth, sourceHeight) - toSourceX(pair.right.x1, sourceWidth, sourceHeight)) * sourceWidth;
      const margin = Math.max(2, sourceWidth * 0.005);
      const cropOverlapLimit = pair.separation * sourceWidth / (1 - maximumOverlap);
      // Keep each detected face fully outside the other panel's crop, with a narrow pixel safety margin.
      const faceExclusionLimit = Math.min(2 * (rightCenter - leftFaceRight - margin), 2 * (rightFaceLeft - leftCenter - margin));
      return { maximumWidth: Math.min(cropOverlapLimit, faceExclusionLimit), minimumWidth: Math.max(leftFaceWidth, rightFaceWidth) + margin * 2 };
    };
    chosen = chosen.filter((region) => region.pairs.every((pair) => {
      const limit = pairLimits(pair);
      return limit.maximumWidth >= limit.minimumWidth;
    }));
    if (!chosen.length) return null;
    const maximumSafeWidth = Math.min(...chosen.flatMap((region) => region.pairs.map((pair) => pairLimits(pair).maximumWidth)));
    windowWidth = Math.floor(Math.min(windowWidth, maximumSafeWidth) / 2) * 2;
    if (windowWidth < 2) return null;
    // Preserve the established 9:8 source window ratio after a safety adjustment.
    windowHeight = Math.floor((windowWidth * 8 / 9) / 2) * 2;
    if (rules.maxFaceHeightFraction !== undefined) {
      const maxFaceHeight = windowHeight * Math.max(0.1, Math.min(0.8, rules.maxFaceHeightFraction));
      chosen = chosen.filter((region) => region.pairs.every((pair) => [pair.left, pair.right].every((face) => {
        const height = (toSourceY(face.y2, sourceWidth, sourceHeight) - toSourceY(face.y1, sourceWidth, sourceHeight)) * sourceHeight;
        return height <= maxFaceHeight;
      })));
      if (!chosen.length) return null;
    }
  }

  // Each person's window follows them like the single-person crop does (hold, pan), with room around larger faces
  // so the split does not cut off hair or chin when people lean toward the camera.
  const person = (side: "left" | "right") => {
    const centres: Array<{ t: number; cx: number | null }> = times.map((t) => ({ t, cx: null }));
    const heights: Array<number | null> = times.map(() => null);
    for (const shot of chosen) for (const pair of shot.pairs) {
      const face = pair[side];
      centres[pair.index].cx = toSourceX((face.x1 + face.x2) / 2, sourceWidth, sourceHeight);
      heights[pair.index] = toSourceY((face.y1 + face.y2) / 2, sourceWidth, sourceHeight);
    }
    const filled = fillGaps(centres) ?? times.map((t) => ({ t, cx: 0.5 }));
    const keys = planCrop(medianSmooth(filled, cuts), sourceWidth, windowWidth, duration, cuts);
    // Vertical position: the median face height of each split shot, fixed within the shot.
    const yKeys: CropKey[] = [];
    for (const shot of chosen) {
      const ys = shot.pairs.map((pair) => heights[pair.index]).filter((y): y is number => y !== null).sort((a, b) => a - b);
      const cy = ys[Math.floor(ys.length / 2)] ?? 0.4;
      const y = Math.round(Math.min(sourceHeight - windowHeight, Math.max(0, cy * sourceHeight - windowHeight * 0.4)));
      const at = times[shot.from];
      if (!yKeys.length) yKeys.push({ t: at, x: y });
      else {
        const previous = yKeys[yKeys.length - 1];
        const panDuration = Math.min(0.42, Math.max(0.12, (at - previous.t) * 0.45));
        yKeys.push({ t: Math.max(previous.t + 0.01, at - panDuration), x: previous.x });
        yKeys.push({ t: at + panDuration, x: y });
      }
    }
    const verticalKeys = yKeys.length ? yKeys : [{ t: 0, x: 0 }];
    const centers = times.map((t) => ({
      t,
      cx: (cropKeyPositionAt(keys, t) + windowWidth / 2) / sourceWidth,
      cy: (cropKeyPositionAt(verticalKeys, t) + windowHeight / 2) / sourceHeight,
    }));
    return { x: cropExpression(keys), y: cropExpression(verticalKeys), centers, keys, verticalKeys };
  };
  const top = person("left");
  const bottom = person("right");
  const splitCandidates = chosen.map((shot) => {
    const start = shot.from === shot.cameraFrom ? shot.cameraStart : Math.max(shot.cameraStart, times[shot.from] - sampleInterval / 2);
    const end = shot.to === shot.cameraTo ? shot.cameraEnd : Math.min(shot.cameraEnd, times[shot.to] + sampleInterval / 2);
    return { start, end, region: shot };
  });
  const safeShots = rules ? splitCandidates.filter((shot) => {
    const step = Math.min(sampleInterval / 4, 1 / 30);
    const rectAt = (path: typeof top, at: number) => {
      const left = cropKeyPositionAt(path.keys, at);
      const upper = cropKeyPositionAt(path.verticalKeys, at);
      return { left, right: left + windowWidth, top: upper, bottom: upper + windowHeight };
    };
    const intersects = (face: FaceBox, rect: ReturnType<typeof rectAt>) => {
      const left = toSourceX(face.x1, sourceWidth, sourceHeight) * sourceWidth;
      const right = toSourceX(face.x2, sourceWidth, sourceHeight) * sourceWidth;
      const upper = toSourceY(face.y1, sourceWidth, sourceHeight) * sourceHeight;
      const lower = toSourceY(face.y2, sourceWidth, sourceHeight) * sourceHeight;
      return right > rect.left && left < rect.right && lower > rect.top && upper < rect.bottom;
    };
    const fitsWithMargin = (face: FaceBox, rect: ReturnType<typeof rectAt>) => {
      const left = toSourceX(face.x1, sourceWidth, sourceHeight) * sourceWidth;
      const right = toSourceX(face.x2, sourceWidth, sourceHeight) * sourceWidth;
      const upper = toSourceY(face.y1, sourceWidth, sourceHeight) * sourceHeight;
      const lower = toSourceY(face.y2, sourceWidth, sourceHeight) * sourceHeight;
      const margin = Math.max(2, (rules.faceMarginFraction ?? 0) * Math.max(right - left, lower - upper));
      return left >= rect.left + margin && right <= rect.right - margin
        && upper >= rect.top + margin && lower <= rect.bottom - margin;
    };
    for (let at = shot.start; at < shot.end; at += step) {
      const topRect = rectAt(top, at);
      const bottomRect = rectAt(bottom, at);
      const overlapWidth = Math.max(0, Math.min(topRect.right, bottomRect.right) - Math.max(topRect.left, bottomRect.left));
      const overlapHeight = Math.max(0, Math.min(topRect.bottom, bottomRect.bottom) - Math.max(topRect.top, bottomRect.top));
      const overlap = overlapWidth * overlapHeight / Math.max(1, windowWidth * windowHeight);
      if (overlap > rules.maxOverlapFraction + 1e-4) return false;
      if (!rules.keepFaceOutOfOtherPanel) continue;
      const pair = shot.region.pairs.reduce<Pair | null>((best, candidate) => !best || Math.abs(times[candidate.index] - at) < Math.abs(times[best.index] - at) ? candidate : best, null);
      if (pair && Math.abs(times[pair.index] - at) <= sampleInterval * 0.75) {
        if (!fitsWithMargin(pair.left, topRect) || !fitsWithMargin(pair.right, bottomRect)) return false;
        if (rules.keepFaceOutOfOtherPanel && (intersects(pair.left, bottomRect) || intersects(pair.right, topRect))) return false;
      }
    }
    return true;
  }) : splitCandidates;
  if (!safeShots.length) return null;
  return { shots: safeShots.map(({ start, end }) => ({ start, end })), windowWidth, windowHeight, top: { x: top.x, y: top.y, centers: top.centers }, bottom: { x: bottom.x, y: bottom.y, centers: bottom.centers } };
}
