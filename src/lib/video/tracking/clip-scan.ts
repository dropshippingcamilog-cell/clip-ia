// One look at a clip, shared by every framing decision.
//
// The clip is decoded once at 8 frames per second. From that single pass come: the faces and how much each mouth
// moves (who talks), the camera cuts, where things move on screen (action, gameplay), which parts of the picture are
// fixed overlays (webcam, chat), and the rhythm of the voice. Choosing the mode, following the speaker, the streamer
// layout and the game camera all work from this scan instead of reading the video again.

import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { currentSignal } from "@/lib/cancellation";
import { ffmpegBinary, ffmpegResourceArgs } from "@/lib/video/ffmpeg";
import { DETECT_HEIGHT, DETECT_WIDTH, mouthActivity, toSourceX, toSourceY, type FaceBox, type FaceObservation } from "@/lib/video/reframe";
import { lipMotion, type SyncBox } from "@/lib/video/framing/av-sync";
import { measureSceneColors, type SceneColors } from "@/lib/video/framing/sports-play";
import { analyseFrames, faceAppearance, MAX_ANALYSIS_SECONDS, meanDifference, SAMPLES_PER_SECOND, sharpness, toGray, videoSize } from "./frames";
import { getDetector } from "./models";
import { estimateCameraShift, findMovingActions } from "./motion";
import { MOTION_HEIGHT, MOTION_TILE, MOTION_WIDTH, motionContentRect, type MotionAction } from "./object-tracking";
import { addFacesFromHalves, halvesFrameSize, usesHalves } from "./wide-shot-faces";
import { captionFrameSignal, summarizeEmbeddedCaptionSignals, type CaptionFrameSignal, type EmbeddedCaptionEvidence } from "../caption-overlay";
import { detectFaces, faceDetectorTag } from "./face-detector";
import { detectShotCuts, usesTransNet } from "./shot-cuts";

/** A face in one sample: detector box (letterboxed 320x240 fractions), mouth movement, and lip movement for the voice match. */
export type ScanFace = FaceObservation & {
  appearance: number[];
  lips: number | null;
  /** Detail of the face (how sharp it is) and of its eye band against its lower face (open eyes): what a good cover needs. */
  sharp?: number;
  eyes?: number;
};
/** Camera movement and moving regions between this sample and the previous one (160x120 grey picture). */
export type ScanMotion = { dx: number; dy: number; difference: number; actions: MotionAction[] };
/** Per tile of the 160x120 picture over the whole clip: brightness steadiness, detail and change (overlays, chat, black bars). */
export type TileStats = { columns: number; rows: number; tile: number; frames: number; meanLuma: number[]; lumaStd: number[]; edges: number[]; change: number[] };

export type ClipScan = {
  sourceWidth: number;
  sourceHeight: number;
  duration: number;
  fps: number;
  times: number[];
  sceneCuts: number[];
  /** Whole-picture changes between samples (cuts the scene detector may have missed). */
  jumps: boolean[];
  /** Raw detections per sample (not yet filtered for stability). Empty arrays when faces were not scanned. */
  faces: ScanFace[][];
  motion: ScanMotion[];
  tiles: TileStats;
  /** Voice loudness per sample (speech band), or null when the clip has no usable audio. */
  voice: number[] | null;
  /** The small faces of wide shots were looked for in the two halves of a sharper copy. */
  wideShotFaces: boolean;
  /** Faces were looked for (false for motion-only scans). */
  withFaces: boolean;
  /** Colours of the picture (grass, court…), to tell a sport from the picture. */
  colors: SceneColors;
  /** Conservative visual evidence of changing subtitle-like text already present in the source. */
  embeddedCaptions?: EmbeddedCaptionEvidence;
};

/** Reliable scene-mode camera shifts normalized for the 320x240 detector coordinate space. */
export function cameraMotionForFaceTracking(scan: Pick<ClipScan, "motion" | "jumps">, cuts: Array<number | null | undefined>, allowUnmarkedJumpMotion = false) {
  return scan.motion.map((motion, index) => {
    const displacement = Math.abs(motion.dx) + Math.abs(motion.dy);
    // The motion map is 160x120. Exclude cuts, uncertain estimates and implausible offsets. Other modes also
    // exclude every raw jump; Escena movida can retain a jump only after its scene-specific cut check rejects it.
    if (cuts[index] != null || (!allowUnmarkedJumpMotion && scan.jumps[index]) || motion.difference > 30 || displacement < 1 || displacement > 24) return null;
    return { dx: motion.dx / 160, dy: motion.dy / 120 };
  });
}

const LIPS_WIDTH = 640;

/** Speech-band loudness of the clip, one value per sample (1/fps s), from the audio decoded once at 16 kHz. */
export async function measureVoiceEnvelope(sourcePath: string, start: number, duration: number, fps: number): Promise<number[] | null> {
  const rate = 16000;
  const perSample = Math.round(rate / fps);
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-nostdin", "-hide_banner", "-loglevel", "error", ...ffmpegResourceArgs(), "-ss", start.toFixed(3), "-t", Math.min(duration, MAX_ANALYSIS_SECONDS).toFixed(3), "-i", sourcePath,
      "-vn", "-sn", "-ac", "1", "-ar", String(rate), "-af", "highpass=f=200,lowpass=f=3400", "-f", "s16le", "pipe:1"], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const signal = currentSignal();
    const stop = () => child.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const envelope: number[] = [];
    let sum = 0;
    let count = 0;
    let carry: Buffer | null = null;
    child.stdout.on("data", (chunk: Buffer) => {
      const data: Buffer = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = data.length - (data.length % 2);
      carry = usable < data.length ? data.subarray(usable) : null;
      for (let offset = 0; offset < usable; offset += 2) {
        const sample = data.readInt16LE(offset) / 32768;
        sum += sample * sample;
        count += 1;
        if (count === perSample) { envelope.push(Math.sqrt(sum / count)); sum = 0; count = 0; }
      }
    });
    child.once("error", () => resolve(null));
    child.once("close", () => {
      signal?.removeEventListener("abort", stop);
      resolve(envelope.length >= fps ? envelope : null);
    });
  });
}

/** 2×2 average of the 320x240 grey picture: the 160x120 picture the motion tracker works on (same letterbox). */
export function halveGray(gray: Uint8Array) {
  const out = new Uint8Array(MOTION_WIDTH * MOTION_HEIGHT);
  for (let y = 0; y < MOTION_HEIGHT; y += 1) {
    const row = y * 2 * DETECT_WIDTH;
    for (let x = 0; x < MOTION_WIDTH; x += 1) {
      const at = row + x * 2;
      out[y * MOTION_WIDTH + x] = (gray[at] + gray[at + 1] + gray[at + DETECT_WIDTH] + gray[at + DETECT_WIDTH + 1] + 2) >> 2;
    }
  }
  return out;
}

/** Accumulates per-tile measures of the 160x120 picture over the clip. */
export function createTileAccumulator() {
  const columns = Math.ceil(MOTION_WIDTH / MOTION_TILE);
  const rows = Math.ceil(MOTION_HEIGHT / MOTION_TILE);
  const tiles = columns * rows;
  const lumaSum = new Float64Array(tiles);
  const lumaSquares = new Float64Array(tiles);
  const edgeSum = new Float64Array(tiles);
  const changeSum = new Float64Array(tiles);
  let frames = 0;
  let previous: Uint8Array | null = null;
  return {
    add(gray: Uint8Array) {
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          let luma = 0;
          let edges = 0;
          let change = 0;
          let count = 0;
          for (let y = row * MOTION_TILE; y < Math.min(MOTION_HEIGHT - 1, (row + 1) * MOTION_TILE); y += 1) {
            for (let x = column * MOTION_TILE; x < Math.min(MOTION_WIDTH - 1, (column + 1) * MOTION_TILE); x += 1) {
              const at = y * MOTION_WIDTH + x;
              luma += gray[at];
              edges += Math.abs(gray[at] - gray[at + 1]) + Math.abs(gray[at] - gray[at + MOTION_WIDTH]);
              if (previous) change += Math.abs(gray[at] - previous[at]);
              count += 1;
            }
          }
          if (!count) continue;
          const tile = row * columns + column;
          const mean = luma / count;
          lumaSum[tile] += mean;
          lumaSquares[tile] += mean * mean;
          edgeSum[tile] += edges / count;
          if (previous) changeSum[tile] += change / count;
        }
      }
      previous = gray;
      frames += 1;
    },
    result(): TileStats {
      const meanLuma = Array.from(lumaSum, (value) => (frames ? value / frames : 0));
      return {
        columns, rows, tile: MOTION_TILE, frames,
        meanLuma,
        lumaStd: Array.from(lumaSquares, (value, tile) => (frames ? Math.sqrt(Math.max(0, value / frames - meanLuma[tile] ** 2)) : 0)),
        edges: Array.from(edgeSum, (value) => (frames ? value / frames : 0)),
        change: Array.from(changeSum, (value) => (frames > 1 ? value / (frames - 1) : 0)),
      };
    },
  };
}

/**
 * What the cover picker needs to know about a face, measured on the same grey 320x240 picture the covers always used:
 * the sharpness of the face and the detail of the eye band against the lower face (open eyes have more). Only for
 * faces the cover picker would consider (score 0.7 or more).
 */
function coverLook(gray: Uint8Array, face: { x1: number; y1: number; x2: number; y2: number; score: number }): { sharp?: number; eyes?: number } {
  if (face.score < 0.7) return {};
  const x1 = face.x1 * DETECT_WIDTH;
  const x2 = face.x2 * DETECT_WIDTH;
  const y1 = face.y1 * DETECT_HEIGHT;
  const y2 = face.y2 * DETECT_HEIGHT;
  const faceWidth = x2 - x1;
  const faceHeight = y2 - y1;
  const eyeBand = sharpness(gray, x1 + faceWidth * 0.15, y1 + faceHeight * 0.25, x2 - faceWidth * 0.15, y1 + faceHeight * 0.5);
  const lowerFace = sharpness(gray, x1 + faceWidth * 0.15, y1 + faceHeight * 0.55, x2 - faceWidth * 0.15, y1 + faceHeight * 0.85);
  return { sharp: sharpness(gray, x1, y1, x2, y2), eyes: eyeBand / Math.max(1, lowerFace) };
}

/** Face box in source fractions, from a detector box. */
const sourceBox = (face: { x1: number; y1: number; x2: number; y2: number }, width: number, height: number): SyncBox => ({
  x1: toSourceX(face.x1, width, height), y1: toSourceY(face.y1, width, height), x2: toSourceX(face.x2, width, height), y2: toSourceY(face.y2, width, height),
});

/**
 * Scans a clip once. `faces: false` skips the face detector (motion-only uses); `voice: false` skips the audio.
 * `wideShotFaces` also looks for small faces in two halves of a sharper copy (slower, on request).
 */
export async function scanClip(sourcePath: string, start: number, end: number, options: {
  faces?: boolean;
  voice?: boolean;
  wideShotFaces?: boolean;
  /** Limit the sharper two-half detector pass to selected 8 fps sample indices. */
  halfFaceScanFrames?: readonly number[];
  /** Prefer a clearly stronger half-frame match when recovering a speaker's profile. */
  preferSharperFaces?: boolean;
  /** Reuse a compatible base scan so the recovery pass does not rerun the whole-frame face detector. */
  baseScan?: ClipScan;
  onProgress?: (fraction: number) => void;
} = {}): Promise<ClipScan | null> {
  const wantFaces = options.faces !== false;
  const detector = wantFaces ? await getDetector() : null;
  if (wantFaces && !detector) return null;
  const { width, height } = await videoSize(sourcePath);
  const duration = Math.max(0, end - start);
  if (!duration) return null;
  const fps = SAMPLES_PER_SECOND;
  const reusableBase = options.baseScan?.withFaces
    && options.baseScan.sourceWidth === width
    && options.baseScan.sourceHeight === height
    && options.baseScan.faces.length === options.baseScan.times.length
    && options.baseScan.times.length > 0
    && Math.abs(options.baseScan.duration - duration) <= 1 / fps
    ? options.baseScan
    : null;
  const halves = detector && options.wideShotFaces && usesHalves(width, height) ? halvesFrameSize(width, height) : null;
  const selectedHalfFrames = options.halfFaceScanFrames ? new Set(options.halfFaceScanFrames) : null;
  // The sharper grey copy gives the voice match four times more pixels around each mouth.
  const lipsSize = halves ?? { width: Math.min(LIPS_WIDTH, width - (width % 2)), height: Math.max(2, Math.round((Math.min(LIPS_WIDTH, width) * height) / width / 2) * 2) };
  const rect = motionContentRect(width, height);
  const faces: ScanFace[][] = [];
  const motion: ScanMotion[] = [];
  const jumps: boolean[] = [];
  const tiles = createTileAccumulator();
  let previousGray: Uint8Array | null = null;
  let previousSmall: Uint8Array | null = null;
  let previousLips: Uint8Array | null = null;
  let previousFaces: ScanFace[] = [];
  let pending: Buffer | null = null;
  // One colour frame every two seconds (at most 30) for the venue colours.
  const colorFrames: Uint8Array[] = [];
  const captionSignals: CaptionFrameSignal[] = [];
  let frameCount = 0;

  const handle = async (frame: Buffer, sharp: Buffer | null) => {
    const sampleIndex = frameCount++;
    if (sampleIndex % (fps * 2) === 0 && colorFrames.length < 30) colorFrames.push(Uint8Array.from(frame));
    captionSignals.push(captionFrameSignal(frame, width, height));
    const gray = toGray(frame);
    const small = halveGray(gray);
    tiles.add(small);
    const cut = !previousGray || meanDifference(previousGray, gray) > 28;
    jumps.push(Boolean(previousGray) && cut);
    if (previousSmall) {
      const shift = estimateCameraShift(previousSmall, small, rect);
      motion.push({ dx: shift.dx, dy: shift.dy, difference: shift.difference, actions: shift.difference >= 48 ? [] : findMovingActions(previousSmall, small, rect, shift.dx, shift.dy) });
    } else motion.push({ dx: 0, dy: 0, difference: 0, actions: [] });
    // Lips are compared on the sharper grey copy (when there is one).
    const lipsGray = sharp ? (halves ? rgbToGray(sharp) : new Uint8Array(sharp.buffer, sharp.byteOffset, sharp.byteLength)) : null;
    if (detector) {
      const baseFaces = reusableBase?.faces[sampleIndex];
      let whole: FaceBox[];
      if (baseFaces) whole = baseFaces;
      else {
        // A moderate threshold recovers turned or small faces; a stability filter later rejects isolated false detections.
        whole = await detectFaces(detector, frame, 0.6);
      }
      const scanHalves = sharp && halves && (!selectedHalfFrames || selectedHalfFrames.has(sampleIndex));
      const found = scanHalves
        ? await addFacesFromHalves(detector, whole, sharp, halves.width, halves.height, width, height, 0.6, { preferSharperMatch: options.preferSharperFaces })
        : whole;
      faces.push(found.map((face) => {
        const reused = baseFaces?.find((candidate) => candidate === face);
        if (reused) return reused;
        const faceWidth = face.x2 - face.x1;
        const cx = (face.x1 + face.x2) / 2;
        const cy = (face.y1 + face.y2) / 2;
        const matched = previousFaces
          .map((candidate) => {
            const candidateWidth = candidate.x2 - candidate.x1;
            return { candidate, sizeRatio: Math.min(faceWidth, candidateWidth) / Math.max(faceWidth, candidateWidth), distance: Math.hypot(cx - (candidate.x1 + candidate.x2) / 2, (cy - (candidate.y1 + candidate.y2) / 2) * 0.75) };
          })
          .filter((match) => match.sizeRatio >= 0.42 && match.distance <= 0.16)
          .sort((a, b) => a.distance - b.distance)[0]?.candidate;
        const comparable = !cut && previousGray && matched;
        return {
          ...face,
          appearance: faceAppearance(frame, face),
          activity: comparable ? mouthActivity(previousGray!, gray, face, matched) : 0,
          lips: comparable && lipsGray && previousLips ? lipMotion(previousLips, lipsGray, lipsSize.width, lipsSize.height, sourceBox(face, width, height), sourceBox(matched, width, height)) : null,
          ...coverLook(gray, face),
        };
      }));
      previousFaces = faces[faces.length - 1];
    } else faces.push([]);
    previousGray = gray;
    previousSmall = small;
    previousLips = lipsGray;
  };

  const voicePromise = options.voice === false ? Promise.resolve(null) : measureVoiceEnvelope(sourcePath, start, duration, fps).catch(() => null);
  // TransNetV2 cuts (lib/video/tracking/shot-cuts) replace FFmpeg's scene score when the model is installed.
  const shotCutsPromise = detectShotCuts(sourcePath, start, Math.min(duration, MAX_ANALYSIS_SECONDS)).catch(() => null);
  const ffmpegCuts = await analyseFrames(sourcePath, start, duration, detector ? async (frame) => { pending = frame; } : (frame) => handle(frame, null), {
    onProgress: options.onProgress,
    ...(detector ? {
      // The sharper copy arrives right after its low-resolution frame, so both are analysed together.
      secondary: {
        width: lipsSize.width,
        height: lipsSize.height,
        pixelFormat: halves ? "rgb24" as const : "gray" as const,
        onFrame: async (sharp: Buffer) => { if (pending) await handle(pending, sharp); pending = null; },
      },
    } : {}),
  });
  const voice = await voicePromise;
  const sceneCuts = (await shotCutsPromise) ?? ffmpegCuts;
  const times = faces.map((_, index) => index / fps);
  return {
    sourceWidth: width, sourceHeight: height, duration, fps, times, sceneCuts, jumps, faces, motion,
    tiles: tiles.result(),
    voice: voice ? times.map((_, index) => voice[Math.min(voice.length - 1, Math.max(0, index - 1))] ?? 0) : null,
    wideShotFaces: Boolean(halves && (!selectedHalfFrames || selectedHalfFrames.size > 0)),
    withFaces: Boolean(detector),
    colors: measureSceneColors(colorFrames),
    embeddedCaptions: summarizeEmbeddedCaptionSignals(captionSignals, 1 / fps),
  };
}

/** A light, two-frame-per-second subtitle-area scan used when captions are on but no tracker scan was needed. */
export async function scanEmbeddedCaptions(sourcePath: string, start: number, end: number): Promise<EmbeddedCaptionEvidence | null> {
  const { width, height } = await videoSize(sourcePath);
  const duration = Math.max(0, end - start);
  if (!duration) return null;
  const signals: CaptionFrameSignal[] = [];
  const fps = 2;
  await analyseFrames(sourcePath, start, duration, async (frame) => {
    signals.push(captionFrameSignal(frame, width, height));
  }, { width: DETECT_WIDTH, height: DETECT_HEIGHT, fps });
  return summarizeEmbeddedCaptionSignals(signals, 1 / fps);
}

function rgbToGray(rgb: Buffer) {
  const gray = new Uint8Array(rgb.length / 3);
  for (let index = 0; index < gray.length; index += 1) gray[index] = (rgb[index * 3] * 77 + rgb[index * 3 + 1] * 150 + rgb[index * 3 + 2] * 29) >> 8;
  return gray;
}

/** Sample marks of camera cuts: the exact cut time on the first sample of each new shot (scene detector + big jumps). */
export function scanCutMarks(scan: Pick<ClipScan, "times" | "sceneCuts" | "jumps" | "fps">) {
  const halfInterval = 0.5 / scan.fps;
  const cuts: Array<number | null> = scan.times.map(() => null);
  for (const cut of scan.sceneCuts) {
    const index = scan.times.findIndex((time) => time >= cut - halfInterval);
    if (index > 0) cuts[index] = cut;
  }
  // Scene detection can miss a cut even when it finds others: big whole-picture changes count as cuts too.
  scan.jumps.forEach((jump, index) => {
    if (!jump || index === 0) return;
    const nearSceneCut = cuts[index - 1] != null || cuts[index] != null || cuts[index + 1] != null;
    if (!nearSceneCut) cuts[index] = Math.max(0, scan.times[index] - halfInterval);
  });
  return cuts;
}

/**
 * Cut marks for Seguir hablante · Escena movida. FFmpeg scene scores are kept as hard boundaries. A raw
 * whole-frame difference is only promoted when the motion-compensated comparison also fails; coherent camera
 * pans are therefore allowed to continue through the shot instead of resetting the crop on every sample.
 * `scanCutMarks` remains unchanged for every other mode.
 */
export function sceneCutMarks(scan: Pick<ClipScan, "times" | "sceneCuts" | "jumps" | "fps" | "motion">) {
  const cuts = scanCutMarks({ ...scan, jumps: scan.jumps.map(() => false) });
  const halfInterval = 0.5 / scan.fps;
  const reliablePan = (index: number) => {
    const motion = scan.motion[index];
    if (!motion) return false;
    const displacement = Math.abs(motion.dx) + Math.abs(motion.dy);
    return motion.difference <= 30 && displacement >= 1 && displacement <= 24;
  };
  const panContinuesAcross = (index: number) => {
    const current = scan.motion[index];
    if (!current) return false;
    const currentMagnitude = Math.hypot(current.dx, current.dy);
    if (currentMagnitude < 2) return false;
    return [index - 1, index + 1].some((neighborIndex) => {
      if (neighborIndex < 0 || neighborIndex >= scan.motion.length || !scan.jumps[neighborIndex] || !reliablePan(neighborIndex)) return false;
      const neighbor = scan.motion[neighborIndex];
      const neighborMagnitude = Math.hypot(neighbor.dx, neighbor.dy);
      const alignment = (current.dx * neighbor.dx + current.dy * neighbor.dy) / (currentMagnitude * neighborMagnitude);
      return alignment >= 0.65;
    });
  };

  scan.jumps.forEach((jump, index) => {
    if (!jump || index === 0) return;
    const nearKnownCut = cuts[index - 1] != null || cuts[index] != null || cuts[index + 1] != null;
    if (nearKnownCut) return;
    // The raw jump threshold is intentionally insufficient on its own: moving handheld footage often exceeds it.
    const motion = scan.motion[index];
    if (!motion || motion.difference <= 30 || panContinuesAcross(index)) return;
    cuts[index] = Math.max(0, scan.times[index] - halfInterval);
  });
  return cuts;
}


/** Bump when the scan changes shape or meaning: older saved scans are then ignored. */
const SCAN_CACHE_VERSION = 3;
const SCAN_CACHE_DAYS = 7;
const scanCacheDirectory = () => join(process.cwd(), "var", "cache", "scans");

/**
 * The clip's scan, saved on disk for a week: «Volver a renderizar», «Probar otro encuadre» and a second opinion of the
 * same clip reuse it instead of reading the video again. `assetId` names the source video (a UUID).
 */
export async function cachedClipScan(assetId: string, sourcePath: string, start: number, end: number, options: { wideShotFaces?: boolean; onProgress?: (fraction: number) => void } = {}): Promise<ClipScan | null> {
  const file = scanCacheFile(assetId, start, end, options.wideShotFaces === true);
  const stored = await readCachedClipScan(assetId, start, end, options.wideShotFaces === true);
  if (stored) {
    options.onProgress?.(1);
    return stored;
  }
  const scan = await scanClip(sourcePath, start, end, { wideShotFaces: options.wideShotFaces, onProgress: options.onProgress });
  if (scan && file) {
    await mkdir(scanCacheDirectory(), { recursive: true }).then(() => writeFile(file, JSON.stringify(scan), "utf8")).catch(() => undefined);
    void pruneScanCache();
  }
  return scan;
}

function scanCacheFile(assetId: string, start: number, end: number, wide: boolean) {
  if (!/^[0-9a-f-]{36}$/i.test(assetId)) return null;
  return join(scanCacheDirectory(), `${assetId}-${start.toFixed(3)}-${end.toFixed(3)}-${wide ? "wide" : "plain"}${faceDetectorTag()}${usesTransNet() ? "-tn" : ""}-v${SCAN_CACHE_VERSION}.json`);
}

/** The saved scan of a clip, or null when there is none (never made, older than a week, or an older version). */
export async function readCachedClipScan(assetId: string, start: number, end: number, wide: boolean): Promise<ClipScan | null> {
  const file = scanCacheFile(assetId, start, end, wide);
  if (!file) return null;
  const stored = await readFile(file, "utf8").then((text) => JSON.parse(text) as ClipScan).catch(() => null);
  return stored?.withFaces && Array.isArray(stored.times) && stored.times.length ? stored : null;
}

/** Saved scans older than a week are deleted (their clips are rendered by then, or the video is gone). */
async function pruneScanCache() {
  const directory = scanCacheDirectory();
  const limit = Date.now() - SCAN_CACHE_DAYS * 24 * 3600 * 1000;
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(directory, name);
    const info = await stat(path).catch(() => null);
    if (info && info.mtimeMs < limit) await unlink(path).catch(() => undefined);
  }
}
