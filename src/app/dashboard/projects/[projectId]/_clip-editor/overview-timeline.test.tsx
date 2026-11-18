import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { ClipEditor } from "../clip-editor";
import { OverviewTimeline } from "./overview-timeline";
import { buildTimeline } from "./timeline-model";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const timeline = buildTimeline({ start: 100, end: 140, teaser: { start: 110, end: 113 }, captions: [{ start: 101, end: 103, text: "Hola" }] });
const noop = () => {};

describe("la línea de tiempo en pantalla", () => {
  it("dibuja una fila por tipo de marca, con sus nombres", () => {
    const html = renderToStaticMarkup(<OverviewTimeline timeline={timeline} playhead={null} onSeek={null} onOpenTab={noop} hint="x" />);
    for (const text of ["Clip", "Adelanto", "Subtítulos", "Hola"]) expect(html).toContain(text);
    expect(html).toContain("Abrir Adelanto");
    expect(html).not.toContain("clip-overview-playhead");
    expect(html).not.toContain("is-seekable");
  });

  it("con un video abierto muestra la línea de reproducción y deja arrastrar", () => {
    const html = renderToStaticMarkup(<OverviewTimeline timeline={timeline} playhead={10} onSeek={noop} onOpenTab={noop} hint="x" />);
    expect(html).toContain("clip-overview-playhead");
    expect(html).toContain('style="left:25%"');
    expect(html).toContain("is-seekable");
  });
});

const clip: ClipView = {
  id: "11111111-1111-4111-8111-111111111111", rank: 1, startSeconds: 12, endSeconds: 47.5, title: "La decisión", hook: "Gancho", reason: "Motivo", score: 92, reviewStatus: "pending", hashtags: [], excerpt: "Texto",
  renderState: "completed", renderProgress: 100, renderErrorMessage: null, renderOptions: { layout: "follow", captions: true, captionStyle: "clean" }, renderVersion: 1,
  thumbnailState: "none", thumbnailObjectKey: null, thumbnailText: null, thumbnailVariant: 0, thumbnailErrorMessage: null, teaser: { start: 20, end: 23 },
};

describe("la línea de tiempo dentro del editor", () => {
  it("está cuando hay video y no cuando no lo hay", () => {
    expect(renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={clip} captionSegments={[]} hasVideo />)).toContain("Línea de tiempo del clip");
    expect(renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={clip} captionSegments={[]} hasVideo={false} />)).not.toContain("Línea de tiempo del clip");
  });

  it("las pestañas llevan icono, solo la elegida entra con Tab, y los atajos se anuncian", () => {
    const html = renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={clip} captionSegments={[]} hasVideo />);
    expect(html.match(/clip-editor-tab-icon/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html.match(/role="tab"[^>]*tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain("Atajos de teclado");
    expect(html).toContain("guardar");
    // Sin un reproductor del video original abierto, no se anuncian los atajos del video.
    expect(html).not.toContain("un fotograma");
  });

  it("el botón de renderizar muestra el avance cuando se está renderizando", () => {
    const running: ClipView = { ...clip, renderState: "running", renderProgress: 40 };
    const html = renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={running} captionSegments={[]} hasVideo />);
    expect(html).toContain("--progress:40%");
    expect(html).toContain("Renderizando 40%");
  });
});
