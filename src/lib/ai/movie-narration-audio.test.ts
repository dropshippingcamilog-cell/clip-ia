import { describe, expect, it } from "vitest";
import { joinMovieNarrationWavs, movieNarrationLengthStatus, movieNarrationSynthesisTimeoutMs, movieNarrationWordBounds, normalizeMovieChapterSummary, splitMovieNarrationSentences } from "./movie-narration-audio";

function wav(seconds: number, sampleRate = 1_000) {
  const data = Buffer.alloc(seconds * sampleRate * 2);
  const result = Buffer.alloc(44 + data.length);
  result.write("RIFF", 0, "ascii");
  result.writeUInt32LE(36 + data.length, 4);
  result.write("WAVE", 8, "ascii");
  result.write("fmt ", 12, "ascii");
  result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20);
  result.writeUInt16LE(1, 22);
  result.writeUInt32LE(sampleRate, 24);
  result.writeUInt32LE(sampleRate * 2, 28);
  result.writeUInt16LE(2, 32);
  result.writeUInt16LE(16, 34);
  result.write("data", 36, "ascii");
  result.writeUInt32LE(data.length, 40);
  data.copy(result, 44);
  return result;
}

describe("movie narration audio timing", () => {
  it("splits the narration into sentence units and keeps inverted Spanish punctuation", () => {
    expect(splitMovieNarrationSentences("¿Qué busca? Lo descubrirá pronto. ¡Pero no será fácil!")).toEqual([
      "¿Qué busca?",
      "Lo descubrirá pronto.",
      "¡Pero no será fácil!",
    ]);
  });

  it("keeps a continuous recap as sentence units instead of compressing it to four captions", () => {
    const narration = Array.from({ length: 18 }, (_, index) => `La escena ${index + 1} hace avanzar la historia.`).join(" ");
    expect(splitMovieNarrationSentences(narration)).toHaveLength(18);
    const longNarration = Array.from({ length: 80 }, (_, index) => `La escena ${index + 1} cambia el rumbo.`).join(" ");
    expect(splitMovieNarrationSentences(longNarration)).toHaveLength(72);
    expect(splitMovieNarrationSentences(longNarration).join(" ")).toContain("La escena 80 cambia el rumbo.");
  });

  it("scales the script to fill two-to-five-minute movie parts", () => {
    expect(movieNarrationWordBounds(120)).toEqual({ min: 234, target: 264, max: 294 });
    expect(movieNarrationWordBounds(300)).toEqual({ min: 585, target: 660, max: 735 });
  });

  it("classifies short and long movie scripts so they can be corrected before retrying the job", () => {
    expect(movieNarrationLengthStatus(200, 120)).toBe("expand");
    expect(movieNarrationLengthStatus(264, 120)).toBe("valid");
    expect(movieNarrationLengthStatus(320, 120)).toBe("condense");
  });

  it("rejects an invalid chapter summary locally so it can be skipped without failing the movie search", () => {
    expect(normalizeMovieChapterSummary("Solo una frase.")).toBeNull();
    expect(normalizeMovieChapterSummary(Array.from({ length: 12 }, () => "palabra").join(" "))).toBe(Array.from({ length: 12 }, () => "palabra").join(" "));
  });

  it("gives Piper more time for longer movie scripts without allowing an unbounded process", () => {
    expect(movieNarrationSynthesisTimeoutMs(1, 1)).toBe(180_000);
    expect(movieNarrationSynthesisTimeoutMs(30, 300)).toBe(330_000);
    expect(movieNarrationSynthesisTimeoutMs(72, 760)).toBe(600_000);
  });

  it("returns caption times measured from the actual sentence WAVs, including the inserted breath pause", () => {
    const narration = joinMovieNarrationWavs([wav(1), wav(0.5)], ["Primera frase.", "Segunda frase."], 0.2);
    expect(narration.segments).toEqual([
      { start: 0, end: 1, text: "Primera frase." },
      { start: 1.2, end: 1.7, text: "Segunda frase." },
    ]);
    expect(narration.duration).toBeCloseTo(1.7);
    expect(narration.wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(narration.wav.readUInt32LE(40)).toBe(narration.wav.length - 44);
  });

  it("rejects mismatched phrases and incompatible sample formats", () => {
    expect(() => joinMovieNarrationWavs([wav(1)], ["Uno.", "Dos."])).toThrow("no coinciden");
    expect(() => joinMovieNarrationWavs([wav(1), wav(1, 2_000)], ["Uno.", "Dos."])).toThrow("incompatibles");
  });
});
