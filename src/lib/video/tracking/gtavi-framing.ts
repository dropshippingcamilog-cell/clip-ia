import { cropExpression, cropKeyPositionAt, toSourceX, toSourceY, type CropKey, type CutMarks } from "@/lib/video/reframe";
import type { ClipScan, ScanFace } from "./clip-scan";
import type { Rect, Span } from "./scan-decisions";
import { motionContentRect, MOTION_HEIGHT, MOTION_WIDTH } from "./object-tracking";
import { OUTPUT_WIDTH, streamerPanelHeights, type Panel } from "./streamer-panels";

type CropPath = { keys: CropKey[]; expression: string };
type GtaviDialogueFrame = { cx: number; cy: number; height: number; score: number; people: number };
export type GtaviPersonDetection = { cx: number; cy: number; width: number; height: number; confidence: number };
export type GtaviPersonSample = { t: number; people: GtaviPersonDetection[]; vehicles?: GtaviPersonDetection[] };

const clamp = (value: number, minimum: number, maximum: number) => Math.max(minimum, Math.min(maximum, value));

/** Keeps GTAVI camera motion smooth while avoiding a huge per-frame FFmpeg expression at 60 fps. */
export function compactGtaviCropPath(path: CropPath, duration: number, cuts: CutMarks, intervalSeconds = 1, maxPanPerSecond = Number.POSITIVE_INFINITY): CropPath {
  if (!path.keys.length) return path;
  const shouldCompact = path.keys.length >= Math.ceil(duration / intervalSeconds) * 0.8;
  if (!shouldCompact && !Number.isFinite(maxPanPerSecond)) return path;
  const times = new Set<number>(shouldCompact ? [0, duration] : path.keys.map((key) => key.t));
  if (shouldCompact) for (let time = intervalSeconds; time < duration; time += intervalSeconds) times.add(Number(time.toFixed(3)));
  for (const cut of cuts) {
    if (cut == null || cut < 0 || cut > duration) continue;
    times.add(Number(Math.max(0, cut - 0.01).toFixed(3)));
    times.add(Number(cut.toFixed(3)));
  }
  let previous: { t: number; x: number } | null = null;
  const keys = [...times].sort((a, b) => a - b).map((t) => {
    let x = cropKeyPositionAt(path.keys, t);
    const cutAt = cuts.some((cut) => cut != null && Math.abs(cut - t) <= 0.015);
    const crossedCut = previous && cuts.some((cut) => cut != null && cut > previous!.t + 0.001 && cut <= t + 0.001);
    if (previous && !cutAt && !crossedCut && Number.isFinite(maxPanPerSecond) && maxPanPerSecond > 0) {
      const maximumStep = maxPanPerSecond * Math.max(0, t - previous.t);
      x = previous.x + clamp(x - previous.x, -maximumStep, maximumStep);
    }
    const key = { t, x: Number(x.toFixed(2)), linear: true };
    previous = key;
    return key;
  });
  return { keys, expression: cropExpression(keys) };
}

/**
 * GTAVI cut marks that are real cuts. Fast racing or a crash changes most of the picture several times a second and the
 * cut detector marks it; a snap of the game crop on each of those reads as a glitch. A real cut in a stream (loading
 * screen, respawn, scene change) stands alone, so marks that have another mark within `isolationSeconds` are dropped and
 * the crop pans there instead of jumping.
 */
export function isolatedGtaviCuts(cuts: CutMarks, times: number[], isolationSeconds = 2.5): CutMarks {
  const marked = cuts.flatMap((cut, index) => cut != null ? [{ index, t: times[index] ?? cut }] : []);
  return cuts.map((cut, index) => {
    if (cut == null) return cut;
    const t = times[index] ?? cut;
    return marked.some((other) => other.index !== index && Math.abs(other.t - t) < isolationSeconds) ? null : cut;
  });
}

/** Extra zoom of the GTAVI game panel once the player is locked: a bigger car or character and less empty sky. */
export const GTAVI_PLAYER_ZOOM = 1.18;
export type GtaviGameZoom = { factor: number; anchorY: number };

export type GtaviPlayerLockInput = {
  scan: Pick<ClipScan, "sourceWidth" | "duration">;
  samples: GtaviPersonSample[];
  cropWidth: number;
  visibleCropWidth?: number;
  overlay?: Rect | null;
  chat?: Rect | null;
  showChat?: boolean;
  scope?: Span;
  /** «Juego más firme» / «Seguir al personaje principal» accept a less perfect third-person shot. */
  loose?: boolean;
};

/**
 * GTA's third-person camera keeps the player's car or character near the centre of the picture. When the detections
 * confirm that (present in most samples, at a steady place), the game crop holds still on the player for the whole
 * stretch instead of drifting towards smoke, explosions or other cars. Null when the evidence is not clear: the
 * action camera and its anchors stay as they are.
 */
export function planGtaviPlayerLock(input: GtaviPlayerLockInput): { path: CropPath; cx: number; cy: number; presence: number; spread: number } | null {
  const { scan } = input;
  if (input.cropWidth <= 0 || input.showChat) return null;
  const scope = { start: input.scope?.start ?? 0, end: input.scope?.end ?? scan.duration };
  const inScope = input.samples.filter((sample) => sample.t >= scope.start && sample.t <= scope.end);
  if (inScope.length < 3) return null;
  const found = inScope.flatMap((sample) => {
    const candidates = [
      ...(sample.vehicles ?? []).map((item) => ({ ...item, vehicle: true })),
      ...sample.people.map((item) => ({ ...item, vehicle: false })),
    ].filter((item) => {
      const box = { x1: item.cx - item.width / 2, x2: item.cx + item.width / 2, y1: item.cy - item.height / 2, y2: item.cy + item.height / 2 };
      return item.confidence >= (item.vehicle ? 0.3 : 0.45)
        && (item.vehicle ? item.width >= 0.06 : item.height >= 0.1)
        && Math.abs(item.cx - 0.5) <= 0.16 && item.cy >= 0.35 && item.cy <= 0.95
        && !overlaps(input.overlay, box, 0.012) && !(input.chat && overlaps(input.chat, box, 0.02));
    }).sort((a, b) => b.width * b.height * b.confidence - a.width * a.height * a.confidence);
    return candidates.length ? [candidates[0]] : [];
  });
  const presence = found.length / inScope.length;
  if (!found.length) return null;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const cx = median(found.map((item) => item.cx));
  const cy = median(found.map((item) => item.cy));
  const deviations = found.map((item) => Math.abs(item.cx - cx)).sort((a, b) => a - b);
  const spread = deviations[Math.min(deviations.length - 1, Math.floor(deviations.length * 0.8))];
  const limits = input.loose ? { presence: 0.45, spread: 0.09, offCentre: 0.12 } : { presence: 0.6, spread: 0.05, offCentre: 0.08 };
  if (presence < limits.presence || spread > limits.spread || Math.abs(cx - 0.5) > limits.offCentre) return null;

  const sourceWidth = scan.sourceWidth;
  const maxX = Math.max(0, sourceWidth - input.cropWidth);
  const visibleCropWidth = clamp(input.visibleCropWidth ?? input.cropWidth, 2, input.cropWidth);
  const visibleCropOffset = Math.max(0, Math.floor((input.cropWidth - visibleCropWidth) / 4) * 2);
  let safeMin = 0;
  let safeMax = maxX;
  for (const rect of [input.overlay, ...(input.chat ? [input.chat] : [])]) {
    if (!rect) continue;
    if ((rect.x1 + rect.x2) / 2 < 0.5) safeMin = Math.max(safeMin, Math.round(rect.x2 * sourceWidth - visibleCropOffset));
    else safeMax = Math.min(safeMax, Math.round(rect.x1 * sourceWidth - visibleCropOffset - visibleCropWidth));
  }
  if (safeMin > safeMax) { safeMin = 0; safeMax = maxX; }
  const x = Math.round(clamp(cx * sourceWidth - visibleCropOffset - visibleCropWidth / 2, safeMin, safeMax));
  const keys: CropKey[] = [{ t: 0, x }, { t: scan.duration, x }];
  return { path: { keys, expression: String(x) }, cx, cy, presence, spread };
}

/** Vertical place of the zoomed game view: the player sits a little below the middle of the panel. */
export function gtaviGameZoom(playerCy: number | null): GtaviGameZoom {
  return { factor: GTAVI_PLAYER_ZOOM, anchorY: clamp(playerCy ?? 0.62, 0.35, 0.9) };
}

/** Top of the zoomed view inside a visible game area of `height` pixels (even, so FFmpeg keeps 4:2:0). */
export function gtaviZoomTop(height: number, zoom: GtaviGameZoom) {
  const zoomedHeight = Math.max(2, Math.floor(height / zoom.factor / 2) * 2);
  const top = zoom.anchorY * height - zoomedHeight * 0.58;
  return Math.max(0, Math.floor(clamp(top, 0, height - zoomedHeight) / 2) * 2);
}

function normalizedContext(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** A semantic cue is required before game faces can override the normal action camera. */
export function hasGtaviDialogueContext(text: string) {
  const normalized = normalizedContext(text);
  const interaction = /\b(?:dice|dijo|dicen|habla|hablar|hablando|conversa|conversacion|dialogo|pregunta|pregunto|responde|respondio|negocia|negociar|trato|said|says|talk|talking|speaks|speaking|ask|asks|asked|reply|replies|replied|dialogue|deal)\b/.test(normalized);
  const character = /\b(?:policia|police|cop|cops|agente|guardia|oficial|personaje|personajes|npc|civil|rival|companero|character|characters|officer|citizen|witness|player)\b/.test(normalized);
  return interaction && character;
}

function sourceFace(face: ScanFace, scan: Pick<ClipScan, "sourceWidth" | "sourceHeight">) {
  const x1 = toSourceX(face.x1, scan.sourceWidth, scan.sourceHeight);
  const x2 = toSourceX(face.x2, scan.sourceWidth, scan.sourceHeight);
  const y1 = toSourceY(face.y1, scan.sourceWidth, scan.sourceHeight);
  const y2 = toSourceY(face.y2, scan.sourceWidth, scan.sourceHeight);
  return { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, height: y2 - y1, score: face.score, x1, x2, y1, y2 };
}

function overlaps(rect: Rect | null | undefined, face: { x1: number; x2: number; y1: number; y2: number }, pad = 0) {
  return Boolean(rect
    && face.x2 >= rect.x1 - pad && face.x1 <= rect.x2 + pad
    && face.y2 >= rect.y1 - pad && face.y1 <= rect.y2 + pad);
}

function bestGameGroup(faces: ScanFace[], scan: Pick<ClipScan, "sourceWidth" | "sourceHeight">, cropWidth: number, overlay?: Rect | null, chat?: Rect | null, showChat = false, minimumPeople = 1): GtaviDialogueFrame | null {
  const candidates = faces.map((face) => sourceFace(face, scan))
    .filter((face) => face.score >= 0.68 && face.height >= 0.025 && face.height <= 0.38)
    .filter((face) => !overlaps(overlay, face, 0.012) && (showChat || !overlaps(chat, face, 0.02)));
  if (!candidates.length) return null;

  const horizontalRange = Math.max(0.14, (cropWidth / scan.sourceWidth) * 0.72);
  let best: GtaviDialogueFrame | null = null;
  let bestScore = -Infinity;
  for (const anchor of candidates) {
    const group = candidates.filter((face) => Math.abs(face.cx - anchor.cx) <= horizontalRange && Math.abs(face.cy - anchor.cy) <= 0.24)
      .sort((a, b) => b.score * Math.sqrt(b.height) - a.score * Math.sqrt(a.height))
      .slice(0, 4);
    if (group.length < minimumPeople) continue;
    const weights = group.map((face) => face.score * (0.55 + Math.min(1, face.height * 8)));
    const mass = weights.reduce((sum, weight) => sum + weight, 0);
    const cx = group.reduce((sum, face, index) => sum + face.cx * weights[index], 0) / Math.max(1e-6, mass);
    const cy = group.reduce((sum, face, index) => sum + face.cy * weights[index], 0) / Math.max(1e-6, mass);
    const height = Math.max(...group.map((face) => face.height));
    const score = mass + (group.length > 1 ? 0.55 * (group.length - 1) : 0);
    if (score > bestScore) {
      bestScore = score;
      best = { cx, cy, height, score: Math.min(1, score / 3), people: group.length };
    }
  }
  return best;
}

function crossesCut(cuts: CutMarks, from: number, to: number) {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  for (let index = low + 1; index <= high; index += 1) if (cuts[index] != null) return true;
  return false;
}

function dialogueTargets(scan: ClipScan, cuts: CutMarks, cropWidth: number, overlay: Rect | null | undefined, chat: Rect | null | undefined, showChat: boolean, scope: Span, minimumPeople: number) {
  const raw = scan.times.map((time, index) => time < scope.start || time > scope.end
    ? null
    : bestGameGroup(scan.faces[index] ?? [], scan, cropWidth, overlay, chat, showChat, minimumPeople));
  const radius = Math.max(2, Math.round(scan.fps * 0.45));
  const stable = raw.map((target, index) => {
    if (!target) return null;
    const nearby: GtaviDialogueFrame[] = [];
    for (let other = Math.max(0, index - radius); other <= Math.min(raw.length - 1, index + radius); other += 1) {
      if (!raw[other] || crossesCut(cuts, index, other)) continue;
      if (Math.abs(raw[other]!.cx - target.cx) <= Math.max(0.12, cropWidth / scan.sourceWidth * 0.55)
        && Math.abs(raw[other]!.cy - target.cy) <= 0.2) nearby.push(raw[other]!);
    }
    // Require repeat evidence in the same shot; one passing face or one false detection cannot move the crop.
    return nearby.length >= Math.min(4, Math.max(3, Math.ceil(radius * 0.65))) ? target : null;
  });

  const spans: Array<Span & { first: number; last: number }> = [];
  let first = -1;
  let last = -1;
  const close = () => {
    if (first < 0 || last < first) return;
    const start = Math.max(scope.start, scan.times[first] ?? scope.start);
    const end = Math.min(scope.end, (scan.times[last] ?? scope.end) + 1 / scan.fps);
    if (end - start >= 0.8) spans.push({ start, end, first, last });
    first = -1;
    last = -1;
  };
  for (let index = 0; index < stable.length; index += 1) {
    const target = stable[index];
    if (!target) {
      if (first >= 0 && index - last > Math.max(3, Math.ceil(scan.fps * 0.55))) close();
      continue;
    }
    if (first >= 0 && (index - last > Math.max(3, Math.ceil(scan.fps * 0.55)) || cuts[index] != null)) close();
    if (first < 0) first = index;
    last = index;
  }
  close();
  return { stable, spans };
}

function offsetKeysForTargets(scan: ClipScan, cuts: CutMarks, base: CropPath, cropWidth: number, visibleCropWidth: number, visibleCropOffset: number, safeMin: number, safeMax: number, targets: ReturnType<typeof dialogueTargets>) {
  const offsets: Array<{ t: number; x: number; cut?: boolean }> = [{ t: 0, x: 0 }];
  for (const span of targets.spans) {
    const stride = Math.max(1, Math.round(scan.fps * 0.5));
    const indices: number[] = [];
    for (let index = span.first; index <= span.last; index += stride) if (targets.stable[index]) indices.push(index);
    if (!indices.includes(span.last)) indices.push(span.last);
    if (!indices.length) continue;
    const anchorOffsets = indices.map((index) => {
      const target = targets.stable[index]!;
      const time = scan.times[index] ?? 0;
      const baselineX = cropKeyPositionAt(base.keys, time);
      const targetX = clamp(target.cx * scan.sourceWidth - visibleCropOffset - visibleCropWidth / 2, safeMin, safeMax);
      const strength = target.people >= 2 ? 0.88 : 0.76;
      return { t: time, x: (targetX - baselineX) * strength, cut: cuts[index] != null };
    });

    const firstAnchor = anchorOffsets[0];
    const lastAnchor = anchorOffsets[anchorOffsets.length - 1];
    offsets.push({ t: span.start, x: 0 });
    offsets.push({ t: Math.min(span.end, span.start + 0.42), x: firstAnchor.x });
    let previous = firstAnchor.x;
    for (let index = 1; index < anchorOffsets.length; index += 1) {
      const anchor = anchorOffsets[index];
      const next = anchor.cut ? anchor.x : previous + (anchor.x - previous) * 0.48;
      if (anchor.cut) offsets.push({ t: Math.max(span.start, anchor.t - 0.015), x: previous, cut: true });
      offsets.push({ t: anchor.t, x: next, cut: anchor.cut });
      previous = next;
    }
    offsets.push({ t: Math.min(scan.duration, span.end + 0.58), x: 0 });
    // The final detected value is retained through the last stable frame, then eased out.
    if (lastAnchor.t < span.end) offsets.push({ t: span.end, x: lastAnchor.x });
  }
  offsets.push({ t: scan.duration, x: 0 });

  const byTime = new Map<number, CropKey>();
  for (const point of offsets) {
    const t = clamp(Number(point.t.toFixed(3)), 0, scan.duration);
    byTime.set(t, { t, x: Number(point.x.toFixed(2)), ...(point.cut ? { linear: true } : {}) });
  }
  const keys = [...byTime.values()].sort((a, b) => a.t - b.t);
  return keys.length ? keys : [{ t: 0, x: 0 }];
}

/**
 * Adds a short, smooth in-game character focus only for GTAVI clips whose editorial context describes a conversation.
 * The original path remains the exact fallback for every other action and whenever the face evidence is weak.
 */
export function applyGtaviDialogueAnchors(input: {
  scan: ClipScan;
  cuts: CutMarks;
  base: CropPath;
  cropWidth: number;
  overlay?: Rect | null;
  chat?: Rect | null;
  showChat?: boolean;
  contextText: string;
  scope?: Span;
  /** Width that remains visible after the game panel is filled to its portrait aspect ratio. */
  visibleCropWidth?: number;
  /** Without a separated game panel, two visible game characters are required to avoid mistaking the streamer for an NPC. */
  minimumPeople?: number;
}): { path: CropPath; changed: boolean; faceSamples: number; spans: Span[] } {
  const { scan, cuts, base } = input;
  if (!scan.withFaces || input.showChat || !hasGtaviDialogueContext(input.contextText) || input.cropWidth <= 0 || !base.keys.length) {
    return { path: base, changed: false, faceSamples: 0, spans: [] };
  }
  const scope = {
    start: clamp(input.scope?.start ?? 0, 0, scan.duration),
    end: clamp(input.scope?.end ?? scan.duration, 0, scan.duration),
  };
  if (scope.end - scope.start < 0.8) return { path: base, changed: false, faceSamples: 0, spans: [] };

  const targets = dialogueTargets(scan, cuts, input.cropWidth, input.overlay, input.chat, false, scope, input.minimumPeople ?? 1);
  const faceSamples = targets.stable.filter(Boolean).length;
  if (!targets.spans.length) return { path: base, changed: false, faceSamples, spans: [] };

  const sourceWidth = scan.sourceWidth;
  const maxX = Math.max(0, sourceWidth - input.cropWidth);
  const visibleCropWidth = clamp(input.visibleCropWidth ?? input.cropWidth, 2, input.cropWidth);
  const visibleCropOffset = Math.max(0, Math.floor((input.cropWidth - visibleCropWidth) / 4) * 2);
  const avoid = [input.overlay, ...(input.chat && !input.showChat ? [input.chat] : [])].filter((rect): rect is Rect => Boolean(rect));
  let safeMin = 0;
  let safeMax = maxX;
  for (const rect of avoid) {
    if ((rect.x1 + rect.x2) / 2 < 0.5) safeMin = Math.max(safeMin, Math.round(rect.x2 * sourceWidth - visibleCropOffset));
    else safeMax = Math.min(safeMax, Math.round(rect.x1 * sourceWidth - visibleCropOffset - visibleCropWidth));
  }
  if (safeMin > safeMax) { safeMin = 0; safeMax = maxX; }

  const offsetKeys = offsetKeysForTargets(scan, cuts, base, input.cropWidth, visibleCropWidth, visibleCropOffset, safeMin, safeMax, targets);
  const expression = `(${base.expression})+(${cropExpression(offsetKeys)})`;
  const times = [...new Set([
    0,
    scan.duration,
    ...scan.times,
    ...base.keys.map((key) => key.t),
    ...offsetKeys.map((key) => key.t),
  ])].sort((a, b) => a - b);
  const keys = times.map((t) => ({
    t,
    x: Number((cropKeyPositionAt(base.keys, t) + cropKeyPositionAt(offsetKeys, t)).toFixed(2)),
    linear: true,
  }));
  const stablePath = compactGtaviCropPath({ keys, expression }, scan.duration, cuts, 1, (input.visibleCropWidth ?? input.cropWidth) * 0.72);
  return { path: stablePath, changed: true, faceSamples, spans: targets.spans.map(({ start, end }) => ({ start, end })) };
}

export type GameCharacterAnchorInput = {
  scan: ClipScan;
  cuts: CutMarks;
  base: CropPath;
  cropWidth: number;
  /** Width left visible after the gameplay crop is fitted into its output panel. */
  visibleCropWidth?: number;
  samples: GtaviPersonSample[];
  overlay?: Rect | null;
  chat?: Rect | null;
  showChat?: boolean;
  scope?: Span;
  /** «Seguir al personaje principal»: the persistent player outweighs the action camera. */
  focusCharacter?: boolean;
};

/** Stable people detections add a gentle subject anchor without replacing the action camera. */
function applyGameCharacterAnchors(input: GameCharacterAnchorInput, profile: "gtavi" | "streamer" | "vehicle", focusVehicle = false): { path: CropPath; changed: boolean; personSamples: number; spans: Span[] } {
  const { scan, cuts, base } = input;
  if (input.cropWidth <= 0 || !base.keys.length || !input.samples.length || input.showChat) {
    return { path: base, changed: false, personSamples: 0, spans: [] };
  }
  const scope = {
    start: clamp(input.scope?.start ?? 0, 0, scan.duration),
    end: clamp(input.scope?.end ?? scan.duration, 0, scan.duration),
  };
  if (scope.end - scope.start < 1.5) return { path: base, changed: false, personSamples: 0, spans: [] };

  const sourceWidth = scan.sourceWidth;
  const maxX = Math.max(0, sourceWidth - input.cropWidth);
  const visibleCropWidth = clamp(input.visibleCropWidth ?? input.cropWidth, 2, input.cropWidth);
  // GTAVI crops its wide game panel again before scaling it. Ordinary Kick already uses the final portrait crop.
  const visibleCropOffset = profile !== "streamer" ? Math.max(0, Math.floor((input.cropWidth - visibleCropWidth) / 4) * 2) : 0;
  const avoid = [input.overlay, ...(input.chat ? [input.chat] : [])].filter((rect): rect is Rect => Boolean(rect));
  let safeMin = 0;
  let safeMax = maxX;
  for (const rect of avoid) {
    if ((rect.x1 + rect.x2) / 2 < 0.5) {
      safeMin = Math.max(safeMin, Math.round(rect.x2 * sourceWidth - visibleCropOffset));
    } else {
      safeMax = Math.min(safeMax, Math.round(rect.x1 * sourceWidth - visibleCropOffset - visibleCropWidth));
    }
  }
  if (safeMin > safeMax) { safeMin = 0; safeMax = maxX; }

  const selected: Array<{ t: number; cx: number; score: number; confidence: number; scanIndex: number }> = [];
  let previous: { t: number; cx: number; cy: number; width: number; height: number; scanIndex: number } | null = null;
  for (const sample of input.samples) {
    if (sample.t < scope.start || sample.t > scope.end) continue;
    const scanIndex = Math.max(0, Math.min(scan.times.length - 1, Math.round(sample.t * scan.fps)));
    const candidates = sample.people.map((person) => {
      const box = { x1: person.cx - person.width / 2, x2: person.cx + person.width / 2, y1: person.cy - person.height / 2, y2: person.cy + person.height / 2 };
      const overlapsOverlay = overlaps(input.overlay, box, 0.012);
      const overlapsChat = input.chat && !input.showChat && overlaps(input.chat, box, 0.02);
      const verticalWeight = profile === "gtavi"
        ? 0.72 + 0.28 * clamp((person.cy - 0.2) / 0.55, 0, 1)
        : 0.9 + 0.1 * clamp((person.cy - 0.2) / 0.55, 0, 1);
      const objectSize = profile === "vehicle" ? Math.max(person.height, person.width * 0.72) : person.height;
      return { ...person, score: person.confidence * Math.pow(objectSize, 1.25) * verticalWeight, overlapsOverlay, overlapsChat };
    }).filter((person) => person.confidence >= (profile === "vehicle" ? 0.2 : 0.45)
      && person.height >= (profile === "gtavi" ? 0.1 : profile === "vehicle" ? 0.025 : 0.05)
      && person.height <= 0.8 && person.width >= (profile === "gtavi" ? 0.025 : profile === "vehicle" ? 0.025 : 0.015)
      && !person.overlapsOverlay && !person.overlapsChat)
      .sort((a, b) => b.score - a.score);
    if (!candidates.length) continue;

    let best = candidates[0];
    const prior = previous;
    const continuous = Boolean(prior && sample.t - prior.t <= 2.2 && !crossesCut(cuts, prior.scanIndex, scanIndex));
    if (prior && continuous) {
      const near = candidates.filter((person) => {
        const distance = Math.hypot(person.cx - prior.cx, person.cy - prior.cy);
        const expectedTravel = clamp((prior.width + person.width) * 0.8 + 0.06, 0.12, 0.3);
        return distance <= expectedTravel;
      })
        .sort((a, b) => {
          const distanceA = Math.hypot(a.cx - prior.cx, a.cy - prior.cy);
          const distanceB = Math.hypot(b.cx - prior.cx, b.cy - prior.cy);
          const sizeA = Math.exp(-Math.abs(Math.log(Math.max(0.01, a.height / prior.height))) * 0.7);
          const sizeB = Math.exp(-Math.abs(Math.log(Math.max(0.01, b.height / prior.height))) * 0.7);
          const scoreA = a.score * (0.55 + 0.3 * Math.exp(-distanceA / 0.18) + 0.15 * sizeA);
          const scoreB = b.score * (0.55 + 0.3 * Math.exp(-distanceB / 0.18) + 0.15 * sizeB);
          return scoreB - scoreA;
        })[0];
      if (near) best = near;
      // If the persistent player is briefly hidden, keep the action path for that sample instead of handing
      // the crop to a larger background NPC. The short gap is bridged by the stable path interpolation.
      else continue;
    } else if (candidates.length > 1 && candidates[0].score < candidates[1].score * 1.18
      && Math.abs(candidates[0].cx - candidates[1].cx) > 0.14) {
      continue;
    }
    const point = { t: sample.t, cx: best.cx, cy: best.cy, width: best.width, height: best.height, confidence: best.confidence, scanIndex };
    // YOLOX can shift an occluded GTA avatar toward its visible edge; that correction is specific to this game.
    const gtaAimCorrection = profile === "gtavi" ? Math.min(best.width * 0.45, 0.05) : 0;
    selected.push({ t: point.t, cx: point.cx + gtaAimCorrection, score: best.score, confidence: best.confidence, scanIndex });
    previous = point;
  }

  const spans: Array<{ start: number; end: number; points: typeof selected }> = [];
  let current: typeof selected = [];
  const close = () => {
    if (current.length >= 3 && current[current.length - 1].t - current[0].t >= 1.5) {
      spans.push({ start: current[0].t, end: current[current.length - 1].t, points: current });
    }
    current = [];
  };
  for (const point of selected) {
    const last = current[current.length - 1];
    if (last && (point.t - last.t > 2.2 || crossesCut(cuts, last.scanIndex, point.scanIndex))) close();
    current.push(point);
  }
  close();
  if (!spans.length) return { path: base, changed: false, personSamples: selected.length, spans: [] };

  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const anchors = spans.map((span) => {
    const points = span.points.map((point, index) => {
      const nearby = span.points.slice(Math.max(0, index - 1), Math.min(span.points.length, index + 2)).map((item) => item.cx);
      return { t: point.t, cx: median(nearby), confidence: point.confidence, scanIndex: point.scanIndex };
    });
    const offsets = points.map((point) => {
      const targetX = clamp(point.cx * sourceWidth - visibleCropOffset - visibleCropWidth / 2, safeMin, safeMax);
      const baselineX = cropKeyPositionAt(base.keys, point.t);
      // Keep the moving gameplay action in the composition while biasing it toward the persistent player.
      // Weak detections steer less; a reliable character can take priority without erasing the action context.
      const confidenceShare = clamp((point.confidence - 0.45) / 0.5, 0, 1);
      const characterWeight = profile === "gtavi" ? (input.focusCharacter ? 0.86 + confidenceShare * 0.1 : 0.58 + confidenceShare * 0.15)
        : profile === "vehicle" ? (focusVehicle ? 0.99 : 0.94)
        : 0.36 + confidenceShare * 0.2;
      const combinedTarget = baselineX + (targetX - baselineX) * characterWeight;
      const anchorStrength = profile === "gtavi" ? (input.focusCharacter ? 0.95 : 0.88) : profile === "vehicle" ? 0.96 : 0.68;
      return { t: point.t, x: (combinedTarget - baselineX) * anchorStrength, scanIndex: point.scanIndex };
    });
    return { ...span, offsets };
    }).filter((span) => span.offsets.some((point) => Math.abs(point.x) >= visibleCropWidth * 0.025));
  if (!anchors.length) return { path: base, changed: false, personSamples: selected.length, spans: [] };

  const smoothStep = (value: number) => { const x = clamp(value, 0, 1); return x * x * (3 - 2 * x); };
  const offsetAt = (time: number) => anchors.reduce((sum, span) => {
    const first = span.offsets[0];
    const last = span.offsets[span.offsets.length - 1];
    if (time < first.t) {
      const fadeStart = Math.max(span.start - 0.5, 0);
      return sum + first.x * smoothStep((time - fadeStart) / Math.max(0.05, first.t - fadeStart));
    }
    if (time > last.t) {
      const fadeEnd = Math.min(span.end + 0.9, scan.duration);
      return sum + last.x * (1 - smoothStep((time - last.t) / Math.max(0.05, fadeEnd - last.t)));
    }
    const right = span.offsets.findIndex((point) => point.t >= time);
    if (right <= 0) return sum + first.x;
    const left = span.offsets[right - 1];
    const next = span.offsets[right];
    const share = (time - left.t) / Math.max(0.001, next.t - left.t);
    return sum + left.x + (next.x - left.x) * share;
  }, 0);

  const times = [...new Set([
    0,
    scan.duration,
    ...base.keys.map((key) => key.t),
    ...anchors.flatMap((span) => [Math.max(0, span.start - 0.35), ...span.offsets.map((point) => point.t), Math.min(scan.duration, span.end + 0.5)]),
  ])].sort((a, b) => a - b);
  const keys = times.map((t) => ({
    t,
    x: Number(clamp(cropKeyPositionAt(base.keys, t) + offsetAt(t), safeMin, safeMax).toFixed(2)),
    ...(base.keys.find((key) => Math.abs(key.t - t) < 0.001)?.linear ? { linear: true } : {}),
  }));
  const stablePath = compactGtaviCropPath(
    { keys, expression: cropExpression(keys) },
    scan.duration,
    cuts,
    1,
    visibleCropWidth * (profile === "gtavi" ? 0.72 : profile === "vehicle" ? (focusVehicle ? 0.9 : 0.78) : 0.48),
  );
  return {
    path: stablePath,
    changed: true,
    personSamples: selected.length,
    spans: anchors.map(({ start, end }) => ({ start, end })),
  };
}

/** Keeps GTAVI's stronger character priority and crop-aware composition. */
export function applyGtaviCharacterAnchors(input: GameCharacterAnchorInput) {
  return applyGameCharacterAnchors(input, "gtavi");
}

/** Follows a stable game character gently in Kick: the action path and central composition remain primary. */
export function applyStreamerCharacterAnchors(input: GameCharacterAnchorInput) {
  return applyGameCharacterAnchors(input, "streamer");
}

/** Uses repeated local vehicle detections to keep the actual GTA gameplay subject centred instead of following unrelated screen motion. */
export function applyGtaviVehicleAnchors(input: GameCharacterAnchorInput & { focusVehicle?: boolean }) {
  const samples = input.samples.map((sample) => ({ t: sample.t, people: sample.vehicles ?? [] }));
  return applyGameCharacterAnchors({ ...input, samples }, "vehicle", input.focusVehicle === true);
}

type GtaviCaptionShot = Span & { game: Panel; gameKeys?: CropKey[]; gameZoom?: GtaviGameZoom | null };

/**
 * The part of a GTAVI game panel crop (`game`, source pixels) that ends up on screen, relative to the crop: the panel is
 * cut to the output panel's aspect ratio around its centre, then optionally zoomed towards the player. The render graph
 * and the caption planner both use it, so the subtitles avoid exactly what is shown.
 */
export function gtaviVisibleGameArea(game: Pick<Panel, "width" | "height">, panelHeight: number, zoom?: GtaviGameZoom | null) {
  const targetRatio = OUTPUT_WIDTH / panelHeight;
  let width = game.width;
  let height = game.height;
  if (game.width / game.height > targetRatio) width = Math.max(2, Math.floor((game.height * targetRatio) / 2) * 2);
  else if (game.width / game.height < targetRatio) height = Math.max(2, Math.floor((game.width / targetRatio) / 2) * 2);
  let x = Math.max(0, Math.floor((game.width - width) / 4) * 2);
  let y = Math.max(0, Math.floor((game.height - height) / 4) * 2);
  if (zoom && zoom.factor > 1) {
    const zoomedWidth = Math.max(2, Math.floor(width / zoom.factor / 2) * 2);
    const zoomedHeight = Math.max(2, Math.floor(height / zoom.factor / 2) * 2);
    x += Math.max(0, Math.floor((width - zoomedWidth) / 4) * 2);
    y += gtaviZoomTop(height, zoom);
    width = zoomedWidth;
    height = zoomedHeight;
  }
  return { x, y, width, height };
}

/**
 * Chooses one calm caption lane inside GTAVI's game panel. The lane stays fixed for the clip and avoids
 * detected in-game faces and moving action where possible; it never changes the crop or the clip selection.
 */
export function planGtaviCaptionY(
  scan: ClipScan | null,
  layout: { game: Panel; gameKeys?: CropKey[]; cameraShare?: number; shots?: GtaviCaptionShot[]; gameZoom?: GtaviGameZoom | null },
  captionSpans: Span[] = [],
) {
  const heights = streamerPanelHeights(layout.cameraShare);
  const fallback = Math.round(heights.camera + heights.game * 0.66);
  if (!scan?.times.length || scan.sourceWidth <= 0 || scan.sourceHeight <= 0) return fallback;

  const candidates = [0.15, 0.28, 0.41, 0.54, 0.67, 0.8];
  const bandHeight = Math.min(190, heights.game * 0.15);
  const motionRect = motionContentRect(scan.sourceWidth, scan.sourceHeight);
  const sampleStride = Math.max(1, Math.round(scan.fps * 0.5));
  const costs = candidates.map(() => 0);
  let samples = 0;
  const active = (time: number) => !captionSpans.length || captionSpans.some((span) => time >= span.start && time < span.end);

  for (let index = 0; index < scan.times.length; index += sampleStride) {
    const time = scan.times[index];
    if (!active(time)) continue;
    const shot = layout.shots?.find((item) => time >= item.start && time < item.end);
    const game = shot?.game ?? layout.game;
    const keys = shot?.gameKeys ?? layout.gameKeys;
    const gameX = keys?.length ? cropKeyPositionAt(keys, time) : game.x;
    const area = gtaviVisibleGameArea(game, heights.game, shot?.gameZoom ?? layout.gameZoom);
    const visibleWidth = area.width;
    const visibleHeight = area.height;
    const visibleX = gameX + area.x;
    const visibleY = game.y + area.y;
    const outputFaces = (scan.faces[index] ?? []).filter((face) => face.score >= 0.58).map((face) => {
      const box = sourceFace(face, scan);
      const left = (box.x1 * scan.sourceWidth - visibleX) / visibleWidth;
      const right = (box.x2 * scan.sourceWidth - visibleX) / visibleWidth;
      const top = heights.camera + ((box.y1 * scan.sourceHeight - visibleY) / visibleHeight) * heights.game;
      const bottom = heights.camera + ((box.y2 * scan.sourceHeight - visibleY) / visibleHeight) * heights.game;
      const horizontalShare = clamp((Math.min(0.94, right) - Math.max(0.06, left)) / 0.88, 0, 1);
      return { left, right, top, bottom, confidence: face.score, horizontalShare };
    }).filter((face) => face.horizontalShare > 0 && face.bottom > heights.camera && face.top < heights.camera + heights.game);

    const actionPoints = (scan.motion[index]?.actions ?? []).map((action) => {
      const sourceX = (motionRect.left + action.cx * motionRect.width) / MOTION_WIDTH * scan.sourceWidth;
      const sourceY = (motionRect.top + (action.cy ?? 0.5) * motionRect.height) / MOTION_HEIGHT * scan.sourceHeight;
      return {
        x: (sourceX - visibleX) / visibleWidth,
        y: heights.camera + ((sourceY - visibleY) / visibleHeight) * heights.game,
        weight: Math.min(1, action.energy / 900) * 0.3,
      };
    }).filter((action) => action.x > 0.06 && action.x < 0.94 && action.y >= heights.camera && action.y < heights.camera + heights.game);

    candidates.forEach((position, candidateIndex) => {
      const y = heights.camera + position * heights.game;
      const end = y + bandHeight;
      let cost = 0;
      for (const face of outputFaces) {
        const overlap = Math.max(0, Math.min(end, face.bottom) - Math.max(y, face.top));
        const share = overlap / Math.max(1, face.bottom - face.top);
        cost += share * face.horizontalShare * face.confidence * 2.2;
      }
      for (const action of actionPoints) {
        const distance = action.y < y ? y - action.y : action.y > end ? action.y - end : 0;
        cost += Math.max(0, 1 - distance / (heights.game * 0.18)) * action.weight;
      }
      costs[candidateIndex] += cost;
    });
    samples += 1;
  }

  if (!samples) return fallback;
  const best = costs.reduce((bestIndex, cost, index) => cost < costs[bestIndex] ? index : bestIndex, 0);
  return Math.round(heights.camera + candidates[best] * heights.game);
}
