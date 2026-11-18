import { describe, expect, it } from "vitest";
import { buildClipInstructions, clipDurationPreset, clipRequestSchema, formatCreatorResults, titleOptionsFrom } from "./select";

describe("duración según la plataforma", () => {
  it("acepta las plataformas y usa sus duraciones", () => {
    const request = clipRequestSchema.parse({ duration: "tiktok" });
    expect(clipDurationPreset(request)).toMatchObject({ min: 20, max: 45 });
    expect(clipDurationPreset(clipRequestSchema.parse({ duration: "shorts" })).max).toBeLessThan(60);
  });

  it("le explica a la IA qué premia cada plataforma", () => {
    expect(buildClipInstructions(clipRequestSchema.parse({ duration: "tiktok" }), "es")).toContain("These clips are for TikTok");
    expect(buildClipInstructions(clipRequestSchema.parse({ duration: "auto" }), "es")).not.toContain("These clips are for");
  });
});

describe("títulos alternativos", () => {
  it("guarda hasta dos opciones distintas del título principal", () => {
    expect(titleOptionsFrom(["El secreto de su éxito", "el secreto que nadie contó", "Tercera idea", "Cuarta"], "El secreto que nadie contó")).toEqual(["El secreto de su éxito", "Tercera idea"]);
    expect(titleOptionsFrom(undefined, "Título")).toEqual([]);
  });

  it("pide a la IA dos títulos más con otro ángulo", () => {
    expect(buildClipInstructions(clipRequestSchema.parse({}), "es")).toContain("alt_titles: two more title options");
  });
});

describe("aprender de los resultados", () => {
  it("resume para la IA cómo les fue a los clips publicados", () => {
    const text = formatCreatorResults([
      { title: "Lo que nadie te cuenta del fútbol", hook: "Nadie lo sabía", reason: "Revelación fuerte", seconds: 34.4, rating: "great", views: 120000 },
      { title: "Charla larga sin final", hook: "Bueno, empecemos", reason: "Tema general", seconds: 80, rating: "poor" },
    ]);
    expect(text).toContain("[worked well · 120000 views · 34 s] Lo que nadie te cuenta del fútbol");
    expect(text).toContain("[did poorly · 80 s] Charla larga sin final");
    expect(text).toContain("Never copy those clips");
    expect(formatCreatorResults([])).toBe("");
  });
});
