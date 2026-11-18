// Balls and players in any sport, with the free YOLOX-S detector (OpenCV Zoo, Apache 2.0; installed with
// `npm run models:install:sports-detector`). Without the model file, sports tracking keeps using movement only.

import { existsSync } from "node:fs";
import { join } from "node:path";
import * as ort from "onnxruntime-node";
import { grabFrame } from "./frames";
import { looksLikeSportFrames } from "./auto-framing";

export const SPORTS_INPUT = 640;
const COCO_PERSON = 0;
const COCO_SPORTS_BALL = 32;
const COCO_GAME_VEHICLES = [2, 3, 4, 5, 6, 7, 8] as const;

/** A detected object in source fractions (0..1), with its confidence. */
export type SportsObject = { cx: number; cy: number; width: number; height: number; confidence: number };
export type SportsDetections = { balls: SportsObject[]; people: SportsObject[]; vehicles?: SportsObject[] };

let sessionPromise: Promise<ort.InferenceSession | null> | undefined;

export function getSportsDetector(): Promise<ort.InferenceSession | null> {
  sessionPromise ??= (async () => {
    const path = process.env.SPORTS_DETECTOR_MODEL_PATH || join(process.cwd(), "var", "models", "object_detection_yolox_2022nov.onnx");
    if (!existsSync(/* turbopackIgnore: true */ path)) return null;
    const threads = Number(process.env.VIDEO_DETECTOR_THREADS);
    return ort.InferenceSession.create(path, { logSeverityLevel: 3, intraOpNumThreads: Number.isInteger(threads) && threads >= 1 && threads <= 8 ? threads : 1, interOpNumThreads: 1, executionMode: "sequential" });
  })().catch((error: unknown) => {
    console.warn("Sports detector unavailable; following movement only", error instanceof Error ? error.message : String(error));
    return null;
  });
  return sessionPromise;
}

/** Size of the picture fed to the detector: the source shape scaled into 640 wide (then padded to 640x640). */
export function sportsFrameSize(sourceWidth: number, sourceHeight: number) {
  const scale = Math.min(SPORTS_INPUT / sourceWidth, SPORTS_INPUT / sourceHeight);
  return { width: Math.max(2, Math.round((sourceWidth * scale) / 2) * 2), height: Math.max(2, Math.round((sourceHeight * scale) / 2) * 2) };
}

/** The detector input: the frame at the top-left of a 640x640 grey (114) square, BGR, values 0..255, CHW. */
export function sportsTensorData(rgb: Uint8Array, width: number, height: number, into: Float32Array<ArrayBuffer> = new Float32Array(3 * SPORTS_INPUT * SPORTS_INPUT)) {
  const plane = SPORTS_INPUT * SPORTS_INPUT;
  into.fill(114);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = (y * width + x) * 3;
      const target = y * SPORTS_INPUT + x;
      into[target] = rgb[source + 2];
      into[plane + target] = rgb[source + 1];
      into[plane * 2 + target] = rgb[source];
    }
  }
  return into;
}

const iou = (a: SportsObject, b: SportsObject) => {
  const x1 = Math.max(a.cx - a.width / 2, b.cx - b.width / 2);
  const x2 = Math.min(a.cx + a.width / 2, b.cx + b.width / 2);
  const y1 = Math.max(a.cy - a.height / 2, b.cy - b.height / 2);
  const y2 = Math.min(a.cy + a.height / 2, b.cy + b.height / 2);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
};

/** Keeps the strongest of overlapping boxes. */
export function suppressOverlaps(objects: SportsObject[], limit = 0.45) {
  const kept: SportsObject[] = [];
  for (const candidate of [...objects].sort((a, b) => b.confidence - a.confidence)) {
    if (kept.every((other) => iou(candidate, other) < limit)) kept.push(candidate);
  }
  return kept;
}

/**
 * Reads the YOLOX output ([1, 8400, 85]: box on a grid of strides 8/16/32, objectness, 80 COCO classes) into balls
 * and people, in source fractions. `frame` is the size of the picture inside the 640x640 input.
 */
export function decodeSportsDetections(values: Float32Array | number[], rows: number, columns: number, frame: { width: number; height: number }, thresholds = { ball: 0.12, person: 0.35, vehicle: 0.2 }): SportsDetections {
  const balls: SportsObject[] = [];
  const people: SportsObject[] = [];
  const vehicles: SportsObject[] = [];
  let row = 0;
  for (const stride of [8, 16, 32]) {
    const side = SPORTS_INPUT / stride;
    for (let gy = 0; gy < side; gy += 1) {
      for (let gx = 0; gx < side; gx += 1, row += 1) {
        if (row >= rows) break;
        const at = row * columns;
        const objectness = values[at + 4];
        if (objectness < Math.min(thresholds.ball, thresholds.person, thresholds.vehicle)) continue;
        const ball = objectness * values[at + 5 + COCO_SPORTS_BALL];
        const person = objectness * values[at + 5 + COCO_PERSON];
        let vehicle = 0;
        for (const classId of COCO_GAME_VEHICLES) vehicle = Math.max(vehicle, objectness * values[at + 5 + classId]);
        if (ball < thresholds.ball && person < thresholds.person && vehicle < thresholds.vehicle) continue;
        const cx = (values[at] + gx) * stride;
        const cy = (values[at + 1] + gy) * stride;
        const width = Math.exp(values[at + 2]) * stride;
        const height = Math.exp(values[at + 3]) * stride;
        if (cx > frame.width || cy > frame.height) continue;
        const object = { cx: cx / frame.width, cy: cy / frame.height, width: width / frame.width, height: height / frame.height };
        if (ball >= thresholds.ball && ball >= person && ball >= vehicle) balls.push({ ...object, confidence: ball });
        else if (vehicle >= thresholds.vehicle && vehicle >= person) vehicles.push({ ...object, confidence: vehicle });
        else if (person >= thresholds.person) people.push({ ...object, confidence: person });
      }
    }
  }
  return {
    balls: suppressOverlaps(balls, 0.3).slice(0, 6),
    people: suppressOverlaps(people).slice(0, 30),
    vehicles: suppressOverlaps(vehicles).slice(0, 20),
  };
}

/** Runs the detector on one frame (RGB bytes of `frame` size). */
export async function detectSportsObjects(session: ort.InferenceSession, rgb: Uint8Array, frame: { width: number; height: number }, buffer?: Float32Array<ArrayBuffer>): Promise<SportsDetections> {
  const data = sportsTensorData(rgb, frame.width, frame.height, buffer);
  const output = (await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", data, [1, 3, SPORTS_INPUT, SPORTS_INPUT]) }))[session.outputNames[0]];
  return decodeSportsDetections(output.data as Float32Array, output.dims[1], output.dims[2], frame);
}

/**
 * "Automático", when the title and the colours do not settle it: four frames of the clip through the detector, and
 * whether they show a sport (several small players, a ball). False when the model is not installed.
 */
export async function sportSeenInFrames(sourcePath: string, start: number, duration: number, sourceWidth: number, sourceHeight: number) {
  if (process.env.CLIPS_SPORTS_DETECTOR === "false") return false;
  const session = await getSportsDetector();
  if (!session) return false;
  const frame = sportsFrameSize(sourceWidth, sourceHeight);
  const buffer = new Float32Array(3 * SPORTS_INPUT * SPORTS_INPUT);
  const found: SportsDetections[] = [];
  for (let index = 0; index < 4; index += 1) {
    const rgb = await grabFrame(sourcePath, start + duration * ((index + 0.5) / 4), frame).catch(() => null);
    if (rgb) found.push(await detectSportsObjects(session, new Uint8Array(rgb.buffer, rgb.byteOffset, rgb.byteLength), frame, buffer));
  }
  return looksLikeSportFrames(found);
}
