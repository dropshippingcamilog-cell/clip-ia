import type * as ort from "onnxruntime-node";
import { describe, expect, it } from "vitest";
import { DETECT_HEIGHT, DETECT_WIDTH, toSourceX, toSourceY } from "@/lib/video/reframe";
import { addFacesFromHalves, halvesFrameSize, letterboxStrip, usesHalves } from "./wide-shot-faces";

/** A detector double that reports one face at the given box of its input, in every strip. */
function fakeDetector(box: [number, number, number, number]) {
  return {
    inputNames: ["input"],
    run: async () => ({ scores: { data: new Float32Array([0.1, 0.9]) }, boxes: { data: new Float32Array(box) } }),
  } as unknown as ort.InferenceSession;
}

describe("caras pequeñas en planos abiertos", () => {
  it("solo divide imágenes horizontales y usa una copia de 640 px con su misma forma", () => {
    expect(usesHalves(1920, 1080)).toBe(true);
    expect(usesHalves(1080, 1920)).toBe(false);
    expect(halvesFrameSize(1920, 1080)).toEqual({ width: 640, height: 360 });
  });

  it("encaja una franja en la entrada del detector con bordes negros", () => {
    const white = Buffer.alloc(640 * 360 * 3, 255);
    const input = letterboxStrip(white, 640, 360, 0, 352);
    expect(input.length).toBe(DETECT_WIDTH * DETECT_HEIGHT * 3);
    expect(input[0]).toBe(0);
    expect(input[(120 * DETECT_WIDTH + 160) * 3]).toBe(255);
  });

  it("devuelve las caras de cada mitad en las coordenadas de la imagen completa", async () => {
    // A face at the centre of the strip's picture area.
    const faces = await addFacesFromHalves(fakeDetector([0.45, 0.45, 0.55, 0.55]), [], Buffer.alloc(640 * 360 * 3), 640, 360, 1920, 1080, 0.6);
    const centres = faces.map((face) => toSourceX((face.x1 + face.x2) / 2, 1920, 1080));
    // Halves cover 0–55 % and 45–100 % of the width: their centres are at 27.5 % and 72.5 %.
    expect(centres[0]).toBeCloseTo(0.275, 2);
    expect(centres[1]).toBeCloseTo(0.725, 2);
    expect(toSourceY((faces[0].y1 + faces[0].y2) / 2, 1920, 1080)).toBeCloseTo(0.5, 2);
  });

  it("no repite una cara que ya se encontró en la imagen completa", async () => {
    const known = { x1: 0.2, y1: 0.4, x2: 0.35, y2: 0.6, score: 0.9 };
    const faces = await addFacesFromHalves(fakeDetector([0.45, 0.45, 0.55, 0.55]), [known], Buffer.alloc(640 * 360 * 3), 640, 360, 1920, 1080, 0.6);
    expect(faces.filter((face) => face !== known)).toHaveLength(1);
  });

  it("only replaces a whole-frame box with a clearly stronger sharper match when explicitly requested", async () => {
    const sharpFaces = await addFacesFromHalves(fakeDetector([0.45, 0.45, 0.55, 0.55]), [], Buffer.alloc(640 * 360 * 3), 640, 360, 1920, 1080, 0.6);
    const known = sharpFaces.map((face) => ({ ...face, score: 0.7 }));
    const frame = Buffer.alloc(640 * 360 * 3);
    const unchanged = await addFacesFromHalves(fakeDetector([0.45, 0.45, 0.55, 0.55]), known, frame, 640, 360, 1920, 1080, 0.6);
    const improved = await addFacesFromHalves(fakeDetector([0.45, 0.45, 0.55, 0.55]), known, frame, 640, 360, 1920, 1080, 0.6, { preferSharperMatch: true });

    expect(unchanged).toEqual(known);
    expect(improved).toHaveLength(known.length);
    expect(improved.every((face) => face.score > 0.89)).toBe(true);
  });
});
