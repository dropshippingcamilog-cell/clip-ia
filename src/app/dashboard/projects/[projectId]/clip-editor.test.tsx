import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { DEFAULT_MANUAL_EDIT } from "@/lib/clips/manual-edit";
import { ClipEditor } from "./clip-editor";
import { ClipSummaryCard } from "./clip-summary-card";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const clip: ClipView = {
  id: "11111111-1111-4111-8111-111111111111",
  rank: 1,
  startSeconds: 12,
  endSeconds: 47.5,
  title: "La decisión más difícil",
  hook: "Gancho",
  reason: "Motivo",
  score: 92,
  reviewStatus: "pending",
  hashtags: [],
  excerpt: "Texto",
  renderState: "completed",
  renderProgress: 100,
  renderErrorMessage: null,
  renderOptions: { layout: "motion", captions: true, captionStyle: "clean", motionTarget: "ball", fallback: "center_crop" },
  renderVersion: 3,
  thumbnailState: "none",
  thumbnailObjectKey: null,
  thumbnailText: null,
  thumbnailVariant: 0,
  thumbnailErrorMessage: null,
};

const render = (value: ClipView, hasVideo = true) => renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={value} captionSegments={[]} hasVideo={hasVideo} />);

describe("editor de clips", () => {
  it("muestra el último render, su resumen y la descarga", () => {
    const html = render(clip);
    expect(html).toContain("La decisión más difícil");
    expect(html).toContain("Último render");
    expect(html).toContain(`/api/clips/${clip.id}/file?v=3`);
    expect(html).toContain("Seguir movimiento");
    expect(html).toContain("Con fondo");
    expect(html).toContain("Sujetos marcados");
    expect(html).toContain("recorte vertical central");
    expect(html).toContain("Descargar MP4");
  });

  it("muestra Escena movida como seguimiento secundario de Seguir al hablante", () => {
    const html = render({ ...clip, renderOptions: { layout: "follow", busyScene: true, captions: true, captionStyle: "bold" } });
    const mainMode = html.match(/<label>Modo de encuadre<select[\s\S]*?<\/select><\/label>/)?.[0] ?? "";
    expect(mainMode).toContain('<option value="follow" selected="">Seguir al hablante</option>');
    expect(mainMode).not.toContain("Escena movida");
    expect(html).toContain('<label>Seguimiento<select><option value="normal">Normal</option><option value="scene" selected="">Escena movida</option></select>');
  });

  it("muestra Música como modo seleccionable dentro del editor del proyecto", () => {
    const html = render({ ...clip, renderOptions: { layout: "follow", contentMode: "music", captions: true, captionStyle: "bold" } });
    const mainMode = html.match(/<label>Modo de encuadre<select[\s\S]*?<\/select><\/label>/)?.[0] ?? "";
    expect(mainMode).toContain('<option value="music" selected="">Música</option>');
    expect(html).toContain("Modo Música: sigue al intérprete");
  });

  it("mantiene Escena movida como opción secundaria también en las tarjetas del proyecto", () => {
    const html = renderToStaticMarkup(<ClipSummaryCard projectId="p" clip={{ ...clip, renderState: "none", renderProgress: 0, renderOptions: { layout: "follow", busyScene: true, captions: true, captionStyle: "bold" } }} hasVideo={false} />);
    const mainMode = html.match(/<label>Encuadre<select[\s\S]*?<\/select><\/label>/)?.[0] ?? "";
    expect(mainMode).toContain('<option value="follow" selected="">Seguir al hablante</option>');
    expect(mainMode).not.toContain("Escena movida");
    expect(html).toContain('<label>Seguimiento<select><option value="normal">Normal</option><option value="scene" selected="">Escena movida</option></select>');
  });

  it("muestra Música como encuadre seleccionable también en la tarjeta del proyecto", () => {
    const html = renderToStaticMarkup(<ClipSummaryCard projectId="p" clip={{ ...clip, renderState: "none", renderProgress: 0, renderOptions: { layout: "follow", contentMode: "music", captions: true, captionStyle: "bold" } }} hasVideo={false} />);
    const mainMode = html.match(/<label>Encuadre<select[\s\S]*?<\/select><\/label>/)?.[0] ?? "";
    expect(mainMode).toContain('<option value="music" selected="">Música</option>');
    expect(html).toContain("Modo Música · seguimiento suave del intérprete");
  });

  it("abre en edición manual con deshacer y rehacer cuando el clip la tiene guardada", () => {
    const html = render({ ...clip, renderState: "none", renderOptions: { layout: "follow", captions: false, captionStyle: "bold", manualEdit: { ...DEFAULT_MANUAL_EDIT, format: "square" } } });
    expect(html).toContain("Edición manual");
    expect(html).toContain("Deshacer");
    expect(html).toContain("Rehacer");
    expect(html).toContain("Cuadrado · 1:1");
    expect(html).toContain("Sin subtítulos");
    expect(html).toContain("Guarda y renderiza para aplicar tus encuadres");
    expect(html).not.toContain("Descargar MP4");
  });

  it("separa el potencial del contenido de la calidad t\u00e9cnica y muestra controles no disponibles", () => {
    const html = renderToStaticMarkup(<ClipSummaryCard projectId="p" clip={{
      ...clip,
      renderOptions: {
        ...clip.renderOptions!,
        technicalQuality: {
          score: 84,
          coverage: { completed: 7, total: 8 },
          deductions: [{ area: "framing", points: 8, reason: "El rostro aparece en pocos fotogramas." }],
          checks: { integrity: "passed", dimensions: "passed", duration: "passed", audio: "passed", captions: "passed", picture: "passed", framing: "not_available", continuity: "passed" },
        },
      },
    }} hasVideo />);
    expect(html).toContain("Contenido 92/100");
    expect(html).toContain("Calidad t\u00e9cnica");
    expect(html).toContain("84/100");
    expect(html).toContain("7/8");
    expect(html).toContain("No disponible");
    expect(html).toContain("no es una probabilidad de viralizaci\u00f3n");
  });

  it("sin video solo ofrece encuadre y resultado", () => {
    const html = render({ ...clip, renderState: "failed", renderErrorMessage: "FFmpeg falló." }, false);
    expect(html).not.toContain('id="editor-trim"');
    expect(html).toContain("FFmpeg falló.");
  });
});

describe("mejoras opcionales del editor", () => {
  it("empiezan todas apagadas y solo muestra las que sirven para el encuadre", async () => {
    const { savedExtras } = await import("./_clip-editor/extras");
    const { splitMode, ...switches } = savedExtras(undefined);
    expect(Object.values(switches).every((value) => value === false)).toBe(true);
    // Follow starts on one active speaker; split remains an explicit choice.
    expect(splitMode).toBe("never");
    expect(savedExtras({ splitMode: "auto" }).splitMode).toBe("auto");
    expect(savedExtras({ autoZoom: true, fps60: false }).autoZoom).toBe(true);
    const talking = render({ ...clip, renderOptions: { layout: "follow", captions: true, captionStyle: "bold" } });
    expect(talking).toContain("Mejoras opcionales");
    expect(talking).toContain("todas apagadas");
    expect(talking).toContain("Cámara suave");
    expect(talking).toContain("Ajuste de color sutil");
    expect(talking).toContain("Reducir ruido constante");
    expect(talking).not.toContain("60 fps");
    const sport = render({ ...clip, renderOptions: { layout: "motion", captions: true, captionStyle: "bold" } });
    expect(sport).toContain("60 fps");
    expect(sport).not.toContain("Recortar pausas");
    expect(sport).not.toContain("checked=\"\"");
    expect(sport).not.toContain("Reducir ruido constante");
    const music = render({ ...clip, renderOptions: { layout: "follow", contentMode: "music", captions: true, captionStyle: "bold" } });
    expect(music).not.toContain("Ajuste de color sutil");
    expect(music).not.toContain("Reducir ruido constante");
    const hook = render({ ...clip, renderOptions: { layout: "follow", contentMode: "hook", captions: true, captionStyle: "bold" } });
    expect(hook).not.toContain("Ajuste de color sutil");
    expect(hook).not.toContain("Reducir ruido constante");
  });
});
