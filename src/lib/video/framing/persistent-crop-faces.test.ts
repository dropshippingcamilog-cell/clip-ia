import { describe, expect, it } from "vitest";
import { chooseStaticCropCenter } from "./crop-path";
import { preferPersistentCropFaces } from "./persistent-crop-faces";

describe("recorte fijo: caras persistentes en una toma", () => {
  it("evita que una cara grande detectada una sola vez desplace el encuadre estable", () => {
    const stable = { left: 0.25, right: 0.27, weight: 1 };
    const passerby = { left: 0.78, right: 0.86, weight: 10 };
    const frames = [[stable], [stable], [stable, passerby], [stable], [stable]];
    const previousCenter = chooseStaticCropCenter(frames.flat(), 0.32);
    const persistentFaces = preferPersistentCropFaces(frames, 1);
    const improvedCenter = chooseStaticCropCenter(persistentFaces, 0.32);
    const speakerCenter = (stable.left + stable.right) / 2;

    expect(persistentFaces).toHaveLength(5);
    expect(Math.abs(improvedCenter - speakerCenter)).toBeLessThan(Math.abs(previousCenter - speakerCenter));
    expect(improvedCenter).toBeLessThan(0.4);
  });

  it("conserva todas las observaciones si no hay suficiente persistencia para decidir", () => {
    const first = { left: 200, right: 230, weight: 1 };
    const second = { left: 1400, right: 1430, weight: 1 };

    expect(preferPersistentCropFaces([[first], [second]], 1920)).toEqual([first, second]);
  });
});
