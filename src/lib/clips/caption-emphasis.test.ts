import { describe, expect, it } from "vitest";
import { buildAssSubtitles } from "./captions";
import { captionKeywords, emphasisPerPage } from "./caption-emphasis";

const words = (text: string, start = 0) => text.split(" ").map((word, index) => ({ start: start + index * 0.3, end: start + index * 0.3 + 0.28, text: word }));

describe("palabras clave en los subtítulos", () => {
  it("toma las palabras con contenido del título y el gancho", () => {
    const keywords = captionKeywords("El secreto que cambió su carrera", "Nadie sabía esto del contrato");
    expect([...keywords]).toEqual(expect.arrayContaining(["secreto", "cambio", "carrera", "nadie", "sabia", "contrato"]));
    expect(keywords.has("esto")).toBe(false);
  });

  it("resalta como mucho una palabra por frase, primero los números", () => {
    const keywords = new Set(["contrato"]);
    const pages = [words("firmó el contrato por"), words("50 millones de dólares"), words("y nadie lo supo")];
    expect(emphasisPerPage(pages, keywords)).toEqual([2, 0, -1]);
  });

  it("no resalta dos frases seguidas salvo por un número", () => {
    const keywords = new Set(["secreto", "carrera"]);
    expect(emphasisPerPage([words("su secreto fue"), words("cambiar su carrera")], keywords)).toEqual([1, -1]);
  });

  it("dibuja la palabra clave con su color y más grande", () => {
    const ass = buildAssSubtitles(words("ganó 50 millones hoy"), "bold", 1080, 1920, [], 960, new Set());
    expect(ass).toContain(String.raw`{\c&H0066FF3D&\fscx115\fscy115}50{\r}`);
    // While it is being said it keeps the active colour, still larger.
    expect(ass).toContain(String.raw`{\c&H0000E5FF&\fscx115\fscy115}50{\r}`);
  });
});
