// Clips chosen from measured video, audio and audience evidence when both transcript-led searches find nothing.
// A signal is timing evidence, not proof of an event, so ordinary conversation cannot seed a clip from motion alone.

import { clipDurationPreset, collisionClipCopy, excerptFor, repeatsMusicExcerpt, type AudioEnergyCue, type ClipContext, type ClipRequest, type SelectedClip, type VisualActionCue } from "./select";
import type { ReplayCue } from "./replay-heatmap";
import type { RoundTrace } from "@/lib/video/tracking/round-trace";
import type { TimedSegment } from "@/lib/providers/deepgram";
import type { MusicCue } from "@/lib/video/music-cues";

/** Points added to a clip chosen this way: it is not AI-verified, so it never scores like the best reviewed ones. */
const BASE_SCORE = 70;
const MAX_SCORE = 88;
/** How near a loud moment or a replayed stretch must be to the movement peak to back it up. */
const BACKING_SECONDS = 4;

type Peak = { t: number; strength: number; backed: string[]; musicCue?: MusicCue };

/** Distinct event peaks, strengthened when movement, audio energy and audience replay agree. */
export function rankedPeaks(context: Pick<ClipContext, "visualActionCues" | "audioCues" | "musicCues" | "replayCues">, options: { allowVisualOnly?: boolean; allowAudioOnly?: boolean; musicMode?: boolean } = {}): Peak[] {
  const audio = options.musicMode ? [] : (context.audioCues ?? []) as AudioEnergyCue[];
  const replays = options.musicMode ? [] : (context.replayCues ?? []) as ReplayCue[];
  const visual = (options.musicMode ? [] : (context.visualActionCues ?? []) as VisualActionCue[]).map((cue) => {
    const backed: string[] = [];
    let strength = Math.max(1, Math.min(100, cue.strength));
    if (audio.some((item) => Math.abs(item.peakSeconds - cue.peakSeconds) <= BACKING_SECONDS)) { strength += 12; backed.push("sonido"); }
    if (replays.some((item) => cue.peakSeconds >= item.startSeconds - 1 && cue.peakSeconds <= item.endSeconds + 1)) { strength += 15; backed.push("repeticiones"); }
    return { t: cue.peakSeconds, strength: Math.min(100, strength), backed };
  });
  const peaks: Peak[] = visual.filter((peak) => options.allowVisualOnly !== false || peak.backed.length > 0);
  if (options.musicMode) {
    for (const cue of [...(context.musicCues ?? [])].sort((a, b) => b.energy - a.energy || (b.sectionNovelty ?? 0) - (a.sectionNovelty ?? 0))) {
      peaks.push({ t: cue.peakSeconds, strength: Math.max(35, Math.min(100, cue.energy)), backed: ["música"], musicCue: cue });
    }
  }
  for (const replay of replays) {
    const hasVisual = visual.some((cue) => cue.t >= replay.startSeconds - 1 && cue.t <= replay.endSeconds + 1);
    const loud = audio.some((cue) => Math.abs(cue.peakSeconds - replay.peakSeconds) <= BACKING_SECONDS);
    if (hasVisual) continue; // The visual cue already carries the replay and audio support.
    if (replay.strength < 75 && !loud) continue;
    peaks.push({ t: replay.peakSeconds, strength: Math.min(100, replay.strength + (loud ? 12 : 0)), backed: [...(loud ? ["sonido"] : []), "repeticiones"] });
  }
  for (const cue of audio) {
    if (options.allowAudioOnly === false) continue;
    if (visual.some((item) => Math.abs(item.t - cue.peakSeconds) <= BACKING_SECONDS) || replays.some((item) => Math.abs(item.peakSeconds - cue.peakSeconds) <= BACKING_SECONDS)) continue;
    // A lone generic volume peak is weak evidence; only an unusually large jump can seed a fallback clip.
    if (cue.excessDb < 12) continue;
    peaks.push({ t: cue.peakSeconds, strength: Math.min(100, Math.round(45 + cue.excessDb * 4)), backed: ["sonido"] });
  }
  const ranked = peaks.sort((a, b) => b.strength - a.strength);
  const unique: Peak[] = [];
  for (const peak of ranked) {
    const existing = unique.find((item) => Math.abs(item.t - peak.t) <= BACKING_SECONDS);
    if (!existing) unique.push(peak);
    else {
      existing.strength = Math.min(100, Math.max(existing.strength, peak.strength) + 4);
      existing.backed = [...new Set([...existing.backed, ...peak.backed])];
    }
  }
  return unique;
}

/** One range around a peak: some run-up before it and the aftermath after, inside the video and the length limits. */
export function rangeAroundPeak(peak: number, length: number, mediaDuration: number | null) {
  let start = peak - length * 0.42;
  let end = start + length;
  if (start < 0) { start = 0; end = length; }
  if (mediaDuration != null && end > mediaDuration) { end = mediaDuration; start = Math.max(0, end - length); }
  return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 };
}

function alignMusicWindow(range: { start: number; end: number }, cue: MusicCue | undefined, preset: { min: number; max: number }, mediaDuration: number | null) {
  if (!cue?.beatPeriodSeconds || cue.beatPeriodSeconds <= 0 || cue.beatOffsetSeconds === undefined) return range;
  const snap = (seconds: number) => cue.beatOffsetSeconds! + Math.round((seconds - cue.beatOffsetSeconds!) / cue.beatPeriodSeconds!) * cue.beatPeriodSeconds!;
  let start = snap(range.start);
  let end = snap(range.end);
  if (Math.abs(start - range.start) > 0.35 || Math.abs(end - range.end) > 0.35) return range;
  if (start < 0) start += cue.beatPeriodSeconds;
  if (mediaDuration !== null && end > mediaDuration) end -= cue.beatPeriodSeconds;
  const length = end - start;
  if (length < preset.min * 0.9 || length > preset.max + 0.5) return range;
  return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 };
}

/** Seconds that must stay after the peak: the impact and its immediate outcome. */
const MIN_AFTERMATH = 1.5;
const MIN_RUN_UP = 2;

/**
 * Keeps the clip to one action beat. A compilation puts a frozen title card between rounds; a window around a peak that
 * reaches one would show the end of this round, the card and the start of the next. The window ends where the card
 * begins (and starts where an earlier one ends), as long as the impact and its aftermath stay in. `bounds` is how far the
 * picture was looked at: nothing outside it is known, so the clip does not grow past it.
 */
export function trimToRound(window: { start: number; end: number }, peak: number, breaks: Array<{ from: number; to: number }>, bounds: { from: number; to: number }) {
  let low = bounds.from;
  let high = bounds.to;
  for (const item of breaks) {
    if (item.from >= peak + MIN_AFTERMATH) high = Math.min(high, item.from);
    else if (item.to <= peak - MIN_RUN_UP) low = Math.max(low, item.to);
  }
  const want = window.end - window.start;
  let start = Math.max(window.start, low);
  let end = Math.min(window.end, high);
  // One side was cut: the clip takes that time from the other side, inside what is known to be the same round.
  if (end < window.end && start === window.start) start = Math.max(low, end - want);
  else if (start > window.start && end === window.end) end = Math.min(high, start + want);
  return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 };
}

/** Other ways to say the same thing about a collision, so several clips of one video do not share a title. Facts only. */
const COLLISION_TITLES = {
  en: ["Runner vs. Tackler: Full-Speed Contact", "A Hard Hit, One Round", "Head-On Collision", "The Runner Meets the Tackler", "One Round, One Impact", "Contact at Full Speed"],
  es: ["Corredor contra placador: contacto a toda velocidad", "Un golpe fuerte, una ronda", "Choque frontal", "El corredor se encuentra con el placador", "Una ronda, un impacto", "Contacto a toda velocidad"],
};

function neutralCopy(position: number, language: string | null | undefined, backed: string[]) {
  const english = /english|^en(?:\b|-)/i.test(language ?? "");
  const why = backed.length ? (english ? ` Backed by ${backed.map((item) => ({ sonido: "a prominent audio peak", repeticiones: "the audience replays" })[item as "sonido"] ?? item).join(" and ")}.` : ` Respaldado por ${backed.map((item) => ({ sonido: "un pico de energía de audio", repeticiones: "las repeticiones de la audiencia" })[item as "sonido"] ?? item).join(" y ")}.`) : "";
  return english
    ? { title: position === 1 ? "The Most Intense Play" : `High-Intensity Play ${position}`, hook: "A burst of action with nothing said to explain it: watch what happens.", reason: `Chosen from the movement measured in the video, because the transcript says nothing about this moment.${why}` }
    : { title: position === 1 ? "La jugada más intensa" : `Jugada de alta intensidad ${position}`, hook: "Un estallido de acción sin nadie que lo explique: mira lo que pasa.", reason: `Elegido por el movimiento medido en el video, porque la transcripción no dice nada de este momento.${why}` };
}

/**
 * The strongest, well-spaced peaks as clips, best first. Collision sports (RUNIT) get their short single-round cut and the
 * copy written for them; other action gets the shortest length the request allows. `existing` clips are not repeated.
 * The round trace is only meaningful for collision formats: ordinary camera cuts are not round boundaries.
 */
export async function clipsFromSignals(inputs: {
  context: ClipContext;
  request: ClipRequest;
  segments: TimedSegment[];
  mediaDuration: number | null;
  collision: boolean;
  /** Allow uncorroborated movement peaks only for a request explicitly about visually led action. */
  allowVisualOnly?: boolean;
  /** Allow a loudness peak alone to seed a clip only when the caller has established an action-oriented context. */
  allowAudioOnly?: boolean;
  /** Select from sustained song-energy cues, enabled only by the explicit Music mode. */
  musicMode?: boolean;
  existing?: Array<{ start: number; end: number }>;
  /** How the picture moves between two instants (see lib/video/tracking/round-trace), to keep each clip to one round. */
  traceBetween?: (from: number, to: number) => Promise<RoundTrace>;
}): Promise<SelectedClip[]> {
  const { context, request, segments, mediaDuration, collision } = inputs;
  const preset = clipDurationPreset(request, context);
  // One round of RUNIT is 8-13 s; other action takes the request's shortest length, but never under 15 s.
  const length = collision ? Math.max(8, Math.min(13, preset.max))
    : inputs.musicMode ? Math.max(preset.min, Math.min(30, preset.max))
      : Math.max(15, Math.min(preset.min, preset.max));
  const spacing = collision ? 15 : Math.max(20, length);
  const chosen: Peak[] = [];
  for (const peak of rankedPeaks(context, { allowVisualOnly: inputs.allowVisualOnly, allowAudioOnly: inputs.allowAudioOnly, musicMode: inputs.musicMode })) {
    if (chosen.length >= request.maxClips) break;
    const range = inputs.musicMode
      ? alignMusicWindow(rangeAroundPeak(peak.t, length, mediaDuration), peak.musicCue, preset, mediaDuration)
      : rangeAroundPeak(peak.t, length, mediaDuration);
    if (range.end - range.start < Math.min(length, 8) - 0.01) continue;
    if (inputs.musicMode && peak.musicCue?.repetitionGroup !== undefined) {
      const repeatsChosenSection = chosen.some((other) => {
        if (other.musicCue?.repetitionGroup !== peak.musicCue?.repetitionGroup) return false;
        const otherRange = alignMusicWindow(rangeAroundPeak(other.t, length, mediaDuration), other.musicCue, preset, mediaDuration);
        const otherExcerpt = excerptFor(segments, otherRange.start, otherRange.end);
        const excerpt = excerptFor(segments, range.start, range.end);
        return repeatsMusicExcerpt(excerpt, range, [{ excerpt: otherExcerpt, startSeconds: otherRange.start, endSeconds: otherRange.end }], context.musicCues);
      });
      if (repeatsChosenSection) continue;
    }
    if (chosen.some((other) => Math.abs(other.t - peak.t) < spacing)) continue;
    if (inputs.existing?.some((clip) => range.start < clip.end && range.end > clip.start && Math.min(range.end, clip.end) - Math.max(range.start, clip.start) > 0.5 * (range.end - range.start))) continue;
    chosen.push(peak);
  }
  const clipsOut: SelectedClip[] = [];
  const used = new Set<string>();
  for (const [index, peak] of chosen.entries()) {
    let center = peak.t;
    let range = inputs.musicMode
      ? alignMusicWindow(rangeAroundPeak(center, length, mediaDuration), peak.musicCue, preset, mediaDuration)
      : rangeAroundPeak(center, length, mediaDuration);
    if (collision && inputs.traceBetween) {
      const bounds = { from: Math.max(0, peak.t - 9), to: Math.min(mediaDuration ?? peak.t + 10, peak.t + 10) };
      const trace = await inputs.traceBetween(bounds.from, bounds.to).catch(() => null);
      if (trace) {
        // The sampled peak only says which 8 seconds; the strongest movement inside them is the impact.
        if (trace.impact !== null && Math.abs(trace.impact - peak.t) <= 5) { center = trace.impact; range = rangeAroundPeak(center, length, mediaDuration); }
        const trimmed = trimToRound(range, center, trace.breaks, bounds);
        // Too short a round is not worth a clip: keep the window it had.
        if (trimmed.end - trimmed.start >= Math.min(8, length)) range = trimmed;
      }
    }
    const excerpt = excerptFor(segments, range.start, range.end);
    const generic = neutralCopy(index + 1, context.transcriptLanguage, peak.backed);
    const copyLanguageIsEnglish = /english|^en(?:\b|-)/i.test(context.transcriptLanguage ?? "");
    const musicMode = inputs.musicMode === true;
    const musicalShift = (peak.musicCue?.sectionNovelty ?? 0) >= 35;
    const musicTitle = musicalShift
      ? (copyLanguageIsEnglish ? "The Song's Clearest Musical Shift" : "El cambio musical más marcado")
      : index === 0
        ? (copyLanguageIsEnglish ? "The Song's Most Energetic Passage" : "El pasaje musical de mayor energía")
        : (copyLanguageIsEnglish ? `Another Distinct Music Passage ${index + 1}` : `Otro pasaje musical destacado ${index + 1}`);
    const base = collision ? collisionClipCopy(excerpt, context) : musicMode
      ? {
        title: musicTitle,
        hook: musicalShift
          ? (copyLanguageIsEnglish ? "A noticeable shift in the song's sound marks this passage." : "Un cambio perceptible en el sonido de la canción marca este tramo.")
          : (copyLanguageIsEnglish ? "A sustained change in the song's energy makes this section stand out." : "Un cambio sostenido en la energía de la canción destaca este tramo."),
        reason: musicalShift
          ? (copyLanguageIsEnglish ? "Selected from a measured change in broad spectral texture; the scan does not identify a specific instrument or song section." : "Elegido por un cambio medido en la textura sonora general; el análisis no identifica un instrumento ni una sección concreta.")
          : (copyLanguageIsEnglish ? "Selected from a distinct, sustained music-energy cue; the scan does not identify lyrics, a chorus or an instrument." : "Elegido por una señal sostenida y diferenciada de energía musical; el análisis no identifica letras, coros ni instrumentos."),
      }
      : peak.backed.includes("repeticiones")
      ? { ...generic, title: copyLanguageIsEnglish ? (index === 0 ? "The Moment Viewers Replayed" : `Another Replayed Moment ${index + 1}`) : (index === 0 ? "El momento que más repitieron" : `Otro momento repetido ${index + 1}`), hook: copyLanguageIsEnglish ? "Viewers returned to this moment; see what happens." : "La audiencia volvió a este momento; mira qué sucede.", reason: copyLanguageIsEnglish ? "The audience actually replayed this stretch; the title makes no unverified claim." : "La audiencia realmente repitió este tramo; el título no afirma nada sin verificar." }
      : peak.backed.includes("sonido")
        ? { ...generic, title: copyLanguageIsEnglish ? "The Moment with the Strongest Audio Peak" : "El momento con el mayor pico de audio", hook: copyLanguageIsEnglish ? "A distinct audio peak marks this moment; see what happens." : "Un pico de audio destaca este momento; mira qué sucede.", reason: copyLanguageIsEnglish ? "A prominent audio peak supports this moment; it does not prove what happened." : "Un pico de audio destacado respalda este momento, sin asegurar qué ocurrió." }
        : generic;
    const english = /english|^en(?:\b|-)/i.test(context.transcriptLanguage ?? "");
    let title = base.title;
    if (collision && used.has(title)) title = COLLISION_TITLES[english ? "en" : "es"].find((option) => !used.has(option)) ?? `${base.title} (${index + 1})`;
    used.add(title);
    const copy = { ...base, title };
    clipsOut.push({
      rank: index + 1,
      startSeconds: range.start,
      endSeconds: range.end,
      title: copy.title.slice(0, 120),
      hook: copy.hook.slice(0, 280),
      reason: copy.reason.slice(0, 500),
      score: Math.min(MAX_SCORE, BASE_SCORE + Math.round(peak.strength / 8)),
      hashtags: musicMode ? (copyLanguageIsEnglish ? ["music", "song", "musicmoment"] : ["musica", "cancion", "momentomusical"]) : [],
      excerpt,
      teaser: null,
      titleOptions: [],
    });
  }
  return clipsOut;
}
