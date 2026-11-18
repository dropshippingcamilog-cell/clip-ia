import { describe, expect, it } from "vitest";
import { clipsFromSignals } from "./signal-clips";
import { buildClipInstructions, clipDurationPreset, clipRequestSchema, normalizeCandidates } from "./select";

describe("modo Música", () => {
  it("acepta música como opción independiente y mantiene los modos existentes", () => {
    expect(clipRequestSchema.parse({}).contentMode).toBe("general");
    expect(clipRequestSchema.parse({ layout: "follow", contentMode: "music" })).toMatchObject({ layout: "follow", contentMode: "music" });
    expect(clipRequestSchema.parse({ layout: "motion", motionTarget: "ball" })).toMatchObject({ layout: "motion", motionTarget: "ball", contentMode: "general" });
  });

  it("usa 15-45 s solo cuando Música tiene duración automática", () => {
    expect(clipDurationPreset({ duration: "auto", layout: "follow", contentMode: "music" })).toMatchObject({ min: 15, max: 45 });
    expect(clipDurationPreset({ duration: "short", layout: "follow", contentMode: "music" })).toMatchObject({ min: 10, max: 30 });
    expect(clipDurationPreset({ duration: "auto", layout: "follow", contentMode: "general" })).toMatchObject({ min: 30, max: 90 });
  });

  it("da instrucciones musicales solo al modo Música y acepta instrumentales", () => {
    const music = { maxClips: 4, layout: "follow" as const, duration: "auto" as const, contentMode: "music" as const, motionTarget: "auto" as const };
    const general = { ...music, contentMode: "general" as const };
    expect(buildClipInstructions(music, "Spanish")).toContain("Instrumental passages are valid");
    const cues = [{ startSeconds: 60, endSeconds: 66, peakSeconds: 63, energy: 80, contrastDb: 2.2, tempoBpm: 120, beatPeriodSeconds: 0.5, beatOffsetSeconds: 0.1, repetitionGroup: 1 }];
    const musicPrompt = buildClipInstructions(music, "Spanish", [], { musicCues: cues, audioCues: [{ startSeconds: 60, endSeconds: 66, peakSeconds: 63, excessDb: 20 }], audioEvents: [{ startSeconds: 60, endSeconds: 66, peakSeconds: 63, label: "speech", confidence: 0.8 }] });
    expect(musicPrompt).toContain("broad spectral texture");
    expect(musicPrompt).toContain("estimated beat grid");
    expect(musicPrompt).toContain("repeated audio section");
    expect(musicPrompt).not.toContain("<audio_energy_peaks>");
    expect(musicPrompt).not.toContain("<likely_audio_event_classes>");
    const generalPrompt = buildClipInstructions(general, "Spanish", [], { audioCues: [{ startSeconds: 60, endSeconds: 66, peakSeconds: 63, excessDb: 20 }] });
    expect(generalPrompt).toContain("<audio_energy_peaks>");
    expect(buildClipInstructions(general, "Spanish")).not.toContain("This is the creator's Music mode");
  });

  it("alinea cortes musicales a los bordes de letra con tiempo y evita repetir una frase larga", () => {
    const music = clipRequestSchema.parse({ maxClips: 4, duration: "auto", contentMode: "music" });
    const timedWords = [{ start: 41.6, end: 42, text: "verse" }, { start: 72, end: 72.3, text: "line." }];
    const aligned = normalizeCandidates(
      [{ start_seconds: 42, end_seconds: 72, title: "Letra", hook: "hook", reason: "reason", score: 90, hashtags: [], payoff: "" }],
      { segments: [{ start: 41.6, end: 72.3, text: "Una frase musical completa." }], words: timedWords },
      music,
      120,
    );
    expect(aligned[0]).toMatchObject({ startSeconds: 41.6, endSeconds: 72.3 });

    const chorus = "sing with me tonight we are alive under the bright open sky";
    const repeated = normalizeCandidates(
      [
        { start_seconds: 10, end_seconds: 40, title: "First", hook: "hook", reason: "reason", score: 92, hashtags: [], payoff: "" },
        { start_seconds: 60, end_seconds: 90, title: "Repeat", hook: "hook", reason: "reason", score: 88, hashtags: [], payoff: "" },
      ],
      { segments: [
        { start: 10, end: 40, text: `${chorus} and the first verse tells a different story about a distant road` },
        { start: 60, end: 90, text: `${chorus} and the second verse describes a different city in the morning` },
      ], words: null },
      music,
      120,
    );
    expect(repeated).toHaveLength(1);
    expect(repeated[0].title).toBe("First");
  });

  it("selecciona por señales musicales sin usar movimiento o picos genéricos", async () => {
    const selected = await clipsFromSignals({
      context: {
        musicCues: [
          { startSeconds: 58, endSeconds: 64, peakSeconds: 61, energy: 82, contrastDb: 2.4, beatPeriodSeconds: 0.5, beatOffsetSeconds: 0.1, repetitionGroup: 1 },
          { startSeconds: 98, endSeconds: 104, peakSeconds: 101, energy: 76, contrastDb: 1.8, beatPeriodSeconds: 0.5, beatOffsetSeconds: 0.1, repetitionGroup: 1 },
        ],
        audioCues: [{ startSeconds: 118, endSeconds: 121, peakSeconds: 120, excessDb: 22 }],
        visualActionCues: [{ startSeconds: 178, endSeconds: 181, peakSeconds: 180, strength: 95 }],
      },
      request: { maxClips: 4, layout: "follow", duration: "auto", contentMode: "music", editorialProfile: "general", selectionPolicy: "quality", strictSelection: false, motionTarget: "auto" },
      segments: [],
      mediaDuration: 240,
      collision: false,
      allowAudioOnly: true,
      musicMode: true,
    });

    expect(selected).toHaveLength(1);
    expect(selected[0].startSeconds).toBeCloseTo(48.6);
    expect(selected[0].title).toContain("musical");
  });
});
