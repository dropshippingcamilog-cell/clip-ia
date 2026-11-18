import { describe, expect, it } from "vitest";
import { findOverlayEdges, fitAspectInside } from "./overlay-edges";

const W = 320;
const H = 180;
const OVERLAY = { left: 10, top: 110, right: 100, bottom: 170 };

/** A "game" that changes every frame, with a flat-coloured webcam rectangle on top and a face inside it. */
function frame(seed: number) {
  const gray = new Uint8Array(W * H);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const inside = x >= OVERLAY.left && x < OVERLAY.right && y >= OVERLAY.top && y < OVERLAY.bottom;
    gray[y * W + x] = inside ? 200 : ((x * 7 + y * 13 + seed * 31) % 90);
  }
  // The face, slightly different each frame.
  for (let y = 125; y < 150; y += 1) for (let x = 45 + (seed % 2); x < 65 + (seed % 2); x += 1) gray[y * W + x] = 120;
  return gray;
}

describe("bordes del recuadro de la cámara", () => {
  it("encuentra los cuatro bordes aunque el juego cambie detrás", () => {
    const grays = Array.from({ length: 8 }, (_, seed) => frame(seed));
    const edges = findOverlayEdges(grays, W, H, { left: 45, top: 125, right: 65, bottom: 150 }, { left: 0, top: 0, right: W, bottom: H });
    expect(edges.top).toBe(OVERLAY.top);
    expect(edges.bottom).toBe(OVERLAY.bottom);
    expect(edges.left).toBe(OVERLAY.left);
    expect(edges.right).toBe(OVERLAY.right);
  });

  it("si no hay bordes claros deja el recorte de respaldo", () => {
    const flat = Array.from({ length: 4 }, () => new Uint8Array(W * H).fill(90));
    const fallback = { left: 20, top: 100, right: 120, bottom: 175 };
    expect(findOverlayEdges(flat, W, H, { left: 45, top: 125, right: 65, bottom: 150 }, fallback)).toEqual(fallback);
  });

  it("encaja la forma del panel dentro del recuadro, centrada en la cara", () => {
    const fitted = fitAspectInside({ left: 0, top: 0, right: 400, bottom: 200 }, 1.4, 100, 100);
    expect((fitted.right - fitted.left) / (fitted.bottom - fitted.top)).toBeCloseTo(1.4);
    expect(fitted.left).toBe(0);
    expect(fitted.bottom - fitted.top).toBe(200);
  });
});
