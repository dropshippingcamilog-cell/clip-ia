import { describe, expect, it } from "vitest";
import { clipPreferencesQuery } from "./upload-client";

describe("preferencias de inicio de clips", () => {
  it("transporta Escena movida junto a Seguir al hablante", () => {
    const query = new URLSearchParams(clipPreferencesQuery({ maxClips: 8, layout: "follow", busyScene: true }));

    expect(query.get("layout")).toBe("follow");
    expect(query.get("busyScene")).toBe("1");
  });

  it("omite el ajuste cuando se elige el seguimiento normal", () => {
    const query = new URLSearchParams(clipPreferencesQuery({ maxClips: 8, layout: "follow" }));

    expect(query.get("layout")).toBe("follow");
    expect(query.has("busyScene")).toBe(false);
  });

  it("transporta la voz seleccionada únicamente para Película · resumen narrado", () => {
    const movieQuery = new URLSearchParams(clipPreferencesQuery({ maxClips: 8, layout: "follow", contentMode: "movie_story", movieNarrationVoice: "es_MX-ald-medium" }));
    const otherModeQuery = new URLSearchParams(clipPreferencesQuery({ maxClips: 8, layout: "follow", contentMode: "humor" }));

    expect(movieQuery.get("movieNarrationVoice")).toBe("es_MX-ald-medium");
    expect(otherModeQuery.has("movieNarrationVoice")).toBe(false);
  });
});
