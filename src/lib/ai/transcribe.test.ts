import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transcribeWhisperFile } from "@/lib/ai/whisper";

afterEach(() => vi.unstubAllGlobals());

describe("timestamp-capable transcription models", () => {
  it("sends OpenAI diarization requests in the model's required format", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clipia-transcribe-test-"));
    try {
      const path = join(directory, "audio.wav");
      await writeFile(path, new Uint8Array([1, 2, 3]));
      const forms: FormData[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        forms.push(init?.body as FormData);
        return new Response(JSON.stringify({ duration: 12, text: "Hola", segments: [{ start: 1, end: 4, text: "Hola", speaker: "A" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }));

      const result = await transcribeWhisperFile("openai", path, 30, "sk-test", "gpt-4o-transcribe-diarize");
      expect(forms[0].get("response_format")).toBe("diarized_json");
      expect(forms[0].get("chunking_strategy")).toBe("auto");
      expect(forms[0].getAll("timestamp_granularities[]")).toEqual([]);
      expect(result.timedSegments).toEqual([{ start: 31, end: 34, text: "Hola", speaker: "A" }]);
      expect(result.timedWords).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps Whisper's verbose timestamps for word-level captions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clipia-transcribe-test-"));
    try {
      const path = join(directory, "audio.wav");
      await writeFile(path, new Uint8Array([1, 2, 3]));
      const forms: FormData[] = [];
      vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        forms.push(init?.body as FormData);
        return new Response(JSON.stringify({ duration: 3, text: "Hola", segments: [{ start: 0, end: 1, text: "Hola" }], words: [{ start: 0, end: 1, word: "Hola" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }));

      const result = await transcribeWhisperFile("groq", path, 10, "gsk-test", "whisper-large-v3-turbo");
      expect(forms[0].get("response_format")).toBe("verbose_json");
      expect(forms[0].getAll("timestamp_granularities[]")).toEqual(["word", "segment"]);
      expect(result.timedSegments).toEqual([{ start: 10, end: 11, text: "Hola" }]);
      expect(result.timedWords).toEqual([{ start: 10, end: 11, text: "Hola" }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rebuilds timed segments from Whisper word timestamps when the response omits segments", async () => {
    const directory = await mkdtemp(join(tmpdir(), "clipia-transcribe-test-"));
    try {
      const path = join(directory, "audio.wav");
      await writeFile(path, new Uint8Array([1, 2, 3]));
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        duration: 3,
        text: "Hola, mundo.",
        segments: [],
        words: [{ start: 0.2, end: 0.7, word: "Hola," }, { start: 0.8, end: 1.4, word: "mundo." }],
      }), { status: 200, headers: { "content-type": "application/json" } })));

      const result = await transcribeWhisperFile("groq", path, 10, "gsk-test", "whisper-large-v3-turbo");
      expect(result.timedSegments).toEqual([{ start: 10.2, end: 11.4, text: "Hola, mundo." }]);
      expect(result.timedWords).toHaveLength(2);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
