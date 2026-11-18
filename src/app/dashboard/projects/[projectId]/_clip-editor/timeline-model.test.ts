import { describe, expect, it } from "vitest";
import { buildTimeline, formatClock } from "./timeline-model";

const base = { start: 100, end: 140 };
const track = (timeline: ReturnType<typeof buildTimeline>, id: string) => timeline.tracks.find((candidate) => candidate.id === id);

describe("la línea de tiempo del clip", () => {
  it("un clip sin marcas solo tiene su propia fila, a lo largo de todo el clip", () => {
    const timeline = buildTimeline(base);
    expect(timeline.duration).toBe(40);
    expect(timeline.tracks.map((row) => row.id)).toEqual(["clip"]);
    expect(timeline.tracks[0].blocks[0]).toMatchObject({ left: 0, width: 100, label: "40,0 s", tab: "trim" });
  });

  it("el adelanto se coloca en segundos del clip y abre su pestaña", () => {
    const hook = track(buildTimeline({ ...base, teaser: { start: 110, end: 114 } }), "hook")?.blocks[0];
    expect(hook).toMatchObject({ left: 25, width: 10, at: 10, tab: "hook", label: "4,0 s" });
  });

  it("un adelanto que queda fuera del tramo elegido no se dibuja", () => {
    expect(track(buildTimeline({ ...base, teaser: { start: 20, end: 23 } }), "hook")).toBeUndefined();
  });

  it("los puntos de cámara son momentos, no tramos", () => {
    const camera = track(buildTimeline({ ...base, keyframes: [{ t: 0 }, { t: 20 }, { t: 55 }] }), "camera");
    expect(camera?.blocks).toHaveLength(2);
    expect(camera?.blocks[1]).toMatchObject({ point: true, left: 50, at: 20, tab: "frame", label: "Toma 2" });
  });

  it("escenas del streamer y divisiones comparten la fila de escenas", () => {
    const scenes = track(buildTimeline({
      ...base,
      streamer: { scenes: [{ start: 5, end: 8, mode: "game" }, { start: 10, end: 14, mode: "camera" }] },
      splitShots: [{ start: 20, end: 24 }],
    }), "scenes");
    expect(scenes?.blocks.map((block) => block.label)).toEqual(["Solo juego", "Solo cámara", "División"]);
    expect(scenes?.blocks.map((block) => block.tone)).toEqual(["scene", "scene-camera", "split"]);
  });

  it("los cambios de lugar de la cámara se dibujan como tramos en la fila de cámara", () => {
    const camera = track(buildTimeline({ ...base, streamer: { cameraShots: [{ start: 8, end: 40 }] } }), "camera");
    expect(camera?.blocks[0]).toMatchObject({ point: false, left: 20, width: 80 });
  });

  it("los subtítulos pasan de segundos del video a segundos del clip y se recortan al tramo", () => {
    const captions = track(buildTimeline({ ...base, captions: [{ start: 98, end: 102, text: "Antes" }, { start: 110, end: 112, text: "Dentro" }, { start: 150, end: 152, text: "Después" }] }), "captions");
    expect(captions?.blocks.map((block) => block.label)).toEqual(["Antes", "Dentro"]);
    expect(captions?.blocks[0]).toMatchObject({ left: 0, width: 5 });
    expect(captions?.blocks[1]).toMatchObject({ left: 25, width: 5 });
  });

  it("el texto del meme se parte en dos en el segundo del giro", () => {
    const meme = track(buildTimeline({ ...base, meme: { setup: "Cuando mi mamá me da permiso", punch: "Yo a las 3am:", punchAt: 10 } }), "meme");
    expect(meme?.blocks).toHaveLength(2);
    expect(meme?.blocks[0]).toMatchObject({ left: 0, width: 25, label: "Cuando mi mamá me da permiso" });
    expect(meme?.blocks[1]).toMatchObject({ left: 25, width: 75, label: "Yo a las 3am:" });
  });

  it("un meme sin segunda parte ocupa todo el clip, y sin texto no hay fila", () => {
    expect(track(buildTimeline({ ...base, meme: { setup: "POV: viernes", punch: "", punchAt: null } }), "meme")?.blocks).toHaveLength(1);
    expect(track(buildTimeline({ ...base, meme: { setup: "", punch: "", punchAt: null } }), "meme")).toBeUndefined();
  });

  it("la regla marca segundos redondos y nunca más de nueve marcas", () => {
    const short = buildTimeline({ start: 0, end: 40 });
    expect(short.ticks.map((tick) => tick.label)).toEqual(["0:00", "0:05", "0:10", "0:15", "0:20", "0:25", "0:30", "0:35", "0:40"]);
    expect(buildTimeline({ start: 0, end: 600 }).ticks.length).toBeLessThanOrEqual(9);
  });

  it("un tramo de largo cero no rompe nada", () => {
    expect(buildTimeline({ start: 10, end: 10 }).duration).toBeGreaterThan(0);
  });

  it("formatClock da minutos y segundos", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(75)).toBe("1:15");
  });
});
