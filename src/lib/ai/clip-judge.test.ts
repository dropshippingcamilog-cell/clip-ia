import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/providers/deepgram";

const completeText = vi.fn();
vi.mock("@/lib/ai/thumbnail-text", () => ({ completeText: (...args: unknown[]) => completeText(...args) }));

import { judgeClips } from "./clip-judge";
import { buildJudgePrompt } from "@/lib/clips/judge";
import type { ClipModelConfig } from "./clips";

const config: ClipModelConfig = { provider: "openai", model: "gpt-test", apiKey: "sk-test" };
const input = (count: number) => Array.from({ length: count }, (_, index) => ({ number: index + 1, title: `Clip ${index + 1}`, hook: "gancho", reason: "razón", score: 82, seconds: 50, excerpt: "texto", signals: [] }));
const reply = (numbers: number[]) => JSON.stringify({ clips: numbers.map((number) => ({ number, hook: 7, standalone: 7, payoff: 7, emotion: 7, novelty: 7, overall: 70 + number, repeats: null, note: "" })) });

describe("llamada al segundo revisor", () => {
  beforeEach(() => completeText.mockReset());

  it("califica todos los candidatos en una sola petición", async () => {
    completeText.mockResolvedValueOnce(reply([1, 2, 3]));
    const verdicts = await judgeClips(config, input(3));
    expect([...verdicts.keys()]).toEqual([1, 2, 3]);
    expect(completeText).toHaveBeenCalledTimes(1);
    expect(completeText.mock.calls[0][1]).toContain('<clip number="3"');
  });

  it("si es demasiado grande para el proveedor, la parte en dos mitades", async () => {
    completeText
      .mockRejectedValueOnce(new ProviderError("grande", "llm_request_too_large", false))
      .mockResolvedValueOnce(reply([1, 2]))
      .mockResolvedValueOnce(reply([3, 4]));
    const verdicts = await judgeClips(config, input(4));
    expect([...verdicts.keys()].sort()).toEqual([1, 2, 3, 4]);
    expect(completeText).toHaveBeenCalledTimes(3);
  });

  it("ignora calificaciones de candidatos que no existen", async () => {
    completeText.mockResolvedValueOnce(reply([1, 9]));
    expect([...(await judgeClips(config, input(2))).keys()]).toEqual([1]);
  });

  it("falla con claridad si no entiende la respuesta, para que el análisis siga con la primera pasada", async () => {
    completeText.mockResolvedValueOnce("lo siento, no puedo");
    await expect(judgeClips(config, input(2))).rejects.toMatchObject({ code: "llm_invalid_response" });
    completeText.mockRejectedValueOnce(new ProviderError("grande", "llm_request_too_large", false));
    await expect(judgeClips(config, input(1))).rejects.toMatchObject({ code: "llm_request_too_large" });
  });
});

describe("guia editorial exclusiva del perfil Normal de Streamer Kick", () => {
  it("usa contexto causal y variedad suave solo cuando se selecciona Kick Normal", () => {
    const kick = buildJudgePrompt(input(1), { contentMode: "kick_streamer", language: "es" });
    const general = buildJudgePrompt(input(1));
    const music = buildJudgePrompt(input(1), { contentMode: "music" });
    expect(kick).toContain("For Normal Streamer de Kick");
    expect(kick).toContain("never enforce quotas");
    expect(general).not.toContain("For Normal Streamer de Kick");
    expect(music).not.toContain("For Normal Streamer de Kick");
  });
});
