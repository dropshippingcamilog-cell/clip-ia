// FFmpeg arguments that apply a viral-edit plan to a rendered clip: time pieces (freeze, slow motion, replay),
// zoom punches and shakes, colour, flashes and glitches, the on-screen text and the sound effects.
import { buildViralAss, remapAssTimes, type PlacedText } from "./ass";
import { clampPlan, type SfxKind, type ViralEffect, type ViralPlan } from "./plan";
import { buildTimeline, type Timeline } from "./timeline";

export type EffectsRenderInput = {
  plan: ViralPlan;
  /** Length of the normal render, in seconds. */
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  input: string;
  output: string;
  /** File of each sound effect (generated once, see sfx.ts). */
  sfxFiles: Record<SfxKind, string>;
  /** Name of the ASS file in the working directory (the text is returned to be written there). */
  assName: string;
  /** The clip's own captions (ASS, times of the normal render), burned after the zooms so they never leave the frame. */
  captionsAss?: string | null;
  captionsAssName?: string;
  /** Where the face is (share of the height), so the texts stay off it. */
  headY?: number | null;
  threads?: number;
  preset?: string;
  crf?: number;
};

const SAMPLE_RATE = 48_000;
const n = (value: number) => Number(value.toFixed(3)).toString();
const between = (start: number, end: number) => `between(t,${n(start)},${n(end)})`;

type Window = { start: number; end: number };
type Placed = { effect: ViralEffect; start: number; end: number };

function placeEffects(plan: ViralPlan, timeline: Timeline): Placed[] {
  return plan.effects.map((effect) => {
    const start = "onReplay" in effect && effect.onReplay ? timeline.mapReplay(effect.t) : timeline.map(effect.t);
    // Zoom ramps and colour stretches cover a part of the clip; their length is measured in the normal render.
    const baseLength = effect.type === "slowzoom" || effect.type === "vignette" || effect.type === "bw";
    const end = effect.type === "sfx" ? start
      : baseLength ? timeline.map(effect.t + effect.duration)
      : "duration" in effect ? start + effect.duration : start;
    return { effect, start, end: Math.min(end, timeline.duration) };
  });
}

/** Zoom factor over time: the strongest active punch, ramp or shake margin (1 = no zoom). */
function zoomExpression(placed: Placed[]) {
  const parts: string[] = [];
  for (const { effect, start, end } of placed) {
    if (effect.type === "punch") {
      const length = end - start;
      const attack = Math.min(0.09, length * 0.3);
      const release = Math.min(0.28, length * 0.4);
      const s = effect.scale - 1;
      parts.push(`if(${between(start, start + attack)},1+${n(s)}*(t-${n(start)})/${n(attack)},if(${between(start + attack, end - release)},${n(effect.scale)},if(${between(end - release, end)},${n(effect.scale)}-${n(s)}*(t-${n(end - release)})/${n(release)},1)))`);
    } else if (effect.type === "slowzoom") {
      parts.push(`if(${between(start, end)},1+${n(effect.scale - 1)}*(t-${n(start)})/${n(Math.max(0.01, end - start))},1)`);
    } else if (effect.type === "shake") {
      parts.push(`if(${between(start, end)},${n(1 + Math.min(0.08, (effect.strength * 2.4) / 1080))},1)`);
    }
  }
  if (!parts.length) return null;
  return parts.reduce((acc, part) => `max(${acc},${part})`, "1");
}

/** Where a zoom is centred (0..1 of the frame): the punch or ramp that is active, the centre otherwise. */
function centreExpression(placed: Placed[], axis: "cx" | "cy") {
  let expression = "0.5";
  for (const { effect, start, end } of [...placed].reverse()) {
    if (effect.type !== "punch" && effect.type !== "slowzoom") continue;
    expression = `if(${between(start, end)},${n(effect[axis])},${expression})`;
  }
  return expression;
}

function shakeExpression(placed: Placed[], axis: "x" | "y") {
  const parts = placed.filter(({ effect }) => effect.type === "shake").map(({ effect, start, end }) => {
    const strength = effect.type === "shake" ? effect.strength : 0;
    const wave = axis === "x" ? `sin(t*71)` : `cos(t*59)`;
    const amount = axis === "x" ? strength : strength * 0.6;
    return `if(${between(start, end)},${n(amount)}*${wave}*(1-(t-${n(start)})/${n(Math.max(0.01, end - start))}),0)`;
  });
  return parts.length ? parts.join("+") : "0";
}

const enableOf = (windows: Window[]) => windows.map((window) => between(window.start, window.end)).join("+");

export function buildEffectsArgs(options: EffectsRenderInput): { args: string[]; ass: string | null; captions: string | null; timeline: Timeline; texts: PlacedText[] } {
  const plan = clampPlan(options.plan, options.duration);
  const timeline = buildTimeline(plan.effects, options.duration);
  const placed = placeEffects(plan, timeline);
  const finalDuration = timeline.duration;
  const { width: W, height: H } = options;
  const inputs: string[] = ["-i", options.input];
  const graph: string[] = [];

  // 1. Time pieces.
  let video = "0:v";
  let audio = options.hasAudio ? "0:a" : null;
  if (timeline.changed) {
    const count = timeline.pieces.length;
    graph.push(`[0:v]split=${count}${timeline.pieces.map((_, index) => `[vs${index}]`).join("")}`);
    if (options.hasAudio) graph.push(`[0:a]asplit=${count}${timeline.pieces.map((_, index) => `[as${index}]`).join("")}`);
    const audioFormat = `aformat=sample_rates=${SAMPLE_RATE}:channel_layouts=stereo`;
    timeline.pieces.forEach((piece, index) => {
      if (piece.kind === "play") {
        graph.push(`[vs${index}]trim=start=${n(piece.from)}:end=${n(piece.to)},setpts=(PTS-STARTPTS)/${n(piece.speed)}[vp${index}]`);
        const rate = piece.speed !== 1 ? `,asetrate=${Math.round(SAMPLE_RATE * piece.speed)},aresample=${SAMPLE_RATE}` : "";
        graph.push(options.hasAudio
          ? `[as${index}]atrim=start=${n(piece.from)}:end=${n(piece.to)},asetpts=PTS-STARTPTS,${audioFormat}${rate}[ap${index}]`
          : `anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${n((piece.to - piece.from) / piece.speed)}[ap${index}]`);
      } else {
        const at = Math.max(0, Math.min(piece.at, options.duration - 0.1));
        graph.push(`[vs${index}]trim=start=${n(at)}:duration=0.05,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${n(piece.duration)},trim=duration=${n(piece.duration)},setpts=PTS-STARTPTS[vp${index}]`);
        if (options.hasAudio) graph.push(`[as${index}]anullsink`);
        graph.push(`anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${n(piece.duration)}[ap${index}]`);
      }
    });
    graph.push(`${timeline.pieces.map((_, index) => `[vp${index}][ap${index}]`).join("")}concat=n=${count}:v=1:a=1[vcat][acat]`);
    graph.push(`[vcat]fps=${options.fps}[vtime]`);
    video = "vtime";
    audio = "acat";
  }

  // 2. Picture effects.
  const filters: string[] = [];
  const zoom = zoomExpression(placed);
  if (zoom) {
    filters.push(`scale=w='trunc(${W}*(${zoom})/2)*2':h='trunc(${H}*(${zoom})/2)*2':eval=frame:flags=bicubic`);
    const x = `clip((iw-${W})*(${centreExpression(placed, "cx")})+(${shakeExpression(placed, "x")}),0,iw-${W})`;
    const y = `clip((ih-${H})*(${centreExpression(placed, "cy")})+(${shakeExpression(placed, "y")}),0,ih-${H})`;
    filters.push(`crop=${W}:${H}:x='${x}':y='${y}'`);
  }
  if (plan.vivid) filters.push("eq=contrast=1.07:saturation=1.22:brightness=0.01");
  const windowsOf = (type: ViralEffect["type"]) => placed.filter((item) => item.effect.type === type).map(({ start, end }) => ({ start, end }));
  const bw = windowsOf("bw");
  if (bw.length) filters.push(`hue=s=0:enable='${enableOf(bw)}'`);
  const vignette = windowsOf("vignette");
  if (vignette.length) filters.push(`vignette=angle=PI/4.2:enable='${enableOf(vignette)}'`);
  const glitch = windowsOf("glitch");
  if (glitch.length) {
    filters.push(`rgbashift=rh=-16:bh=16:gv=5:enable='${enableOf(glitch)}'`);
    filters.push(`noise=alls=32:allf=t:enable='${enableOf(glitch)}'`);
  }
  const flashes = windowsOf("flash");
  if (plan.loop) flashes.push({ start: Math.max(0, finalDuration - 0.12), end: finalDuration });
  if (flashes.length) {
    const strong = flashes.map(({ start, end }) => ({ start, end: start + (end - start) * 0.45 }));
    const soft = flashes.map(({ start, end }) => ({ start: start + (end - start) * 0.45, end }));
    filters.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.85:t=fill:enable='${enableOf(strong)}'`);
    filters.push(`drawbox=x=0:y=0:w=iw:h=ih:color=white@0.4:t=fill:enable='${enableOf(soft)}'`);
  }
  const texts: PlacedText[] = placed.flatMap(({ effect, start, end }) => (effect.type === "text" ? [{ start, end, text: effect.text, kind: effect.kind }] : []));
  const captions = options.captionsAss ? remapAssTimes(options.captionsAss, timeline.pieces) : null;
  if (captions) filters.push(`ass=${options.captionsAssName ?? "captions.ass"}`);
  const ass = buildViralAss(texts, W, H, options.headY ?? null);
  if (ass) filters.push(`ass=${options.assName}`);
  filters.push("format=yuv420p");
  graph.push(`[${video}]${filters.join(",")}[vout]`);

  // 3. Sound effects over the (edited) audio.
  const sounds = placed.filter((item) => item.effect.type === "sfx");
  if (plan.loop) sounds.push({ effect: { type: "sfx", t: 0, sound: "whoosh", volume: 0.7 }, start: Math.max(0, finalDuration - 0.5), end: finalDuration });
  const base = audio ? `[${audio}]` : null;
  const mixParts: string[] = [];
  if (base) graph.push(`${base}aformat=sample_rates=${SAMPLE_RATE}:channel_layouts=stereo[abase]`);
  else graph.push(`anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${n(finalDuration)}[abase]`);
  mixParts.push("[abase]");
  sounds.forEach(({ effect, start }, index) => {
    if (effect.type !== "sfx") return;
    inputs.push("-i", options.sfxFiles[effect.sound]);
    const inputIndex = inputs.filter((value) => value === "-i").length - 1;
    const delay = Math.max(0, Math.round(start * 1000));
    graph.push(`[${inputIndex}:a]aformat=sample_rates=${SAMPLE_RATE}:channel_layouts=stereo,volume=${n(effect.volume)},adelay=${delay}|${delay}[sfx${index}]`);
    mixParts.push(`[sfx${index}]`);
  });
  if (mixParts.length > 1) graph.push(`${mixParts.join("")}amix=inputs=${mixParts.length}:duration=first:normalize=0,alimiter=limit=0.89[aout]`);
  else graph.push(`[abase]anull[aout]`);

  const args = [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
    ...inputs,
    "-filter_complex", graph.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-threads", String(options.threads ?? 2), "-preset", options.preset ?? "veryfast", "-crf", String(options.crf ?? 18), "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-r", String(options.fps),
    "-c:a", "aac", "-b:a", "160k", "-ar", String(SAMPLE_RATE), "-ac", "2",
    "-t", n(finalDuration),
    "-movflags", "+faststart",
    options.output,
  ];
  return { args, ass, captions, timeline, texts };
}
