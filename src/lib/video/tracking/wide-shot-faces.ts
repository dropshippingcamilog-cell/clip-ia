// Small faces in wide shots. The face detector sees the picture at 320x240, so in a wide shot of three people each
// face is only a few pixels and can be missed. Looking at two overlapping halves of a sharper copy doubles the scale.
// Measured on local 1920x1080 videos: about 10 % more faces, gained in one frame of every five.

import type * as ort from "onnxruntime-node";
import { DETECT_HEIGHT, DETECT_WIDTH, toDetectorX, toDetectorY, toSourceX, toSourceY, type FaceBox } from "@/lib/video/reframe";
import { detectFaces } from "./face-detector";

const HALF_FRACTION = 0.55;
const HALF_OFFSETS = [0, 1 - HALF_FRACTION];
const HALVES_WIDTH = 640;

/** Only landscape pictures are split; a vertical or square picture already reaches the detector at a useful scale. */
export function usesHalves(sourceWidth: number, sourceHeight: number) {
  return sourceWidth / sourceHeight >= 1.5;
}

/** Size of the sharper copy: 640 px wide with the source's shape. */
export function halvesFrameSize(sourceWidth: number, sourceHeight: number) {
  return { width: HALVES_WIDTH, height: Math.max(2, Math.round((HALVES_WIDTH * sourceHeight) / sourceWidth / 2) * 2) };
}

/** Puts a vertical strip of an RGB frame into the detector input, scaled to fit and centred on black like FFmpeg's pad. */
export function letterboxStrip(source: Buffer, width: number, height: number, left: number, stripWidth: number) {
  const scale = Math.min(DETECT_WIDTH / stripWidth, DETECT_HEIGHT / height);
  const padX = (DETECT_WIDTH - stripWidth * scale) / 2;
  const padY = (DETECT_HEIGHT - height * scale) / 2;
  const out = Buffer.alloc(DETECT_WIDTH * DETECT_HEIGHT * 3);
  for (let y = 0; y < DETECT_HEIGHT; y += 1) {
    const sy = (y + 0.5 - padY) / scale - 0.5;
    if (sy < -0.5 || sy > height - 0.5) continue;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < DETECT_WIDTH; x += 1) {
      const sx = (x + 0.5 - padX) / scale - 0.5;
      if (sx < -0.5 || sx > stripWidth - 0.5) continue;
      const x0 = Math.max(0, Math.min(stripWidth - 1, Math.floor(sx)));
      const x1 = Math.min(stripWidth - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const target = (y * DETECT_WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        const at = (row: number, column: number) => source[(row * width + left + column) * 3 + channel];
        const top = at(y0, x0) * (1 - fx) + at(y0, x1) * fx;
        const bottom = at(y1, x0) * (1 - fx) + at(y1, x1) * fx;
        out[target + channel] = Math.round(top * (1 - fy) + bottom * fy);
      }
    }
  }
  return out;
}

/**
 * The faces found in the whole picture plus those that only show up in a half, in whole-picture detector
 * coordinates. A face already found (its centre inside a known box) is not added twice.
 */
export async function addFacesFromHalves(
  detector: ort.InferenceSession,
  whole: FaceBox[],
  sharp: Buffer,
  sharpWidth: number,
  sharpHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  threshold: number,
  options: { preferSharperMatch?: boolean } = {},
) {
  const faces = [...whole];
  const stripWidth = Math.round(sharpWidth * HALF_FRACTION);
  for (const offset of HALF_OFFSETS) {
    const left = Math.min(sharpWidth - stripWidth, Math.round(sharpWidth * offset));
    const input = letterboxStrip(sharp, sharpWidth, sharpHeight, left, stripWidth);
    for (const face of await detectFaces(detector, input, threshold)) {
      const toWhole = (x: number, y: number) => ({
        x: toDetectorX((left + toSourceX(x, stripWidth, sharpHeight) * stripWidth) / sharpWidth, sourceWidth, sourceHeight),
        y: toDetectorY(toSourceY(y, stripWidth, sharpHeight), sourceWidth, sourceHeight),
      });
      const a = toWhole(face.x1, face.y1);
      const b = toWhole(face.x2, face.y2);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const landmarks = face.landmarks?.flatMap((value, index, all) => {
        if (index % 2) return [];
        const point = toWhole(value, all[index + 1]);
        return [point.x, point.y];
      });
      const candidate = { x1: a.x, y1: a.y, x2: b.x, y2: b.y, score: face.score, ...(landmarks ? { landmarks } : {}) };
      if (options.preferSharperMatch) {
        const candidateArea = Math.max(1e-6, (candidate.x2 - candidate.x1) * (candidate.y2 - candidate.y1));
        const duplicate = faces.findIndex((known) => {
          const intersectionWidth = Math.max(0, Math.min(known.x2, candidate.x2) - Math.max(known.x1, candidate.x1));
          const intersectionHeight = Math.max(0, Math.min(known.y2, candidate.y2) - Math.max(known.y1, candidate.y1));
          const intersection = intersectionWidth * intersectionHeight;
          const knownArea = Math.max(1e-6, (known.x2 - known.x1) * (known.y2 - known.y1));
          const overlapOfSmaller = intersection / Math.min(candidateArea, knownArea);
          const centerInside = cx > known.x1 && cx < known.x2 && cy > known.y1 && cy < known.y2;
          return centerInside || overlapOfSmaller >= 0.45;
        });
        if (duplicate >= 0) {
          // Keep the normal whole-frame result unless the higher-resolution view is clearly more confident.
          if (face.score >= faces[duplicate].score + 0.035) faces[duplicate] = candidate;
          continue;
        }
      } else if (faces.some((known) => cx > known.x1 && cx < known.x2 && cy > known.y1 && cy < known.y2)) continue;
      faces.push(candidate);
    }
  }
  return faces;
}
