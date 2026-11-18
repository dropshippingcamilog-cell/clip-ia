// Decisions taken from the clip's shared scan (./clip-scan): which framing mode suits the clip ("Automático"),
// when a stream shows the game with the webcam and when only the streamer, where the game action is, and where a
// chat overlay sits. All pure: the scan is read, nothing is decoded again.

import { cropExpression, cropKeyPositionAt, planCrop, toSourceX, toSourceY, type CropKey, type CutMarks } from "@/lib/video/reframe";
import type { ClipScan, TileStats } from "./clip-scan";
import { MOTION_HEIGHT, MOTION_WIDTH, motionContentRect } from "./object-tracking";
import type { Panel, StreamerPanels } from "./streamer-panels";

export type Rect = { x1: number; y1: number; x2: number; y2: number };
export type Span = { start: number; end: number };

/** Height of a detected face in source fractions (letterbox removed). */
const faceHeight = (face: { y1: number; y2: number }, scan: Pick<ClipScan, "sourceWidth" | "sourceHeight">) =>
  toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight) - toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight);

export type ScanSummary = {
  /** Share of samples with a face at least 7 % of the picture height. */
  faceShare: number;
  /** Share of samples with a big face (18 % or more): someone talking to camera. */
  bigFaceShare: number;
  /** Typical number of faces when there are faces. */
  typicalFaces: number;
  /** Share of samples with strong movement on screen (sport, gameplay, action). */
  motionShare: number;
  cutsPerMinute: number;
  portrait: boolean;
};

export function summarizeScan(scan: ClipScan, cuts: CutMarks): ScanSummary {
  const samples = Math.max(1, scan.times.length);
  let faceSamples = 0;
  let bigSamples = 0;
  const counts: number[] = [];
  scan.faces.forEach((faces) => {
    const heights = faces.filter((face) => face.score >= 0.67).map((face) => faceHeight(face, scan));
    const decent = heights.filter((value) => value >= 0.07);
    if (decent.length) { faceSamples += 1; counts.push(decent.length); }
    if (heights.some((value) => value >= 0.18)) bigSamples += 1;
  });
  const strong = scan.motion.filter((motion, index) => cuts[index] == null && motion.actions.reduce((sum, action) => sum + action.energy, 0) >= 900).length;
  const sorted = counts.sort((a, b) => a - b);
  return {
    faceShare: faceSamples / samples,
    bigFaceShare: bigSamples / samples,
    typicalFaces: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
    motionShare: strong / samples,
    cutsPerMinute: cuts.filter((cut) => cut != null).length / Math.max(1 / 6, scan.duration / 60),
    portrait: scan.sourceWidth / scan.sourceHeight < 1.05,
  };
}

export type AutoLayout = { layout: "follow" | "motion" | "kick_streamer" | "blur"; streamerLayout?: boolean; reason: string };

/**
 * "Automático": the framing mode for one clip, from what its picture shows. `overlay`: a webcam overlay was found
 * over gameplay; `sport`: the video is a sport (title, transcript, picture); `narrator`: the voice comes from someone
 * off screen (./auto-framing voiceOnScreen); `text`: a still screen with text whose area can be shown bigger.
 */
export function chooseAutoLayout(summary: ScanSummary, context: { overlay: boolean; sport: boolean; narrator?: boolean; text?: boolean }): AutoLayout {
  if (summary.portrait) return { layout: "follow", reason: "El video ya es vertical." };
  if (context.overlay && summary.bigFaceShare < 0.45) return { layout: "kick_streamer", streamerLayout: true, reason: "Juego con la cámara del streamer: cámara arriba y juego abajo." };
  // People on screen but the voice is someone else's (a documentary, a voice-over): following a face says nothing.
  if (context.narrator && summary.faceShare >= 0.25) {
    if (context.sport || summary.motionShare >= 0.15) return { layout: "motion", reason: "La voz es de alguien fuera de cuadro: se sigue lo que pasa en pantalla." };
    return { layout: "blur", reason: "La voz es de un narrador fuera de cuadro: se muestra el cuadro completo." };
  }
  if (summary.faceShare >= 0.5) return { layout: "follow", reason: summary.typicalFaces >= 2 ? "Varias personas hablando: se sigue a quien habla." : "Una persona hablando en casi todo el clip." };
  if (context.sport || summary.motionShare >= 0.4) return { layout: "motion", reason: context.sport ? "Deporte: se sigue la jugada." : "Mucha acción en pantalla: se sigue el movimiento." };
  if (summary.faceShare >= 0.25) return { layout: "follow", reason: "Hay personas en buena parte del clip." };
  if (summary.motionShare >= 0.15) return { layout: "motion", reason: "Se sigue el movimiento principal." };
  if (context.text) return { layout: "blur", reason: "Pantalla con texto: se acerca a la zona del texto para que se pueda leer." };
  return { layout: "blur", reason: "Sin una persona o acción clara: se muestra el cuadro completo." };
}

/** Turns per-sample states into spans: changes snap to a nearby cut, and spans shorter than `minimum` are folded in. */
export function statesToSpans<T extends string>(states: T[], times: number[], cuts: CutMarks, duration: number, minimum = 3): Array<Span & { state: T }> {
  if (!states.length) return [];
  const spans: Array<Span & { state: T }> = [{ state: states[0], start: 0, end: duration }];
  for (let index = 1; index < states.length; index += 1) {
    if (states[index] === states[index - 1]) continue;
    // A layout change lands on a camera cut within half a second when there is one (it then looks like an edit).
    let at = cuts[index] ?? times[index];
    for (let near = Math.max(1, index - 4); near <= Math.min(states.length - 1, index + 4); near += 1) if (cuts[near] != null) { at = cuts[near]!; break; }
    if (at <= spans[spans.length - 1].start + 0.05) { spans[spans.length - 1].state = states[index]; continue; }
    spans[spans.length - 1].end = at;
    spans.push({ state: states[index], start: at, end: duration });
  }
  for (;;) {
    const shortest = spans.map((span, index) => ({ span, index })).filter(({ span }) => span.end - span.start < minimum).sort((a, b) => (a.span.end - a.span.start) - (b.span.end - b.span.start))[0];
    if (!shortest || spans.length === 1) break;
    const { index } = shortest;
    const previous = spans[index - 1];
    const next = spans[index + 1];
    const into = !previous ? next : !next ? previous : previous.end - previous.start >= next.end - next.start ? previous : next;
    if (into === previous) previous.end = spans[index].end; else next.start = spans[index].start;
    spans.splice(index, 1);
    for (let merge = spans.length - 1; merge > 0; merge -= 1) if (spans[merge].state === spans[merge - 1].state) { spans[merge - 1].end = spans[merge].end; spans.splice(merge, 1); }
  }
  return spans;
}

/** Inside a rectangle of source fractions. */
const inside = (x: number, y: number, rect: Rect | null, pad = 0) => Boolean(rect && x >= rect.x1 - pad && x <= rect.x2 + pad && y >= rect.y1 - pad && y <= rect.y2 + pad);

/** A pixel panel of the source as source fractions. */
export const panelRect = (panel: Panel, sourceWidth: number, sourceHeight: number): Rect => ({ x1: panel.x / sourceWidth, y1: panel.y / sourceHeight, x2: (panel.x + panel.width) / sourceWidth, y2: (panel.y + panel.height) / sourceHeight });

/**
 * When a stream shows the game (webcam on top, game below) and when only the streamer fills the screen (just
 * chatting, a full-screen camera): the full-camera parts use the normal speaker framing. "cam" needs a big face
 * outside the webcam overlay for most of a second.
 */
export function planStreamerTimeline(scan: ClipScan, cuts: CutMarks, overlay: Rect): Array<Span & { state: "stack" | "cam" }> {
  const big = scan.faces.map((faces) => faces.some((face) => {
    if (face.score < 0.67 || faceHeight(face, scan) < 0.2) return false;
    const cx = (toSourceX(face.x1, scan.sourceWidth, scan.sourceHeight) + toSourceX(face.x2, scan.sourceWidth, scan.sourceHeight)) / 2;
    const cy = (toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight) + toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight)) / 2;
    return !inside(cx, cy, overlay, 0.02);
  }));
  const window = Math.max(2, Math.round(scan.fps * 0.6));
  const states = big.map((_, index) => {
    let count = 0;
    let total = 0;
    for (let other = Math.max(0, index - window); other <= Math.min(big.length - 1, index + window); other += 1) { total += 1; if (big[other]) count += 1; }
    return count / total >= 0.55 ? "cam" as const : "stack" as const;
  });
  return statesToSpans(states, scan.times, cuts, scan.duration, 3);
}

/**
 * Gameplay streams that switch scene: the webcam in a corner over the game ("stack"), the streamer alone on a full-screen
 * camera ("cam") and the game alone with no camera ("game"). A stretch is "game" only when no face has shown in the
 * webcam box for a second and a half either side, and the whole plan is dropped (null) unless the stacked scene still
 * carries a fair part of the clip, so a missed webcam can never turn a whole clip into the game alone.
 */
export function planGtaviSceneTimeline(scan: ClipScan, cuts: CutMarks, overlay: Rect): Array<Span & { state: "stack" | "cam" | "game" }> | null {
  const centre = (face: { x1: number; x2: number; y1: number; y2: number }) => ({
    cx: (toSourceX(face.x1, scan.sourceWidth, scan.sourceHeight) + toSourceX(face.x2, scan.sourceWidth, scan.sourceHeight)) / 2,
    cy: (toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight) + toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight)) / 2,
  });
  const big = scan.faces.map((faces) => faces.some((face) => {
    if (face.score < 0.67 || faceHeight(face, scan) < 0.2) return false;
    const { cx, cy } = centre(face);
    return !inside(cx, cy, overlay, 0.02);
  }));
  const webcam = scan.faces.map((faces) => faces.some((face) => {
    if (face.score < 0.75) return false;
    const { cx, cy } = centre(face);
    return inside(cx, cy, overlay, 0.03);
  }));
  const near = Math.max(2, Math.round(scan.fps * 0.6));
  const wide = Math.max(near, Math.round(scan.fps * 1.5));
  const states = big.map((_, index) => {
    let count = 0;
    let total = 0;
    for (let other = Math.max(0, index - near); other <= Math.min(big.length - 1, index + near); other += 1) { total += 1; if (big[other]) count += 1; }
    if (count / total >= 0.55) return "cam" as const;
    for (let other = Math.max(0, index - wide); other <= Math.min(webcam.length - 1, index + wide); other += 1) if (webcam[other]) return "stack" as const;
    return "game" as const;
  });
  const spans = statesToSpans(states, scan.times, cuts, scan.duration, 3);
  const stacked = spans.filter((span) => span.state === "stack").reduce((sum, span) => sum + span.end - span.start, 0);
  if (!spans.length || stacked < scan.duration * 0.15) return null;
  return spans;
}

/** Crop path for a clip that mixes scenes: the face-following crop in some stretches, the action crop in the others. */
export function mergeScenePaths(speaker: CropKey[], action: CropKey[], actionSpans: Span[], duration: number): CropKey[] {
  const times = new Set<number>([0, ...speaker.map((key) => key.t), ...action.map((key) => key.t)]);
  for (const span of actionSpans) for (const edge of [span.start, span.end]) if (edge > 0 && edge < duration) { times.add(Number(Math.max(0, edge - 0.01).toFixed(3))); times.add(Number(edge.toFixed(3))); }
  const inAction = (t: number) => actionSpans.some((span) => t >= span.start - 0.001 && t < span.end - 0.001);
  return [...times].sort((a, b) => a - b).map((t) => {
    const source = inAction(t) ? action : speaker;
    return { t, x: Number(cropKeyPositionAt(source, t).toFixed(2)), linear: true };
  });
}

/**
 * A chat overlay at the left or right edge: a column band with lots of fine detail (text) whose brightness stays
 * steady (a box behind the text) while the game changes. Null when there is none. Source fractions.
 */
export function findChatRegion(tiles: TileStats, sourceWidth: number, sourceHeight: number): Rect | null {
  if (tiles.frames < 8) return null;
  const rect = motionContentRect(sourceWidth, sourceHeight);
  const sortedEdges = [...tiles.edges].sort((a, b) => a - b);
  const sortedStd = [...tiles.lumaStd].sort((a, b) => a - b);
  const edgeMedian = sortedEdges[Math.floor(sortedEdges.length / 2)] || 1;
  const stdMedian = sortedStd[Math.floor(sortedStd.length / 2)] || 1;
  const chatty = (column: number, row: number) => {
    const tile = row * tiles.columns + column;
    return tiles.edges[tile] >= edgeMedian * 1.25 && tiles.lumaStd[tile] <= stdMedian * 0.7 && tiles.change[tile] > 0.6;
  };
  const firstRow = Math.ceil(tiles.rows * 0.1);
  const lastRow = Math.floor(tiles.rows * 0.9);
  const columnShare = (column: number) => {
    let count = 0;
    for (let row = firstRow; row < lastRow; row += 1) if (chatty(column, row)) count += 1;
    return count / Math.max(1, lastRow - firstRow);
  };
  const toSource = (pixelX: number) => Math.min(1, Math.max(0, (pixelX - rect.left) / rect.width));
  const contentColumns = Array.from({ length: tiles.columns }, (_, column) => column).filter((column) => {
    const center = (column + 0.5) * tiles.tile;
    return center >= rect.left && center <= rect.right;
  });
  for (const side of ["right", "left"] as const) {
    const order = side === "right" ? [...contentColumns].reverse() : contentColumns;
    let band = 0;
    for (const column of order) { if (columnShare(column) >= 0.45) band += 1; else break; }
    const widthShare = (band * tiles.tile) / rect.width;
    if (widthShare < 0.08 || widthShare > 0.35) continue;
    const columns = order.slice(0, band);
    const rows = Array.from({ length: tiles.rows }, (_, row) => row).filter((row) => columns.filter((column) => chatty(column, row)).length >= columns.length * 0.5);
    if (rows.length < tiles.rows * 0.3) continue;
    const left = Math.min(...columns) * tiles.tile;
    const right = (Math.max(...columns) + 1) * tiles.tile;
    return {
      x1: toSource(left), x2: toSource(right),
      y1: Math.max(0, (Math.min(...rows) * tiles.tile - rect.top) / rect.height), y2: Math.min(1, ((Math.max(...rows) + 1) * tiles.tile - rect.top) / rect.height),
    };
  }
  return null;
}

/** Whether the clip is about the chat (then the chat stays in the game panel instead of being kept out). */
export function talksAboutChat(text: string) {
  const mentions = text.toLowerCase().match(/\bchat\b|\bdonaci[oó]n|\bdon[oó]\b|\bsubs?\b|\bsuscri|\braid\b|\bmensaje del chat|\bme escriben\b/g);
  return (mentions?.length ?? 0) >= 2;
}

/**
 * Where the game panel looks over time: it follows the action of the game (not the webcam overlay, the chat or the
 * HUD at the edges), with a calm camera, and never slides over the webcam overlay when it can avoid it. With
 * `showChat`, the panel instead holds still over the chat and the game next to it.
 */
export function planGamePath(scan: ClipScan, cuts: CutMarks, panels: StreamerPanels, overlay: Rect, chat: Rect | null, showChat = false, visibleGameWidth = panels.game.width, tuning: { actionShareCap?: number } = {}): { keys: CropKey[]; expression: string } {
  const { sourceWidth } = scan;
  const gameWidth = panels.game.width;
  const maxX = Math.max(0, sourceWidth - gameWidth);
  const visibleWidth = Math.max(2, Math.min(gameWidth, visibleGameWidth));
  const visibleOffset = Math.max(0, Math.floor((gameWidth - visibleWidth) / 4) * 2);
  // Range of panel positions that keep the overlays out (when the picture is wide enough to do so).
  const avoid = [overlay, ...(chat && !showChat ? [chat] : [])];
  let minX = 0;
  let maxAllowed = maxX;
  for (const rect of avoid) {
    if ((rect.x1 + rect.x2) / 2 < 0.5) minX = Math.max(minX, Math.round(rect.x2 * sourceWidth - visibleOffset));
    else maxAllowed = Math.min(maxAllowed, Math.round(rect.x1 * sourceWidth - visibleOffset - visibleWidth));
  }
  if (minX > maxAllowed) { minX = Math.min(panels.game.x, maxX); maxAllowed = Math.max(panels.game.x, 0); }
  const clampX = (x: number) => Math.round(Math.max(minX, Math.min(maxAllowed, x)));
  if (showChat && chat) {
    const chatCenter = (chat.x1 + chat.x2) / 2 * sourceWidth;
    const x = Math.round(Math.max(0, Math.min(maxX, chatCenter - visibleOffset - visibleWidth / 2)));
    return { keys: [{ t: 0, x }], expression: String(x) };
  }
  // Treat the closest safe crop to the source centre as the camera's home position. A detected webcam can
  // force the crop a little to one side; it must not make that displaced crop become the new tracking target.
  const centeredX = clampX((sourceWidth - gameWidth) / 2);
  const centerTarget = (centeredX + gameWidth / 2) / sourceWidth;
  const motionRect = motionContentRect(sourceWidth, scan.sourceHeight);
  let target = centerTarget;
  const points = scan.times.map((t, index) => {
    if (cuts[index] != null) target = centerTarget;
    const actions = (scan.motion[index]?.actions ?? []).map((action) => ({
      ...action,
      // Motion is measured in a letterboxed 160x120 view. Convert back to source fractions before
      // comparing it with webcam/chat boxes or feeding it to the crop camera.
      sourceX: (motionRect.left + action.cx * motionRect.width) / MOTION_WIDTH,
      sourceY: (motionRect.top + (action.cy ?? 0.5) * motionRect.height) / MOTION_HEIGHT,
    })).filter((action) => Number.isFinite(action.sourceX) && Number.isFinite(action.sourceY) && Number.isFinite(action.energy)
      && action.energy >= 100 && !inside(action.sourceX, action.sourceY, overlay, 0.03) && !inside(action.sourceX, action.sourceY, chat, 0.02));
    if (actions.length) {
      // Gameplay usually keeps its player near centre. Let meaningful movement lead the crop, but use a
      // centre prior so effects, HUD motion, or a short edge flash cannot pull the camera away abruptly.
      const weight = (action: (typeof actions)[number]) => action.energy
        * Math.exp(-Math.abs(action.sourceX - centerTarget) / 0.38)
        * (0.4 + 0.6 * Math.exp(-Math.abs(action.sourceX - target) / 0.2));
      const mass = actions.reduce((sum, action) => sum + weight(action), 0);
      const actionCenter = actions.reduce((sum, action) => sum + action.sourceX * weight(action), 0) / Math.max(1e-6, mass);
      // A steady action can guide the shot, while the diminishing return caps the influence of raw motion energy.
      // GTAVI «Seguir la acción» raises the cap so crashes and shots lead the crop more.
      const actionShare = Math.min(tuning.actionShareCap ?? 0.72, mass / (mass + 1450));
      const desired = centerTarget + (actionCenter - centerTarget) * actionShare;
      target += (desired - target) * 0.32;
    } else target += (centerTarget - target) * 0.18;
    return { t, cx: target };
  });
  // Smaller dead zone lets the spring settle back to the central game composition after a brief cue.
  const keys = planCrop(points, sourceWidth, gameWidth, scan.duration, cuts, { deadZoneFraction: 0.035, panSeconds: 1.1, responsive: "smooth" })
    .map((key) => ({ ...key, x: clampX(key.x) }));
  return { keys, expression: cropExpression(keys) };
}

