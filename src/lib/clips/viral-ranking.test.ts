import { describe, expect, it } from "vitest";
import { buildJudgePrompt, parseJudgeReply, rankPool, type JudgeVerdict } from "./judge";
import { buildClipInstructions, type SelectedClip } from "./select";

const clip = (index: number, score = 75): SelectedClip => ({
  rank: index, startSeconds: index * 60, endSeconds: index * 60 + 40, title: `Clip ${index}`, hook: "h", reason: "r", score, hashtags: [], excerpt: "texto",
});
const verdict = (number: number, overall: number, viral: number | null, opening: number | null = 5, pattern: string | null = null): JudgeVerdict => ({
  number, hook: 7, standalone: 7, payoff: 7, emotion: 7, novelty: 7, overall, repeats: null, note: "", viral, opening, pattern,
});
const noSignals = { replay: null, audio: null, motion: null, pace: null };

describe("orden con potencial viral", () => {
  const options = { limit: 10, layout: "follow" as const, contentMode: "general" as const };

  it("no cambia cuántos pasan: solo el orden de los que ya pasan", () => {
    const pool = [clip(1), clip(2), clip(3), clip(4)];
    // El 4 no llega a la nota mínima aunque sea muy viral; el 3 es el más viral de los que pasan.
    const verdicts = new Map([[1, verdict(1, 80, 3)], [2, verdict(2, 78, 5)], [3, verdict(3, 76, 10, 9, "hot_take")], [4, verdict(4, 40, 10)]]);
    const ranked = rankPool(pool, verdicts, pool.map(() => noSignals), options);
    expect(ranked).toHaveLength(3);
    expect(ranked[0].startSeconds).toBe(180);
    expect(ranked[0].viralPattern).toBe("hot_take");
    expect(ranked[0].reason).toContain("patrón viral: Opinión polémica");
    // La nota (la que decide quién pasa) no se toca.
    expect(ranked.find((item) => item.startSeconds === 180)?.score).toBeLessThan(ranked.find((item) => item.startSeconds === 60)!.score);
  });

  it("sin notas virales el orden es el de siempre", () => {
    const pool = [clip(1), clip(2)];
    const verdicts = new Map([[1, verdict(1, 70, null, null)], [2, verdict(2, 85, null, null)]]);
    const ranked = rankPool(pool, verdicts, pool.map(() => noSignals), options);
    expect(ranked.map((item) => item.startSeconds)).toEqual([120, 60]);
  });

  it("se puede desactivar", () => {
    process.env.CLIPS_VIRAL_PROFILE = "false";
    try {
      const pool = [clip(1), clip(2)];
      const verdicts = new Map([[1, verdict(1, 80, 2)], [2, verdict(2, 78, 10)]]);
      expect(rankPool(pool, verdicts, pool.map(() => noSignals), options)[0].startSeconds).toBe(60);
    } finally {
      delete process.env.CLIPS_VIRAL_PROFILE;
    }
  });
});

describe("instrucciones por modo", () => {
  it("la búsqueda recibe el catálogo viral y la regla de arranque del modo", () => {
    const talk = buildClipInstructions({ maxClips: 5, duration: "short", layout: "follow" } as never, "es");
    expect(talk).toContain("hot_take:");
    expect(talk).toContain("viral_pattern:");
    const sport = buildClipInstructions({ maxClips: 5, duration: "short", layout: "motion" } as never, "es");
    expect(sport).toContain("great_goal:");
    expect(sport).not.toContain("hot_take:");
    const song = buildClipInstructions({ maxClips: 5, duration: "short", layout: "follow", contentMode: "music" } as never, "es");
    expect(song).toContain("chorus:");
  });

  it("por defecto el revisor puntúa como siempre (su nota decide cuántos pasan)", () => {
    const prompt = buildJudgePrompt([{ number: 1, title: "t", hook: "h", reason: "r", score: 70, seconds: 30, excerpt: "e", signals: [] }], { layout: "follow" });
    expect(prompt).not.toContain("- viral:");
    expect(prompt).not.toContain("\"viral\"");
  });

  it("con CLIPS_VIRAL_JUDGE=true el revisor pide potencial viral y arranque, y prueba al espectador sin contexto", () => {
    process.env.CLIPS_VIRAL_JUDGE = "true";
    try {
    const prompt = buildJudgePrompt([{ number: 1, title: "t", hook: "h", reason: "r", score: 70, seconds: 30, excerpt: "e", signals: [] }], { layout: "follow" });
    expect(prompt).toContain("- viral:");
    expect(prompt).toContain("- opening:");
    expect(prompt).toContain("stranger scrolling past");
    const song = buildJudgePrompt([{ number: 1, title: "t", hook: "h", reason: "r", score: 70, seconds: 30, excerpt: "e", signals: [] }], { layout: "follow", contentMode: "music" });
    expect(song).not.toContain("stranger scrolling past");
    } finally {
      delete process.env.CLIPS_VIRAL_JUDGE;
    }
  });

  it("lee las notas nuevas del revisor y tolera que falten", () => {
    const parsed = parseJudgeReply('{"clips":[{"number":1,"hook":7,"standalone":6,"payoff":8,"emotion":5,"novelty":6,"overall":78,"viral":9,"opening":4,"pattern":"Hot_Take","repeats":null,"note":"x"},{"number":2,"hook":7,"standalone":6,"payoff":8,"emotion":5,"novelty":6,"overall":70,"repeats":null,"note":"y"}]}');
    expect(parsed?.[0]).toMatchObject({ viral: 9, opening: 4, pattern: "hot_take" });
    expect(parsed?.[1]).toMatchObject({ viral: null, opening: null, pattern: null });
  });
});
