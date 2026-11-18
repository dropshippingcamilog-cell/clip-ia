export const RENDER_PRESETS = {
  quick: {
    label: "Rápido",
    description: "Prioriza terminar antes. Usa CRF 20 y una codificación rápida; en escenas con mucho detalle puede verse más compresión.",
    crf: 20,
    performanceProfile: "super_fast",
  },
  balanced: {
    label: "Equilibrado",
    description: "Conserva el ajuste habitual CRF 18. La velocidad sigue la capacidad de CPU configurada por administración.",
    crf: 18,
  },
  quality: {
    label: "Máxima calidad",
    description: "Usa CRF 16 para conservar más detalle, a cambio de archivos más grandes y más tiempo de render.",
    crf: 16,
  },
} as const;

export type RenderPreset = keyof typeof RENDER_PRESETS;
export type RenderPresetChoice = RenderPreset | "automatic";

export function isRenderPreset(value: unknown): value is RenderPreset {
  return typeof value === "string" && Object.hasOwn(RENDER_PRESETS, value);
}
