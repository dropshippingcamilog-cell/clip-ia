import { describe, expect, it } from "vitest";
import { isFiller, keepExpression, planTightCut, sourceTimeFor } from "./tighten";

const w = (start: number, end: number, text: string) => ({ start, end, text });

describe("quitar silencios y muletillas", () => {
  it("reconoce muletillas puras y respeta palabras con significado", () => {
    for (const text of ["eh", "Ehh,", "em", "mmm", "uh", "um.", "hmm"]) expect(isFiller(text)).toBe(true);
    for (const text of ["este", "o", "sea", "me", "mi", "un", "en"]) expect(isFiller(text)).toBe(false);
  });

  it("acorta una pausa larga dejando aire a cada lado", () => {
    const cut = planTightCut([w(0, 0.4, "Hola"), w(0.5, 0.9, "a"), w(1, 1.4, "todos."), w(3.4, 3.8, "Hoy"), w(3.9, 4.3, "vamos.")], 6)!;
    expect(cut.pauses).toBe(1);
    expect(cut.keep).toEqual([{ start: 0, end: 1.6 }, { start: 3.25, end: 6 }]);
    expect(cut.removedSeconds).toBeCloseTo(1.65);
    expect(cut.outputDuration).toBeCloseTo(4.35);
  });

  it("corta las muletillas y el silencio del principio", () => {
    const cut = planTightCut([w(1.5, 1.9, "Bueno,"), w(2, 2.6, "eh"), w(2.7, 3.1, "esto"), w(3.2, 3.6, "pasó.")], 5)!;
    expect(cut.fillers).toBe(1);
    expect(cut.keep[0].start).toBeCloseTo(1.35);
    expect(cut.keep.some((span) => span.start <= 2.2 && span.end >= 2.4)).toBe(false);
    // The ending, with the reaction after the last word, stays.
    expect(cut.keep.at(-1)!.end).toBe(5);
  });

  it("no corta nada cuando el clip ya va fluido", () => {
    expect(planTightCut([w(0, 0.4, "Todo"), w(0.5, 0.9, "va"), w(1, 1.4, "bien.")], 2)).toBeNull();
  });

  it("traduce tiempos del video final al clip original", () => {
    const keep = [{ start: 0, end: 2 }, { start: 5, end: 8 }];
    expect(sourceTimeFor(1, keep)).toBe(1);
    expect(sourceTimeFor(3, keep)).toBe(6);
    expect(keepExpression(keep)).toBe("between(t,0,2)+between(t,5,8)");
  });
});

describe("render con pausas recortadas", () => {
  it("corta video y audio con los mismos tramos y ajusta la duración final", async () => {
    const { buildRenderArgs } = await import("@/lib/video/render");
    const keep = [{ start: 0, end: 2 }, { start: 5, end: 8 }];
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 10, duration: 8, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, keep });
    const graph = args[args.indexOf("-filter_complex") + 1];
    const audio = args[args.indexOf("-af") + 1];
    expect(graph.endsWith(",select='between(t,0,2)+between(t,5,8)',setpts=N/FRAME_RATE/TB[v]")).toBe(true);
    expect(audio.startsWith("aselect='between(t,0,2)+between(t,5,8)',asetpts=N/SR/TB,")).toBe(true);
    expect(audio).toContain("apad=whole_dur=5.000");
  });
});

describe("pausas con voz que la transcripción no recogió", () => {
  const words = [w(0, 0.5, "hola"), w(0.6, 1, "qué"), w(1.1, 1.5, "tal"), w(5, 5.4, "bien"), w(5.5, 6, "gracias")];

  it("no corta a través de voz detectada dentro de una pausa", () => {
    const cut = planTightCut(words, 8, [{ start: 3, end: 3.4 }]);
    expect(cut).not.toBeNull();
    // 1.7–2.85 y 3.55–4.85 se cortan; 2.85–3.55 (la voz y su margen) se queda.
    expect(cut!.keep.some((span) => span.start <= 2.86 && span.end >= 3.54)).toBe(true);
    expect(cut!.pauses).toBe(1);
  });

  it("sin voz detectada corta la pausa entera, como antes", () => {
    expect(planTightCut(words, 8, [])).toEqual(planTightCut(words, 8));
  });
});
