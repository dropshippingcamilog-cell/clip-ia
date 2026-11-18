import type { CutMarks, SpeechInterval } from "./geometry";

// Which layout each moment of a talking clip uses, planned over the whole clip at once (the video is already
// recorded, so the plan can look ahead like an editor would):
//   camera: one 9:16 shot (one person, or two people who fit together)
//   wide:   a wider shot over a blurred background (two people slightly too far apart for 9:16)
//   split:  both people stacked (too far apart even for the wide shot)
//   full:   the whole picture over a blurred background (no face, e.g. someone filmed from behind)
// Layout changes cost something, cost almost nothing at a camera cut and less in a pause between words, and every
// layout lasts a minimum time, so two people leaning in and out do not make the screen flicker between layouts.

export type LayoutState = "camera" | "wide" | "split" | "full";
export type LayoutSegment = { state: LayoutState; start: number; end: number };
export type SplitMode = "auto" | "never" | "always";

export type LayoutSample = {
  t: number;
  /** Number of main faces seen (faces at least 45 % as tall as the biggest one). */
  faces: number;
  /** Horizontal extent of all main faces (source fractions) when there are two or more; null otherwise. */
  span: { left: number; right: number } | null;
  /** Whether a split-screen geometry exists here (both people found far enough apart to be cut out separately). */
  splitAvailable: boolean;
  /** True when both visible participants have sustained speaking evidence in this shot. */
  splitSpeakerEvidence?: boolean;
  /** Width of the biggest main face (source fraction), when known. */
  faceWidth?: number;
};

export type LayoutOptions = {
  /** Width of the 9:16 shot and of the wide shot, as fractions of the source width. */
  cropFraction: number;
  wideFraction: number;
  cuts: CutMarks;
  speech: SpeechInterval[];
  duration: number;
  mode?: SplitMode;
  /** Shortest a layout may last unless a camera cut ends it (seconds). */
  minSegmentSeconds?: number;
  /** Most layout changes per minute that are not on a camera cut. */
  maxChangesPerMinute?: number;
  /** In auto mode, require evidence that both people in a split-screen take part in the conversation. */
  requireSplitEvidence?: boolean;
  /** Shortest a faceless cutaway may show the whole picture (seconds); shorter ones keep the crop around them. */
  minFullSeconds?: number;
  /**
   * «Escena movida»: the minimum also holds between two camera cuts, and every change counts for the limit per minute
   * (normally a layout change on a cut is free, which in a video with 30 cuts a minute means a new layout at each one).
   */
  strictMinimum?: boolean;
  /**
   * Seguir hablante simple: the wide shot (blurred bands, people drawn small) is a last resort. Two people who do not
   * fit in one 9:16 shot are stacked (when a split exists) or the camera stays on the speaker instead.
   */
  avoidWide?: boolean;
  /** Only with three or more main faces may the shot open up (wide, split, whole picture); otherwise it stays vertical. */
  groupViewsOnly?: boolean;
};

/** Extra cost of the wide shot when `avoidWide` is on, and the most the single camera may cost then. */
const AVOID_WIDE_PENALTY = 3;
const AVOID_WIDE_CAMERA_CAP = 2.5;
/**
 * An extreme close-up: the face is wider than this share of the 9:16 crop, so that crop would slice it at the sides.
 * The wide shot (as long as it holds the face) is then the lesser evil even when wide shots are avoided.
 */
const OVERSIZE_FACE_SHARE = 0.85;
const OVERSIZE_CAMERA_PENALTY = 2;
const WIDE_FITS_FACE_SHARE = 0.92;
/** The detector box is tighter than the head (hair, ears): the whole head is about this much wider than the box. */
const HEAD_OVER_FACE_BOX = 1.3;

const STATES: LayoutState[] = ["camera", "wide", "split", "full"];
const BLOCKED = 1e6;

/** Smooths who is in the shot over about a second, so a face lost for a moment or a quick lean changes nothing. */
export function smoothLayoutSamples(samples: LayoutSample[], cuts: CutMarks, windowSeconds = 1): LayoutSample[] {
  const shot: number[] = [];
  samples.forEach((_, index) => { shot[index] = index === 0 ? 0 : shot[index - 1] + (cuts[index] != null ? 1 : 0); });
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return samples.map((sample, index) => {
    const window = samples.filter((other, otherIndex) => shot[otherIndex] === shot[index] && Math.abs(other.t - sample.t) <= windowSeconds);
    const withPair = window.filter((other) => other.span);
    const pair = withPair.length >= window.length * 0.4 && withPair.length > 0;
    const faces = median(window.map((other) => other.faces));
    const widths = window.flatMap((other) => (other.faceWidth !== undefined ? [other.faceWidth] : []));
    return {
      t: sample.t,
      faces: pair ? Math.max(2, faces) : Math.min(1, faces),
      span: pair ? { left: median(withPair.map((other) => other.span!.left)), right: median(withPair.map((other) => other.span!.right)) } : null,
      splitAvailable: sample.splitAvailable,
      splitSpeakerEvidence: pair && withPair.filter((other) => other.splitSpeakerEvidence === true).length >= Math.ceil(withPair.length * 0.4),
      ...(widths.length ? { faceWidth: median(widths) } : {}),
    };
  });
}

/** What each layout costs at one moment (0 = ideal). */
export function layoutCosts(sample: LayoutSample, options: Pick<LayoutOptions, "cropFraction" | "wideFraction" | "mode" | "requireSplitEvidence" | "avoidWide" | "groupViewsOnly">): Record<LayoutState, number> {
  const margin = options.cropFraction * 0.06;
  const need = sample.span ? sample.span.right - sample.span.left + margin * 2 : 0;
  const over = (limit: number) => Math.max(0, need - limit) / limit;
  const costs: Record<LayoutState, number> = sample.span
    ? {
      camera: need <= options.cropFraction ? 0 : 1 + over(options.cropFraction) * 4,
      wide: need <= options.wideFraction ? 0.3 : 1 + over(options.wideFraction) * 4,
      split: need > options.wideFraction ? 0.1 : need > options.cropFraction ? 0.45 : 0.8,
      full: 0.8,
    }
    : sample.faces >= 1
      ? { camera: 0, wide: 0.5, split: 1.2, full: 0.8 }
      : { camera: 0.5, wide: 0.45, split: 1.2, full: 0.05 };
  if (!sample.splitAvailable || options.mode === "never"
    || (options.mode !== "always" && options.requireSplitEvidence && !sample.splitSpeakerEvidence)) costs.split = BLOCKED;
  // "always": both people stacked whenever they can be.
  if (options.mode === "always" && sample.span && sample.splitAvailable) {
    costs.split = 0;
    costs.camera += 0.6;
    costs.wide += 0.6;
  }
  const oversizeFace = options.avoidWide && !sample.span && sample.faceWidth !== undefined
    && sample.faceWidth > options.cropFraction * OVERSIZE_FACE_SHARE && sample.faceWidth * HEAD_OVER_FACE_BOX <= options.wideFraction * WIDE_FITS_FACE_SHARE;
  if (oversizeFace) {
    // The vertical crop would cut the face and the wide shot holds it whole (and the face stays big in it).
    costs.camera += OVERSIZE_CAMERA_PENALTY;
  } else if (options.avoidWide) {
    costs.wide += AVOID_WIDE_PENALTY;
    // Two people too far apart: a single speaker crop beats both a tiny wide shot and a
    // full-picture fallback. The latter used to leave the active speaker small in a blurred frame.
    if (sample.span) {
      costs.camera = Math.min(costs.camera, AVOID_WIDE_CAMERA_CAP);
      costs.full += AVOID_WIDE_PENALTY;
    }
  }
  if (options.groupViewsOnly && sample.faces < 3) {
    costs.wide = BLOCKED;
    costs.split = BLOCKED;
    costs.full = BLOCKED;
  }
  return costs;
}

const inPause = (time: number, speech: SpeechInterval[]) => !speech.some((item) => time > item.start + 0.12 && time < item.end - 0.12);

function cheapestPath(costs: Array<Record<LayoutState, number>>, switchCostAt: (index: number) => number) {
  const total: Array<Record<LayoutState, number>> = [];
  const from: Array<Record<LayoutState, LayoutState>> = [];
  costs.forEach((cost, index) => {
    total[index] = {} as Record<LayoutState, number>;
    from[index] = {} as Record<LayoutState, LayoutState>;
    for (const state of STATES) {
      if (index === 0) { total[0][state] = cost[state]; from[0][state] = state; continue; }
      let best = Infinity;
      let bestFrom: LayoutState = state;
      for (const previous of STATES) {
        const value = total[index - 1][previous] + (previous === state ? 0 : switchCostAt(index));
        if (value < best) { best = value; bestFrom = previous; }
      }
      total[index][state] = best + cost[state];
      from[index][state] = bestFrom;
    }
  });
  const states: LayoutState[] = [];
  let state = STATES.reduce((best, candidate) => (total[costs.length - 1][candidate] < total[costs.length - 1][best] ? candidate : best), "camera" as LayoutState);
  for (let index = costs.length - 1; index >= 0; index -= 1) { states[index] = state; state = from[index][state]; }
  return states;
}

/** The layout of each part of the clip. */
export function planLayout(rawSamples: LayoutSample[], options: LayoutOptions): LayoutSegment[] {
  if (!rawSamples.length) return [{ state: "camera", start: 0, end: options.duration }];
  const minSegment = options.minSegmentSeconds ?? 3;
  const maxChanges = options.maxChangesPerMinute ?? 4;
  const samples = smoothLayoutSamples(rawSamples, options.cuts);
  const costs = samples.map((sample) => layoutCosts(sample, options));
  const interval = samples.length > 1 ? samples[1].t - samples[0].t : 0.125;
  let switchSeconds = 1.5;
  let segments: LayoutSegment[] = [];
  for (let attempt = 0; attempt < 6; attempt += 1) {
    // A change costs about `switchSeconds` of a wrong layout; almost nothing on a cut, half in a pause.
    const switchCostAt = (index: number) => options.cuts[index] != null ? (options.strictMinimum ? (switchSeconds / interval) * 0.15 : 0.05) : (switchSeconds / interval) * (inPause(samples[index].t, options.speech) ? 0.5 : 1) * 0.5;
    const states = cheapestPath(costs, switchCostAt);
    segments = toSegments(states, samples, options);
    segments = enforceMinimum(segments, samples, costs, options, minSegment);
    segments = foldShortFull(segments, options.minFullSeconds ?? 2.5);
    const minutes = Math.max(1 / 6, options.duration / 60);
    const freeChanges = segments.slice(1).filter((segment) => options.strictMinimum || options.cuts[indexAt(samples, segment.start)] == null).length;
    if (freeChanges / minutes <= maxChanges) break;
    switchSeconds *= 1.7;
  }
  return segments;
}

/**
 * A faceless cutaway of less than `minimum` seconds (a graphic, a replay, a shot of the crowd, between two cuts) does
 * not get the whole picture: it keeps the crop of the people around it. Flashing between a close shot and the whole
 * picture every second or two is what made the clips look restless. Longer cutaways keep the whole picture.
 */
export function foldShortFull(segments: LayoutSegment[], minimum: number): LayoutSegment[] {
  const result = segments.map((segment) => ({ ...segment }));
  if (result.length < 2) return result;
  result.forEach((segment, index) => {
    if (segment.state !== "full" || segment.end - segment.start >= minimum) return;
    const previous = result[index - 1];
    const next = result[index + 1];
    const longer = previous && next ? (previous.end - previous.start >= next.end - next.start ? previous : next) : previous ?? next;
    if (!longer) return;
    // Never a split screen without faces: the wide shot if that is what is around it, the single shot otherwise.
    segment.state = longer.state === "wide" ? "wide" : "camera";
  });
  for (let merge = result.length - 1; merge > 0; merge -= 1) {
    if (result[merge].state === result[merge - 1].state) { result[merge - 1].end = result[merge].end; result.splice(merge, 1); }
  }
  return result;
}

/** Brief split-screen fragments are less useful than the tracked speaker crop between camera cuts. */
export function foldBriefSplitSegments(segments: LayoutSegment[], minimum = 1.2): LayoutSegment[] {
  const result = segments.map((segment) => ({
    ...segment,
    state: segment.state === "split" && segment.end - segment.start < minimum ? "camera" as const : segment.state,
  }));
  for (let index = result.length - 1; index > 0; index -= 1) {
    if (result[index].state === result[index - 1].state) {
      result[index - 1].end = result[index].end;
      result.splice(index, 1);
    }
  }
  return result;
}

/** A layout decision may keep a split state through a camera cut; render split panels only over verified geometry. */
export function clipSplitLayoutToAvailableSpans(segments: LayoutSegment[], available: Array<{ start: number; end: number }>): LayoutSegment[] {
  const spans = available
    .filter((span) => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start)
    .map((span) => ({ ...span }))
    .sort((a, b) => a.start - b.start);
  const result: LayoutSegment[] = [];
  for (const segment of segments) {
    if (segment.state !== "split") { result.push({ ...segment }); continue; }
    let cursor = segment.start;
    for (const span of spans) {
      const start = Math.max(segment.start, span.start);
      const end = Math.min(segment.end, span.end);
      if (end <= start || end <= cursor) continue;
      if (start > cursor + 0.001) result.push({ state: "camera", start: cursor, end: start });
      const splitStart = Math.max(cursor, start);
      result.push({ state: "split", start: splitStart, end });
      cursor = end;
      if (cursor >= segment.end - 0.001) break;
    }
    if (cursor < segment.end - 0.001) result.push({ state: "camera", start: cursor, end: segment.end });
  }
  for (let index = result.length - 1; index > 0; index -= 1) {
    if (result[index].state === result[index - 1].state && Math.abs(result[index - 1].end - result[index].start) <= 0.001) {
      result[index - 1].end = result[index].end;
      result.splice(index, 1);
    }
  }
  return result;
}

const indexAt = (samples: LayoutSample[], time: number) => {
  let best = 0;
  samples.forEach((sample, index) => { if (Math.abs(sample.t - time) < Math.abs(samples[best].t - time)) best = index; });
  return best;
};

/** Turns per-sample layouts into timed segments; a change lands on the cut, or else on the nearest pause. */
function toSegments(states: LayoutState[], samples: LayoutSample[], options: LayoutOptions): LayoutSegment[] {
  const segments: LayoutSegment[] = [{ state: states[0], start: 0, end: options.duration }];
  for (let index = 1; index < states.length; index += 1) {
    if (states[index] === states[index - 1]) continue;
    let at = options.cuts[index] ?? samples[index].t;
    if (options.cuts[index] == null) {
      // Move the change to the nearest gap between words within 0.8 s, so it feels like an edit, not a glitch.
      const gaps = options.speech.slice(1).map((item, gapIndex) => ({ start: options.speech[gapIndex].end, end: item.start })).filter((gap) => gap.end - gap.start >= 0.15);
      const nearest = gaps.map((gap) => (gap.start + gap.end) / 2).filter((mid) => Math.abs(mid - at) <= 0.8).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))[0];
      if (nearest !== undefined && nearest > segments[segments.length - 1].start + 0.2) at = nearest;
    }
    segments[segments.length - 1].end = at;
    segments.push({ state: states[index], start: at, end: options.duration });
  }
  return segments.filter((segment) => segment.end - segment.start > 0.001);
}

/** Folds layouts shorter than the minimum into a neighbour, unless camera cuts bound them on both sides. */
function enforceMinimum(segments: LayoutSegment[], samples: LayoutSample[], costs: Array<Record<LayoutState, number>>, options: LayoutOptions, minimum: number) {
  const result = segments.map((segment) => ({ ...segment }));
  const onCut = (time: number) => !options.strictMinimum && (time <= 0.001 || time >= options.duration - 0.001 || options.cuts.some((cut) => cut != null && Math.abs(cut - time) < 0.05));
  const costOf = (state: LayoutState, start: number, end: number) => samples.reduce((sum, sample, index) => sum + (sample.t >= start && sample.t < end ? costs[index][state] : 0), 0);
  for (;;) {
    const short = result
      .map((segment, index) => ({ segment, index }))
      .filter(({ segment }) => segment.end - segment.start < minimum && !(onCut(segment.start) && onCut(segment.end)))
      .sort((a, b) => (a.segment.end - a.segment.start) - (b.segment.end - b.segment.start))[0];
    if (!short || result.length === 1) break;
    const { segment, index } = short;
    const previous = result[index - 1];
    const next = result[index + 1];
    const into = !previous ? next : !next ? previous
      : costOf(previous.state, segment.start, segment.end) <= costOf(next.state, segment.start, segment.end) ? previous : next;
    if (into === previous) previous.end = segment.end; else next.start = segment.start;
    result.splice(index, 1);
    // Neighbours with the same layout become one.
    for (let merge = result.length - 1; merge > 0; merge -= 1) {
      if (result[merge].state === result[merge - 1].state) { result[merge - 1].end = result[merge].end; result.splice(merge, 1); }
    }
  }
  return result;
}
