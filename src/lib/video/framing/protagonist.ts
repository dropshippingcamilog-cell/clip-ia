import type { CutMarks } from "./geometry";

// Hablante principal. En una conversación hay quien más habla (el protagonista): la cámara se queda con él. Los demás
// solo salen cuando dicen algo relevante, es decir, un tramo de habla de verdad (no un gesto ni una palabra suelta).
// Si el protagonista desaparece un instante (cabeza agachada, oclusión), la cámara se queda donde estaba en lugar de
// lanzarse hacia otra persona que no habla y volver.
// Todo se decide por toma (entre cortes de cámara), con las pistas de cara que ya existen; la actividad de la boca ya
// viene multiplicada por el acuerdo con la voz.

export type ProtagonistFace = { x1: number; x2: number; score: number; activity: number; track: number };
export type ProtagonistTarget = { x1: number; x2: number; track: number; kind: "main" | "secondary" | "hold" };

/** Mouth activity at or above this counts as talking. */
export const TALKING_ACTIVITY = 3;
const MIN_SCORE = 0.67;
/** The runner-up must be clearly weaker than the talker, otherwise the instant is ambiguous. */
const AMBIGUOUS_RATIO = 0.7;
/** Shots shorter than this keep the usual tracker. */
const MIN_SHOT_SECONDS = 6;
/** The protagonist must have talked at least this long in the shot. */
const MIN_PROTAGONIST_SECONDS = 2;
/** Talking samples of one person closer than this belong to the same turn. */
const TURN_MERGE_GAP_SECONDS = 2;
/** A secondary turn worth showing spans this long and holds this much real talking. */
const MIN_TURN_SPAN_SECONDS = 2.5;
const MIN_TURN_TALK_SECONDS = 0.6;
/**
 * And part of it must be clear speech (a mouth that moves a lot with the voice). In a crowd every face twitches a little
 * at the level of `TALKING_ACTIVITY`; that alone does not send the camera to someone.
 */
const STRONG_ACTIVITY = 7;
const MIN_TURN_STRONG_SECONDS = 0.5;
/** The protagonist talking this long between two words of someone else splits that person's turn in two. */
const MAIN_INTERRUPT_SECONDS = 0.5;
/** Two turns of different people must be at least this far apart; otherwise only the bigger one is shown. */
const TURN_SPACING_SECONDS = 4;
const TURN_PAD_BEFORE = 0.3;
const TURN_PAD_AFTER = 0.5;
/** How long the camera keeps the last known place of someone who is not visible for a moment. */
const HOLD_SECONDS = 2.5;
/** The talking time of someone with a much smaller face than the nearest person counts at least this much. */
const MIN_CLOSENESS_WEIGHT = 0.4;
/** Faces at least this share of the nearest one count as the same distance (no weighting). */
const SAME_DEPTH_RATIO = 0.7;
/** Someone counts as a regular of a shot when visible in at least this share of it. */
const PRESENCE_SHARE = 0.3;
/**
 * Pantalla dividida solo cuando la charla es de verdad de dos: el segundo habla al menos este tiempo y esta parte de lo
 * que habla el protagonista en la toma. Si su aporte es menor, basta con mostrarlo en su turno.
 */
const SPLIT_MIN_SECOND_TALK_SECONDS = 3;
const SPLIT_MIN_SECOND_SHARE = 0.4;

export type ProtagonistPlan = {
  targets: Array<ProtagonistTarget | null>;
  /** Moments where the camera must move to a different person (to treat as confirmed handoffs). */
  transitions: Array<{ start: number; end: number }>;
  /**
   * First moment of each shot the plan frames someone: the camera must go to that person right away instead of keeping
   * whatever place it had before (treated as a confirmed handoff too).
   */
  entries: Array<{ start: number; end: number }>;
  /**
   * Per sample: true when, in its shot, two people both talk a lot (a split screen may show them); false when one of them
   * barely talks (no split there); null when the shot was not evaluated (short or without speech).
   */
  splitWorthy: Array<boolean | null>;
};

/**
 * `inSpeech[i]` (when given) says whether there was speech at sample i; mouth movement outside speech is ignored.
 */
export function planProtagonistTargets(frames: ProtagonistFace[][], times: number[], cuts: CutMarks, inSpeech: boolean[] | null = null): ProtagonistPlan {
  const targets: Array<ProtagonistTarget | null> = frames.map(() => null);
  const transitions: Array<{ start: number; end: number }> = [];
  const splitWorthy: Array<boolean | null> = frames.map(() => null);
  const entries: Array<{ start: number; end: number }> = [];
  if (frames.length < 8 || times.length !== frames.length) return { targets, transitions, splitWorthy, entries };
  const interval = (times[times.length - 1] - times[0]) / Math.max(1, times.length - 1);
  if (!(interval > 0)) return { targets, transitions, splitWorthy, entries };

  const shotStarts = [0];
  for (let index = 1; index < frames.length; index += 1) if (cuts[index] != null) shotStarts.push(index);
  shotStarts.forEach((from, shotIndex) => {
    const to = shotStarts[shotIndex + 1] ?? frames.length;
    if ((to - from) * interval < MIN_SHOT_SECONDS) return;
    const people = relabelByPosition(frames, from, to);
    // The speech timing can miss a whole shot (music, crowd noise). Rather than leave that shot to the jumpy tracker, the
    // mouths alone decide there, but only clear speech counts.
    let worthy = planShot(people, times, inSpeech, from, to, interval, targets, transitions, TALKING_ACTIVITY);
    if (worthy === null && inSpeech) worthy = planShot(people, times, null, from, to, interval, targets, transitions, STRONG_ACTIVITY);
    if (worthy === null && process.env.CLIPS_FOLLOW_PRESENCE !== "false") planPresence(people, times, from, to, interval, targets, transitions);
    if (worthy !== null) for (let index = from; index < to; index += 1) splitWorthy[index] = worthy;
    const first = targets.findIndex((target, index) => index >= from && index < to && target !== null);
    if (first >= 0) entries.push({ start: times[first], end: times[first] + 1 });
  });
  return { targets, transitions, splitWorthy, entries };
}

/**
 * The face tracks break into many pieces (a head turned, a dropped detection, a cut): a two-person shot easily has a
 * dozen ids. Inside one shot people sit where they sit, so the identity here is the place. All the face positions of the
 * shot are put in a histogram: each person makes a hill (wide when the person turns and leans a lot), and two people are
 * two hills with a clear valley between them. Every face belongs to the hill nearest to it. Following positions one
 * sample at a time instead split a person who leans across into several "people".
 */
export function relabelByPosition(frames: ProtagonistFace[][], from: number, to: number): ProtagonistFace[][] {
  const result = frames.map((frame) => frame);
  const centres: number[] = [];
  for (let index = from; index < to; index += 1) for (const face of frames[index]) if (face.score >= 0.5) centres.push(Math.max(0, Math.min(0.9999, (face.x1 + face.x2) / 2)));
  const peaks = positionPeaks(centres);
  if (!peaks.length) return followPositions(frames, from, to);
  let shared = 0;
  for (let index = from; index < to; index += 1) {
    result[index] = frames[index].map((face) => {
      const centre = (face.x1 + face.x2) / 2;
      let best = 0;
      for (let peak = 1; peak < peaks.length; peak += 1) if (Math.abs(peaks[peak] - centre) < Math.abs(peaks[best] - centre)) best = peak;
      return { ...face, track: best };
    });
    // Two clear faces of a similar size, well apart, in the same hill: two people taken for one (a double detection of
    // one face, or a small face passing behind, does not count).
    const clear = result[index].filter((face) => face.score >= 0.6);
    if (clear.some((a, i) => clear.some((b, j) => j > i && a.track === b.track
      && Math.abs((a.x1 + a.x2) / 2 - (b.x1 + b.x2) / 2) >= 0.1
      && Math.min(a.x2 - a.x1, b.x2 - b.x1) >= Math.max(a.x2 - a.x1, b.x2 - b.x1) * 0.6))) shared += 1;
  }
  // Two clear faces in one hill, often: the hill is not one person but several (a moving camera smears everybody
  // across the picture). Then the place-by-place following is safer.
  if (shared >= (to - from) * SHARED_HILL_SHARE) return followPositions(frames, from, to);
  return result;
}

/** Above this share of samples with two faces in one hill, the histogram is not trusted. */
const SHARED_HILL_SHARE = 0.15;

/** Identity by following each person's place from one sample to the next (for shots the histogram cannot split). */
function followPositions(frames: ProtagonistFace[][], from: number, to: number): ProtagonistFace[][] {
  const people: Array<{ id: number; centre: number }> = [];
  const result = frames.map((frame) => frame);
  for (let index = from; index < to; index += 1) {
    result[index] = frames[index].map((face) => {
      const centre = (face.x1 + face.x2) / 2;
      const reach = Math.max(0.06, (face.x2 - face.x1) * 1.5);
      let nearest: (typeof people)[number] | null = null;
      for (const person of people) if (Math.abs(person.centre - centre) <= reach && (!nearest || Math.abs(person.centre - centre) < Math.abs(nearest.centre - centre))) nearest = person;
      if (nearest) nearest.centre += (centre - nearest.centre) * 0.3;
      else { nearest = { id: people.length, centre }; people.push(nearest); }
      return { ...face, track: nearest.id };
    });
  }
  return result;
}

const BINS = 100;
/** A hill must hold this share of the face positions of the shot to be a person (and at least two samples). */
const PEAK_SHARE = 0.04;
/** Two hills are one person unless the valley between them drops below this share of the lower hill. */
const VALLEY_RATIO = 0.35;
/** Hills closer than this are always the same person. */
const MIN_PEOPLE_DISTANCE = 0.05;

function positionPeaks(centres: number[]): number[] {
  if (centres.length < 3) return [];
  const counts = new Array<number>(BINS).fill(0);
  for (const centre of centres) counts[Math.floor(centre * BINS)] += 1;
  // Triangular smoothing over ±2 bins.
  const smooth = counts.map((_, bin) => {
    let sum = 0;
    for (let offset = -2; offset <= 2; offset += 1) {
      const other = bin + offset;
      if (other >= 0 && other < BINS) sum += counts[other] * (3 - Math.abs(offset));
    }
    return sum / 9;
  });
  const minimum = Math.max(2 / 9 * 3, centres.length * PEAK_SHARE / 3);
  let peaks: number[] = [];
  for (let bin = 0; bin < BINS; bin += 1) {
    const left = bin > 0 ? smooth[bin - 1] : -1;
    const right = bin < BINS - 1 ? smooth[bin + 1] : -1;
    if (smooth[bin] >= minimum && smooth[bin] >= left && smooth[bin] > right) peaks.push(bin);
  }
  // Merge hills without a real valley between them, keeping the higher one.
  let merged = true;
  while (merged && peaks.length > 1) {
    merged = false;
    for (let at = 0; at < peaks.length - 1; at += 1) {
      const [a, b] = [peaks[at], peaks[at + 1]];
      let valley = Infinity;
      for (let bin = a; bin <= b; bin += 1) valley = Math.min(valley, smooth[bin]);
      if ((b - a) / BINS < MIN_PEOPLE_DISTANCE || valley >= Math.min(smooth[a], smooth[b]) * VALLEY_RATIO) {
        peaks = [...peaks.slice(0, at), smooth[a] >= smooth[b] ? a : b, ...peaks.slice(at + 2)];
        merged = true;
        break;
      }
    }
  }
  return peaks.map((bin) => (bin + 0.5) / BINS);
}

/** Returns whether the shot is a real two-person conversation (see `splitWorthy`), or null when it was not evaluated. */
function planShot(frames: ProtagonistFace[][], times: number[], inSpeech: boolean[] | null, from: number, to: number, interval: number, targets: Array<ProtagonistTarget | null>, transitions: Array<{ start: number; end: number }>, talkingActivity: number): boolean | null {
  // Who is talking at each sample.
  const talker: Array<number | null> = [];
  const strong: boolean[] = [];
  const totals = new Map<number, number>();
  for (let index = from; index < to; index += 1) {
    let chosen: number | null = null;
    if (!inSpeech || inSpeech[index]) {
      const talking = frames[index].filter((face) => face.score >= MIN_SCORE && face.activity >= talkingActivity && face.track >= 0).sort((a, b) => b.activity - a.activity);
      if (talking.length && !(talking.length > 1 && talking[1].track !== talking[0].track && talking[1].activity >= talking[0].activity * AMBIGUOUS_RATIO)) chosen = talking[0].track;
      strong.push(chosen !== null && talking[0].activity >= STRONG_ACTIVITY);
    } else strong.push(false);
    talker.push(chosen);
    if (chosen !== null) totals.set(chosen, (totals.get(chosen) ?? 0) + interval);
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1]);
  if (!ranked.length || ranked[0][1] < MIN_PROTAGONIST_SECONDS) return null;
  // Who is the protagonist: talking time, weighted by how close to the camera the person is. Mouths of people far
  // behind (smaller faces) move with the voice of the one in front just by eating or drinking; the one the shot is
  // framed around is usually the one who talks. People of a similar size are not affected.
  const widths = new Map<number, number[]>();
  for (let index = from; index < to; index += 1) for (const face of frames[index]) if (face.score >= MIN_SCORE && face.track >= 0) widths.set(face.track, [...(widths.get(face.track) ?? []), face.x2 - face.x1]);
  const typical = new Map([...widths].map(([track, list]) => [track, [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]]));
  // The reference is the nearest of the people who really take part (there most of the shot, or talking a fair part of
  // it): a face that passes close to the camera, or a silent bystander in front, does not make the talkers "far".
  const topTalk = ranked[0][1];
  const regulars = [...widths]
    .filter(([track, list]) => list.length >= (to - from) * PRESENCE_SHARE && (totals.get(track) ?? 0) >= topTalk * 0.3)
    .map(([track]) => typical.get(track)!);
  const biggest = Math.max(...(regulars.length ? regulars : [...typical.values()]));
  const closeness = (track: number) => {
    const ratio = Math.min(1, (typical.get(track) ?? biggest) / biggest);
    return ratio >= SAME_DEPTH_RATIO ? 1 : Math.max(MIN_CLOSENESS_WEIGHT, ratio);
  };
  const main = [...totals].sort((a, b) => b[1] * closeness(b[0]) - a[1] * closeness(a[0]))[0][0];
  const second = ranked.find(([track]) => track !== main)?.[1] ?? 0;
  const mainTalk = totals.get(main) ?? 0;
  const worthy = second >= SPLIT_MIN_SECOND_TALK_SECONDS && second >= Math.max(mainTalk, ranked[0][1]) * SPLIT_MIN_SECOND_SHARE;

  // Relevant turns of everyone else: merged stretches of real talking, padded a little.
  const turnTrack: Array<number | null> = talker.map(() => null);
  const candidates: Array<{ track: number; from: number; to: number; talking: number }> = [];
  // How much the protagonist talks between two samples: a turn of someone else does not span the protagonist's words.
  const mainSoFar: number[] = [0];
  talker.forEach((value) => mainSoFar.push(mainSoFar[mainSoFar.length - 1] + (value === main ? 1 : 0)));
  const mainBetween = (a: number, b: number) => (mainSoFar[b] - mainSoFar[a + 1]) * interval;
  for (const [track] of ranked.filter(([track]) => track !== main)) {
    const indexes = talker.flatMap((value, offset) => (value === track ? [offset] : []));
    let groupStart = 0;
    for (let at = 1; at <= indexes.length; at += 1) {
      if (at < indexes.length && (indexes[at] - indexes[at - 1]) * interval <= TURN_MERGE_GAP_SECONDS && mainBetween(indexes[at - 1], indexes[at]) < MAIN_INTERRUPT_SECONDS) continue;
      const first = indexes[groupStart];
      const last = indexes[at - 1];
      const span = (last - first + 1) * interval;
      const talking = (at - groupStart) * interval;
      const clear = indexes.slice(groupStart, at).filter((offset) => strong[offset]).length * interval;
      if (span >= MIN_TURN_SPAN_SECONDS && talking >= MIN_TURN_TALK_SECONDS && clear >= MIN_TURN_STRONG_SECONDS) {
        const padBefore = Math.round(TURN_PAD_BEFORE / interval);
        const padAfter = Math.round(TURN_PAD_AFTER / interval);
        candidates.push({ track, from: Math.max(0, first - padBefore), to: Math.min(talker.length - 1, last + padAfter), talking });
      }
      groupStart = at;
    }
  }
  // Several people taking the word one after another (a group, a crowd) would send the camera from one to the next: the
  // biggest contribution is shown, and a turn of someone else that starts or ends closer than `TURN_SPACING_SECONDS`
  // to it stays on the protagonist instead.
  const spacing = Math.round(TURN_SPACING_SECONDS / interval);
  const accepted: typeof candidates = [];
  for (const turn of [...candidates].sort((a, b) => b.talking - a.talking)) {
    if (accepted.some((other) => other.track !== turn.track && turn.from <= other.to + spacing && turn.to >= other.from - spacing)) continue;
    accepted.push(turn);
    for (let offset = turn.from; offset <= turn.to; offset += 1) turnTrack[offset] = turn.track;
  }

  assignTargets(frames, times, from, interval, main, turnTrack, targets, transitions);
  return worthy;
}

/** The target of every sample: the person of the turn if there is one, otherwise the protagonist. */
function assignTargets(frames: ProtagonistFace[][], times: number[], from: number, interval: number, main: number, turnTrack: Array<number | null>, targets: Array<ProtagonistTarget | null>, transitions: Array<{ start: number; end: number }>) {
  const lastSeen = new Map<number, { x1: number; x2: number; index: number }>();
  let previous: ProtagonistTarget | null = null;
  for (let offset = 0; offset < turnTrack.length; offset += 1) {
    const index = from + offset;
    for (const face of frames[index]) if (face.score >= MIN_SCORE && face.track >= 0) {
      const known = lastSeen.get(face.track);
      if (!known || known.index !== index) lastSeen.set(face.track, { x1: face.x1, x2: face.x2, index });
    }
    const wanted = turnTrack[offset] ?? main;
    const kind = turnTrack[offset] !== null ? "secondary" as const : "main" as const;
    const visible = frames[index].filter((face) => face.track === wanted && face.score >= MIN_SCORE).sort((a, b) => b.score - a.score)[0];
    let target: ProtagonistTarget | null = null;
    if (visible) target = { x1: visible.x1, x2: visible.x2, track: wanted, kind };
    else {
      const known = lastSeen.get(wanted);
      if (known && (index - known.index) * interval <= HOLD_SECONDS) target = { x1: known.x1, x2: known.x2, track: wanted, kind: "hold" };
    }
    targets[index] = target;
    if (target && previous && target.track !== previous.track) transitions.push({ start: times[index], end: times[index] + 1 });
    if (target) previous = target;
  }
}

/**
 * A long shot of a group where nobody clearly leads the talk: the tracker would jump to every mouth that moves. The
 * camera stays instead with the person most present in the shot. Only with two or more people who are each there a
 * good part of the shot; a single person is left to the usual tracker (it may walk across the picture).
 */
function planPresence(frames: ProtagonistFace[][], times: number[], from: number, to: number, interval: number, targets: Array<ProtagonistTarget | null>, transitions: Array<{ start: number; end: number }>) {
  const seen = new Map<number, number>();
  for (let index = from; index < to; index += 1) {
    for (const track of new Set(frames[index].filter((face) => face.score >= MIN_SCORE && face.track >= 0).map((face) => face.track))) seen.set(track, (seen.get(track) ?? 0) + 1);
  }
  const regulars = [...seen].filter(([, count]) => count >= (to - from) * PRESENCE_SHARE).sort((a, b) => b[1] - a[1]);
  if (regulars.length < 2) return;
  assignTargets(frames, times, from, interval, regulars[0][0], Array.from({ length: to - from }, () => null), targets, transitions);
}
