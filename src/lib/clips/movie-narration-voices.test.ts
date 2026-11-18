import { describe, expect, it } from "vitest";
import { clipRequestSchema } from "./select";

describe("voz del resumen narrado de Película", () => {
  it("usa la voz actual por defecto y normaliza solo el modo de resumen narrado", () => {
    expect(clipRequestSchema.parse({ contentMode: "movie_story" })).toMatchObject({ contentMode: "movie_story", movieNarrationVoice: "es_MX-claude-high" });
    expect(clipRequestSchema.parse({ contentMode: "movie_story", movieNarrationVoice: "es_MX-ald-medium" })).toMatchObject({ contentMode: "movie_story", movieNarrationVoice: "es_MX-ald-medium" });
  });

  it("no acepta opciones de voz de película en otros modos", () => {
    expect(clipRequestSchema.safeParse({ contentMode: "movie_highlights", movieNarrationVoice: "es_MX-ald-medium" }).success).toBe(false);
    expect(clipRequestSchema.safeParse({ contentMode: "general", movieNarrationVoice: "es_MX-ald-medium" }).success).toBe(false);
  });
});
