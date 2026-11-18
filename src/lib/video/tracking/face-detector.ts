// The face detector behind every face search (scan, review, covers, streamer layout…). Two models are supported:
//   - RFB-320 (Ultra-Light-Fast-Generic-Face-Detector, FACE_MODEL_PATH): the original one, 320x240, boxes only.
//   - YuNet (OpenCV Zoo, MIT; scripts/install-vision-models.mjs): finds small, turned and distant faces that RFB-320
//     misses, and gives five landmarks per face (eyes, nose tip, mouth corners).
// Both take the same letterboxed 320x240 RGB frame and return boxes as fractions of it, so callers do not change.

import * as ort from "onnxruntime-node";
import { DETECT_HEIGHT, DETECT_WIDTH, type FaceBox } from "@/lib/video/framing/geometry";
import { decodeFaces } from "@/lib/video/reframe";
import { toTensor } from "./frames";
import { runSession, usesYuNet } from "./models";

const STRIDES = [8, 16, 32] as const;

export const isYuNet = (session: ort.InferenceSession) => (session.outputNames ?? []).includes("cls_8") && (session.outputNames ?? []).includes("kps_8");

/** How much the 320x240 frame is enlarged for YuNet (its smallest anchor is 8 px): 2 finds faces down to ~5 px wide. */
function yunetScale() {
  const value = Number(process.env.YUNET_SCALE);
  return value === 1 || value === 2 ? value : 2;
}

/** The letterboxed RGB frame as YuNet's input: BGR, 0–255, enlarged `scale` times, height padded to a multiple of 32. */
export function yunetInput(frame: Uint8Array, scale: number) {
  const width = DETECT_WIDTH * scale;
  const height = Math.ceil((DETECT_HEIGHT * scale) / 32) * 32;
  const plane = width * height;
  const data = new Float32Array(plane * 3);
  // Bilinear sampling at pixel centres; the column mapping is the same on every row.
  const sample = (length: number, source: number) => {
    const low = new Int32Array(length);
    const high = new Int32Array(length);
    const weight = new Float32Array(length);
    for (let index = 0; index < length; index += 1) {
      const value = Math.min(source - 1, Math.max(0, (index + 0.5) / scale - 0.5));
      low[index] = Math.floor(value);
      high[index] = Math.min(source - 1, low[index] + 1);
      weight[index] = value - low[index];
    }
    return { low, high, weight };
  };
  const xs = sample(width, DETECT_WIDTH);
  const ys = sample(DETECT_HEIGHT * scale, DETECT_HEIGHT);
  for (let y = 0; y < DETECT_HEIGHT * scale; y += 1) {
    const top = ys.low[y] * DETECT_WIDTH * 3;
    const bottom = ys.high[y] * DETECT_WIDTH * 3;
    const wy = ys.weight[y];
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const left = xs.low[x] * 3;
      const right = xs.high[x] * 3;
      const wx = xs.weight[x];
      for (let channel = 0; channel < 3; channel += 1) {
        const upper = frame[top + left + channel] * (1 - wx) + frame[top + right + channel] * wx;
        const lower = frame[bottom + left + channel] * (1 - wx) + frame[bottom + right + channel] * wx;
        // RGB in, BGR out.
        data[(2 - channel) * plane + row + x] = upper * (1 - wy) + lower * wy;
      }
    }
  }
  return { tensor: new ort.Tensor("float32", data, [1, 3, height, width]), width, height };
}

/** YuNet's outputs as faces (fractions of the 320x240 frame) with their five landmarks, after non-maximum suppression. */
export function decodeYuNet(outputs: Record<string, { data: unknown }>, inputWidth: number, inputHeight: number, scale: number, threshold: number, iouLimit = 0.3): FaceBox[] {
  const found: FaceBox[] = [];
  const frameWidth = DETECT_WIDTH * scale;
  const frameHeight = DETECT_HEIGHT * scale;
  for (const stride of STRIDES) {
    const cls = outputs[`cls_${stride}`].data as Float32Array;
    const obj = outputs[`obj_${stride}`].data as Float32Array;
    const bbox = outputs[`bbox_${stride}`].data as Float32Array;
    const kps = outputs[`kps_${stride}`].data as Float32Array;
    const columns = inputWidth / stride;
    const rows = inputHeight / stride;
    for (let index = 0; index < rows * columns; index += 1) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[index])) * Math.min(1, Math.max(0, obj[index])));
      if (score < threshold) continue;
      const row = Math.floor(index / columns);
      const column = index % columns;
      const cx = (column + bbox[index * 4]) * stride;
      const cy = (row + bbox[index * 4 + 1]) * stride;
      const w = Math.exp(bbox[index * 4 + 2]) * stride;
      const h = Math.exp(bbox[index * 4 + 3]) * stride;
      const landmarks: number[] = [];
      for (let point = 0; point < 5; point += 1) {
        landmarks.push(((column + kps[index * 10 + point * 2]) * stride) / frameWidth, ((row + kps[index * 10 + point * 2 + 1]) * stride) / frameHeight);
      }
      found.push({
        x1: Math.max(0, (cx - w / 2) / frameWidth), y1: Math.max(0, (cy - h / 2) / frameHeight),
        x2: Math.min(1, (cx + w / 2) / frameWidth), y2: Math.min(1, (cy + h / 2) / frameHeight),
        score, landmarks,
      });
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept: FaceBox[] = [];
  const overlap = (a: FaceBox, b: FaceBox) => {
    const width = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const height = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = width * height;
    const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return union > 0 ? inter / union : 0;
  };
  for (const box of found) if (kept.every((other) => overlap(box, other) < iouLimit)) kept.push(box);
  return kept;
}

/**
 * YuNet's score on RFB-320's scale. The whole pipeline is tuned on RFB-320 scores (0.6 to keep a face, 0.67 for a
 * stable one, 0.8 for a clear one); YuNet keeps real faces in profile from 0.5, checked by eye on two clips. So YuNet's
 * 0.5..1 becomes 0.6..1 and every threshold downstream keeps its meaning.
 */
export function yunetScoreOnRfbScale(score: number) {
  return 0.6 + (score - 0.5) * 0.8;
}

/** Faces in a letterboxed 320x240 RGB frame, whichever detector is installed. `threshold` is on RFB-320's scale. */
export async function detectFaces(detector: ort.InferenceSession, frame: Uint8Array, threshold = 0.7): Promise<FaceBox[]> {
  if (!isYuNet(detector)) {
    const output = await detector.run({ [detector.inputNames[0]]: toTensor(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength)) });
    return decodeFaces(output.scores.data as Float32Array, output.boxes.data as Float32Array, threshold);
  }
  const scale = yunetScale();
  const input = yunetInput(frame, scale);
  const output = await runSession(detector, { [detector.inputNames[0]]: input.tensor });
  // Decoded with a low floor, then judged on RFB-320's scale like every other caller.
  return decodeYuNet(output, input.width, input.height, scale, 0.3)
    .map((face) => ({ ...face, score: yunetScoreOnRfbScale(face.score) }))
    .filter((face) => face.score >= threshold);
}

/** Part of the scan cache key, so scans made with different detectors are never mixed ("" for RFB-320, as before). */
export const faceDetectorTag = () => (usesYuNet() ? `-yunet${yunetScale()}` : "");
