import { afterEach, describe, expect, it, vi } from "vitest";
import { proposeClips, refineClips, type ClipModelConfig } from "@/lib/ai/clips";
import { clipRequestSchema, type TimedSegment } from "@/lib/clips/select";

// Simulated replies in each provider's real wire format, so every provider path runs end to end without keys.
const clip = { start_seconds: 10, end_seconds: 45, title: "Título", hook: "Gancho", reason: "Razón", score: 80, hashtags: ["a"], payoff: "Cierre." };
const clipsJson = JSON.stringify({ clips: [clip] });
const segments: TimedSegment[] = Array.from({ length: 40 }, (_, index) => ({ start: index * 10, end: index * 10 + 9, text: `Frase número ${index} con contenido.` }));
const request = clipRequestSchema.parse({});

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
function stubFetch(replies: Array<(call: Call) => Response>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => { headers[key] = value; });
    const call = { url: String(input instanceof Request ? input.url : input), headers, body: init?.body ? JSON.parse(String(init.body)) : {} };
    calls.push(call);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    return reply(call);
  }));
  return calls;
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const chatReply = (content: string, finish = "stop") => json({ choices: [{ finish_reason: finish, message: { content } }] });

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("OpenAI", () => {
  const config: ClipModelConfig = { provider: "openai", model: "gpt-5", apiKey: "sk-test" };
  it("asks for strict JSON schema and parses the reply", async () => {
    const calls = stubFetch([() => chatReply(clipsJson)]);
    const result = await proposeClips(config, segments, "es", request);
    expect(result).toEqual([clip]);
    expect(calls[0].url).toBe("https://api.openai.com/v1/chat/completions");
    expect(calls[0].headers.authorization).toBe("Bearer sk-test");
    expect(calls[0].body.response_format).toMatchObject({ type: "json_schema", json_schema: { strict: true } });
    expect(calls[0].body).not.toHaveProperty("reasoning_effort");
  });

  it("falls back to a looser JSON mode when the model rejects the schema", async () => {
    const calls = stubFetch([() => json({ error: { message: "response_format json_schema is not supported with this model" } }, 400), () => chatReply(clipsJson)]);
    expect(await proposeClips(config, segments, "es", request)).toHaveLength(1);
    expect(calls[1].body.response_format).toEqual({ type: "json_object" });
  });

  it("reads text content parts and retries without an unsupported output token parameter", async () => {
    const calls = stubFetch([
      () => json({ error: { message: "Output tokens per minute (OTPM): Limit 900, Requested 1800; reduce max_tokens" } }, 429),
      () => json({ error: { message: "Unsupported parameter: max_completion_tokens" } }, 400),
      () => json({ choices: [{ finish_reason: "stop", message: { content: [{ type: "text", text: clipsJson }] } }] }),
    ]);
    const waits: number[] = [];
    expect(await proposeClips({ provider: "groq", model: "groq-adaptive-output-test", apiKey: "gsk" }, segments, "es", request, { onWait: (seconds) => { waits.push(seconds); } })).toEqual([clip]);
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([]);
    expect(calls[1].body.max_completion_tokens).toBe(765);
    expect(calls[2].body.max_tokens).toBe(765);
  });

  it("splits the transcript on context_length_exceeded instead of changing the JSON mode", async () => {
    const calls = stubFetch([() => json({ error: { code: "context_length_exceeded", message: "This model's maximum context length is 8192 tokens" } }, 400), () => chatReply(clipsJson)]);
    const result = await proposeClips(config, segments, "es", request, {}, [], { sourceTitle: "Entrevista del canal" });
    expect(result).toHaveLength(2);
    expect(calls[1].body.response_format).toMatchObject({ type: "json_schema" });
    const splitPrompt = (calls[1].body.messages as Array<{ content: string }>)[1].content;
    expect(splitPrompt).toContain("Video title or filename (context only");
    expect(splitPrompt).toContain("<video_wide_transcript_context>");
    expect(splitPrompt).toContain("Frase número 39");
    const nextPartPrompt = (calls[2].body.messages as Array<{ content: string }>)[1].content;
    expect(nextPartPrompt).toContain(clip.title);
  });
});

describe("OpenRouter", () => {
  it("uses the OpenRouter endpoint with JSON mode and an app title", async () => {
    const calls = stubFetch([() => chatReply("```json\n" + clipsJson + "\n```")]);
    expect(await proposeClips({ provider: "openrouter", model: "anthropic/claude-x", apiKey: "sk-or" }, segments, "es", request)).toHaveLength(1);
    expect(calls[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0].headers["x-title"]).toBe("Clip IA");
    expect(calls[0].body.response_format).toEqual({ type: "json_object" });
  });
});

describe("Groq", () => {
  it("turns reasoning down only for Groq reasoning models", async () => {
    const calls = stubFetch([() => chatReply("<think>pensando {no json}</think>" + clipsJson)]);
    expect(await proposeClips({ provider: "groq", model: "qwen/qwen3-32b", apiKey: "gsk" }, segments, "es", request)).toHaveLength(1);
    expect(calls[0].body.reasoning_effort).toBe("none");
  });
});

describe("Gemini", () => {
  const config: ClipModelConfig = { provider: "gemini", model: "gemini-2.5-flash", apiKey: "AIza-test" };
  it("calls generateContent with the key header and ignores thought parts", async () => {
    const calls = stubFetch([() => json({ candidates: [{ finishReason: "STOP", content: { parts: [{ thought: true, text: "razonando { ..." }, { text: clipsJson }] } }] })]);
    expect(await proposeClips(config, segments, "es", request)).toEqual([clip]);
    expect(calls[0].url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    expect(calls[0].headers["x-goog-api-key"]).toBe("AIza-test");
    expect(calls[0].body.generationConfig).toMatchObject({ responseMimeType: "application/json" });
  });

  it("waits the retryDelay Gemini asks for on 429", async () => {
    stubFetch([
      () => json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "3s" }] } }, 429),
      () => json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: clipsJson }] } }] }),
    ]);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const waits: number[] = [];
    const promise = proposeClips(config, segments, "es", request, { onWait: (seconds) => { waits.push(seconds); } });
    await vi.runAllTimersAsync();
    expect(await promise).toHaveLength(1);
    expect(waits).toEqual([4]);
  });

  it("reports blocked content as a refusal", async () => {
    stubFetch([() => json({ promptFeedback: { blockReason: "SAFETY" } })]);
    await expect(proposeClips(config, segments, "es", request)).rejects.toMatchObject({ code: "llm_refusal" });
  });
});

describe("Claude (Anthropic)", () => {
  const config: ClipModelConfig = { provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-test" };
  const message = (text: string, stop = "end_turn") => json({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });

  it("uses structured output and parses the reply", async () => {
    const calls = stubFetch([() => message(clipsJson)]);
    expect(await proposeClips(config, segments, "es", request)).toEqual([clip]);
    expect(calls[0].url).toContain("/v1/messages");
    expect(calls[0].headers["x-api-key"]).toBe("sk-ant-test");
    expect(calls[0].body).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default" });
    expect((calls[0].body.output_config as { format: { type: string } }).format.type).toBe("json_schema");
  });

  it("leaves room for the thinking of the Claude 5 models, and keeps the old limit for older ones", async () => {
    const calls = stubFetch([() => message(clipsJson)]);
    await proposeClips({ ...config, model: "claude-haiku-5-5" }, segments, "es", request);
    expect(calls[0].body.max_tokens).toBe(16000);
    const older = stubFetch([() => message(clipsJson)]);
    await proposeClips({ ...config, model: "claude-haiku-4-5" }, segments, "es", request);
    expect(older[0].body.max_tokens).toBe(4096);
  });

  it("splits when the prompt is too long and sends no fallback for older models", async () => {
    const calls = stubFetch([
      () => json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 250000 tokens > 200000 maximum" } }, 400),
      () => message(clipsJson),
    ]);
    const result = await proposeClips({ ...config, model: "claude-haiku-4-5" }, segments, "es", request);
    expect(result).toHaveLength(2);
    expect(calls[0].body).not.toHaveProperty("fallbacks");
  });
});

describe("second pass", () => {
  it("sends each clip with its surrounding transcript and returns the corrected ranges", async () => {
    const calls = stubFetch([() => chatReply(JSON.stringify({ clips: [{ ...clip, end_seconds: 75 }] }))]);
    const refined = await refineClips({ provider: "openai", model: "gpt-5", apiKey: "k" }, [{ startSeconds: 10, endSeconds: 45, title: "T", hook: "H", reason: "R", score: 80, hashtags: [] }], segments, "es", { min: 30, max: 90 }, {}, { sourceTitle: "Entrevista", transcriptOverview: "El video trata sobre decisiones difíciles.", focus: "historias personales" });
    expect(refined[0].end_seconds).toBe(75);
    const prompt = (calls[0].body.messages as Array<{ content: string }>)[1].content;
    expect(prompt).toContain('<clip number="1" start_seconds="10.0" end_seconds="45.0"');
    expect(prompt).toContain("Frase número 6 con contenido.");
    expect(prompt).not.toContain("Frase número 7 con contenido.");
    expect(prompt).toContain("El video trata sobre decisiones difíciles.");
    expect(prompt).toContain("historias personales");
  });
});
