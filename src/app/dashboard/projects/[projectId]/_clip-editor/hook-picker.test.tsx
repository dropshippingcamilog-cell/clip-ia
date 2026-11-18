import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HookPicker } from "./hook-picker";

const base = { clipId: "c1", clipStart: 100, clipEnd: 140, currentTime: () => 110, enabled: true, note: null, disabled: false, onSaved: () => {} };

describe("HookPicker", () => {
  it("muestra el adelanto actual desde el inicio del clip y deja quitarlo", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128.5 }} />);
    expect(html).toContain("3.5 s");
    expect(html).toContain("Otra opción");
    expect(html).toContain("Quitar");
    expect(html).toContain("Inicio aquí");
    expect(html).toContain("Final aquí");
  });

  it("sin adelanto lo dice y no ofrece quitar", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={null} />);
    expect(html).toContain("Este clip no tiene adelanto.");
    expect(html).not.toContain(">Quitar<");
  });

  it("avisa que está apagado y muestra lo aprendido del canal", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128 }} enabled={false} note="En tu canal, los clips con adelanto salen peor valorados." />);
    expect(html).toContain("Está apagado");
    expect(html).toContain("peor valorados");
  });

  it("bloquea los botones mientras se renderiza", () => {
    const html = renderToStaticMarkup(<HookPicker {...base} teaser={{ start: 125, end: 128 }} disabled />);
    expect((html.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });
});
