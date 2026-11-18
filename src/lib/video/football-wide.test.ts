import { describe, expect, it } from "vitest";
import { buildVideoFilter } from "./render";

const wideBase = { expression: "400", cropWidth: 1064, height: 1080, wideBase: true };

describe("balón de fútbol: la vista ancha es la base de todo el clip", () => {
  it("dibuja el recorte ancho sobre el fondo borroso, sin la franja vertical", () => {
    const graph = buildVideoFilter("motion", true, null, wideBase, 30);
    expect(graph).toContain("[widefgsrc]crop=w=1064:h=ih:x='min(max(400,0),max(0,iw-ow))':y=0,scale=1080:-2,setsar=1[widefg]");
    expect(graph).toContain("[widebg][widefg]overlay=(W-w)/2:(H-h)/2,fps=30,format=yuv420p[v]");
    expect(graph).not.toContain("camsrc");
    expect(graph).not.toContain("fullbgsrc");
  });

  it("abre el cuadro completo solo en los momentos que la jugada no cabe", () => {
    const graph = buildVideoFilter("motion", true, null, { ...wideBase, fullShots: [{ start: 4, end: 7.5 }] }, 30);
    expect(graph).toContain("[fullbgsrc]select='between(t,4,7.5)+not(mod(n,30))',scale=");
    expect(graph).toContain("[fullfgsrc]select='between(t,4,7.5)+not(mod(n,30))',scale=1080:1920:force_original_aspect_ratio=decrease");
    expect(graph).toContain("[widelayer][fulllayer]overlay=0:0:eof_action=pass:repeatlast=0:enable='between(t,4.000,7.500)',fps=30,format=yuv420p[v]");
  });

  it("deja subtítulos y marcador como en los otros encuadres de movimiento", () => {
    const withCaptions = buildVideoFilter("motion", true, "captions.ass", wideBase, 30);
    expect(withCaptions.endsWith(",ass=captions.ass[v]")).toBe(true);
    const board = buildVideoFilter("motion", true, null, { ...wideBase, scoreboard: { x: 100, y: 20, width: 400, height: 60, spans: [{ start: 0, end: 10 }] } }, 30);
    expect(board).toContain("[vbase][scoreboard]overlay=(W-w)/2:70:enable='between(t,0.000,10.000)'");
  });

  it("baja a 30 fotogramas al inicio en un video de 60", () => {
    expect(buildVideoFilter("motion", true, null, wideBase, 30, null, 30, 60).startsWith("[0:v]fps=30,split=2[widebgsrc][widefgsrc]")).toBe(true);
  });

  it("no cambia nada en los demás encuadres", () => {
    const strip = { expression: "420", cropWidth: 606, height: 1080 };
    expect(buildVideoFilter("motion", true, null, strip, 30)).toContain("crop=w=606:h=1080:x='min(max(420,0),max(0,iw-ow))':y=0,scale=1080:1920");
    expect(buildVideoFilter("motion", true, null, strip, 30)).not.toContain("widefgsrc");
    // The wide base only exists in "seguir movimiento".
    expect(buildVideoFilter("follow", true, null, { ...wideBase, cropWidth: 606 }, 30)).not.toContain("widefgsrc");
  });
});
