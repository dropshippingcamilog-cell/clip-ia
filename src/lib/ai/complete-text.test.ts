import { afterEach, describe, expect, it, vi } from "vitest";
import { proposeClips, withThinkingRoom, type ClipModelConfig } from "@/lib/ai/clips";
import { completeText } from "@/lib/ai/thumbnail-text";
import { clipRequestSchema, type TimedSegment } from "@/lib/clips/select";
import { providerDetail } from "@/lib/providers/deepgram";
import { failure } from "@/worker/shared";

const segments: TimedSegment[] = Array.from({ length: 12 }, (_, index) => ({ start: index * 10, end: index * 10 + 9, text: `Frase número ${index} con contenido.` }));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = (text: string, stop = "end_turn") => json({ id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content: text ? [{ type: "text", text }] : [], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });

function stubFetch(reply: () => Response) {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(init?.body ? JSON.parse(String(init.body)) : {});
    return reply();
  }));
  return bodies;
}

const config = (model: string): ClipModelConfig => ({ provider: "anthropic", model, apiKey: "sk-ant-test" });

afterEach(() => vi.unstubAllGlobals());

describe("espacio para pensar en los textos cortos", () => {
  it("los modelos Claude 5 reciben espacio extra además del largo de la respuesta, los anteriores no", () => {
    expect(withThinkingRoom("claude-haiku-5-5", 700)).toBe(8700);
    expect(withThinkingRoom("claude-sonnet-5-5", 1940)).toBe(9940);
    expect(withThinkingRoom("claude-haiku-4-5-20251001", 700)).toBe(700);
    expect(withThinkingRoom("gpt-6-luna", 700)).toBe(700);
  });

  it("la petición a Claude 5 lleva el espacio extra", async () => {
    const bodies = stubFetch(() => message('{"ok":true}'));
    expect(await completeText(config("claude-haiku-5-5"), "p", "s", 700)).toBe('{"ok":true}');
    expect(bodies[0].max_tokens).toBe(8700);
    const older = stubFetch(() => message("{}"));
    await completeText(config("claude-haiku-4-5-20251001"), "p", "s", 700);
    expect(older[0].max_tokens).toBe(700);
  });

  it("una respuesta vacía cortada por el límite falla con un error claro, no como texto vacío", async () => {
    stubFetch(() => message("", "max_tokens"));
    await expect(completeText(config("claude-haiku-5-5"), "p", "s", 700)).rejects.toMatchObject({ code: "llm_truncated" });
  });
});

describe("motivo de los rechazos del proveedor", () => {
  it("Anthropic rechaza la solicitud: el motivo llega al registro, no al usuario", async () => {
    stubFetch(() => json({ type: "error", error: { type: "invalid_request_error", message: "max_tokens: 99999 > 64000, the maximum allowed" } }, 400));
    const error = await proposeClips(config("claude-haiku-5-5"), segments, "es", clipRequestSchema.parse({})).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "llm_http_400", message: "Anthropic rechazó la solicitud de detección de clips." });
    expect((error as { detail: string }).detail).toContain("max_tokens: 99999 > 64000");
    expect(failure(error)).toMatchObject({ code: "llm_http_400", detail: expect.stringContaining("max_tokens") });
    // The message the user sees never carries the provider's text.
    expect(failure(error).message).not.toContain("99999");
  });

  it("recorta el texto del proveedor a una línea de registro", () => {
    expect(providerDetail("  uno\n\n  dos   tres  ")).toBe("uno dos tres");
    expect(providerDetail("x".repeat(2000))).toHaveLength(600);
  });
});
