import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ClipView } from "@/app/dashboard/projects/[projectId]/clips-panel";
import { DEFAULT_MANUAL_EDIT } from "@/lib/clips/manual-edit";
import { ClipEditor } from "../clip-editor";
import { ClipSummaryCard } from "../clip-summary-card";
import { HookPicker } from "./hook-picker";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const base = { clipId: "c1", clipStart: 100, clipEnd: 140, enabled: true, note: null, disabled: false, onSaved: () => {} };
const segments = [{ start: 124, end: 126, text: "Eso fue lo que pasó." }, { start: 126, end: 129, text: "Nadie lo esperaba." }, { start: 135, end: 138, text: "Fuera del adelanto." }];

describe("el bloque Adelanto con su propio reproductor", () => {
  it("sin reproductor propio queda como antes (mismos botones y textos, sin video)", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} currentTime={() => 110} />);
    expect(html).not.toContain("<video");
    for (const text of ["3.5 s", "Otra opción", "Quitar", "Inicio aquí", "Final aquí", "Guardar"]) expect(html).toContain(text);
  });

  it("con reproductor: video del clip, barra de momento, reproducir el adelanto y ajuste fino", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} sourceUrl="/api/assets/a/download?preview=1" />);
    expect(html).toContain("<video");
    expect(html).toContain('src="/api/assets/a/download?preview=1"');
    for (const text of ["Reproducir adelanto", "− 0,1 s", "+ 0,1 s", "Momento del clip", "Guardar y renderizar"]) expect(html).toContain(text);
    expect(html).toContain('id="editor-hook"');
  });

  it("en Hook muestra un reproductor y un inicio independiente para cada panel", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={null} sourceUrl="/top.mp4" hookMode bottomVideoUrl="/bottom.mp4" bottomStartSeconds={12.5} />);
    expect(html).toContain("Video superior");
    expect(html).toContain("Video inferior");
    expect(html).toContain('aria-label="Momento del video superior"');
    expect(html).toContain('aria-label="Momento del video inferior"');
    expect(html).toContain("Usar este inicio arriba");
    expect(html).toContain("Usar este inicio abajo");
    expect(html).toContain('src="/bottom.mp4"');
  });

  it("muestra el inicio y el final en segundos del clip, para escribirlos a mano", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} sourceUrl="/v" />);
    expect(html).toContain("Inicio (s del clip)");
    expect(html).toContain("Final (s del clip)");
    expect(html).toContain('value="25"');
    expect(html).toContain('value="28.5"');
    expect(html).toContain("3.5 s · de 0,1 a 5 s");
  });

  it("en un clip sin adelanto lo dice, deja los campos vacíos y no ofrece quitar ni reproducirlo", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={null} sourceUrl="/v" />);
    expect(html).toContain("Este clip no tiene adelanto.");
    expect(html).not.toContain(">Quitar<");
    expect(html.match(/value=""/g)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reproducir adelanto<\/button>/);
  });

  it("no deja guardar sin un cambio válido", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} sourceUrl="/v" />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Guardar<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Guardar y renderizar<\/button>/);
  });

  it("muestra lo que se dice en el tramo del adelanto, y solo eso", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} sourceUrl="/v" segments={segments} />);
    expect(html).toContain("Eso fue lo que pasó. Nadie lo esperaba.");
    expect(html).not.toContain("Fuera del adelanto.");
  });

  it("bloquea todos los controles mientras se renderiza", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} sourceUrl="/v" disabled />);
    expect((html.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(11);
  });
});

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
  renderOptions: { layout: "follow", captions: true, captionStyle: "clean" },
  renderVersion: 3,
  thumbnailState: "none",
  thumbnailObjectKey: null,
  thumbnailText: null,
  thumbnailVariant: 0,
  thumbnailErrorMessage: null,
};
const withTeaser: ClipView = { ...clip, teaser: { start: 20, end: 23 } };
const editor = (value: ClipView) => renderToStaticMarkup(<ClipEditor projectId="p" assetId="a" clip={value} captionSegments={[]} hasVideo />);
const card = (value: ClipView, hasVideo = true) => renderToStaticMarkup(<ClipSummaryCard projectId="p" clip={value} hasVideo={hasVideo} />);

describe("el adelanto en el editor y en la tarjeta del clip", () => {
  it("el editor lo ofrece con su reproductor, con y sin adelanto", () => {
    for (const value of [clip, withTeaser]) {
      const html = editor(value);
      expect(html).toContain('id="editor-hook"');
      expect(html).toContain("Video del clip para elegir el adelanto");
    }
    expect(editor(clip)).toContain("Este clip no tiene adelanto.");
  });

  it("también en la edición manual, donde antes no aparecía", () => {
    const manual: ClipView = { ...withTeaser, renderOptions: { layout: "follow", captions: true, captionStyle: "clean", manualEdit: { ...DEFAULT_MANUAL_EDIT, keyframes: [{ t: 0, cx: 0.5, cy: 0.5 }] } } };
    expect(editor(manual)).toContain('id="editor-hook"');
  });

  it("sigue sin aparecer en el modo Humor", () => {
    const humor: ClipView = { ...withTeaser, renderOptions: { layout: "follow", captions: true, captionStyle: "clean", contentMode: "humor" } };
    expect(editor(humor)).not.toContain('id="editor-hook"');
  });

  it("la tarjeta tiene un botón que abre el editor en ese bloque", () => {
    expect(card(withTeaser)).toContain('href="/dashboard/projects/p/clips/11111111-1111-4111-8111-111111111111/edit#editor-hook"');
    expect(card(withTeaser)).toContain("Editar adelanto");
    expect(card(clip)).toContain("Crear adelanto");
  });

  it("la tarjeta no lo ofrece sin video ni en el modo Humor, y su botón Editar sigue igual", () => {
    expect(card(withTeaser, false)).not.toContain("adelanto</a>");
    const humor: ClipView = { ...withTeaser, renderOptions: { layout: "follow", captions: true, captionStyle: "clean", contentMode: "humor" } };
    expect(card(humor)).not.toContain("Editar adelanto");
    expect(card(withTeaser)).toContain('href="/dashboard/projects/p/clips/11111111-1111-4111-8111-111111111111/edit"');
  });
});
