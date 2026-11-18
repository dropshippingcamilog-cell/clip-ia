import { afterEach, describe, expect, it, vi } from "vitest";
import { writeCoverText } from "@/lib/ai/thumbnail-text";
import type { ClipModelConfig } from "@/lib/ai/clips";

const cover = JSON.stringify({ idea: "Un misterio histórico", options: [{ text: "EL MISTERIO QUE CAMBIÓ TODO", highlight: "CAMBIÓ" }], best: 0 });
const clip = { title: "El misterio que cambió la historia", hook: "Nadie entendía qué había pasado", excerpt: "El descubrimiento cambió lo que sabíamos de la historia.", language: "es" };
const reply = (provider: ClipModelConfig["provider"]) => {
  if (provider === "anthropic") return { content: [{ type: "text", text: cover }] };
  if (provider === "gemini") return { candidates: [{ content: { parts: [{ text: cover }] } }] };
  return { choices: [{ message: { content: cover } }] };
};

afterEach(() => vi.unstubAllGlobals());

describe("cover generation across clip-capable providers", () => {
  it.each([
    ["anthropic", "https://api.anthropic.com/v1/messages"],
    ["openai", "https://api.openai.com/v1/chat/completions"],
    ["groq", "https://api.groq.com/openai/v1/chat/completions"],
    ["openrouter", "https://openrouter.ai/api/v1/chat/completions"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent"],
  ] as const)("uses %s for covers", async (provider, expectedUrl) => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input instanceof Request ? input.url : input)).toBe(expectedUrl);
      return new Response(JSON.stringify(reply(provider)), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await writeCoverText({ provider, model: provider === "gemini" ? "gemini-test" : "test-model", apiKey: "test-key" }, clip);
    expect(result).toEqual({ text: "EL MISTERIO QUE CAMBIÓ TODO", highlight: "CAMBIÓ" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries Groq without reasoning controls when a compatible endpoint rejects them", async () => {
    const calls: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(body);
      if (calls.length === 1) return new Response(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }), { status: 400 });
      return new Response(JSON.stringify(reply("groq")), { status: 200, headers: { "content-type": "application/json" } });
    }));
    expect(await writeCoverText({ provider: "groq", model: "qwen3-test", apiKey: "gsk-test" }, clip)).toEqual({ text: "EL MISTERIO QUE CAMBIÓ TODO", highlight: "CAMBIÓ" });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toHaveProperty("reasoning_effort", "none");
    expect(calls[1]).not.toHaveProperty("reasoning_effort");
  });
});
