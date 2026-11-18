import { describe, expect, it } from "vitest";
import { buildClipInstructions, CUE_FIRST_INSTRUCTIONS, SEMANTIC_RESCUE_INSTRUCTIONS, normalizeCandidates } from "./select";

const cueContext = { sourceTitle: "Mejores jugadas", visualActionCues: [{ startSeconds: 40, endSeconds: 48, peakSeconds: 44, strength: 90 }] };
const request = { maxClips: 3, layout: "motion", duration: "auto", contentMode: "general", motionTarget: "auto" } as never;

describe("búsqueda desde las jugadas (cue-first)", () => {
  it("usa los picos para descubrir momentos y conserva el umbral de calidad", () => {
    const normal = buildClipInstructions(request, "English", [], cueContext);
    const cueFirst = buildClipInstructions(request, "English", [], { ...cueContext, cueFirst: true });
    expect(normal).not.toContain(CUE_FIRST_INSTRUCTIONS.split("\n")[0]);
    expect(normal).toContain("If no moment meets the quality bar, return an empty list");
    expect(cueFirst).toContain("do NOT judge moments by the words");
    expect(cueFirst).toContain("If no moment meets the quality bar, return an empty list");
    expect(cueFirst).toContain("follow the inclusion floor specified below");
  });

  it("el rescate semántico busca temas diversos desde la transcripción aunque no haya señales de acción", () => {
    const rescue = buildClipInstructions({ maxClips: 3, layout: "follow", duration: "auto", contentMode: "general", motionTarget: "auto" } as never, "Spanish", [], { semanticRescue: true });
    expect(rescue).toContain(SEMANTIC_RESCUE_INSTRUCTIONS);
    expect(rescue).toContain("Use the conversation itself as primary evidence");
    expect(rescue).toContain("These are examples, not required categories");
    expect(rescue).toContain("If no moment meets the quality bar, return an empty list");
  });

  it("sin frases para ajustar, amplía el rango anclado al pico hasta la duración mínima", () => {
    const candidate = { start_seconds: 39, end_seconds: 52, title: "Una jugada intensa", hook: "Mira", reason: "Movimiento", score: 80, hashtags: [], payoff: "" };
    const transcript = { segments: [], words: null };
    expect(normalizeCandidates([candidate], transcript, request, 240, cueContext)).toHaveLength(0);
    const kept = normalizeCandidates([candidate], transcript, request, 240, { ...cueContext, cueFirst: true });
    expect(kept).toHaveLength(1);
    expect(kept[0].startSeconds).toBe(39);
    expect(kept[0].endSeconds - kept[0].startSeconds).toBe(30);
    // A proposal that holds no peak is not anchored to anything.
    expect(normalizeCandidates([{ ...candidate, start_seconds: 100, end_seconds: 113 }], transcript, request, 240, { ...cueContext, cueFirst: true })).toHaveLength(0);
  });
});
