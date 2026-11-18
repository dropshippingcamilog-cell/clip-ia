import { describe, expect, it } from "vitest";
import { applyRefinements, clipRequestSchema, clipDurationPreset, buildClipInstructions, type SelectedClip } from "./select";
import { buildJudgePrompt, rankPool } from "./judge";

const durations = (editorialProfile: "podcast" | "streamer" | "sports" | "entertainment" | "educational", duration: "auto" | "medium" = "auto") =>
  clipDurationPreset({ duration, layout: "follow", focus: undefined, editorialProfile });

describe("perfiles editoriales de detección", () => {
  it("mantiene general como valor predeterminado y valida los nuevos perfiles", () => {
    expect(clipRequestSchema.parse({}).editorialProfile).toBe("general");
    expect(clipRequestSchema.parse({}).strictSelection).toBe(false);
    expect(clipRequestSchema.safeParse({ editorialProfile: "educational" }).success).toBe(true);
    expect(clipRequestSchema.safeParse({ editorialProfile: "unknown" }).success).toBe(false);
    expect(clipRequestSchema.parse({ strictSelection: true }).strictSelection).toBe(true);
  });

  it("explica el umbral estricto y permite aceptar menos clips que la cantidad solicitada", () => {
    const prompt = buildClipInstructions({ maxClips: 8, duration: "auto", layout: "follow", strictSelection: true }, "es");
    expect(prompt).toContain("scoring at least 82/100");
    expect(prompt).toContain("return fewer moments when the video does not contain enough candidates at this quality level");
  });

  it("el filtro estricto omite momentos bajo el umbral en vez de rellenar la cantidad solicitada", () => {
    const candidates: SelectedClip[] = [
      { rank: 1, startSeconds: 0, endSeconds: 40, title: "Ordinario", hook: "Hook", reason: "R", score: 79, hashtags: [], excerpt: "A" },
      { rank: 2, startSeconds: 50, endSeconds: 90, title: "Fuerte", hook: "Hook", reason: "R", score: 86, hashtags: [], excerpt: "B" },
    ];
    const selected = applyRefinements(candidates, [], { segments: [], words: null }, clipRequestSchema.parse({ strictSelection: true }), null);

    expect(selected.map((clip) => clip.title)).toEqual(["Fuerte"]);
  });

  it.each([
    ["podcast", "Editorial profile: PODCAST"],
    ["streamer", "Editorial profile: STREAMER"],
    ["sports", "Editorial profile: SPORTS"],
    ["entertainment", "Editorial profile: ENTERTAINMENT"],
    ["educational", "Editorial profile: EDUCATIONAL"],
  ] as const)("aplica instrucciones especializadas y las incluye en la revisión para %s", (profile, expected) => {
    const prompt = buildClipInstructions({ maxClips: 5, duration: "auto", layout: "follow", editorialProfile: profile }, "es");
    const review = buildJudgePrompt([], { editorialProfile: profile });

    expect(prompt).toContain(expected);
    expect(review).toContain(expected);
  });

  it("recomienda duraciones distintas por perfil y respeta una duración elegida por la persona", () => {
    expect(durations("podcast")).toMatchObject({ min: 25, max: 75 });
    expect(durations("streamer")).toMatchObject({ min: 10, max: 45 });
    expect(durations("sports")).toMatchObject({ min: 8, max: 60 });
    expect(durations("entertainment")).toMatchObject({ min: 10, max: 60 });
    expect(durations("educational")).toMatchObject({ min: 20, max: 90 });
    expect(durations("podcast", "medium")).toMatchObject({ min: 30, max: 60 });
  });

  it("usa el perfil como desempate explicable entre candidatos con la misma puntuación", () => {
    const clips: SelectedClip[] = [
      { rank: 1, startSeconds: 0, endSeconds: 30, title: "Gancho", hook: "Gancho", reason: "R1", score: 80, hashtags: [], excerpt: "A" },
      { rank: 2, startSeconds: 40, endSeconds: 70, title: "Explicación", hook: "Explicación", reason: "R2", score: 80, hashtags: [], excerpt: "B" },
    ];
    const verdicts = new Map([
      [1, { number: 1, hook: 10, standalone: 8, payoff: 6, emotion: 4, novelty: 2, overall: 80, repeats: null, note: "" }],
      [2, { number: 2, hook: 2, standalone: 4, payoff: 6, emotion: 8, novelty: 10, overall: 80, repeats: null, note: "" }],
    ]);
    const ranked = rankPool(clips, verdicts, [], { limit: 2, minScore: 0, editorialProfile: "educational" });

    expect(ranked.map((clip) => clip.title)).toEqual(["Explicación", "Gancho"]);
  });
});
