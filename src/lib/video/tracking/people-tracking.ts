// Tracking of a manually marked person with VitTrack, person segmentation and re-identification after cuts.

import * as ort from "onnxruntime-node";
import type { CutMarks } from "@/lib/video/reframe";
import { contentRect, type ManualMotionTarget, VIT_TRACK_HEIGHT, VIT_TRACK_WIDTH } from "./object-tracking";

let personReidWarningLogged = false;

type VitTrackBox = { x: number; y: number; width: number; height: number };

function cropVitTrackFrame(frame: Uint8Array, box: VitTrackBox, factor: number, size: number) {
  const cropSize = Math.max(1, Math.ceil(Math.sqrt(box.width * box.height) * factor));
  const left = Math.trunc(box.x + (box.width - cropSize) / 2);
  const top = Math.trunc(box.y + (box.height - cropSize) / 2);
  const source = new Uint8Array(cropSize * cropSize * 3);
  for (let y = 0; y < cropSize; y += 1) {
    const sourceY = top + y;
    if (sourceY < 0 || sourceY >= VIT_TRACK_HEIGHT) continue;
    for (let x = 0; x < cropSize; x += 1) {
      const sourceX = left + x;
      if (sourceX < 0 || sourceX >= VIT_TRACK_WIDTH) continue;
      const from = (sourceY * VIT_TRACK_WIDTH + sourceX) * 3;
      const to = (y * cropSize + x) * 3;
      source[to] = frame[from];
      source[to + 1] = frame[from + 1];
      source[to + 2] = frame[from + 2];
    }
  }

  // Match OpenCV's INTER_LINEAR resize and BGR ImageNet normalisation.
  const plane = size * size;
  const data = new Float32Array(plane * 3);
  const means = [0.485, 0.456, 0.406];
  const deviations = [0.229, 0.224, 0.225];
  for (let y = 0; y < size; y += 1) {
    const sourceY = Math.max(0, Math.min(cropSize - 1, (y + 0.5) * cropSize / size - 0.5));
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(cropSize - 1, y0 + 1);
    const fy = sourceY - y0;
    for (let x = 0; x < size; x += 1) {
      const sourceX = Math.max(0, Math.min(cropSize - 1, (x + 0.5) * cropSize / size - 0.5));
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(cropSize - 1, x0 + 1);
      const fx = sourceX - x0;
      const out = y * size + x;
      for (let channel = 0; channel < 3; channel += 1) {
        const bgrChannel = 2 - channel;
        const topLeft = source[(y0 * cropSize + x0) * 3 + bgrChannel];
        const topRight = source[(y0 * cropSize + x1) * 3 + bgrChannel];
        const bottomLeft = source[(y1 * cropSize + x0) * 3 + bgrChannel];
        const bottomRight = source[(y1 * cropSize + x1) * 3 + bgrChannel];
        const value = (topLeft * (1 - fx) * (1 - fy) + topRight * fx * (1 - fy) + bottomLeft * (1 - fx) * fy + bottomRight * fx * fy) / 255;
        data[channel * plane + out] = (value - means[channel]) / deviations[channel];
      }
    }
  }
  return { box: { x: left, y: top, width: cropSize, height: cropSize }, tensor: new ort.Tensor("float32", data, [1, 3, size, size]) };
}

/** Resizes a segmented person crop to the ReID model's 256x128 BGR input. */
function personReidTensor(frame: Uint8Array, box: VitTrackBox) {
  const left = Math.max(0, Math.min(VIT_TRACK_WIDTH - 1, Math.floor(box.x)));
  const top = Math.max(0, Math.min(VIT_TRACK_HEIGHT - 1, Math.floor(box.y)));
  const right = Math.max(left + 1, Math.min(VIT_TRACK_WIDTH, Math.ceil(box.x + box.width)));
  const bottom = Math.max(top + 1, Math.min(VIT_TRACK_HEIGHT, Math.ceil(box.y + box.height)));
  const cropWidth = right - left;
  const cropHeight = bottom - top;
  const width = 128;
  const height = 256;
  const plane = width * height;
  const data = new Float32Array(plane * 3);
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.max(0, Math.min(cropHeight - 1, (y + 0.5) * cropHeight / height - 0.5));
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(cropHeight - 1, y0 + 1);
    const fy = sourceY - y0;
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.max(0, Math.min(cropWidth - 1, (x + 0.5) * cropWidth / width - 0.5));
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(cropWidth - 1, x0 + 1);
      const fx = sourceX - x0;
      const outputIndex = y * width + x;
      for (let channel = 0; channel < 3; channel += 1) {
        const rgbChannel = 2 - channel;
        const topLeft = frame[((top + y0) * VIT_TRACK_WIDTH + left + x0) * 3 + rgbChannel];
        const topRight = frame[((top + y0) * VIT_TRACK_WIDTH + left + x1) * 3 + rgbChannel];
        const bottomLeft = frame[((top + y1) * VIT_TRACK_WIDTH + left + x0) * 3 + rgbChannel];
        const bottomRight = frame[((top + y1) * VIT_TRACK_WIDTH + left + x1) * 3 + rgbChannel];
        data[channel * plane + outputIndex] =
          topLeft * (1 - fx) * (1 - fy) + topRight * fx * (1 - fy) +
          bottomLeft * (1 - fx) * fy + bottomRight * fx * fy;
      }
    }
  }
  return new ort.Tensor("float32", data, [1, 3, height, width]);
}

async function computePersonReidEmbedding(frame: Uint8Array, box: VitTrackBox, session: ort.InferenceSession): Promise<Float32Array | null> {
  try {
    const output = await session.run({ [session.inputNames[0]]: personReidTensor(frame, box) });
    const values = output[session.outputNames[0]]?.data;
    if (!(values instanceof Float32Array) || values.length !== 256) return null;
    let norm = 0;
    for (const value of values) {
      if (!Number.isFinite(value)) return null;
      norm += value * value;
    }
    norm = Math.sqrt(norm);
    if (norm < 1e-6) return null;
    return Float32Array.from(values, (value) => value / norm);
  } catch (error) {
    if (!personReidWarningLogged) {
      personReidWarningLogged = true;
      console.warn("Person re-identification inference failed; keeping motion and clothing matching:", error instanceof Error ? error.message : String(error));
    }
    return null;
  }
}

function personReidSimilarity(reference: Float32Array, candidate: Float32Array) {
  let similarity = 0;
  for (let index = 0; index < Math.min(reference.length, candidate.length); index += 1) similarity += reference[index] * candidate[index];
  return Math.max(-1, Math.min(1, similarity));
}

function blendPersonReidEmbedding(reference: Float32Array, candidate: Float32Array, rate: number) {
  let norm = 0;
  const blended = new Float32Array(reference.length);
  for (let index = 0; index < blended.length; index += 1) {
    blended[index] = reference[index] * (1 - rate) + candidate[index] * rate;
    norm += blended[index] * blended[index];
  }
  norm = Math.sqrt(norm);
  if (norm > 1e-6) for (let index = 0; index < blended.length; index += 1) blended[index] /= norm;
  return blended;
}

/** If the marked point is on a person, replace a face-sized box with that person's full silhouette. */
async function personBoxAtSelection(frame: Uint8Array, seedX: number, seedY: number, session: ort.InferenceSession | null): Promise<VitTrackBox | null> {
  if (!session || frame.length !== VIT_TRACK_WIDTH * VIT_TRACK_HEIGHT * 3) return null;
  const size = 192;
  const plane = size * size;
  const input = new Float32Array(plane * 3);
  for (let y = 0; y < size; y += 1) {
    const sourceY = Math.max(0, Math.min(VIT_TRACK_HEIGHT - 1, (y + 0.5) * VIT_TRACK_HEIGHT / size - 0.5));
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(VIT_TRACK_HEIGHT - 1, y0 + 1);
    const fy = sourceY - y0;
    for (let x = 0; x < size; x += 1) {
      const sourceX = Math.max(0, Math.min(VIT_TRACK_WIDTH - 1, (x + 0.5) * VIT_TRACK_WIDTH / size - 0.5));
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(VIT_TRACK_WIDTH - 1, x0 + 1);
      const fx = sourceX - x0;
      const out = y * size + x;
      for (let channel = 0; channel < 3; channel += 1) {
        const tl = frame[(y0 * VIT_TRACK_WIDTH + x0) * 3 + channel];
        const tr = frame[(y0 * VIT_TRACK_WIDTH + x1) * 3 + channel];
        const bl = frame[(y1 * VIT_TRACK_WIDTH + x0) * 3 + channel];
        const br = frame[(y1 * VIT_TRACK_WIDTH + x1) * 3 + channel];
        const value = (tl * (1 - fx) * (1 - fy) + tr * fx * (1 - fy) + bl * (1 - fx) * fy + br * fx * fy) / 255;
        input[channel * plane + out] = (value - 0.5) / 0.5;
      }
    }
  }
  const output = await session.run({ x: new ort.Tensor("float32", input, [1, 3, size, size]) });
  const logits = output[session.outputNames[0]]?.data as Float32Array | undefined;
  if (!logits || logits.length < plane * 2) return null;
  const mask = new Uint8Array(plane);
  for (let index = 0; index < plane; index += 1) if (logits[plane + index] > logits[index]) mask[index] = 1;

  const seed = { x: Math.max(0, Math.min(size - 1, Math.round(seedX / VIT_TRACK_WIDTH * size))), y: Math.max(0, Math.min(size - 1, Math.round(seedY / VIT_TRACK_HEIGHT * size))) };
  let start = -1;
  let nearestDistance = 12 * 12 + 1;
  for (let index = 0; index < plane; index += 1) {
    if (!mask[index]) continue;
    const x = index % size;
    const y = Math.floor(index / size);
    const distance = (x - seed.x) ** 2 + (y - seed.y) ** 2;
    if (distance < nearestDistance) { nearestDistance = distance; start = index; }
  }
  if (start < 0) return null;

  const seen = new Uint8Array(plane);
  const queue = new Int32Array(plane);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = 1;
  let left = size;
  let right = 0;
  let top = size;
  let bottom = 0;
  while (head < tail) {
    const index = queue[head++];
    const x = index % size;
    const y = Math.floor(index / size);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if ((dx === 0 && dy === 0) || nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
        const next = ny * size + nx;
        if (seen[next] || !mask[next]) continue;
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
  }
  const width = right - left + 1;
  const height = bottom - top + 1;
  if (tail < 60 || width * height > plane * 0.85) return null;
  const paddingX = Math.max(2, width * 0.04);
  const paddingY = Math.max(2, height * 0.03);
  const x = Math.max(0, (left / size) * VIT_TRACK_WIDTH - paddingX);
  const y = Math.max(0, (top / size) * VIT_TRACK_HEIGHT - paddingY);
  const rightEdge = Math.min(VIT_TRACK_WIDTH, ((right + 1) / size) * VIT_TRACK_WIDTH + paddingX);
  const bottomEdge = Math.min(VIT_TRACK_HEIGHT, ((bottom + 1) / size) * VIT_TRACK_HEIGHT + paddingY);
  return { x, y, width: rightEdge - x, height: bottomEdge - y };
}

type SegmentedPerson = { box: VitTrackBox; centerX: number; centerY: number; appearance: Float32Array };
export type SegmentedPeopleCache = Map<number, Promise<SegmentedPerson[]>>;
export type PersonReidEmbeddingCache = Map<number, Map<number, Promise<Float32Array | null>>>;
export type ManualMotionTrack = { points: Array<number | null>; pointsY: Array<number | null>; matchScores: Array<number | null>; samples: number };
type ManualTrackPath = Pick<ManualMotionTrack, "points" | "pointsY">;

/** Finds person silhouettes and a coarse upper/lower clothing signature for identity continuity. */
async function segmentPeople(frame: Uint8Array, session: ort.InferenceSession | null): Promise<SegmentedPerson[]> {
  if (!session || frame.length !== VIT_TRACK_WIDTH * VIT_TRACK_HEIGHT * 3) return [];
  const size = 192;
  const plane = size * size;
  const input = new Float32Array(plane * 3);
  for (let y = 0; y < size; y += 1) {
    const sourceY = Math.max(0, Math.min(VIT_TRACK_HEIGHT - 1, (y + 0.5) * VIT_TRACK_HEIGHT / size - 0.5));
    const y0 = Math.floor(sourceY);
    const y1 = Math.min(VIT_TRACK_HEIGHT - 1, y0 + 1);
    const fy = sourceY - y0;
    for (let x = 0; x < size; x += 1) {
      const sourceX = Math.max(0, Math.min(VIT_TRACK_WIDTH - 1, (x + 0.5) * VIT_TRACK_WIDTH / size - 0.5));
      const x0 = Math.floor(sourceX);
      const x1 = Math.min(VIT_TRACK_WIDTH - 1, x0 + 1);
      const fx = sourceX - x0;
      const out = y * size + x;
      for (let channel = 0; channel < 3; channel += 1) {
        const tl = frame[(y0 * VIT_TRACK_WIDTH + x0) * 3 + channel];
        const tr = frame[(y0 * VIT_TRACK_WIDTH + x1) * 3 + channel];
        const bl = frame[(y1 * VIT_TRACK_WIDTH + x0) * 3 + channel];
        const br = frame[(y1 * VIT_TRACK_WIDTH + x1) * 3 + channel];
        const value = (tl * (1 - fx) * (1 - fy) + tr * fx * (1 - fy) + bl * (1 - fx) * fy + br * fx * fy) / 255;
        input[channel * plane + out] = (value - 0.5) / 0.5;
      }
    }
  }
  const output = await session.run({ x: new ort.Tensor("float32", input, [1, 3, size, size]) });
  const logits = output[session.outputNames[0]]?.data as Float32Array | undefined;
  if (!logits || logits.length < plane * 2) return [];
  const mask = new Uint8Array(plane);
  for (let index = 0; index < plane; index += 1) if (logits[plane + index] > logits[index]) mask[index] = 1;

  const seen = new Uint8Array(plane);
  const queue = new Int32Array(plane);
  const result: SegmentedPerson[] = [];
  for (let start = 0; start < plane; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    let left = size;
    let right = 0;
    let top = size;
    let bottom = 0;
    while (head < tail) {
      const index = queue[head++];
      const x = index % size;
      const y = Math.floor(index / size);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if ((!dx && !dy) || nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
          const next = ny * size + nx;
          if (seen[next] || !mask[next]) continue;
          seen[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    const width = right - left + 1;
    const height = bottom - top + 1;
    if (tail < 60 || width * height > plane * 0.85) continue;

    // Keep separate color signatures for the head/upper body, torso, and legs. Two zones often
    // make different people in similar clothes look identical when they cross or change pose.
    const appearance = new Float32Array(60);
    for (let pixel = 0; pixel < tail; pixel += 1) {
      const index = queue[pixel];
      const x = index % size;
      const y = Math.floor(index / size);
      const sourceX = Math.max(0, Math.min(VIT_TRACK_WIDTH - 1, Math.round((x + 0.5) / size * VIT_TRACK_WIDTH)));
      const sourceY = Math.max(0, Math.min(VIT_TRACK_HEIGHT - 1, Math.round((y + 0.5) / size * VIT_TRACK_HEIGHT)));
      const source = (sourceY * VIT_TRACK_WIDTH + sourceX) * 3;
      const r = frame[source];
      const g = frame[source + 1];
      const b = frame[source + 2];
      const region = Math.min(2, Math.floor(((y - top) / Math.max(1, height)) * 3));
      const offset = region * 20;
      appearance[offset + Math.min(3, r >> 6)] += 1;
      appearance[offset + 4 + Math.min(3, g >> 6)] += 1;
      appearance[offset + 8 + Math.min(3, b >> 6)] += 1;
      appearance[offset + 12 + Math.min(7, Math.floor((0.2126 * r + 0.7152 * g + 0.0722 * b) / 32))] += 1;
    }
    for (let region = 0; region < 3; region += 1) {
      let offset = region * 20;
      for (const groupSize of [4, 4, 4, 8]) {
        let total = 0;
        for (let bin = 0; bin < groupSize; bin += 1) total += appearance[offset + bin];
        if (total > 0) for (let bin = 0; bin < groupSize; bin += 1) appearance[offset + bin] /= total;
        offset += groupSize;
      }
    }

    const paddingX = Math.max(2, width * 0.04);
    const paddingY = Math.max(2, height * 0.03);
    const x = Math.max(0, (left / size) * VIT_TRACK_WIDTH - paddingX);
    const y = Math.max(0, (top / size) * VIT_TRACK_HEIGHT - paddingY);
    const rightEdge = Math.min(VIT_TRACK_WIDTH, ((right + 1) / size) * VIT_TRACK_WIDTH + paddingX);
    const bottomEdge = Math.min(VIT_TRACK_HEIGHT, ((bottom + 1) / size) * VIT_TRACK_HEIGHT + paddingY);
    result.push({
      box: { x, y, width: rightEdge - x, height: bottomEdge - y },
      centerX: (left + right + 1) / 2 / size * VIT_TRACK_WIDTH,
      centerY: (top + bottom + 1) / 2 / size * VIT_TRACK_HEIGHT,
      appearance,
    });
  }
  return result;
}

function personAppearanceSimilarity(reference: Float32Array, candidate: Float32Array) {
  const groups = [
    [0, 4], [4, 4], [8, 4], [12, 8],
    [20, 4], [24, 4], [28, 4], [32, 8],
    [40, 4], [44, 4], [48, 4], [52, 8],
  ] as const;
  let total = 0;
  let compared = 0;
  for (const [offset, length] of groups) {
    let coefficient = 0;
    for (let index = 0; index < length; index += 1) coefficient += Math.sqrt(reference[offset + index] * candidate[offset + index]);
    if (coefficient > 0) { total += coefficient; compared += 1; }
  }
  return compared ? total / compared : 0;
}

function blendPersonAppearance(reference: Float32Array, candidate: Float32Array, rate: number) {
  const blended = new Float32Array(reference.length);
  for (let index = 0; index < blended.length; index += 1) {
    blended[index] = reference[index] * (1 - rate) + candidate[index] * rate;
  }
  // Preserve the independent normalization of each region/histogram so Bhattacharyya similarity
  // remains comparable after adapting to gradual lighting and pose changes.
  for (let region = 0; region < 3; region += 1) {
    let offset = region * 20;
    for (const groupSize of [4, 4, 4, 8]) {
      let total = 0;
      for (let bin = 0; bin < groupSize; bin += 1) total += blended[offset + bin];
      if (total > 0) for (let bin = 0; bin < groupSize; bin += 1) blended[offset + bin] /= total;
      offset += groupSize;
    }
  }
  return blended;
}

/** Uses the pretrained VitTrack object tracker for the user-selected box; the model stays on this PC. */
export async function trackManualObjectWithVitTrack(frames: Uint8Array[], target: ManualMotionTarget, fps: number, sourceWidth: number, sourceHeight: number, cuts: CutMarks, session: ort.InferenceSession | null, segmentationSession: ort.InferenceSession | null = null, reidSession: ort.InferenceSession | null = null, peopleCache: SegmentedPeopleCache = new Map(), reidCache: PersonReidEmbeddingCache = new Map(), competingTracks: ManualTrackPath[] = []) {
  if (!session || !frames.length || frames[0].length !== VIT_TRACK_WIDTH * VIT_TRACK_HEIGHT * 3) return null;
  const getPeople = (index: number) => {
    let result = peopleCache.get(index);
    if (!result) {
      result = segmentPeople(frames[index], segmentationSession);
      peopleCache.set(index, result);
    }
    return result;
  };
  const getPersonEmbedding = (index: number, personIndex: number, person: SegmentedPerson) => {
    if (!reidSession || personIndex < 0) return Promise.resolve(null);
    let byPerson = reidCache.get(index);
    if (!byPerson) {
      byPerson = new Map();
      reidCache.set(index, byPerson);
    }
    let result = byPerson.get(personIndex);
    if (!result) {
      result = computePersonReidEmbedding(frames[index], person.box, reidSession);
      byPerson.set(personIndex, result);
    }
    return result;
  };
  const content = contentRect(sourceWidth, sourceHeight, VIT_TRACK_WIDTH, VIT_TRACK_HEIGHT);
  const scale = content.width / sourceWidth;
  const centerX = content.left + target.cx * sourceWidth * scale;
  const centerY = content.top + target.cy * sourceHeight * scale;
  const width = Math.max(4, target.width * sourceWidth * scale);
  const height = Math.max(4, target.height * sourceHeight * scale);
  const anchor = Math.max(0, Math.min(frames.length - 1, Math.round(target.t * fps)));
  const points = Array.from({ length: frames.length }, () => null as number | null);
  const pointsY = Array.from({ length: frames.length }, () => null as number | null);
  const matchScores = Array.from({ length: frames.length }, () => null as number | null);
  const segmentedPeople = await getPeople(anchor);
  const distanceToPersonBox = (person: SegmentedPerson) => {
    const dx = Math.max(person.box.x - centerX, 0, centerX - person.box.x - person.box.width);
    const dy = Math.max(person.box.y - centerY, 0, centerY - person.box.y - person.box.height);
    return Math.hypot(dx, dy);
  };
  const selectedPerson = segmentedPeople
    .filter((person) => distanceToPersonBox(person) <= Math.max(10, Math.min(width, height) * 0.6))
    .sort((a, b) => distanceToPersonBox(a) - distanceToPersonBox(b))[0] ?? null;
  // Only run the extra point-seeded segmentation when the full-frame components did not identify
  // the marked body. On the common path this saves one model inference per selected subject.
  const segmentedPersonBox = selectedPerson?.box ?? await personBoxAtSelection(frames[anchor], centerX, centerY, segmentationSession);
  const seedAppearance = selectedPerson?.appearance ?? null;
  let adaptiveAppearance = seedAppearance?.slice() ?? null;
  const selectedPersonIndex = selectedPerson ? segmentedPeople.indexOf(selectedPerson) : -1;
  const seedEmbedding = selectedPerson && reidSession
    ? await getPersonEmbedding(anchor, selectedPersonIndex, selectedPerson)
    : null;
  let adaptiveEmbedding = seedEmbedding?.slice() ?? null;
  const initialBox: VitTrackBox = segmentedPersonBox ?? {
    x: Math.max(0, Math.min(VIT_TRACK_WIDTH - 4, centerX - width / 2)),
    y: Math.max(0, Math.min(VIT_TRACK_HEIGHT - 4, centerY - height / 2)),
    width: Math.min(VIT_TRACK_WIDTH, width),
    height: Math.min(VIT_TRACK_HEIGHT, height),
  };
  const initialCenterX = initialBox.x + initialBox.width / 2;
  points[anchor] = Math.max(0, Math.min(1, (initialCenterX - content.left) / content.width));
  pointsY[anchor] = Math.max(0, Math.min(1, (initialBox.y + initialBox.height / 2 - content.top) / content.height));
  matchScores[anchor] = 1;
  const templateCrop = cropVitTrackFrame(frames[anchor], initialBox, 2, 128);
  let template = templateCrop.tensor;
  const hanning = Array.from({ length: 16 }, (_, index) => 0.5 * (1 - Math.cos((2 * Math.PI * (index + 1)) / 17)));
  const plane = 16 * 16;
  // A person can cross a meaningful part of the frame between low-rate analysis samples.
  const maxStep = Math.min(72, Math.max(10, Math.round(240 / Math.max(1, fps))));
  let lastTemplateRefresh = anchor;

  const walk = async (direction: -1 | 1) => {
    let box = { ...initialBox };
    let velocityX = 0;
    let velocityY = 0;
    let missedFrames = 0;
    let identityLock = 0;
    let reacquiringAfterCut = false;
    const identitySimilarity = (appearance: Float32Array) => {
      if (!seedAppearance) return 0;
      const seedScore = personAppearanceSimilarity(seedAppearance, appearance);
      const adaptiveScore = adaptiveAppearance ? personAppearanceSimilarity(adaptiveAppearance, appearance) : seedScore;
      return seedScore * 0.68 + adaptiveScore * 0.32;
    };
    const conflictsWithOtherTarget = (person: SegmentedPerson, index: number) => competingTracks.some((track) => {
      const otherX = track.points[index];
      const otherY = track.pointsY[index];
      if (otherX == null || otherY == null) return false;
      const otherCenterX = content.left + otherX * content.width;
      const otherCenterY = content.top + otherY * content.height;
      const separation = Math.hypot(person.centerX - otherCenterX, person.centerY - otherCenterY);
      return separation < Math.max(8, Math.min(person.box.width, person.box.height) * 0.3);
    });
    const chooseByIdentity = async (index: number, expectedCenterX: number | null, expectedCenterY: number | null, trackerCenterX: number | null, trackerCenterY: number | null) => {
      const people = await getPeople(index);
      const recovering = expectedCenterX == null || missedFrames > 0;
      const candidates: Array<{ person: SegmentedPerson; score: number; appearance: number; reid: number | null }> = [];
      for (const person of people) {
        if (conflictsWithOtherTarget(person, index)) continue;
        const appearance = identitySimilarity(person.appearance);
        const appearanceFloor = expectedCenterX == null ? 0.62 : missedFrames > 0 ? 0.64 : identityLock > 0 ? 0.66 : 0.59;
        // Keep more candidates while recovering: their clothing may look different after a cut,
        // and the local ReID embedding can distinguish the marked person from a lookalike.
        if (appearance < appearanceFloor - (reidSession && recovering ? 0.28 : 0)) continue;
        const distance = expectedCenterX == null || expectedCenterY == null
          ? 0
          : Math.hypot(person.centerX - expectedCenterX, person.centerY - expectedCenterY);
        const associationLimit = expectedCenterX == null ? Number.POSITIVE_INFINITY : maxStep * (missedFrames > 0 ? Math.min(8, 2.5 + missedFrames) : 2.5);
        if (distance > associationLimit && appearance < (missedFrames > 0 ? 0.86 : 0.8) && !reidSession) continue;
        const continuity = expectedCenterX == null ? 0.5 : Math.exp(-distance / Math.max(24, maxStep * 2));
        const trackerAffinity = trackerCenterX == null || trackerCenterY == null
          ? 0.5
          : Math.exp(-Math.hypot(person.centerX - trackerCenterX, person.centerY - trackerCenterY) / 64);
        const score = appearance * 0.68 + continuity * 0.2 + trackerAffinity * 0.12;
        candidates.push({ person, score, appearance, reid: null });
      }
      candidates.sort((a, b) => b.score - a.score);
      if (!candidates.length || !seedEmbedding || !reidSession) return candidates[0] ?? null;

      const ambiguous = candidates.length > 1 && candidates[0].score - candidates[1].score < 0.16;
      const periodicIdentityCheck = index % Math.max(1, Math.round(fps * 0.75)) === 0;
      // Normally keep segmentation matching cheap. Run the appearance embedding for every possible
      // identity after a cut/dropout, and for plausible rivals on ambiguous or periodic checks.
      if (!recovering && !ambiguous && !periodicIdentityCheck) return candidates[0];
      const candidatesToCompare = recovering ? candidates : candidates.slice(0, 3);
      for (const candidate of candidatesToCompare) {
        const personIndex = people.indexOf(candidate.person);
        const embedding = await getPersonEmbedding(index, personIndex, candidate.person);
        if (!embedding) continue;
        const seedSimilarity = personReidSimilarity(seedEmbedding, embedding);
        const adaptiveSimilarity = adaptiveEmbedding ? personReidSimilarity(adaptiveEmbedding, embedding) : seedSimilarity;
        candidate.reid = seedSimilarity * 0.72 + adaptiveSimilarity * 0.28;
        const reidConfidence = Math.max(0, Math.min(1, (candidate.reid - 0.04) / 0.66));
        candidate.score = recovering
          ? reidConfidence * 0.54 + candidate.appearance * 0.24 + candidate.score * 0.12 + 0.1
          : candidate.score * 0.5 + reidConfidence * 0.5;
      }
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates.find((candidate) => candidate.reid != null) ?? candidates[0];
      if (process.env.TRACKER_DEBUG === "1" && candidatesToCompare.some((candidate) => candidate.reid != null)) {
        console.info("person re-identification candidates", index, candidatesToCompare.map((candidate) => ({
          score: Number(candidate.score.toFixed(3)),
          appearance: Number(candidate.appearance.toFixed(3)),
          cosine: candidate.reid == null ? null : Number(candidate.reid.toFixed(3)),
          box: candidate.person.box,
        })));
      }
      if (!recovering) {
        const verifiedCandidates = candidatesToCompare.filter((candidate) => candidate.reid != null && candidate.reid >= 0.16);
        if (verifiedCandidates.length) {
          verifiedCandidates.sort((a, b) => b.score - a.score);
          return verifiedCandidates[0];
        }
        if (candidatesToCompare.some((candidate) => candidate.reid != null)) return null;
      }
      // A weak embedding is not enough evidence to jump to a different person at a cut or after
      // losing the subject. Wait for the next sample instead of locking onto the wrong player.
      // The local sample review separated the selected person (~0.49 cosine across pose/occlusion)
      // from a different dark-clothed person (~0.22). Keep a margin at cuts so an absent subject is
      // left untracked instead of being silently replaced by a lookalike.
      const minimumSimilarity = expectedCenterX == null ? 0.3 : 0.16;
      if (recovering && best.reid != null && best.reid < minimumSimilarity) return null;
      if (recovering && candidatesToCompare.length > 1 && best.reid != null) {
        const runnerUp = candidates.find((candidate) => candidate !== best && candidate.reid != null);
        if (runnerUp?.reid != null && best.reid - runnerUp.reid < 0.025 && best.reid < 0.34) return null;
      }
      return candidates[0] ?? null;
    };
    for (let index = anchor + direction; index >= 0 && index < frames.length; index += direction) {
      const crossedCut = (direction === 1 && cuts[index] != null) || (direction === -1 && cuts[index + 1] != null);
      if (crossedCut) {
        if (!seedAppearance && !seedEmbedding) break;
        // A tracker template belongs to one camera shot. Reset its motion prior and reacquire the
        // same visual identity by the selected subject's appearance in the new shot.
        velocityX = 0;
        velocityY = 0;
        missedFrames = 0;
        reacquiringAfterCut = true;
      }
      if (reacquiringAfterCut) {
        const reidentified = await chooseByIdentity(index, null, null, null, null);
        if (!reidentified) { missedFrames += 1; continue; }
        box = reidentified.person.box;
        const reacquiredX = reidentified.person.centerX;
        const reacquiredY = reidentified.person.centerY;
        points[index] = Math.max(0, Math.min(1, (reacquiredX - content.left) / content.width));
        pointsY[index] = Math.max(0, Math.min(1, (reacquiredY - content.top) / content.height));
        matchScores[index] = reidentified.score;
        if (reidentified.appearance >= 0.78 && adaptiveAppearance) adaptiveAppearance = blendPersonAppearance(adaptiveAppearance, reidentified.person.appearance, 0.025);
        if (reidentified.reid != null && reidentified.reid >= 0.48 && adaptiveEmbedding && reidSession) {
          const embedding = await getPersonEmbedding(index, (await getPeople(index)).indexOf(reidentified.person), reidentified.person);
          if (embedding) adaptiveEmbedding = blendPersonReidEmbedding(adaptiveEmbedding, embedding, 0.015);
        }
        template = cropVitTrackFrame(frames[index], box, 2, 128).tensor;
        lastTemplateRefresh = index;
        missedFrames = 0;
        identityLock = 3;
        reacquiringAfterCut = false;
        continue;
      }
      const searchCrop = cropVitTrackFrame(frames[index], box, 4, 256);
      const output = await session.run({ template, search: searchCrop.tensor });
      const confidence = output.output1.data as Float32Array;
      const sizes = output.output2.data as Float32Array;
      const offsets = output.output3.data as Float32Array;
      let best = { score: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          const at = y * 16 + x;
          const score = confidence[at] * hanning[x] * hanning[y];
          if (score > best.score) best = { score, x, y };
        }
      }
      if (process.env.TRACKER_DEBUG === "1" && index < anchor + 4) console.info("vittrack sample", index, { score: best.score, raw: confidence[best.y * 16 + best.x], dims: [output.output1.dims, output.output2.dims, output.output3.dims] });
      const previousCenterX = box.x + box.width / 2;
      const previousCenterY = box.y + box.height / 2;
      let trackerBox = { ...box };
      const trackerUsable = Number.isFinite(best.score) && best.score >= 0.08;
      if (trackerUsable) {
        const at = best.y * 16 + best.x;
        const centerXInCrop = (best.x + offsets[at]) / 16;
        const centerYInCrop = (best.y + offsets[plane + at]) / 16;
        let nextWidth = Math.max(4, Math.min(VIT_TRACK_WIDTH, sizes[at] * searchCrop.box.width));
        let nextHeight = Math.max(4, Math.min(VIT_TRACK_HEIGHT, sizes[plane + at] * searchCrop.box.height));
        if ([centerXInCrop, centerYInCrop, nextWidth, nextHeight].every(Number.isFinite) && centerXInCrop >= -0.5 && centerXInCrop <= 1.5 && centerYInCrop >= -0.5 && centerYInCrop <= 1.5) {
          let x = searchCrop.box.x + centerXInCrop * searchCrop.box.width - nextWidth / 2;
          let y = searchCrop.box.y + centerYInCrop * searchCrop.box.height - nextHeight / 2;
          const nextCenterX = x + nextWidth / 2;
          const nextCenterY = y + nextHeight / 2;
          const deltaX = nextCenterX - previousCenterX;
          const deltaY = nextCenterY - previousCenterY;
          const distance = Math.hypot(deltaX, deltaY);
          if (distance > maxStep) {
            const factor = maxStep / distance;
            nextWidth = box.width;
            nextHeight = box.height;
            x = previousCenterX + deltaX * factor - nextWidth / 2;
            y = previousCenterY + deltaY * factor - nextHeight / 2;
          }
          trackerBox = {
            x: Math.max(0, Math.min(VIT_TRACK_WIDTH - nextWidth, x)),
            y: Math.max(0, Math.min(VIT_TRACK_HEIGHT - nextHeight, y)),
            width: nextWidth,
            height: nextHeight,
          };
        }
      }

      if (seedAppearance) {
        const trackerCenterX = trackerBox.x + trackerBox.width / 2;
        const trackerCenterY = trackerBox.y + trackerBox.height / 2;
        const expectedCenterX = previousCenterX + velocityX;
        const expectedCenterY = previousCenterY + velocityY;
        const selected = await chooseByIdentity(index, expectedCenterX, expectedCenterY, trackerCenterX, trackerCenterY);
        if (!selected) {
          missedFrames += 1;
          continue;
        }
        const nextCenterX = selected.person.centerX;
        const nextCenterY = selected.person.centerY;
        if (missedFrames > 0) {
          velocityX = 0;
          velocityY = 0;
          missedFrames = 0;
          identityLock = 2;
        } else {
          velocityX = velocityX * 0.45 + (nextCenterX - previousCenterX) * 0.55;
          velocityY = velocityY * 0.45 + (nextCenterY - previousCenterY) * 0.55;
          if (identityLock > 0 && Math.hypot(nextCenterX - expectedCenterX, nextCenterY - expectedCenterY) <= maxStep * 3) identityLock -= 1;
        }
        box = selected.person.box;
        points[index] = Math.max(0, Math.min(1, (selected.person.centerX - content.left) / content.width));
        pointsY[index] = Math.max(0, Math.min(1, (selected.person.centerY - content.top) / content.height));
        matchScores[index] = selected.score;
        if (selected.appearance >= 0.78 && selected.score >= 0.76 && adaptiveAppearance) {
          adaptiveAppearance = blendPersonAppearance(adaptiveAppearance, selected.person.appearance, 0.025);
        }
        if (selected.reid != null && selected.reid >= 0.52 && adaptiveEmbedding && reidSession) {
          const embedding = await getPersonEmbedding(index, (await getPeople(index)).indexOf(selected.person), selected.person);
          if (embedding) adaptiveEmbedding = blendPersonReidEmbedding(adaptiveEmbedding, embedding, 0.01);
        }
        if (selected.appearance >= 0.8 && selected.score >= 0.78 && Math.abs(index - lastTemplateRefresh) >= fps) {
          template = cropVitTrackFrame(frames[index], box, 2, 128).tensor;
          lastTemplateRefresh = index;
        }
      } else {
        if (!trackerUsable) break;
        box = trackerBox;
        const objectCenterX = box.x + box.width / 2;
        const objectCenterY = box.y + box.height / 2;
        points[index] = Math.max(0, Math.min(1, (objectCenterX - content.left) / content.width));
        pointsY[index] = Math.max(0, Math.min(1, (objectCenterY - content.top) / content.height));
        matchScores[index] = best.score;
      }
      if (process.env.TRACKER_DEBUG === "1" && index < anchor + 18) console.info("vittrack box", index, { center: points[index], score: best.score, box });
    }
  };

  await walk(-1);
  await walk(1);
  return { points, pointsY, matchScores, samples: points.filter((point) => point !== null).length };
}
