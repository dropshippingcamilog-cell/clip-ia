import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRetryAfter, ProviderError } from "@/lib/providers/deepgram";
import { proposeClips, splitSegments, tooLargeError } from "@/lib/ai/clips";
import { withProviderWaits } from "@/lib/ai/rate-limit";
import { clipRequestSchema, type TimedSegment } from "@/lib/clips/select";

const segments: TimedSegment[] = Array.from({ length: 60 }, (_, index) => ({ start: index * 10, end: index * 10 + 9, text: `frase número ${index} con algo de texto para medir` }));

describe("provider limits", () => {
  it("reads wait times from headers and provider messages", () => {
    expect(parseRetryAfter("12")).toBe(12);
    expect(parseRetryAfter(null, "Rate limit reached. Please try again in 1m23.5s.")).toBe(84);
    expect(parseRetryAfter(null, "Please try again in 7.2s")).toBe(8);
    expect(parseRetryAfter(null, '{"retryDelay": "35s"}')).toBe(35);
    expect(parseRetryAfter(null, "nothing")).toBeUndefined();
  });

  it("suggests how many parts fit a per-minute token limit", () => {
    const error = tooLargeError("Request too large ... (ITPM): Limit 7000, Requested 28036, please reduce your message size");
    expect(error.code).toBe("llm_request_too_large");
    expect(error.suggestedParts).toBe(6);
    expect(tooLargeError("context_length_exceeded").suggestedParts).toBe(2);
  });

  it("splits segments into contiguous overlapping parts that cover everything", () => {
    const parts = splitSegments(segments, 4);
    expect(parts).toHaveLength(4);
    expect(parts[0][0]).toBe(segments[0]);
    expect(parts.at(-1)!.at(-1)).toBe(segments.at(-1));
    expect(parts[1][0].start).toBeLessThan(parts[0].at(-1)!.end);
  });

  it("waits the time the provider asks and retries, but not forever", async () => {
    const sleep = vi.fn(async () => undefined);
    const waits: number[] = [];
    let calls = 0;
    const result = await withProviderWaits(async () => {
      calls += 1;
      if (calls < 3) throw new ProviderError("limit", "llm_rate_limited", true, { retryAfterSeconds: 5 });
      return "ok";
    }, { sleep, onWait: (seconds) => { waits.push(seconds); } });
    expect(result).toBe("ok");
    expect(waits).toEqual([6, 6]);
    await expect(withProviderWaits(async () => { throw new ProviderError("limit", "llm_rate_limited", true, { retryAfterSeconds: 5 }); }, { sleep, maxAttempts: 2 })).rejects.toThrow("limit");
    await expect(withProviderWaits(async () => { throw new ProviderError("auth", "llm_auth_error", false); }, { sleep })).rejects.toThrow("auth");
  });
});

describe("clip detection on a small token budget", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("splits after a 413, waits out a 429 and merges the parts", async () => {
    const clip = { start_seconds: 10, end_seconds: 40, title: "t", hook: "h", reason: "r", score: 70, hashtags: [] };
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      call += 1;
      if (call === 1) return new Response(JSON.stringify({ error: { message: "Request too large for model: Limit 7000, Requested 14000, please reduce your message size" } }), { status: 413 });
      if (call === 3) return new Response(JSON.stringify({ error: { message: "Rate limit reached. Please try again in 0.01s" } }), { status: 429 });
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ clips: [clip] }) } }] }), { status: 200 });
    }));
    const waits: number[] = [];
    const parts: Array<[number, number]> = [];
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const promise = proposeClips({ provider: "groq", model: "m", apiKey: "k" }, segments, "es", clipRequestSchema.parse({}), { onWait: (s) => { waits.push(s); }, onPart: (done, total) => { parts.push([done, total]); } });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result).toHaveLength(3);
    expect(waits).toEqual([2]);
    expect(parts.at(-1)).toEqual([3, 3]);
  });
});

describe("truncated replies", () => {
  it("keeps the whole clip objects from a reply cut mid-way", async () => {
    const { salvageClipCandidates } = await import("@/lib/ai/json");
    const one = { start_seconds: 1, end_seconds: 30, title: "Uno {con} llaves", hook: "h \"citado\"", reason: "r", score: 90, hashtags: ["a"] };
    const text = `{"clips":[${JSON.stringify(one)},${JSON.stringify({ ...one, title: "Dos" })},{"start_seconds":50,"end_seconds":80,"title":"Tres","hook":"cort`;
    expect(salvageClipCandidates(text).map((clip) => clip.title)).toEqual(["Uno {con} llaves", "Dos"]);
    expect(salvageClipCandidates("nada")).toEqual([]);
  });
});
