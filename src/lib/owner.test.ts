import { describe, expect, it } from "vitest";
import { normalizeAnswer, QUESTION_COUNT, SECURITY_QUESTIONS } from "./owner";

describe("respuestas de las preguntas de seguridad", () => {
  it("ignora mayúsculas, tildes, espacios y signos", () => {
    expect(normalizeAnswer("  Pérez! ")).toBe("perez");
    expect(normalizeAnswer("CALLE   10 #5")).toBe("calle 10 5");
    expect(normalizeAnswer("Ñandú")).toBe("nandu");
  });

  it("deja distinguir respuestas distintas", () => {
    expect(normalizeAnswer("Rocky")).not.toBe(normalizeAnswer("Rocco"));
  });

  it("ofrece más preguntas de las que se eligen, todas distintas", () => {
    expect(SECURITY_QUESTIONS.length).toBeGreaterThan(QUESTION_COUNT);
    expect(new Set(SECURITY_QUESTIONS).size).toBe(SECURITY_QUESTIONS.length);
  });
});
