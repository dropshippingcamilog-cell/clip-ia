import { describe, expect, it } from "vitest";
import { DETECT_HEIGHT, DETECT_WIDTH } from "@/lib/video/framing/geometry";
import { decodeYuNet, yunetInput, yunetScoreOnRfbScale } from "./face-detector";

const SCALE = 2;
const WIDTH = DETECT_WIDTH * SCALE;
const HEIGHT = Math.ceil((DETECT_HEIGHT * SCALE) / 32) * 32;

/** Empty YuNet outputs for a WIDTHxHEIGHT input, with `faces` written into the stride-16 grid. */
function outputs(faces: { column: number; row: number; cls: number; obj: number; size?: number }[]) {
  const result: Record<string, { data: Float32Array }> = {};
  for (const stride of [8, 16, 32]) {
    const cells = (WIDTH / stride) * (HEIGHT / stride);
    result[`cls_${stride}`] = { data: new Float32Array(cells) };
    result[`obj_${stride}`] = { data: new Float32Array(cells) };
    result[`bbox_${stride}`] = { data: new Float32Array(cells * 4) };
    result[`kps_${stride}`] = { data: new Float32Array(cells * 10) };
  }
  const columns = WIDTH / 16;
  for (const face of faces) {
    const index = face.row * columns + face.column;
    result.cls_16.data[index] = face.cls;
    result.obj_16.data[index] = face.obj;
    // Centre of the cell, `size` cells wide and tall (log-encoded).
    result.bbox_16.data.set([0.5, 0.5, Math.log(face.size ?? 4), Math.log(face.size ?? 4)], index * 4);
    for (let point = 0; point < 5; point += 1) result.kps_16.data.set([0.5, 0.5], index * 10 + point * 2);
  }
  return result;
}

describe("decodeYuNet", () => {
  it("decodes a face as fractions of the 320x240 frame, with its landmarks", () => {
    const [face, ...rest] = decodeYuNet(outputs([{ column: 20, row: 10, cls: 0.81, obj: 1 }]), WIDTH, HEIGHT, SCALE, 0.3);
    expect(rest).toHaveLength(0);
    expect(face.score).toBeCloseTo(0.9, 5);
    // Centre (20.5 * 16, 10.5 * 16) = (328, 168) on a 640x480 frame, 64 px wide.
    expect((face.x1 + face.x2) / 2).toBeCloseTo(328 / 640, 5);
    expect((face.y1 + face.y2) / 2).toBeCloseTo(168 / 480, 5);
    expect(face.x2 - face.x1).toBeCloseTo(64 / 640, 5);
    expect(face.landmarks).toHaveLength(10);
    expect(face.landmarks?.[0]).toBeCloseTo(328 / 640, 5);
  });

  it("drops scores under the threshold and overlapping duplicates", () => {
    const faces = decodeYuNet(outputs([
      { column: 20, row: 10, cls: 0.9, obj: 0.9 },
      { column: 21, row: 10, cls: 0.8, obj: 0.8 },
      { column: 5, row: 5, cls: 0.1, obj: 0.1 },
    ]), WIDTH, HEIGHT, SCALE, 0.3);
    expect(faces).toHaveLength(1);
    expect(faces[0].score).toBeCloseTo(0.9, 5);
  });
});

describe("yunetScoreOnRfbScale", () => {
  it("maps YuNet's 0.5..1 onto RFB-320's 0.6..1", () => {
    expect(yunetScoreOnRfbScale(0.5)).toBeCloseTo(0.6, 5);
    expect(yunetScoreOnRfbScale(1)).toBeCloseTo(1, 5);
  });
});

describe("yunetInput", () => {
  it("enlarges the frame, swaps RGB to BGR and pads the height to a multiple of 32 (240 → 256 unscaled)", () => {
    const frame = new Uint8Array(DETECT_WIDTH * DETECT_HEIGHT * 3);
    for (let pixel = 0; pixel < DETECT_WIDTH * DETECT_HEIGHT; pixel += 1) frame.set([10, 20, 30], pixel * 3);
    const input = yunetInput(frame, SCALE);
    expect([input.width, input.height]).toEqual([WIDTH, HEIGHT]);
    const data = input.tensor.data as Float32Array;
    const plane = WIDTH * HEIGHT;
    const at = 100 * WIDTH + 100;
    expect([data[at], data[plane + at], data[2 * plane + at]]).toEqual([30, 20, 10]);
    expect(yunetInput(frame, 1).height).toBe(256);
  });
});
