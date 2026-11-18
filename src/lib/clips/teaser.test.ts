import { describe, expect, it } from "vitest";
import { buildRenderArgs, renderedDuration } from "@/lib/video/render";
import { teaserWithin } from "./select";

const range = { start: 100, end: 140 };
const teaser = (start: number | null, end: number | null) => teaserWithin({ teaser_start_seconds: start, teaser_end_seconds: end }, range);

describe("adelanto del mejor momento", () => {
  it("acepta una frase corta de dentro del clip", () => {
    expect(teaser(125.2, 128.6)).toEqual({ start: 125.2, end: 128.6 });
  });

  it("rechaza adelantos que no sirven", () => {
    expect(teaser(null, null)).toBeNull();
    expect(teaser(100.5, 103)).toBeNull(); // the opening itself
    expect(teaser(130, 136)).toBeNull(); // too long
    expect(teaser(130, 130.6)).toBeNull(); // too short
    expect(teaser(139, 142)).toBeNull(); // outside the clip
  });

  it("monta adelanto y clip en ese orden, en video y audio, con el recorte de pausas", () => {
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, keep: [{ start: 0, end: 20 }, { start: 22, end: 40 }], teaser: { start: 25, end: 28 } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("[vteasersource]trim=start=25:end=28,setpts=PTS-STARTPTS[vteaser]");
    expect(graph).toContain("[vmainsource]select='between(t,0,20)+between(t,22,40)'");
    expect(graph).toContain("[vteaser][vmain]concat=n=2:v=1:a=0[v]");
    expect(graph).toContain("[ateaser][amain]concat=n=2:v=0:a=1,loudnorm");
    expect(args[args.indexOf("[v]") + 2]).toBe("[a]");
    expect(args).not.toContain("-af");
    expect(renderedDuration(40, [{ start: 0, end: 20 }, { start: 22, end: 40 }], { start: 25, end: 28 })).toBe(41);
  });

  it("vuelve a crear las marcas de tiempo del audio tras unir el adelanto y normalizar", () => {
    // loudnorm deja las marcas de los primeros segundos desordenadas (un hueco de 2,4 s y paquetes con la misma marca):
    // el navegador no lo nota, pero un reproductor de escritorio o un celular se traba.
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, teaser: { start: 25, end: 28 } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("[ateaser][amain]concat=n=2:v=0:a=1,loudnorm=I=-16:TP=-1.5:LRA=11,asetpts=N/SR/TB,apad=whole_dur=43.000[a]");
  });

  it("sin adelanto la cadena de audio es la de siempre", () => {
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null });
    expect(args[args.indexOf("-af") + 1]).toBe("loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=40.000");
    const withPauses = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, keep: [{ start: 0, end: 20 }, { start: 22, end: 40 }] });
    expect(withPauses[withPauses.indexOf("-af") + 1]).toBe("aselect='between(t,0,20)+between(t,22,40)',asetpts=N/SR/TB,loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=38.000");
  });

  it("marca el adelanto con destello blanco, fundidos de sonido y etiqueta cuando se pide", () => {
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, teaser: { start: 25, end: 28 }, teaserCue: { flash: true, fades: true, labelFile: "hook.ass" } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("fade=t=in:st=0:d=0.1:color=white");
    expect(graph).toContain("fade=t=out:st=2.900:d=0.1:color=white");
    expect(graph).toContain("afade=t=in:d=0.03");
    expect(graph).toContain("afade=t=out:st=2.940:d=0.06");
    expect(graph).toContain("[vjoined];[vjoined]ass=hook.ass[v]");
    expect(args[args.indexOf("[v]") + 2]).toBe("[a]");
  });

  it("sin marcas el adelanto no lleva destello ni fundidos ni etiqueta", () => {
    const args = buildRenderArgs({ input: "in", output: "out.mp4", start: 100, duration: 40, layout: "crop", hasVideo: true, hasAudio: true, subtitlesFile: null, teaser: { start: 25, end: 28 }, teaserCue: { flash: false, fades: false, labelFile: null } });
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).not.toContain("color=white");
    expect(graph).not.toContain("afade");
    expect(graph).not.toContain("vjoined");
  });
});
