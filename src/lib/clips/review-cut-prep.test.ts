import { describe, expect, it } from "vitest";
import type { SelectedClip, TimedSegment } from "./select";
import { prepareTranscriptCutsForReview } from "./review-cut-prep";

const segments = (...lines: Array<[number, number, string]>): TimedSegment[] => lines.map(([start, end, text]) => ({ start, end, text }));
const clip = (startSeconds: number, endSeconds: number, excerpt: string): SelectedClip => ({
  rank: 1,
  startSeconds,
  endSeconds,
  title: "Idea",
  hook: "Gancho",
  reason: "Momento",
  score: 80,
  hashtags: [],
  excerpt,
});
const options = (transcript: TimedSegment[], contentMode = "general") => ({
  segments: transcript,
  minSeconds: 15,
  maxSeconds: 60,
  mediaDuration: 120,
  layout: "follow",
  contentMode,
  enabled: true,
});

describe("preparación del corte antes de la revisión editorial", () => {
  it("evalúa un inicio más fuerte y vuelve a construir el texto del corte", () => {
    const transcript = segments(
      [10, 14, "La gente suele empezar con una explicación larga y no llega al punto enseguida."],
      [14, 19, "¿Sabías que el 90% de los casos se resuelve con una regla?"],
      [19, 42, "La regla es muy sencilla y la puedes aplicar hoy mismo."],
    );
    const [prepared] = prepareTranscriptCutsForReview([clip(10, 42, transcript.map((item) => item.text).join(" "))], options(transcript));

    expect(prepared.startSeconds).toBeGreaterThan(13.5);
    expect(prepared.excerpt).toContain("¿Sabías que el 90%");
    expect(prepared.excerpt).not.toContain("La gente suele empezar");
    expect(prepared.score).toBe(80);
  });

  it("mantiene el cierre cuando el rango propuesto corta una frase", () => {
    const transcript = segments(
      [0, 10, "Empiezo contándote lo que pasó aquel año."],
      [10, 20, "Nadie creía que fuera posible lograrlo"],
      [20, 30, "pero lo hicimos con muy poco dinero."],
      [30, 40, "Después todo cambió para siempre."],
    );
    const [prepared] = prepareTranscriptCutsForReview([clip(0, 20, "Empiezo contándote lo que pasó. Nadie creía que fuera posible lograrlo")], options(transcript));

    expect(prepared.endSeconds).toBeGreaterThanOrEqual(30);
    expect(prepared.excerpt).toContain("pero lo hicimos");
  });

  it.each(["humor", "music", "movie_highlights", "hook"])("preserva el ritmo y la preparación de %s", (contentMode) => {
    const transcript = segments(
      [10, 14, "La verdad es que esto es complicado y tiene varias partes."],
      [14, 19, "¿Sabías que el 90% de los casos se resuelve con una regla?"],
      [19, 42, "La regla es muy sencilla y la puedes aplicar hoy mismo."],
    );
    const original = clip(10, 42, "La verdad es que esto es complicado y tiene varias partes.");
    const [prepared] = prepareTranscriptCutsForReview([original], options(transcript, contentMode));

    expect(prepared).toBe(original);
  });

  it("no hace el recorte conversacional en Seguir la acción", () => {
    const transcript = segments([10, 14, "La verdad es que esto es complicado y tiene varias partes."], [14, 42, "¿Sabías que el 90% de los casos se resuelve con una regla?"]);
    const original = clip(10, 42, "Todo el texto");
    const [prepared] = prepareTranscriptCutsForReview([original], { ...options(transcript), layout: "motion" });

    expect(prepared).toBe(original);
  });
});
