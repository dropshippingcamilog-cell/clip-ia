import { describe, expect, it } from "vitest";
import { buildRenderArgs } from "./render";

const base = { input: "in.mp4", output: "out.mp4", start: 0, duration: 8, layout: "crop" as const, hasVideo: true, subtitlesFile: null };

describe("ajuste de color sutil", () => {
  it("no cambia el render por defecto", () => {
    const args = buildRenderArgs(base);
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).not.toContain("eq=");
  });

  it("aplica solo un ajuste leve cuando se activa explícitamente", () => {
    const args = buildRenderArgs({ ...base, softColorCorrection: true });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("eq=brightness=0.003:contrast=1.025:saturation=1.015");
    expect(graph).toContain("[v]");
  });

  it("no altera un fondo generado sin video de origen", () => {
    const args = buildRenderArgs({ ...base, hasVideo: false, softColorCorrection: true });
    expect(args[args.indexOf("-filter_complex") + 1]).not.toContain("eq=");
  });
});
