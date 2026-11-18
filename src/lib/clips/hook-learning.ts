// What the creator's own ratings say about the hook («Adelanto del mejor momento»): clips of a channel that went out
// with it against those that went out without it, by how many were rated «Funcionó» minus how many «No funcionó».
// With enough clips on each side and a clear gap, the channel's new clips start with the hook on or off accordingly;
// otherwise nothing changes. The editor still lets the creator decide on each clip.

export type HookSample = { rating: "great" | "ok" | "poor"; withHook: boolean };

export type HookEffectSide = { count: number; great: number; poor: number; /** great minus poor, as a share of the clips (-1 to 1). */ net: number };

export type HookEffect = {
  withHook: HookEffectSide;
  withoutHook: HookEffectSide;
  /** Net score with the hook minus without it, in points (-100 to 100). */
  gap: number;
  verdict: "helps" | "hurts" | "unclear" | "few";
};

/** Rated clips needed on each side before the numbers say anything. */
export const MIN_SAMPLES_PER_SIDE = 6;
/** Points of difference needed to call it. */
export const MIN_GAP_POINTS = 20;

function side(samples: HookSample[]): HookEffectSide {
  const great = samples.filter((sample) => sample.rating === "great").length;
  const poor = samples.filter((sample) => sample.rating === "poor").length;
  return { count: samples.length, great, poor, net: samples.length ? (great - poor) / samples.length : 0 };
}

export function hookEffect(samples: HookSample[]): HookEffect {
  const withHook = side(samples.filter((sample) => sample.withHook));
  const withoutHook = side(samples.filter((sample) => !sample.withHook));
  const gap = Math.round((withHook.net - withoutHook.net) * 100);
  const enough = withHook.count >= MIN_SAMPLES_PER_SIDE && withoutHook.count >= MIN_SAMPLES_PER_SIDE;
  const verdict = !enough ? "few" : gap >= MIN_GAP_POINTS ? "helps" : gap <= -MIN_GAP_POINTS ? "hurts" : "unclear";
  return { withHook, withoutHook, gap, verdict };
}

/** Whether new clips of the channel should start without the hook: only when the ratings clearly say it hurts. */
export function hookShouldStartOff(effect: HookEffect) {
  return effect.verdict === "hurts";
}

/** One sentence for the editor, or null while there is nothing to say. */
export function hookEffectNote(effect: HookEffect): string | null {
  if (effect.verdict === "few" || effect.verdict === "unclear") return null;
  const points = Math.abs(effect.gap);
  return effect.verdict === "helps"
    ? `En tu canal, los clips con adelanto salen mejor valorados (${points} puntos por encima de los que no lo llevan).`
    : `En tu canal, los clips con adelanto salen peor valorados (${points} puntos por debajo de los que no lo llevan). Los clips nuevos empiezan sin adelanto.`;
}
