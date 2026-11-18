import { describe, expect, it } from "vitest";
import { resolveModeProfile, viralCatalogue, viralPatternOf } from "./mode-profiles";
import { CLIP_CONTENT_MODES, CLIP_LAYOUTS } from "./select";

describe("perfil de cada modo", () => {
  it("el modo de contenido manda sobre el encuadre", () => {
    expect(resolveModeProfile({ layout: "follow", contentMode: "music" }).id).toBe("music");
    expect(resolveModeProfile({ layout: "motion", contentMode: "humor" }).id).toBe("humor");
    expect(resolveModeProfile({ layout: "follow", contentMode: "general" }).id).toBe("follow");
    expect(resolveModeProfile({ layout: "exterior" }).id).toBe("exterior");
  });

  it("distingue los tres perfiles de Kick", () => {
    expect(resolveModeProfile({ layout: "follow", contentMode: "kick_streamer" }).id).toBe("kick_streamer");
    expect(resolveModeProfile({ layout: "follow", contentMode: "kick_streamer", kickStreamerProfile: "charla" }).id).toBe("kick_streamer_charla");
    expect(resolveModeProfile({ layout: "follow", contentMode: "kick_streamer", kickStreamerProfile: "gtavi" }).id).toBe("kick_streamer_gtavi");
  });

  it("cada combinación de encuadre y contenido tiene un perfil completo", () => {
    for (const layout of CLIP_LAYOUTS) for (const contentMode of CLIP_CONTENT_MODES) {
      const profile = resolveModeProfile({ layout, contentMode });
      expect(profile.opening.length).toBeGreaterThan(20);
      if (profile.reorders) expect(profile.viralPatterns.length).toBeGreaterThanOrEqual(4);
      expect(new Set(profile.viralPatterns.map((pattern) => pattern.id)).size).toBe(profile.viralPatterns.length);
    }
  });

  it("los cortes y el encuadre dependen del contenido", () => {
    expect(resolveModeProfile({ layout: "follow", contentMode: "music" }).cutStyle).toBe("music");
    expect(resolveModeProfile({ layout: "motion" }).cutStyle).toBe("action");
    expect(resolveModeProfile({ layout: "follow" }).framing).toBe("speaker");
    expect(resolveModeProfile({ layout: "blur" }).framing).toBe("none");
  });

  it("una canción y el resumen narrado no exigen entenderse sin contexto; el resumen no se reordena", () => {
    expect(resolveModeProfile({ layout: "follow", contentMode: "music" }).coldViewer).toBe(false);
    const story = resolveModeProfile({ layout: "follow", contentMode: "movie_story" });
    expect(story.reorders).toBe(false);
    expect(viralCatalogue(story)).toBe("");
  });

  it("perfil deportivo con encuadre de conversación conserva ese encuadre", () => {
    const profile = resolveModeProfile({ layout: "follow", editorialProfile: "sports" });
    expect(profile.viralPatterns.some((pattern) => pattern.id === "great_goal")).toBe(true);
    expect(profile.framing).toBe("speaker");
  });

  it("reconoce el patrón devuelto por la IA y escribe el catálogo", () => {
    const profile = resolveModeProfile({ layout: "follow" });
    expect(viralPatternOf(profile, " Hot_Take ")?.label).toBe("Opinión polémica");
    expect(viralPatternOf(profile, "great_goal")).toBeNull();
    expect(viralCatalogue(profile)).toContain("hot_take:");
  });
});
