import type { Metadata } from "next";
// Fonts are bundled from npm so the app never depends on reaching Google Fonts.
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";
import "@fontsource/poppins/800.css";
import "@fontsource-variable/inter/index.css";
import "./globals.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Clip IA - convierte videos largos en clips para redes",
  description: "Sube un video y la IA encuentra los mejores momentos, los recorta en vertical 9:16 y les pone subtítulos dinámicos.",
  applicationName: "Clip IA",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es"><body>{children}</body></html>;
}
