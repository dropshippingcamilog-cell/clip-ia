export type RenderLayout = "crop" | "blur" | "follow" | "exterior" | "motion" | "kick_streamer";

type RenderOptionsWithTargets = {
  layout?: RenderLayout;
  motionFollowTarget?: unknown;
  motionFollowTargets?: readonly unknown[];
};

/** A saved manual motion target always needs the motion camera, including clips saved by older UI flows. */
export function initialRenderLayout(options: RenderOptionsWithTargets | null | undefined): RenderLayout {
  if (options?.motionFollowTarget || (options?.motionFollowTargets?.length ?? 0) > 0) return "motion";
  return options?.layout ?? "follow";
}

/** Prevent callers from persisting manual subject boxes alongside a non-tracking render mode. */
export function normalizeManualMotionLayout<T extends { layout: RenderLayout; motionFollowTarget?: unknown; motionFollowTargets?: readonly unknown[] }>(options: T): T {
  if (!options.motionFollowTarget && !(options.motionFollowTargets?.length)) return options;
  return { ...options, layout: "motion" } as T;
}
