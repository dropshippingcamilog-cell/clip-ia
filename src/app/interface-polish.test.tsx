import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Icon, type IconName } from "@/app/icons";
import DashboardLoading from "@/app/dashboard/loading";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

const NAMES: IconName[] = ["home", "library", "search", "folder", "sparkles", "send", "settings", "trash", "upload", "check", "alert", "info", "external"];

describe("íconos", () => {
  it("cada ícono es un SVG que hereda el color del texto y no se lee en voz alta", () => {
    for (const name of NAMES) {
      const html = renderToStaticMarkup(<Icon name={name} />);
      expect(html).toContain("<svg");
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain('aria-hidden="true"');
      expect(html).toMatch(/<(path|rect|circle)/);
    }
  });

  it("el tamaño se puede cambiar y por defecto es de 18 px", () => {
    expect(renderToStaticMarkup(<Icon name="home" />)).toContain('width="18"');
    expect(renderToStaticMarkup(<Icon name="trash" size={16} />)).toContain('width="16" height="16"');
  });
});

describe("pantalla de carga del panel", () => {
  const html = renderToStaticMarkup(<DashboardLoading />);

  it("anuncia que está cargando y tiene la forma del panel: menú lateral, barra superior y contenido", () => {
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("Cargando…");
    expect(html).toContain("workspace-sidebar");
    expect(html).toContain("workspace-topbar");
    expect(html).toContain("workspace-content");
  });

  it("no lleva datos de nadie ni enlaces a otras pantallas, salvo el logotipo", () => {
    expect(html.match(/href="/g)).toHaveLength(1);
    expect(html).toContain('href="/"');
  });
});
