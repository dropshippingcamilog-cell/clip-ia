import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupWords, transcribeDeepgramFile } from "./deepgram";

afterEach(() => vi.unstubAllGlobals());

describe("transcription time grouping", () => {
  it("preserves provider timestamps and offsets across audio chunks", () => {
    const segments = groupWords([
      { start: 0.2, end: 0.45, word: "hola", punctuated_word: "Hola", speaker: 0 },
      { start: 0.5, end: 0.8, word: "mundo", punctuated_word: "mundo.", speaker: 0 },
      { start: 1.1, end: 1.4, word: "sí", punctuated_word: "Sí.", speaker: 1 },
    ], 60);

    expect(segments).toEqual([
      { start: 60.2, end: 60.8, text: "Hola mundo.", speaker: "speaker_0" },
      { start: 61.1, end: 61.4, text: "Sí.", speaker: "speaker_1" },
    ]);
  });

  it("splits long utterances into bounded segments", () => {
    const words = Array.from({ length: 16 }, (_, index) => ({ start: index, end: index + 0.5, word: `w${index}` }));
    const segments = groupWords(words);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.start).toBe(0);
    expect(segments[0]?.end).toBe(14.5);
    expect(segments[1]?.start).toBe(15);
  });

  it("reconstruye segmentos con tiempos desde las palabras si Deepgram devuelve utterances vacíos", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clipia-deepgram-test-"));
    try {
      const path = join(directory, "audio.ogg");
      await writeFile(path, new Uint8Array([1, 2, 3]));
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        metadata: { request_id: "test", duration: 2 },
        results: {
          channels: [{ detected_language: "en", alternatives: [{ transcript: "Play on.", words: [
            { start: 0.2, end: 0.7, word: "Play", punctuated_word: "Play" },
            { start: 0.8, end: 1.4, word: "on", punctuated_word: "on." },
          ] }] }],
          utterances: [{ start: 0, end: 2, transcript: "" }],
        },
      }), { status: 200, headers: { "content-type": "application/json" } })));

      const result = await transcribeDeepgramFile(path, 30, "dg-test-key");
      expect(result.timedSegments).toEqual([{ start: 30.2, end: 31.4, text: "Play on." }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
