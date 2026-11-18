// «Escena movida»: «Seguir al hablante» para videos que cortan y se mueven mucho (varias cámaras, cámara en mano,
// gente que camina, giros rápidos). Mide: en uno de esos videos hay 30 cortes por minuto, y casi todos los saltos del
// encuadre caen en un corte del propio video. Lo que se ve «agitado» es lo que el encuadre añade encima:
//   - tomas fantasma: un tramo de medio segundo entre dos cortes (un giro de cámara, un fotograma de transición)
//     recibía su propia posición, a veces en la orilla, y el encuadre saltaba allí y volvía;
//   - cambios de vista (cámara, ancho, pantalla dividida, cuadro completo) en cada corte, con tramos de 1 s;
//   - una cámara que sigue cada pequeño movimiento dentro de la toma;
//   - la misma persona, vista otra vez tras un corte, encuadrada en un punto distinto cada vez;
//   - (2026-11-13) dentro de una toma, saltos a quien dice una palabra o reacciona, y vuelta: ahora cada encuadre dura
//     al menos 3,5 s (`holdBriefFramings`); una toma más corta se queda con el encuadre de quien habla en ella. Medido
//     en 11 clips: 41 % menos reencuadres y 58 % menos recorrido, con el hablante sostenido en cuadro 77 % (antes 80 %).
//     Con varias personas también se descartan manos y objetos tomados por caras, y sin hablante se mantiene el último
//     encuadre en vez de ir al centro de la imagen. Todo eso se desactiva con CLIPS_SCENE_STEADY=false (follow.ts).
//   - (2026-11-14) esa espera mínima ocultaba a quien hablaba de verdad: un encuadre breve sobre alguien que habla
//     claramente más que los de al lado (`TURN_TALK`, `TURN_LEAD`) es un turno y se muestra. Quién habla sale del
//     modelo de hablante activo (tracking/active-speaker) cuando está instalado, y si no, del movimiento de la boca.
// Todo esto solo se usa cuando se elige el modo; «Seguir al hablante» no pasa por aquí.

import type { CutMarks } from "./geometry";
import { calmPath, type CameraStyle } from "./calm-camera";
import type { LayoutSegment } from "./layout-plan";

type Point = { t: number; cx: number };

/** A shot shorter than this (seconds) keeps the framing of the shot before it. */
export const GHOST_SHOT_SECONDS = 0.6;

/**
 * Camera of the mode: steadier than the one for groups (calm-camera `group`: 2, 2, 1.2, 0.13, 0.8). Measured on eight
 * clips of a show cut 30 times a minute: 52 % less distance travelled and 70 % fewer back-and-forth moves than
 * «Seguir al hablante», with the same share of faces inside the frame (97.8 % against 98.2 %).
 */
export const SCENE_STYLE: CameraStyle & { fastPanSeconds: number } = { smoothRadius: 4, medianRadius: 6, holdShotSeconds: 3, deadZone: 0.25, panSeconds: 1.2, fastPanSeconds: 0.72 };

/** A one-pass safety profile used only if Escena movida's planned crop still contains visible jitter. */
export const SCENE_STABILITY_STYLE: CameraStyle & { fastPanSeconds: number } = { ...SCENE_STYLE, smoothRadius: 6, medianRadius: 8, deadZone: 0.31, panSeconds: 1.55 };

/** Layout plan of the mode: each layout lasts at least 6 s even between two cuts, and at most 3 changes a minute. */
export const SCENE_LAYOUT = { minSegmentSeconds: 6, maxChangesPerMinute: 3, strictMinimum: true } as const;

function shotStarts(length: number, cuts: CutMarks) {
  const starts = [0];
  for (let index = 1; index < length; index += 1) if (cuts[index] != null) starts.push(index);
  return starts;
}

const sampleInterval = (points: Point[]) => (points[points.length - 1].t - points[0].t) / (points.length - 1);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * A shot of less than `seconds` between two cuts keeps the position the shot before it ended on, so the frame does
 * not jump somewhere for a fraction of a second and come back. The first shot is never a ghost, and the shot after
 * it still lands where it should.
 */
export function dropGhostShots(points: Point[], cuts: CutMarks, seconds = GHOST_SHOT_SECONDS): Point[] {
  if (points.length < 3) return points;
  const interval = sampleInterval(points);
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    if (shot === 0) return;
    const to = (starts[shot + 1] ?? points.length) - 1;
    if ((to - from + 1) * interval >= seconds) return;
    const held = result[from - 1].cx;
    for (let index = from; index <= to; index += 1) result[index].cx = held;
  });
  return result;
}

/**
 * Shots of the same place get the same framing. A shot whose typical position is within `tolerance` (source widths) of
 * an earlier, longer shot is moved onto it (the whole shot, so its own movement stays). That is what a conversation
 * cut between two cameras needs: back on the first person, the frame is exactly where it was.
 */
export function shareShotPositions(points: Point[], cuts: CutMarks, tolerance = 0.05, minimumSeconds = 1.5): Point[] {
  if (points.length < 3) return points;
  const interval = sampleInterval(points);
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  const anchors: number[] = [];
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    if ((to - from + 1) * interval < minimumSeconds) return;
    const typical = median(result.slice(from, to + 1).map((point) => point.cx));
    const near = anchors.reduce<number | null>((best, anchor) => (Math.abs(anchor - typical) <= tolerance && (best === null || Math.abs(anchor - typical) < Math.abs(best - typical)) ? anchor : best), null);
    if (near === null) { anchors.push(typical); return; }
    const shift = near - typical;
    for (let index = from; index <= to; index += 1) result[index].cx = Math.min(1, Math.max(0, result[index].cx + shift));
  });
  return result;
}

/** A framing inside a shot shorter than this (seconds) is a glance at someone: the camera does not go there. */
export const MIN_FRAMING_SECONDS = 3.5;
/** A move of the target larger than this share of the crop, within about half a second, starts a new framing. */
const FRAMING_JUMP = 0.3;
/** Mouth activity per sample, on average, of a brief framing that is a real turn (and how far above its neighbours). */
const TURN_TALK = 2;
const TURN_LEAD = 1.2;

/**
 * Inside a shot the target moves in two ways: drifting with the person it follows, or jumping to another person. Each
 * jump starts a new framing; one shorter than `seconds` (a word from someone else, a reaction, a face that flashed by) is
 * replaced by the framing before it (at the start of a shot, by the one after it), so the camera does not go there and
 * come back. A shot shorter than `seconds` keeps one framing, the one it shows longest. Cuts are never touched.
 */
export function holdBriefFramings(points: Point[], cuts: CutMarks, cropFraction: number, seconds = MIN_FRAMING_SECONDS, talk: number[] | null = null): Point[] {
  if (points.length < 3) return points;
  const interval = sampleInterval(points);
  if (!(interval > 0)) return points;
  const jumpWindow = Math.max(1, Math.round(0.5 / interval));
  const minimumSamples = Math.max(1, Math.round(seconds / interval));
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    // Runs of samples between jumps.
    let runs: Array<{ from: number; to: number }> = [];
    let runStart = from;
    for (let index = from + 1; index <= to; index += 1) {
      const back = Math.max(runStart, index - jumpWindow);
      if (Math.abs(points[index].cx - points[back].cx) > cropFraction * FRAMING_JUMP && index - runStart >= 1) {
        // The jump lands where the move ends: skip the samples still in motion.
        let land = index;
        while (land < to && Math.abs(points[land + 1].cx - points[land].cx) > cropFraction * 0.08) land += 1;
        runs.push({ from: runStart, to: land - 1 });
        runStart = land;
        index = land;
      }
    }
    runs.push({ from: runStart, to });
    runs = runs.filter((run) => run.to >= run.from);
    if (runs.length < 2) return;
    const length = (run: { from: number; to: number }) => run.to - run.from + 1;
    // How much the framed person talks during a run (mouth activity of the face at the target); the length breaks ties.
    const talked = (run: { from: number; to: number }) => (talk ? talk.slice(run.from, run.to + 1).reduce((sum, value) => sum + value, 0) : 0);
    if (to - from + 1 < minimumSamples) {
      // A short shot: one framing, the one where somebody talks most (or the longest).
      const longest = runs.reduce((best, run) => (talked(run) > talked(best) || (talked(run) === talked(best) && length(run) > length(best)) ? run : best));
      const values = points.slice(longest.from, longest.to + 1).map((point) => point.cx);
      const held = median(values);
      for (let index = from; index <= to; index += 1) result[index].cx = held;
      return;
    }
    // A brief framing on someone who clearly talks more than the person around it is a real turn, not a glance: kept.
    const talkRate = (run: { from: number; to: number }) => talked(run) / length(run);
    const realTurn = (index: number) => {
      if (!talk) return false;
      const around = [runs[index - 1], runs[index + 1]].filter((run): run is { from: number; to: number } => run != null);
      const rate = talkRate(runs[index]);
      return rate >= TURN_TALK && around.every((run) => rate >= talkRate(run) * TURN_LEAD);
    };
    const tooBrief = (run: { from: number; to: number }) => length(run) < minimumSamples && !realTurn(runs.indexOf(run));
    // Brief framings take the value of the framing before them (or after them at the start of the shot).
    for (let pass = 0; pass < runs.length; pass += 1) {
      const brief = runs.findIndex(tooBrief);
      if (brief < 0) break;
      const run = runs[brief];
      const neighbour = brief > 0 ? runs[brief - 1] : runs[brief + 1];
      if (!neighbour) break;
      const held = brief > 0 ? result[neighbour.to].cx : result[neighbour.from].cx;
      for (let index = run.from; index <= run.to; index += 1) result[index].cx = held;
      runs.splice(brief, 1, ...[]);
      if (brief > 0) runs[brief - 1] = { from: neighbour.from, to: run.to };
      else runs[0] = { from: run.from, to: neighbour.to };
    }
  });
  return result;
}

/** An excursion goes at least this share of the crop away from where it left… */
const EXCURSION_OUT = 0.45;
/** …and comes back within this share of it. */
const EXCURSION_BACK = 0.2;
/** Longest excursion (seconds) that is held. */
export const EXCURSION_SECONDS = 4;

/**
 * The target slides away and comes back inside a shot: when the source camera pans, the face it was on slides across the
 * picture and the crop chased it against the pan, then swung back to the speaker («rebote»). Unlike a jump to another
 * person (holdBriefFramings) the slide is gradual. An excursion of up to `seconds` that leaves by EXCURSION_OUT of the crop
 * and returns within EXCURSION_BACK of where it left is held at its starting point, unless the person framed out there
 * clearly talks (a real turn, as in holdBriefFramings). Cuts are never crossed.
 */
export function holdExcursions(points: Point[], cuts: CutMarks, cropFraction: number, seconds = EXCURSION_SECONDS, talk: number[] | null = null): Point[] {
  if (points.length < 3) return points;
  const interval = sampleInterval(points);
  if (!(interval > 0)) return points;
  const longest = Math.max(2, Math.round(seconds / interval));
  const starts = shotStarts(points.length, cuts);
  const result = points.map((point) => ({ ...point }));
  starts.forEach((from, shot) => {
    const to = (starts[shot + 1] ?? points.length) - 1;
    let index = from;
    while (index < to) {
      const anchor = result[index].cx;
      let far = -1;
      let back = -1;
      for (let probe = index + 1; probe <= Math.min(to, index + longest); probe += 1) {
        const away = Math.abs(result[probe].cx - anchor);
        if (far < 0 || away > Math.abs(result[far].cx - anchor)) far = probe;
        if (far >= 0 && Math.abs(result[far].cx - anchor) >= cropFraction * EXCURSION_OUT && away <= cropFraction * EXCURSION_BACK) {
          back = probe;
          break;
        }
      }
      if (back < 0) {
        index += 1;
        continue;
      }
      // Hold through the rest of the way back too, while it keeps getting closer.
      while (back < to && Math.abs(result[back + 1].cx - anchor) < Math.abs(result[back].cx - anchor)) back += 1;
      // Who is framed out there: a real turn keeps the move (as in holdBriefFramings).
      const outside = Array.from({ length: back - index - 1 }, (_, offset) => index + 1 + offset)
        .filter((probe) => Math.abs(result[probe].cx - anchor) >= cropFraction * EXCURSION_BACK);
      const rate = (indexes: number[]) => (talk && indexes.length ? indexes.reduce((sum, probe) => sum + (talk[probe] ?? 0), 0) / indexes.length : 0);
      const before = Array.from({ length: Math.min(index - from + 1, outside.length || 1) }, (_, offset) => index - offset);
      const turn = talk != null && rate(outside) >= TURN_TALK && rate(outside) >= rate(before) * TURN_LEAD;
      if (!turn) for (let probe = index + 1; probe < back; probe += 1) result[probe].cx = anchor;
      index = back;
    }
  });
  return result;
}

/** Picture shift per sample (160-pixel motion map) from which the source camera counts as panning fast (≈15 % a second at 8 fps). */
const FAST_PAN_SHIFT = 3;

/**
 * Stretches where the source camera pans fast (seconds), a little early and late so the move is caught whole. There the
 * crop must move with the face at once: trailing 0.3–0.5 s behind the pan and catching up afterwards looked like the
 * picture bouncing back. Cuts and implausible shifts (a whip pan's blur) are not pans.
 */
export function fastPanSpans(motion: Array<{ dx: number } | null | undefined>, times: number[], cuts: CutMarks, shift = FAST_PAN_SHIFT): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < times.length; index += 1) {
    const dx = Math.abs(motion[index]?.dx ?? 0);
    if (dx < shift || dx > 40 || cuts[index] != null) continue;
    const start = Math.max(0, times[index] - 0.25);
    const end = times[index] + 0.5;
    const last = spans.at(-1);
    if (last && start <= last.end) last.end = end;
    else spans.push({ start, end });
  }
  return spans;
}

/** The target path of the mode: no ghost shots, the steadier camera, and the same framing for the same shot. */
export function scenePath(points: Point[], cuts: CutMarks, style: CameraStyle & { fastPanSeconds: number } = SCENE_STYLE): Point[] {
  return shareShotPositions(calmPath(dropGhostShots(points, cuts), cuts, style), cuts);
}

/** A change of view this close (seconds) to a camera cut of the video moves onto the cut. */
export const LAYOUT_SNAP_SECONDS = 1.5;
/** A view shown for less than this (seconds) takes the view of its longer neighbour. */
export const LAYOUT_MIN_SECONDS = 2.5;

/**
 * Views (vertical, wide, whole picture…) change with the picture: a change near a cut of the video moves onto the cut,
 * where nobody notices it, and a view shown for a second or two is dropped. The plan itself keeps 6 s per view, but
 * following a speaker's turn splits it again (a wide shot cut to vertical 1.3 s after a cut, mid-sentence).
 */
export function steadyLayout(segments: LayoutSegment[], cutTimes: number[], snap = LAYOUT_SNAP_SECONDS, minimum = LAYOUT_MIN_SECONDS): LayoutSegment[] {
  const merge = (list: LayoutSegment[]) => list.reduce<LayoutSegment[]>((out, segment) => {
    const last = out[out.length - 1];
    if (last && last.state === segment.state) last.end = segment.end;
    else if (segment.end > segment.start) out.push({ ...segment });
    return out;
  }, []);
  let result = merge(segments);
  // Boundaries onto the nearest cut, never past the neighbouring boundaries.
  for (let index = 1; index < result.length; index += 1) {
    const previous = result[index - 1];
    const segment = result[index];
    const boundary = segment.start;
    const cut = cutTimes
      .filter((time) => Math.abs(time - boundary) <= snap && time > previous.start + 0.25 && time < segment.end - 0.25)
      .sort((a, b) => Math.abs(a - boundary) - Math.abs(b - boundary))[0];
    if (cut !== undefined) {
      previous.end = cut;
      segment.start = cut;
    }
  }
  // Brief views take the state of the longer neighbour, shortest first.
  for (let pass = 0; pass < segments.length && result.length > 1; pass += 1) {
    let shortest = -1;
    result.forEach((segment, index) => {
      if (segment.end - segment.start < minimum && (shortest < 0 || segment.end - segment.start < result[shortest].end - result[shortest].start)) shortest = index;
    });
    if (shortest < 0) break;
    const before = result[shortest - 1];
    const after = result[shortest + 1];
    const neighbour = !before ? after : !after ? before : after.end - after.start > before.end - before.start ? after : before;
    result[shortest] = { ...result[shortest], state: neighbour.state };
    result = merge(result);
  }
  return result;
}
