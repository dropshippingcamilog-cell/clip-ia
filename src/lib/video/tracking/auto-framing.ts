// "Automático", the finer decisions: all pure, all read from the clip's shared scan (./clip-scan), nothing decoded again.
//
// - Is the voice from someone on screen? A narrator or a voice-over makes following a face pointless.
// - Is the picture a still screen with text (a tweet, a slide, a tutorial)? Then the text area is shown bigger.
// - Does the clip change between people talking and action (a podcast showing a play)? Then each part gets its own
//   camera, switching on a camera cut.
// - Which other framings could suit the clip (for the second opinion and «Probar otro encuadre»), and what the owner's
//   own corrections in this channel say.

import { cropExpression, cropKeyPositionAt, toSourceY, type CropKey, type CutMarks, type SplitPlan } from "@/lib/video/reframe";
import { linkFaceTracks, lipVoiceCorrelation, voiceRhythm } from "@/lib/video/framing/av-sync";
import type { ClipScan, ScanFace, TileStats } from "./clip-scan";
import { motionContentRect } from "./object-tracking";
import { statesToSpans, type AutoLayout, type Rect, type ScanSummary, type Span } from "./scan-decisions";
import type { SportsDetections } from "./sports-detector";

import { learningKey, type AutoFramingLayout, type AutoLearning } from "@/lib/clips/auto-framing-choices";

export type { AutoFramingLayout } from "@/lib/clips/auto-framing-choices";

const faceHeight = (face: ScanFace, scan: Pick<ClipScan, "sourceWidth" | "sourceHeight">) =>
  toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight) - toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight);

/**
 * Whether the voice comes from a face on screen. Compare each tracked face with the voice in short, overlapping
 * windows so different people can take turns speaking without diluting one another's lip sync across the whole clip.
 * Only sustained voice-over evidence marks a clip as off screen; uncertain or very short samples stay unknown.
 */
export function voiceOnScreen(scan: ClipScan, cuts: CutMarks): { samples: number; agreement: number; offScreen: boolean } {
  const unknown = { samples: 0, agreement: 0, offScreen: false };
  if (!scan.voice || scan.voice.length < scan.fps * 4 || !scan.withFaces) return unknown;
  const { rhythm, voiced } = voiceRhythm(scan.voice);
  if (voiced.filter(Boolean).length < scan.fps * 4) return unknown;
  const ids = linkFaceTracks(scan.faces, cuts);
  const frames = scan.faces.length;
  const series = new Map<number, Array<number | null>>();
  const readableFrames = Array.from({ length: frames }, () => false);
  scan.faces.forEach((faces, frame) => faces.forEach((face, index) => {
    // Lips of small or doubtful faces are too noisy to judge.
    if (face.score < 0.67 || faceHeight(face, scan) < 0.12) return;
    const id = ids[frame][index];
    let values = series.get(id);
    if (!values) { values = Array.from({ length: frames }, () => null); series.set(id, values); }
    values[frame] = face.lips;
    if (face.lips != null) readableFrames[frame] = true;
  }));
  // Camera cuts can split one speaker into several short tracks, so count readable frames across the picture.
  const samples = readableFrames.filter(Boolean).length;
  const half = Math.max(4, Math.round(scan.fps * 1.25));
  const step = Math.max(1, Math.round(scan.fps * 0.75));
  const minimumVoiceSamples = Math.max(4, Math.round(scan.fps * 0.55));
  let best = -1;
  let speechWindows = 0;
  let matchedWindows = 0;
  for (let center = half; center < frames; center += step) {
    const from = Math.max(0, center - half);
    const to = Math.min(voiced.length, center + half + 1);
    if (voiced.slice(from, to).filter(Boolean).length < minimumVoiceSamples) continue;
    const correlations = [...series.values()]
      .map((values) => lipVoiceCorrelation(values, rhythm, center, half))
      .filter((agreement) => agreement > -1)
      .sort((a, b) => b - a);
    if (!correlations.length) continue;
    speechWindows += 1;
    best = Math.max(best, correlations[0]);
    // With competing faces, the best lip match should stand apart from the others. This avoids treating a listener
    // who laughs or nods in time as a speaker; a lone visible face only needs a clear local correlation.
    if (correlations[0] >= 0.4 && (correlations.length === 1 || correlations[0] - correlations[1] >= 0.15)) matchedWindows += 1;
  }
  if (best <= -1) return unknown;
  const minimumMatches = Math.max(2, Math.ceil(speechWindows * 0.12));
  return { samples, agreement: best, offScreen: samples >= scan.fps * 6 && speechWindows >= 3 && matchedWindows < minimumMatches };
}

/**
 * A still screen with text (a tweet, a chat, a slide, a code editor): the area with fine detail that does not change.
 * Returns that area (source fractions, with a margin) when showing it alone makes the text clearly bigger, else null.
 */
export function findTextFocus(tiles: TileStats, sourceWidth: number, sourceHeight: number): Rect | null {
  if (tiles.frames < 8 || !tiles.edges.length) return null;
  const rect = motionContentRect(sourceWidth, sourceHeight);
  const content: number[] = [];
  for (let row = 0; row < tiles.rows; row += 1) {
    for (let column = 0; column < tiles.columns; column += 1) {
      const cx = (column + 0.5) * tiles.tile;
      const cy = (row + 0.5) * tiles.tile;
      if (cx >= rect.left && cx <= rect.left + rect.width && cy >= rect.top && cy <= rect.top + rect.height) content.push(row * tiles.columns + column);
    }
  }
  if (content.length < 12) return null;
  const changes = content.map((tile) => tiles.change[tile]).sort((a, b) => a - b);
  // The picture as a whole must stand still (a screen, not a video).
  if (changes[Math.floor(changes.length / 2)] > 3) return null;
  const texty = new Set(content.filter((tile) => tiles.edges[tile] >= 10 && tiles.change[tile] <= 2.5));
  const neighbours = (tile: number) => {
    const row = Math.floor(tile / tiles.columns);
    const column = tile % tiles.columns;
    const around: number[] = [];
    if (row > 0) around.push(tile - tiles.columns);
    if (row < tiles.rows - 1) around.push(tile + tiles.columns);
    if (column > 0) around.push(tile - 1);
    if (column < tiles.columns - 1) around.push(tile + 1);
    return around;
  };
  // Lone detailed tiles (a logo, a clock) do not make a text area.
  const kept = [...texty].filter((tile) => neighbours(tile).some((other) => texty.has(other)));
  if (kept.length < Math.max(6, content.length * 0.06)) return null;
  const columns = kept.map((tile) => tile % tiles.columns);
  const rows = kept.map((tile) => Math.floor(tile / tiles.columns));
  const toX = (pixel: number) => Math.min(1, Math.max(0, (pixel - rect.left) / rect.width));
  const toY = (pixel: number) => Math.min(1, Math.max(0, (pixel - rect.top) / rect.height));
  const margin = 0.03;
  const area = {
    x1: Math.max(0, toX(Math.min(...columns) * tiles.tile) - margin),
    x2: Math.min(1, toX((Math.max(...columns) + 1) * tiles.tile) + margin),
    y1: Math.max(0, toY(Math.min(...rows) * tiles.tile) - margin),
    y2: Math.min(1, toY((Math.max(...rows) + 1) * tiles.tile) + margin),
  };
  // Only worth it when the text gets at least a third bigger.
  if (area.x2 - area.x1 > 0.75) return null;
  return area;
}

export type ModeSpan = Span & { state: "people" | "action" };

/**
 * Parts of the clip with people talking and parts with action (no face, strong movement). Null unless the clip
 * clearly has both, each lasting a while: then the talking parts follow the speaker and the action parts follow the
 * play. Changes snap to camera cuts (statesToSpans), so the switch looks like an edit.
 */
export function planModeSpans(scan: ClipScan, cuts: CutMarks): ModeSpan[] | null {
  if (!scan.withFaces || scan.times.length < scan.fps * 8) return null;
  const raw = scan.times.map((_, index): "people" | "action" | null => {
    if (scan.faces[index]?.some((face) => face.score >= 0.67 && faceHeight(face, scan) >= 0.1)) return "people";
    const energy = scan.motion[index]?.actions.reduce((sum, action) => sum + action.energy, 0) ?? 0;
    return cuts[index] == null && energy >= 900 ? "action" : null;
  });
  // Samples with neither (a pause in the play, a face turned away) take the state around them.
  const states: Array<"people" | "action"> = [];
  let last: "people" | "action" | null = raw.find((state) => state !== null) ?? null;
  if (!last) return null;
  for (const state of raw) { if (state) last = state; states.push(last); }
  const spans = statesToSpans(states, scan.times, cuts, scan.duration, 4);
  if (spans.length < 2) return null;
  const total = (state: ModeSpan["state"]) => spans.filter((span) => span.state === state).reduce((sum, span) => sum + span.end - span.start, 0);
  const people = total("people");
  const action = total("action");
  if (Math.min(people, action) < 4 || Math.min(people, action) / scan.duration < 0.12) return null;
  return spans;
}

/**
 * One camera path from two: `base` everywhere except the `spans`, where `overlay` takes over. The camera jumps at each
 * span edge (they sit on camera cuts), like the jumps of the fixed crop.
 */
export function mergeCropTimeline(base: CropKey[], overlay: CropKey[], spans: Span[], duration: number): CropKey[] {
  if (!spans.length || !overlay.length) return base;
  const parts: Array<{ start: number; end: number; keys: CropKey[] }> = [];
  let cursor = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const start = Math.max(cursor, span.start);
    const end = Math.min(duration, span.end);
    if (end - start < 0.05) continue;
    if (start > cursor + 0.05) parts.push({ start: cursor, end: start, keys: base });
    parts.push({ start, end, keys: overlay });
    cursor = end;
  }
  if (cursor < duration - 0.05) parts.push({ start: cursor, end: duration, keys: base });
  const out: CropKey[] = [];
  const push = (key: CropKey) => { if (!out.length || key.t > out[out.length - 1].t + 0.005) out.push(key); };
  parts.forEach((part, index) => {
    push({ t: part.start, x: Math.round(cropKeyPositionAt(part.keys, part.start)), ...(index ? { linear: true } : {}) });
    for (const key of part.keys) if (key.t > part.start + 0.02 && key.t < part.end - 0.02) push(key);
    if (index < parts.length - 1) push({ t: Math.max(part.start + 0.01, part.end - 0.01), x: Math.round(cropKeyPositionAt(part.keys, part.end - 0.01)) });
  });
  return out;
}

/** Spans minus the parts covered by `remove` (both in clip seconds). */
export function subtractSpans<T extends Span>(spans: T[], remove: Span[]): T[] {
  let result = spans.map((span) => ({ ...span }));
  for (const cut of remove) {
    result = result.flatMap((span) => {
      if (cut.end <= span.start || cut.start >= span.end) return [span];
      const pieces: T[] = [];
      if (cut.start - span.start >= 0.5) pieces.push({ ...span, end: cut.start });
      if (span.end - cut.end >= 0.5) pieces.push({ ...span, start: cut.end });
      return pieces;
    });
  }
  return result;
}

type Camera = {
  keys: CropKey[];
  expression: string;
  keyframes: number;
  cropWidth: number;
  height: number;
  split?: SplitPlan | null;
  wide?: { expression: string; cropWidth: number; shots: Span[] } | null;
  fullShots?: Span[];
};

/**
 * `tracking` with the camera of `other` during `spans` (the clip's other kind of parts). The split screen, the wider
 * shot and the whole picture of `tracking` are kept out of those spans. Null when both cameras do not crop the same
 * window size (they then cannot share one path).
 */
export function withSecondCamera<T extends Camera>(tracking: T, other: Pick<Camera, "keys" | "cropWidth" | "height">, spans: Span[], duration: number): T | null {
  if (!spans.length || other.cropWidth !== tracking.cropWidth || other.height !== tracking.height || !other.keys.length) return null;
  const keys = mergeCropTimeline(tracking.keys, other.keys, spans, duration);
  const splitShots = tracking.split ? subtractSpans(tracking.split.shots, spans) : [];
  const wideShots = tracking.wide ? subtractSpans(tracking.wide.shots, spans) : [];
  return {
    ...tracking,
    keys,
    keyframes: keys.length,
    expression: cropExpression(keys),
    split: tracking.split && splitShots.length ? { ...tracking.split, shots: splitShots } : null,
    wide: tracking.wide && wideShots.length ? { ...tracking.wide, shots: wideShots } : null,
    ...(tracking.fullShots ? { fullShots: subtractSpans(tracking.fullShots, spans) } : {}),
  };
}

/** The other framings that could suit this clip, best first (never the one chosen). */
export function autoAlternatives(summary: ScanSummary, context: { overlay: boolean; sport: boolean; narrator?: boolean }, chosen: AutoFramingLayout): AutoLayout[] {
  const scored: Array<AutoLayout & { score: number }> = [];
  if (summary.portrait) return chosen === "blur" ? [] : [{ layout: "blur", reason: "Mostrar el cuadro completo con fondo." }];
  if (context.overlay) scored.push({ layout: "kick_streamer", streamerLayout: true, reason: "Cámara del streamer arriba y juego abajo.", score: 1.1 - summary.bigFaceShare });
  if (summary.faceShare >= 0.1) scored.push({ layout: "follow", reason: "Seguir a la persona que habla.", score: summary.faceShare + summary.bigFaceShare * 0.5 - (context.narrator ? 0.6 : 0) });
  if (summary.motionShare >= 0.05 || context.sport) scored.push({ layout: "motion", reason: context.sport ? "Seguir la jugada." : "Seguir el movimiento principal.", score: summary.motionShare + (context.sport ? 0.5 : 0) });
  scored.push({ layout: "blur", reason: "Mostrar el cuadro completo con fondo.", score: 0.15 });
  return scored.filter((candidate) => candidate.layout !== chosen).sort((a, b) => b.score - a.score)
    .map((candidate): AutoLayout => ({ layout: candidate.layout, reason: candidate.reason, ...(candidate.streamerLayout ? { streamerLayout: true } : {}) }));
}

/**
 * The framing the owner keeps choosing instead of `choice` in this channel, when it is one of the alternatives:
 * at least two more changes that way than back.
 */
export function learnedChoice(choice: AutoLayout, alternatives: AutoLayout[], learning: AutoLearning | null | undefined): AutoLayout | null {
  if (!learning) return null;
  let best: { candidate: AutoLayout; net: number } | null = null;
  for (const candidate of alternatives) {
    const net = (learning[learningKey(choice.layout, candidate.layout)] ?? 0) - (learning[learningKey(candidate.layout, choice.layout)] ?? 0);
    if (net >= 2 && (!best || net > best.net)) best = { candidate, net };
  }
  return best ? { ...best.candidate, reason: `${best.candidate.reason} Aprendido de tus cambios en este canal.` } : null;
}

/**
 * A sport from a few frames of the detector: several small players in most frames and a ball in at least one, or a
 * crowd of players. (Called only when the title and the colours did not settle it.)
 */
export function looksLikeSportFrames(frames: SportsDetections[]): boolean {
  if (frames.length < 3) return false;
  let crowded = 0;
  let many = 0;
  let ball = 0;
  for (const frame of frames) {
    const players = frame.people.filter((person) => person.height <= 0.35 && person.confidence >= 0.4);
    if (players.length >= 4) crowded += 1;
    if (players.length >= 8) many += 1;
    if (players.length >= 2 && frame.balls.some((item) => item.confidence >= 0.25)) ball += 1;
  }
  const most = Math.ceil(frames.length / 2);
  return crowded >= most && (ball >= 1 || many >= most);
}
