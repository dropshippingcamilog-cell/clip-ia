import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { draftToMeme, MemePanel, memeToDraft, sameDraft } from "./meme-panel";
import { RenderExtrasPanel, savedExtras } from "./extras";

const base = { clipId: "c1", clipSeconds: 20, onDraft: () => {}, style: "bar" as const, onStyle: () => {}, options: [], onOptions: () => {}, disabled: false };
const filled = { setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: "6" };

describe("el texto del meme en el editor", () => {
  it("pasa del texto guardado a los campos y de vuelta, sin inventar nada", () => {
    expect(memeToDraft(undefined)).toEqual({ setup: "", punch: "", punchAt: "" });
    expect(memeToDraft({ setup: "Hola mundo", punch: null, punchAt: null })).toEqual({ setup: "Hola mundo", punch: "", punchAt: "" });
    expect(draftToMeme(filled)).toEqual({ setup: filled.setup, punch: filled.punch, punchAt: 6 });
    expect(draftToMeme(memeToDraft({ setup: "Hola mundo", punch: null, punchAt: null }))).toEqual({ setup: "Hola mundo", punch: null, punchAt: null });
  });

  it("no manda texto si la primera parte está vacía, y sin segunda parte no manda segundo", () => {
    expect(draftToMeme({ setup: "   ", punch: "Yo:", punchAt: "5" })).toBeNull();
    expect(draftToMeme({ setup: "Hola mundo", punch: "", punchAt: "5" })).toEqual({ setup: "Hola mundo", punch: null, punchAt: null });
    expect(draftToMeme({ setup: "Hola mundo", punch: "Yo:", punchAt: "" })).toEqual({ setup: "Hola mundo", punch: "Yo:", punchAt: null });
  });

  it("sabe cuándo el texto cambió", () => {
    expect(sameDraft(filled, { ...filled })).toBe(true);
    expect(sameDraft(filled, { ...filled, punchAt: "7" })).toBe(false);
  });

  it("muestra los campos, el estilo, la picardía y el botón de la IA", () => {
    const html = renderToStaticMarkup(<MemePanel {...base} draft={filled} />);
    expect(html).toContain("Texto del meme");
    expect(html).toContain("Primera parte");
    expect(html).toContain("Segunda parte (opcional)");
    expect(html).toContain("Aparece en el segundo");
    expect(html).toContain("Franja blanca con letra negra");
    expect(html).toContain("Letra blanca con borde negro");
    expect(html).toContain("Picardía");
    expect(html).toContain("Escribir otras versiones con la IA");
    expect(html).toContain('value="Cuando mi mamá me da permiso hasta las 11pm"');
  });

  it("no pide el segundo cuando no hay segunda parte", () => {
    const html = renderToStaticMarkup(<MemePanel {...base} draft={{ setup: "Hola mundo", punch: "", punchAt: "" }} />);
    expect(html).not.toContain("Aparece en el segundo");
  });

  it("lista las versiones de la IA para elegir y bloquea todo mientras se renderiza", () => {
    const options = [{ format: "pov", setup: "POV: es viernes", punch: null, punchAt: null }, { format: "nobody_me", setup: "Nadie:", punch: "Yo cuando suena mi canción:", punchAt: 5 }];
    const html = renderToStaticMarkup(<MemePanel {...base} draft={filled} options={options} disabled />);
    expect(html).toContain("POV: es viernes");
    expect(html).toContain("Yo cuando suena mi canción:");
    expect(html).toContain("segundo 5");
    expect((html.match(/Usar este/g) ?? []).length).toBe(2);
    expect((html.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });
});

describe("las mejoras opcionales en Humor", () => {
  const extras = savedExtras(null);
  const panel = (humorMode: boolean) => renderToStaticMarkup(<RenderExtrasPanel extras={extras} onChange={() => {}} layout="follow" hasTeaser captions disabled={false} humorMode={humorMode} />);

  it("no ofrece lo que mueve el tiempo (recorte de pausas y adelanto), pero sí lo demás", () => {
    const humor = panel(true);
    for (const text of ["Recortar pausas", "Adelanto del mejor momento", "Adelanto sin marcas"]) expect(humor).not.toContain(text);
    for (const text of ["Acercamientos automáticos", "Cámara suave", "Resaltar palabras clave"]) expect(humor).toContain(text);
  });

  it("deja las otras opciones de los demás modos exactamente donde estaban", () => {
    const normal = panel(false);
    for (const text of ["Recortar pausas", "Adelanto del mejor momento", "Adelanto sin marcas", "Acercamientos automáticos"]) expect(normal).toContain(text);
    expect(renderToStaticMarkup(<RenderExtrasPanel extras={extras} onChange={() => {}} layout="follow" hasTeaser captions disabled={false} />)).toBe(normal);
  });
});
