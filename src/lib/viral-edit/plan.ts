// "Edición viral": a layer of template-style editing (zoom punches, flashes, freezes, replays, pop-up text, sound
// effects) applied on top of an already rendered clip, whatever its framing. A template is a recipe; the plan is the
// list of concrete effects with their times, which the user can review and change in the editor.
//
// Times in a plan are seconds of the normal render (before freezes, slow motion or replays add time); the renderer
// maps them to the edited timeline.
import { z } from "zod";

export const VIRAL_TEMPLATES = ["hook_punch", "reaction", "beat", "storytime", "before_after", "epic_replay"] as const;
export type ViralTemplate = (typeof VIRAL_TEMPLATES)[number];
export const VIRAL_INTENSITIES = ["soft", "normal", "max"] as const;
export type ViralIntensity = (typeof VIRAL_INTENSITIES)[number];
export const VIRAL_TONES = ["funny", "epic", "dramatic", "motivational"] as const;
export type ViralTone = (typeof VIRAL_TONES)[number];
export const SFX_KINDS = ["whoosh", "impact", "boom", "ding", "riser", "pop", "scratch"] as const;
export type SfxKind = (typeof SFX_KINDS)[number];
export const TEXT_KINDS = ["hook", "keyword", "punch", "reaction", "label"] as const;
export type TextKind = (typeof TEXT_KINDS)[number];

export const TEMPLATE_INFO: Record<ViralTemplate, { label: string; description: string; bestFor: string }> = {
  hook_punch: { label: "Gancho + remate", description: "Frase arriba desde el inicio; en el remate, zoom de golpe, flash y efecto de sonido.", bestFor: "humor, frases fuertes, opiniones" },
  reaction: { label: "Reacción", description: "En el grito o la risa: congelado corto, zoom a la cara, sacudida y texto grande.", bestFor: "streamers, podcasts, reacciones" },
  beat: { label: "Al ritmo", description: "Zooms y cortes en cada golpe de la música, flash y glitch en el drop.", bestFor: "música, baile, montajes de gameplay" },
  storytime: { label: "Storytime", description: "Palabras clave grandes en pantalla y un zoom lento que sube la tensión.", bestFor: "historias contadas, explicaciones" },
  before_after: { label: "Antes / después", description: "Cámara lenta antes de la revelación, congelado con «espera…» y la revelación con flash.", bestFor: "transformaciones, fallos, revelaciones" },
  epic_replay: { label: "Repetición épica", description: "La jugada a velocidad normal y la repetición inmediata en cámara lenta con zoom e impacto.", bestFor: "GTA, deportes, jugadas, acción" },
};

export const INTENSITY_INFO: Record<ViralIntensity, { label: string; spacing: number; zoom: number }> = {
  // spacing: minimum seconds between two strong effects; zoom: size of a zoom punch.
  soft: { label: "Suave", spacing: 5, zoom: 1.1 },
  normal: { label: "Normal", spacing: 3.5, zoom: 1.22 },
  max: { label: "Máximo", spacing: 2.5, zoom: 1.28 },
};

export const TONE_LABELS: Record<ViralTone, string> = { funny: "Gracioso", epic: "Épico", dramatic: "Dramático", motivational: "Motivador" };

const time = z.number().min(0).max(600);
const point = z.number().min(0).max(1);
/** onReplay: the effect belongs to the instant replay of that moment, not to its first showing. */
const onReplay = z.boolean().optional();
export const viralEffectSchema = z.discriminatedUnion("type", [
  /** A quick zoom in and back out, centred on (cx, cy) of the frame. */
  z.object({ type: z.literal("punch"), onReplay, t: time, duration: z.number().min(0.15).max(4), scale: z.number().min(1.02).max(1.6), cx: point, cy: point }),
  /** A slow zoom in over a stretch. */
  z.object({ type: z.literal("slowzoom"), t: time, duration: z.number().min(0.5).max(120), scale: z.number().min(1.01).max(1.4), cx: point, cy: point }),
  z.object({ type: z.literal("shake"), onReplay, t: time, duration: z.number().min(0.1).max(2), strength: z.number().min(2).max(40) }),
  z.object({ type: z.literal("flash"), onReplay, t: time, duration: z.number().min(0.04).max(0.6) }),
  z.object({ type: z.literal("glitch"), t: time, duration: z.number().min(0.05).max(1) }),
  z.object({ type: z.literal("vignette"), t: time, duration: z.number().min(0.2).max(120) }),
  z.object({ type: z.literal("bw"), t: time, duration: z.number().min(0.2).max(120) }),
  /** Holds the frame at t for `duration` seconds (adds time). */
  z.object({ type: z.literal("freeze"), t: time, duration: z.number().min(0.15).max(2) }),
  /** Plays [t, t + duration] at `speed` (0.3–0.8 slow motion; adds time). */
  z.object({ type: z.literal("slowmo"), t: time, duration: z.number().min(0.3).max(6), speed: z.number().min(0.25).max(0.9) }),
  /** Right after [t, t + duration] ends, plays it again at `speed` (adds time). */
  z.object({ type: z.literal("replay"), t: time, duration: z.number().min(0.5).max(6), speed: z.number().min(0.25).max(1) }),
  z.object({ type: z.literal("text"), onReplay, t: time, duration: z.number().min(0.3).max(20), text: z.string().trim().min(1).max(60), kind: z.enum(TEXT_KINDS) }),
  z.object({ type: z.literal("sfx"), onReplay, t: time, sound: z.enum(SFX_KINDS), volume: z.number().min(0.05).max(1.5) }),
]);
export type ViralEffect = z.infer<typeof viralEffectSchema>;
export type ViralEffectType = ViralEffect["type"];

export const viralPlanSchema = z.object({
  template: z.enum(VIRAL_TEMPLATES),
  /** Whole-clip colour boost. */
  vivid: z.boolean(),
  /** A flash and a whoosh in the last frames so the end runs into the start when the video loops. */
  loop: z.boolean(),
  effects: z.array(viralEffectSchema).max(80),
});
export type ViralPlan = z.infer<typeof viralPlanSchema>;

export const viralEditSchema = z.object({
  enabled: z.boolean(),
  template: z.union([z.literal("auto"), z.enum(VIRAL_TEMPLATES)]),
  intensity: z.enum(VIRAL_INTENSITIES),
  tone: z.enum(VIRAL_TONES).optional(),
  /** The plan used by the last render; kept as-is on the next render when `custom` (the user edited it). */
  plan: viralPlanSchema.optional(),
  custom: z.boolean().optional(),
  /** Templates already tried on this clip ("Probar otra plantilla" moves to one not in this list). */
  tried: z.array(z.enum(VIRAL_TEMPLATES)).max(VIRAL_TEMPLATES.length).optional(),
});
export type ViralEditOptions = z.infer<typeof viralEditSchema>;

/** What the clip search asks for (saved into each new clip's render options). */
export const viralEditRequestSchema = z.object({
  template: z.union([z.literal("auto"), z.enum(VIRAL_TEMPLATES)]).default("auto"),
  intensity: z.enum(VIRAL_INTENSITIES).default("normal"),
  tone: z.enum(VIRAL_TONES).default("funny"),
});
export type ViralEditRequest = z.infer<typeof viralEditRequestSchema>;

/** Render options of a new clip with the viral edit: the edit brings its own zooms and hook, so the render's
 * automatic punch-ins and the teaser label are left out to avoid doubling them. */
export function viralEditRenderOptions(request: ViralEditRequest | undefined) {
  if (!request) return {};
  return { viralEdit: { enabled: true, ...request }, autoZoom: false, plainHook: true } as const;
}

export const STRONG_EFFECTS: ReadonlySet<ViralEffectType> = new Set(["punch", "shake", "flash", "glitch", "freeze"]);
/** Effects that change the length of the clip. */
export const TIME_EFFECTS: ReadonlySet<ViralEffectType> = new Set(["freeze", "slowmo", "replay"]);

export const EFFECT_LABELS: Record<ViralEffectType, string> = {
  punch: "Zoom de golpe", slowzoom: "Zoom lento", shake: "Sacudida", flash: "Flash", glitch: "Glitch", vignette: "Viñeta", bw: "Blanco y negro",
  freeze: "Congelado", slowmo: "Cámara lenta", replay: "Repetición", text: "Texto", sfx: "Sonido",
};
export const SFX_LABELS: Record<SfxKind, string> = { whoosh: "Whoosh", impact: "Impacto", boom: "Boom", ding: "Ding", riser: "Subida", pop: "Pop", scratch: "Disco rayado" };

/** The next template to try: not the current one and not one already tried (all tried: start over). */
export function nextTemplate(current: ViralTemplate | null, tried: readonly ViralTemplate[] = []): ViralTemplate {
  const used = new Set([...(current ? [current] : []), ...tried]);
  const start = current ? VIRAL_TEMPLATES.indexOf(current) + 1 : 0;
  for (let step = 0; step < VIRAL_TEMPLATES.length; step += 1) {
    const candidate = VIRAL_TEMPLATES[(start + step) % VIRAL_TEMPLATES.length];
    if (!used.has(candidate)) return candidate;
  }
  return VIRAL_TEMPLATES[start % VIRAL_TEMPLATES.length] === current ? VIRAL_TEMPLATES[(start + 1) % VIRAL_TEMPLATES.length] : VIRAL_TEMPLATES[start % VIRAL_TEMPLATES.length];
}

/** Keeps a plan inside the clip and drops what cannot be shown (times past the end, empty texts). */
export function clampPlan(plan: ViralPlan, duration: number): ViralPlan {
  const effects = plan.effects
    .filter((effect) => effect.t < duration - 0.05)
    .map((effect) => ("duration" in effect && effect.type !== "replay" && effect.type !== "freeze" ? { ...effect, duration: Math.max(0.05, Math.min(effect.duration, duration - effect.t)) } : effect))
    .map((effect) => (effect.type === "replay" ? { ...effect, duration: Math.min(effect.duration, duration - effect.t) } : effect))
    .filter((effect) => effect.type !== "replay" || effect.duration >= 0.5)
    .filter((effect) => effect.type !== "slowmo" || effect.duration >= 0.3)
    .sort((a, b) => a.t - b.t);
  return { ...plan, effects };
}
