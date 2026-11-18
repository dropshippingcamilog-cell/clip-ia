export const RENDER_PERFORMANCE_PROFILES = {
  low: {
    label: "Low",
    description: "Usa 1 hilo y deja más capacidad libre para otras tareas. El render tarda más.",
    maxThreads: 1,
    preset: "medium",
  },
  medium: {
    label: "Medium",
    description: "Usa hasta 2 hilos con un equilibrio entre velocidad y uso del PC.",
    maxThreads: 2,
    preset: "medium",
  },
  fast: {
    label: "Fast",
    description: "Usa hasta 4 hilos y una codificación más rápida. El PC tendrá más carga.",
    maxThreads: 4,
    preset: "fast",
  },
  super_fast: {
    label: "Super Fast",
    description: "Usa hasta 8 hilos y la codificación más rápida de estos perfiles.",
    maxThreads: 8,
    preset: "superfast",
  },
} as const;

export type RenderPerformanceProfile = keyof typeof RENDER_PERFORMANCE_PROFILES;
export type RenderEncodingSettings = { threads: number; preset: (typeof RENDER_PERFORMANCE_PROFILES)[RenderPerformanceProfile]["preset"] | "veryfast" };

export function isRenderPerformanceProfile(value: unknown): value is RenderPerformanceProfile {
  return typeof value === "string" && Object.hasOwn(RENDER_PERFORMANCE_PROFILES, value);
}

export function resolveRenderEncoding(profile: RenderPerformanceProfile, availableThreads: number): RenderEncodingSettings {
  const safeAvailableThreads = Number.isFinite(availableThreads) ? Math.max(1, Math.floor(availableThreads)) : 1;
  const settings = RENDER_PERFORMANCE_PROFILES[profile];
  return { threads: Math.min(settings.maxThreads, safeAvailableThreads), preset: settings.preset };
}
