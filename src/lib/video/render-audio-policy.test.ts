import { describe, expect, it } from "vitest";
import { buildRenderArgs } from "./render";

const base = { input: "in.mp4", output: "out.mp4", start: 0, duration: 5, layout: "follow" as const, hasVideo: true, hasAudio: true, subtitlesFile: null };

describe("política de mezcla de audio por modo", () => {
  it("mantiene la normalización de voz en los modos habituales", () => {
    const args = buildRenderArgs(base);
    expect(args[args.indexOf("-af") + 1]).toContain("loudnorm=I=-16:TP=-1.5:LRA=11");
    expect(args[args.indexOf("-af") + 1]).not.toContain("afftdn");
  });

  it("solo limpia ruido constante cuando se activa para una voz", () => {
    const args = buildRenderArgs({ ...base, audioNoiseReduction: true });
    expect(args[args.indexOf("-af") + 1]).toBe("afftdn=nr=8:nf=-40:tn=1,loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=5.000");
  });

  it("preserva la mezcla original en Música", () => {
    const args = buildRenderArgs({ ...base, preserveAudioMix: true, audioNoiseReduction: true });
    const audioFilter = args[args.indexOf("-af") + 1];
    expect(audioFilter).toContain("asetpts=PTS-STARTPTS");
    expect(audioFilter).toContain("apad=whole_dur=5.000");
    expect(audioFilter).not.toContain("loudnorm");
    expect(audioFilter).not.toContain("afftdn");
  });

  it("sincroniza el adelanto musical sin normalizar ni alterar la mezcla", () => {
    const args = buildRenderArgs({ ...base, preserveAudioMix: true, teaser: { start: 1, end: 3 } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("[ateaser][amain]concat=n=2:v=0:a=1,asetpts=N/SR/TB,apad=whole_dur=7.000[a]");
    expect(graph).not.toContain("loudnorm");
    expect(graph).not.toContain("afftdn");
  });

  it("hace ducking dinámico del audio original solo cuando hay narración de Película", () => {
    const args = buildRenderArgs({ ...base, narrationFile: "narration.wav" });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("volume=0.62[storybg]");
    expect(graph).toContain("sidechaincompress=threshold=0.025:ratio=6:attack=20:release=320");
    expect(graph).toContain("[storyduck][storyvoice]amix=");
    expect(buildRenderArgs(base).join(" ")).not.toContain("sidechaincompress");
  });
});
