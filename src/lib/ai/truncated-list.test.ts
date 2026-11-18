import { afterEach, describe, expect, it, vi } from "vitest";
import { capAfterTruncation, clipsToAsk, proposeClips } from "@/lib/ai/clips";
import { clipRequestSchema, type TimedSegment } from "@/lib/clips/select";

const segments: TimedSegment[] = Array.from({ length: 30 }, (_, index) => ({ start: index * 10, end: index * 10 + 9, text: `frase número ${index} con algo de texto para medir` }));
const clip = { start_seconds: 10, end_seconds: 40, title: "t", hook: "h", reason: "r", score: 70, hashtags: [] };
const cut = () => new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "" } }] }), { status: 200 });
const done = (count: number) => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ clips: Array.from({ length: count }, () => clip) }) } }] }), { status: 200 });
/** How many clips the prompt of a request asks for. */
const asked = (call: unknown[]) => Number(/Find up to (\d+)/.exec(JSON.stringify(JSON.parse((call[1] as { body: string }).body).messages))?.[1]);

describe("lista más corta cuando el modelo corta la respuesta", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reintenta la misma parte pidiendo menos clips hasta que la respuesta llega entera", async () => {
    let call = 0;
    const fetchMock = vi.fn(async () => { call += 1; return call <= 2 ? cut() : done(4); });
    vi.stubGlobal("fetch", fetchMock);
    const result = await proposeClips({ provider: "groq", model: "reintenta-1", apiKey: "k" }, segments, "es", { ...clipRequestSchema.parse({}), maxClips: 16 });
    expect(result).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(asked)).toEqual([16, 11, 7]);
  });

  it("se acuerda de lo que funcionó con ese modelo y no vuelve a pedir demasiado", async () => {
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => { call += 1; return call === 1 ? cut() : done(3); }));
    const config = { provider: "groq" as const, model: "recuerda-1", apiKey: "k" };
    await proposeClips(config, segments, "es", { ...clipRequestSchema.parse({}), maxClips: 16 });
    const fetchMock = vi.fn(async () => done(3));
    vi.stubGlobal("fetch", fetchMock);
    await proposeClips(config, segments, "es", { ...clipRequestSchema.parse({}), maxClips: 16 });
    expect(asked(fetchMock.mock.calls[0])).toBe(11);
  });

  it("si ni con la lista mínima llega la respuesta, falla con el mismo error de antes", async () => {
    const fetchMock = vi.fn(async () => cut());
    vi.stubGlobal("fetch", fetchMock);
    await expect(proposeClips({ provider: "groq", model: "falla-1", apiKey: "k" }, segments, "es", { ...clipRequestSchema.parse({}), maxClips: 16 })).rejects.toMatchObject({ code: "llm_truncated" });
    expect(fetchMock.mock.calls.map(asked)).toEqual([16, 11, 7, 4]);
  });

  it("una petición pequeña que ya cabe no se toca", async () => {
    const fetchMock = vi.fn(async () => done(2));
    vi.stubGlobal("fetch", fetchMock);
    await proposeClips({ provider: "groq", model: "pequena-1", apiKey: "k" }, segments, "es", { ...clipRequestSchema.parse({}), maxClips: 8 });
    expect(fetchMock.mock.calls.map(asked)).toEqual([8]);
  });
});

describe("cuántos clips pedir", () => {
  it("sin límites aprendidos pide lo que se pidió", () => {
    expect(clipsToAsk(16, undefined, undefined)).toBe(16);
  });

  it("respeta el límite por minuto del proveedor y lo que ya se sabe que cabe", () => {
    expect(clipsToAsk(16, 1000, undefined)).toBe(5);
    expect(clipsToAsk(16, undefined, 11)).toBe(11);
    expect(clipsToAsk(2, undefined, 11)).toBe(2);
  });

  it("tras un corte baja un 30 % y se detiene antes de quedarse sin lista", () => {
    expect(capAfterTruncation(16)).toBe(11);
    expect(capAfterTruncation(11)).toBe(7);
    expect(capAfterTruncation(7)).toBe(4);
    expect(capAfterTruncation(4)).toBeNull();
    expect(capAfterTruncation(3)).toBeNull();
  });
});
