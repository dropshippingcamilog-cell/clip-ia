import { describe, expect, it } from "vitest";
import { buildThumbnailAss, coverArrow, thumbnailCrop, wrapThumbnailText } from "@/lib/video/thumbnail";
import { cleanCover, fallbackCoverText, parseCoverText } from "@/lib/ai/thumbnail-text";

describe("clip covers", () => {
  it("wraps the text in big uppercase lines and never cuts it", () => {
    for (const text of ["El concesionario no tiene todo", "¡Llevo 50 años vendiendo pollos!", "¡Tu comodidad mata tu negocio!", "nunca compres en el concesionario oficial de tu ciudad"]) {
      const lines = wrapThumbnailText(text);
      expect(lines.join(" ")).toBe(text.toLocaleUpperCase("es"));
      expect(lines.join(" ")).not.toContain("…");
    }
    expect(wrapThumbnailText("¡Llevo 50 años vendiendo pollos!").length).toBeLessThanOrEqual(3);
    expect(wrapThumbnailText("Sé el perro flaco").length).toBeLessThanOrEqual(3);
  });

  it("colours the highlighted word whatever its accents or case", () => {
    const ass = buildThumbnailAss("Sé el perro FLACO", "flaco", 0);
    expect(ass).toContain("{\\c&H0000E6FF&\\fscx112\\fscy112}FLACO{\\c&H00FFFFFF&\\fscx100\\fscy100}");
    expect(ass).toContain("Style: Cover,Impact,");
    expect(ass).not.toContain("\\p1");
    expect(buildThumbnailAss("La IA me humilló", "HUMILLO", 1)).toContain("{\\c&H008AF05E&\\fscx112\\fscy112}HUMILLÓ");
  });

  it("points a red arrow at the face from the side with more room", () => {
    const moment = { sourceWidth: 1920, sourceHeight: 1080, face: { cx: 0.1, cy: 0.35, height: 0.2 } };
    const crop = thumbnailCrop(moment);
    const arrow = coverArrow(moment, crop);
    expect(arrow).not.toBeNull();
    // A face near the left edge stays left in the window, so the arrow comes from the right, its tip right of the face.
    expect(arrow!.fromRight).toBe(true);
    expect(arrow!.tipX).toBeGreaterThan(540);
    expect(buildThumbnailAss("Mira esto", "esto", 0, arrow)).toContain("\\frz205");
    expect(coverArrow({ ...moment, face: null }, crop)).toBeNull();
  });

  it("frames a 9:16 window that makes the face big and keeps it in the upper part", () => {
    const crop = thumbnailCrop({ sourceWidth: 1920, sourceHeight: 1080, face: { cx: 0.7, cy: 0.35, height: 0.2 } });
    expect(crop.width / crop.height).toBeCloseTo(9 / 16, 1);
    expect(crop.height).toBeLessThan(1080);
    expect(crop.x + crop.width).toBeLessThanOrEqual(1920);
    // The face (y = 378 px) sits in the top half of the window.
    expect((0.35 * 1080 - crop.y) / crop.height).toBeLessThan(0.5);
    const centred = thumbnailCrop({ sourceWidth: 1920, sourceHeight: 1080, face: null });
    expect(centred).toEqual({ width: 606, height: 1080, x: 656, y: 0 });
  });

  it("accepts short AI cover texts and falls back to the title", () => {
    expect(parseCoverText('{"text": "La IA me humilló 😂", "highlight": "humilló"}')).toEqual({ text: "La IA me humilló", highlight: "humilló" });
    expect(parseCoverText('<think>hmm</think>{"text": "Nunca compres aquí.", "highlight": "otra"}')).toEqual({ text: "Nunca compres aquí", highlight: "compres" });
    expect(parseCoverText('{"text": "una frase demasiado larga para caber en una miniatura de verdad"}')).toBeNull();
    expect(parseCoverText("sin json")).toBeNull();
    expect(fallbackCoverText("El error fatal de comprar en el concesionario oficial")).toEqual({ text: "El error fatal de comprar", highlight: "comprar" });
  });

  it("keeps only covers that read as one clear, complete sentence", () => {
    expect(cleanCover("50 AÑOS ¿QUÉ SECRETO?")).toBeNull();
    expect(cleanCover("LA IA ME VISTIÓ DE…")).toBeNull();
    expect(cleanCover("EL SECRETO DE LOS")).toBeNull();
    expect(cleanCover("ASÍ PIERDES TU DINERO")).toBe("ASÍ PIERDES TU DINERO");
    expect(cleanCover("DEJA DE AHORRAR!")).toBe("¡DEJA DE AHORRAR!");
    expect(cleanCover("¿VENDER O COMPRAR?")).toBe("¿VENDER O COMPRAR?");
    expect(cleanCover("EL PRÓXIMO BITCOIN?")).toBe("¿EL PRÓXIMO BITCOIN?");
  });

  it("takes the best valid option and skips muddled ones", () => {
    const reply = JSON.stringify({ idea: "x", best: 0, options: [{ text: "50 AÑOS ¿QUÉ SECRETO?", highlight: "SECRETO" }, { text: "¡ASÍ SE VUELVEN RICOS!", highlight: "RICOS" }] });
    expect(parseCoverText(reply)).toEqual({ text: "¡ASÍ SE VUELVEN RICOS!", highlight: "RICOS" });
  });

  it("positions the text in the lower third with a small bottom margin", () => {
    const ass = buildThumbnailAss("¿Por qué ese abrazo incomoda?", "incomoda", 0);
    // The lowest line ends at 88 % of the height: 12 % of 1920 px are left free below it.
    expect(ass).toMatch(/Cover,Impact,\d+,.*,2,40,40,230,1/);
    const size = Number(ass.match(/Style: Cover,Impact,(\d+)/)![1]);
    const lines = wrapThumbnailText("¿Por qué ese abrazo incomoda?").length;
    // And the whole block fits in the 34 % under the face (line height ≈ 1.05 em).
    expect(size * 1.05 * lines).toBeLessThanOrEqual(1920 * 0.34 + 1);
  });

  it("puts the face higher so the text fits under it", () => {
    const crop = thumbnailCrop({ sourceWidth: 1920, sourceHeight: 1080, face: { cx: 0.5, cy: 0.4, height: 0.2 } });
    expect((0.4 * 1080 - crop.y) / crop.height).toBeCloseTo(0.27, 1);
  });

  it("draws no arrow unless it points at one clear face", () => {
    const base = { sourceWidth: 1920, sourceHeight: 1080, face: { cx: 0.7, cy: 0.35, height: 0.2 } };
    const crop = thumbnailCrop(base);
    expect(coverArrow(base, crop)).not.toBeNull();
    // Two people: at whom would it point?
    expect(coverArrow({ ...base, faces: 2 }, crop)).toBeNull();
    // A face filling the cover (a kiss, a hug): nothing to point at.
    const close = { ...base, face: { cx: 0.5, cy: 0.5, height: 0.7 } };
    expect(coverArrow(close, thumbnailCrop(close))).toBeNull();
  });
});
