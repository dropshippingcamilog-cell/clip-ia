import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StreamerTools } from "./streamer-tools";
import { DEFAULT_MANUAL_EDIT, type ManualEditSettings, type ManualStreamer } from "@/lib/clips/manual-edit";

const camera = { cx: 0.84, cy: 0.2, height: 0.36 };
const edit = (streamer: Partial<ManualStreamer> = {}, rest: Partial<ManualEditSettings> = {}): ManualEditSettings => ({ ...DEFAULT_MANUAL_EDIT, streamer: { camera, ...streamer }, ...rest });
const base = { duration: 20, time: 3, startAt: 100, disabled: false, tool: "camera" as const, onTool: () => {}, onEdit: () => {}, onMessage: () => {}, onSeek: () => {}, sceneIndex: null, onSceneIndex: () => {}, gameCenter: { cx: 0.5, cy: 0.5 } };
const html = (manual: ManualEditSettings, props: Partial<typeof base> = {}) => renderToStaticMarkup(<StreamerTools {...base} {...props} edit={manual} />);

describe("controls of the manual streamer edit", () => {
  it("shows nothing without the streamer layout", () => {
    expect(html(DEFAULT_MANUAL_EDIT)).toBe("");
  });

  it("shows the share, the webcam changes, the zoom of the moment and the scenes", () => {
    const markup = html(edit());
    for (const text of ["Tamaño de la cámara en pantalla", "Cámara 40% · Juego 60%", "La cámara cambia de lugar", "Cambiar de posición desde aquí", "Posición inicial", "Acercamiento del juego en este momento", "Escenas a pantalla completa", "Solo juego", "Solo cámara", "Añadir escena"]) expect(markup).toContain(text);
    // One stretch only: nothing to remove yet.
    expect(markup).not.toContain("Quitar el cambio");
  });

  it("shows the share the creator chose", () => {
    expect(html(edit({ share: 0.3 }))).toContain("Cámara 30% · Juego 70%");
  });

  it("lists each change of place with its times, and marks the one on screen", () => {
    const markup = html(edit({ cameraShots: [{ start: 8, end: 20, cx: 0.15, cy: 0.8, height: 0.3 }] }), { time: 10 });
    expect(markup).toContain("Posición inicial");
    expect(markup).toContain("Cambio 1");
    expect(markup).toContain("en pantalla");
    expect(markup).toContain("Quitar el cambio 1");
    expect(markup).toContain("mueve y cambia el tamaño de la cámara del tramo");
  });

  it("lists the scenes, with a way to choose the centre of the ones that show the camera", () => {
    const markup = html(edit({ scenes: [{ start: 2, end: 5, mode: "camera" }, { start: 8, end: 10, mode: "game" }] }));
    expect(markup).toContain("Elegir centro");
    expect(markup.match(/Elegir centro/g)).toHaveLength(1);
    expect(markup).toContain("Quitar la escena 1");
    expect(markup).toContain("Quitar la escena 2");
    expect(html(edit({ scenes: [{ start: 2, end: 5, mode: "camera", cx: 0.5, cy: 0.5 }] }))).toContain("Cambiar centro");
  });

  it("shows the zoom of the moment, and whether it is the point's own or the general one", () => {
    const general = html(edit({}, { zoom: 1.4, keyframes: [{ t: 0, cx: 0.4, cy: 0.5 }] }));
    expect(general).toContain("1.4×");
    expect(general).toContain("(general)");
    expect(general).not.toContain("Usar el acercamiento general en este punto");
    const own = html(edit({}, { keyframes: [{ t: 3, cx: 0.4, cy: 0.5, zoom: 1.8 }] }));
    expect(own).toContain("1.8×");
    expect(own).not.toContain("(general)");
    expect(own).toContain("Usar el acercamiento general en este punto");
  });

  it("blocks every control while a render runs", () => {
    const markup = html(edit({ scenes: [{ start: 2, end: 5, mode: "camera" }] }), { disabled: true });
    expect((markup.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(8);
  });
});
