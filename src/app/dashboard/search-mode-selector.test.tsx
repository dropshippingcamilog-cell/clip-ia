import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchModeSelector } from "./search-mode-selector";

const callbacks = {
  layout: "follow" as const,
  contentMode: "general" as const,
  motionTarget: "auto" as const,
  onLayoutChange: () => undefined,
  onContentModeChange: () => undefined,
  onMotionTargetChange: () => undefined,
  onBusySceneChange: () => undefined,
};

describe("selector de seguimiento del hablante", () => {
  it("muestra Normal y Escena movida en un selector secundario al elegir Seguir al hablante", () => {
    const normal = renderToStaticMarkup(<SearchModeSelector {...callbacks} busyScene={false} />);
    const scene = renderToStaticMarkup(<SearchModeSelector {...callbacks} busyScene />);

    expect(normal).toContain('value="follow"');
    expect(normal).toContain("Seguir al hablante</option>");
    expect(normal).toContain("Seguimiento</span>");
    expect(normal).toContain('<option value="normal" selected="">Normal</option>');
    expect(normal).toContain('<option value="scene">Escena movida</option>');
    expect(normal).toContain("ajuste estándar");
    expect(scene).toContain('value="scene" selected=""');
    expect(scene).toContain("cortes frecuentes");
  });

  it("ofrece Música como modo separado y muestra su objetivo sin activar el selector de hablante", () => {
    const music = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="music" busyScene={false} />);

    expect(music).toContain('<option value="music" selected="">Música</option>');
    expect(music).toContain("cualquier género");
    expect(music).not.toContain('<option value="normal"');
  });

  it("muestra Normal y GTAVI solo dentro de Streamer de Kick", () => {
    const normal = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="kick_streamer" kickStreamerProfile="normal" onKickStreamerProfileChange={() => undefined} busyScene={false} />);
    const gtavi = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="kick_streamer" kickStreamerProfile="gtavi" onKickStreamerProfileChange={() => undefined} busyScene={false} />);
    const general = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="general" busyScene={false} />);

    expect(normal).toContain("Perfil de Streamer de Kick");
    expect(normal).toContain('<option value="normal" selected="">Normal</option>');
    expect(normal).toContain('<option value="gtavi">GTAVI</option>');
    expect(gtavi).toContain('<option value="gtavi" selected="">GTAVI</option>');
    expect(gtavi).toContain("conserva el encuadre de Streamer de Kick");
    expect(general).not.toContain("Perfil de Streamer de Kick");
  });

  it("agrupa las dos modalidades bajo un único modo Película", () => {
    const story = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="movie_story" busyScene={false} />);
    const highlights = renderToStaticMarkup(<SearchModeSelector {...callbacks} contentMode="movie_highlights" busyScene={false} />);

    expect(story).toContain('<option value="movie" selected="">Película</option>');
    expect(story).toContain('<span>Modalidad de película</span>');
    expect(story).toContain('<option value="movie_story" selected="">Resumen narrado</option>');
    expect(story).toContain('<option value="movie_highlights">Mejores escenas</option>');
    expect(highlights).toContain('<option value="movie" selected="">Película</option>');
    expect(highlights).toContain('<option value="movie_highlights" selected="">Mejores escenas</option>');
  });
});
