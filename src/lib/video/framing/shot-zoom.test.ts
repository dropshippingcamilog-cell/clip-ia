import { describe, expect, it } from "vitest";
import { planShotZooms, shotValueExpression, type ShotZoomSample } from "./shot-zoom";

const CROP = 0.316;
const RATE = 4;
/** `seconds` of samples; the crop starts at 0.55 and the face is `width` wide centred at `cx`. */
function shot(from: number, seconds: number, width: number, cx = 0.71, cropLeft = 0.55): ShotZoomSample[] {
  return Array.from({ length: seconds * RATE }, (_, index) => ({ t: from + index / RATE, face: { left: cx - width / 2, right: cx + width / 2, cy: 0.35 }, cropLeft }));
}

describe("acercamiento por toma", () => {
  it("acerca la toma abierta con la cara diminuta y deja la toma cerrada igual", () => {
    const samples = [...shot(0, 4, 0.11, 0.64, 0.48), ...shot(4, 5, 0.045)];
    const zooms = planShotZooms(samples, [0, 16], CROP, 9);
    expect(zooms).toHaveLength(1);
    expect(zooms[0].start).toBe(4);
    expect(zooms[0].end).toBe(9);
    expect(zooms[0].zoom).toBeGreaterThan(1.3);
    expect(zooms[0].zoom).toBeLessThanOrEqual(1.4);
  });

  it("no acerca si la cara ya se ve bien", () => {
    expect(planShotZooms(shot(0, 6, 0.09), [0], CROP, 6)).toEqual([]);
  });

  it("no acerca tomas muy cortas ni tomas casi sin cara", () => {
    expect(planShotZooms(shot(0, 1, 0.04), [0], CROP, 1)).toEqual([]);
    const faceless = shot(0, 6, 0.04).map((sample, index) => (index % 3 ? { ...sample, face: null } : sample));
    expect(planShotZooms(faceless, [0], CROP, 6)).toEqual([]);
  });

  it("limita el acercamiento para no sacar la cara del cuadro", () => {
    // La cara está pegada al borde derecho del recorte.
    const zooms = planShotZooms(shot(0, 6, 0.04, 0.84, 0.55), [0], CROP, 6);
    for (const zoom of zooms) {
      const right = (0.86 - 0.55) / CROP;
      expect(zoom.anchorX + (1 - zoom.anchorX) / zoom.zoom).toBeGreaterThanOrEqual(Math.min(1, right));
    }
  });

  it("el render acerca solo la toma marcada y se puede ejecutar con ffmpeg", async () => {
    const { buildVideoFilter } = await import("@/lib/video/render");
    const graph = buildVideoFilter("follow", true, null, { expression: "420", cropWidth: 606, height: 1080, keys: [{ t: 0, x: 420 }], shotZooms: [{ start: 4, end: 9, zoom: 1.35, anchorX: 0.6, anchorY: 0.35 }] } as never, 12);
    expect(graph).toContain("zoompan=z='if(between(time,4.000,9.000),1.350,1)'");
    expect(graph).toContain("x='iw*(if(between(time,4.000,9.000),0.600,0.5))-iw*(if(between(time,4.000,9.000),0.600,0.5))/zoom'");
  });

  it("expresión por tramos", () => {
    const expression = shotValueExpression([{ start: 4, end: 9, zoom: 1.35, anchorX: 0.5, anchorY: 0.35 }], (zoom) => zoom.zoom, "1");
    expect(expression).toBe("if(between(time,4.000,9.000),1.350,1)");
  });
});
