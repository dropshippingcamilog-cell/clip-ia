// Turns a template, the measured moments of the clip and the director's texts into a concrete plan of effects.
// Rules that keep it professional: at most one strong effect every few seconds (by intensity), effects only on real
// moments (a laugh, a shout, an impact, a beat, a chosen word), the hook in the first seconds and a looping end.
import { INTENSITY_INFO, VIRAL_TEMPLATES, STRONG_EFFECTS, type ViralEffect, type ViralIntensity, type ViralPlan, type ViralTemplate, type ViralTone } from "./plan";
import type { EditMoment, EditSignals } from "./signals-core";

/** What the director (the AI, or the fallback rules) decided for this clip. Times in seconds of the normal render. */
export type DirectorChoice = {
  template: ViralTemplate;
  hook: string | null;
  punch: { text: string | null; at: number | null } | null;
  keywords: Array<{ at: number; text: string }>;
  reaction: string | null;
  /** The key moment (reaction, play, reveal). */
  keyAt: number | null;
};

const DEFAULT_FACE = { cx: 0.5, cy: 0.4 };
const REACTION_WORDS: Record<ViralTone, string> = { funny: "JAJAJA", epic: "¡QUÉ!", dramatic: "NO PUEDE SER", motivational: "¡VAMOS!" };

function faceNear(signals: EditSignals, t: number) {
  const near = signals.faces.filter((face) => Math.abs(face.t - t) <= 1.2).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  return near ? { cx: near.cx, cy: Math.min(0.75, Math.max(0.2, near.cy)) } : DEFAULT_FACE;
}

const KIND_WEIGHT: Record<EditMoment["kind"], number> = { laugh: 1.2, shout: 1.15, impact: 1.1, drop: 1, loud: 0.8, keyword: 0.6 };

/** The strongest moment of the preferred kinds, away from the very start and end. */
export function keyMoment(signals: EditSignals, kinds: EditMoment["kind"][] = ["laugh", "shout", "impact", "loud"], fromShare = 0.12): number {
  const D = signals.duration;
  const candidates = signals.moments.filter((moment) => kinds.includes(moment.kind) && moment.t >= Math.max(0.8, D * fromShare) && moment.t <= D - 0.6);
  if (!candidates.length) return Number((D * 0.6).toFixed(2));
  return candidates.reduce((best, moment) => (moment.strength * KIND_WEIGHT[moment.kind] > best.strength * KIND_WEIGHT[best.kind] ? moment : best)).t;
}

class Builder {
  effects: ViralEffect[] = [];
  private strong: number[] = [];
  constructor(private spacing: number, private duration: number) {}
  /** Core effects of the template ignore spacing; secondary ones respect it. */
  add(effect: ViralEffect, core = false) {
    if (effect.t < 0 || effect.t >= this.duration - 0.05) return false;
    if (STRONG_EFFECTS.has(effect.type) && !("onReplay" in effect && effect.onReplay)) {
      if (!core && this.strong.some((t) => Math.abs(t - effect.t) < this.spacing)) return false;
      this.strong.push(effect.t);
    }
    this.effects.push(effect);
    return true;
  }
  free(t: number) {
    return !this.strong.some((other) => Math.abs(other - t) < this.spacing);
  }
}

function hookText(builder: Builder, choice: DirectorChoice, duration: number) {
  if (choice.hook) builder.add({ type: "text", t: 0, duration: Math.min(2.8, Math.max(1.2, duration * 0.4)), text: choice.hook, kind: "hook" });
}

function keywords(builder: Builder, choice: DirectorChoice, options: { pop: boolean; sound: "pop" | "ding" | null; length?: number; zoom?: { scale: number; at: (t: number) => { cx: number; cy: number } } }) {
  for (const keyword of choice.keywords.slice(0, 6)) {
    builder.add({ type: "text", t: keyword.at, duration: options.length ?? 1.1, text: keyword.text, kind: "keyword" });
    if (options.sound) builder.add({ type: "sfx", t: keyword.at, sound: options.sound, volume: options.sound === "ding" ? 0.35 : 0.5 });
    // A small zoom with the word, when no other strong effect is close (keeps the rhythm without overloading).
    if (options.zoom && builder.free(keyword.at)) builder.add({ type: "punch", t: keyword.at, duration: 0.5, scale: options.zoom.scale, ...options.zoom.at(keyword.at) });
  }
}

export function planEdit(input: { template: ViralTemplate; intensity: ViralIntensity; tone: ViralTone; signals: EditSignals; choice: DirectorChoice }): ViralPlan {
  const { template, intensity, tone, signals, choice } = input;
  const D = signals.duration;
  const level = INTENSITY_INFO[intensity];
  const builder = new Builder(level.spacing, D);
  const zoom = level.zoom;
  const secondaryPunches = (from: number[], scale = 1 + (zoom - 1) * 0.45) => {
    if (intensity === "soft") return;
    // Small punches are seasoning: about one per 12 s (one per 8 s at Máximo), never one on every loud sound.
    const room = Math.max(1, Math.floor(D / (intensity === "max" ? 8 : 12)));
    let added = 0;
    for (const t of from) {
      if (added >= room) break;
      if (builder.free(t) && builder.add({ type: "punch", t, duration: 0.55, scale, ...faceNear(signals, t) })) added += 1;
    }
  };
  const keywordZoom = intensity === "soft" ? undefined : { scale: 1 + (zoom - 1) * 0.4, at: (t: number) => faceNear(signals, t) };
  const loudTimes = signals.moments.filter((moment) => moment.kind !== "keyword" && moment.strength >= 0.35).map((moment) => moment.t);

  switch (template) {
    case "hook_punch": {
      hookText(builder, choice, D);
      const at = choice.punch?.at ?? choice.keyAt ?? keyMoment(signals, ["laugh", "shout", "impact", "loud"], 0.35);
      builder.add({ type: "punch", t: at, duration: 0.95, scale: zoom, ...faceNear(signals, at) }, true);
      builder.add({ type: "flash", t: at, duration: 0.2 }, true);
      builder.add({ type: "sfx", t: at, sound: "impact", volume: 0.9 });
      if (choice.punch?.text) builder.add({ type: "text", t: at, duration: 1.7, text: choice.punch.text, kind: "punch" });
      keywords(builder, choice, { pop: true, sound: intensity === "soft" ? null : "pop", zoom: keywordZoom });
      secondaryPunches(loudTimes);
      break;
    }
    case "reaction": {
      hookText(builder, choice, D);
      const at = choice.keyAt ?? keyMoment(signals, ["laugh", "shout", "loud", "impact"], 0.12);
      const hold = intensity === "soft" ? 0.25 : intensity === "normal" ? 0.35 : 0.45;
      builder.add({ type: "freeze", t: at, duration: hold }, true);
      builder.add({ type: "sfx", t: Math.max(0, at - 0.01), sound: "scratch", volume: 0.8 });
      const after = at + 0.02;
      builder.add({ type: "punch", t: after, duration: 1.2, scale: Math.min(1.45, zoom + 0.1), ...faceNear(signals, at) }, true);
      builder.add({ type: "shake", t: after, duration: 0.45, strength: intensity === "soft" ? 8 : intensity === "normal" ? 14 : 22 }, true);
      builder.add({ type: "sfx", t: after, sound: "impact", volume: 0.85 });
      builder.add({ type: "text", t: after, duration: 1.5, text: choice.reaction ?? REACTION_WORDS[tone], kind: "reaction" });
      keywords(builder, choice, { pop: true, sound: null, zoom: keywordZoom });
      secondaryPunches(loudTimes.filter((t) => Math.abs(t - at) > 1.5));
      break;
    }
    case "beat": {
      hookText(builder, choice, D);
      const drop = signals.drop ?? choice.keyAt ?? keyMoment(signals, ["drop", "impact", "loud"], 0.25);
      const every = intensity === "max" ? 1 : intensity === "normal" ? 2 : 4;
      const beats = (signals.beats.length >= 4 ? signals.beats : loudTimes).filter((_, index) => index % every === 0).filter((t) => Math.abs(t - drop) > 0.4).slice(0, 48);
      beats.forEach((t, index) => builder.add({ type: "punch", t, duration: 0.2, scale: index % 2 ? 1.04 : 1.065, cx: 0.5, cy: 0.45 }, true));
      if (drop > 1.4) builder.add({ type: "sfx", t: drop - 1.3, sound: "riser", volume: 0.55 });
      builder.add({ type: "flash", t: drop, duration: 0.2 }, true);
      if (intensity !== "soft") builder.add({ type: "glitch", t: drop, duration: 0.25 }, true);
      builder.add({ type: "shake", t: drop + 0.05, duration: 0.5, strength: intensity === "max" ? 20 : 12 }, true);
      builder.add({ type: "sfx", t: drop, sound: "boom", volume: 0.8 });
      if (choice.punch?.text) builder.add({ type: "text", t: drop, duration: 1.6, text: choice.punch.text, kind: "punch" });
      keywords(builder, choice, { pop: true, sound: null, length: 0.9 });
      break;
    }
    case "storytime": {
      hookText(builder, choice, D);
      const face = faceNear(signals, D * 0.3);
      builder.add({ type: "slowzoom", t: 0, duration: D, scale: intensity === "soft" ? 1.08 : intensity === "normal" ? 1.12 : 1.16, ...face });
      keywords(builder, choice, { pop: true, sound: intensity === "soft" ? null : "ding", length: 1.3 });
      if (intensity !== "soft" && D > 6) builder.add({ type: "vignette", t: D * 0.6, duration: D * 0.4 });
      const reveal = choice.punch?.at ?? choice.keyAt ?? keyMoment(signals, ["laugh", "shout", "loud", "impact"], 0.6);
      builder.add({ type: "sfx", t: Math.max(0, reveal - 0.35), sound: "whoosh", volume: 0.6 });
      builder.add({ type: "punch", t: reveal, duration: 1, scale: zoom, ...faceNear(signals, reveal) }, true);
      if (choice.punch?.text) builder.add({ type: "text", t: reveal, duration: 1.8, text: choice.punch.text, kind: "punch" });
      break;
    }
    case "before_after": {
      hookText(builder, choice, D);
      const reveal = Math.max(1.8, Math.min(D - 0.8, choice.keyAt ?? keyMoment(signals, ["impact", "shout", "laugh", "loud"], 0.3)));
      const slowFrom = Math.max(0.2, reveal - 1.6);
      builder.add({ type: "slowmo", t: slowFrom, duration: reveal - slowFrom, speed: intensity === "soft" ? 0.65 : 0.5 });
      if (intensity !== "soft") builder.add({ type: "bw", t: slowFrom, duration: reveal - slowFrom });
      builder.add({ type: "sfx", t: slowFrom, sound: "riser", volume: 0.5 });
      const hold = intensity === "soft" ? 0.5 : 0.7;
      builder.add({ type: "freeze", t: reveal, duration: hold }, true);
      builder.add({ type: "text", t: Math.max(0, reveal - 0.01), duration: hold, text: "ESPERA…", kind: "label" });
      builder.add({ type: "flash", t: reveal + 0.02, duration: 0.2 }, true);
      builder.add({ type: "sfx", t: reveal + 0.02, sound: "whoosh", volume: 0.75 });
      builder.add({ type: "punch", t: reveal + 0.03, duration: 1.1, scale: zoom, ...faceNear(signals, reveal) }, true);
      if (choice.punch?.text) builder.add({ type: "text", t: reveal + 0.03, duration: 1.8, text: choice.punch.text, kind: "punch" });
      break;
    }
    case "epic_replay": {
      hookText(builder, choice, D);
      const at = Math.max(1.5, Math.min(D - 0.7, choice.keyAt ?? keyMoment(signals, ["impact", "shout", "loud", "laugh"], 0.15)));
      const from = Math.max(0, at - 1.4);
      const to = Math.min(D, at + 0.6);
      builder.add({ type: "punch", t: at, duration: 0.6, scale: 1 + (zoom - 1) * 0.6, ...faceNear(signals, at) }, true);
      builder.add({ type: "sfx", t: at, sound: "impact", volume: 0.7 });
      builder.add({ type: "replay", t: from, duration: to - from, speed: intensity === "soft" ? 0.6 : 0.5 });
      builder.add({ type: "flash", t: from, duration: 0.2, onReplay: true });
      builder.add({ type: "sfx", t: from, sound: "whoosh", volume: 0.7, onReplay: true });
      builder.add({ type: "text", t: from, duration: 1.4, text: choice.reaction ?? "OTRA VEZ", kind: "label", onReplay: true });
      builder.add({ type: "punch", t: at, duration: 1.1, scale: Math.min(1.45, zoom + 0.06), ...faceNear(signals, at), onReplay: true });
      builder.add({ type: "shake", t: at, duration: 0.4, strength: intensity === "max" ? 20 : 12, onReplay: true });
      builder.add({ type: "sfx", t: at, sound: "boom", volume: 0.85, onReplay: true });
      if (choice.punch?.text) builder.add({ type: "text", t: at, duration: 1.6, text: choice.punch.text, kind: "punch", onReplay: true });
      secondaryPunches(loudTimes.filter((t) => t < from - 1 || t > to + 0.5));
      break;
    }
  }
  return { template, vivid: intensity !== "soft", loop: intensity !== "soft" && D >= 6, effects: builder.effects.sort((a, b) => a.t - b.t) };
}

/** Template chosen without the AI: by what the clip contains, nudged by how the creator's templates did. */
export function pickTemplate(signals: EditSignals, context: { wordsPerSecond: number; action: boolean; music: boolean }, scores: Partial<Record<ViralTemplate, number>> = {}): ViralTemplate {
  const strongest = (kinds: EditMoment["kind"][]) => Math.max(0, ...signals.moments.filter((moment) => kinds.includes(moment.kind)).map((moment) => moment.strength));
  const points: Record<ViralTemplate, number> = {
    beat: (signals.musical ? 2 : 0) + (context.music ? 1.5 : 0) + (signals.drop !== null ? 0.5 : 0),
    reaction: strongest(["laugh", "shout"]) * 2.2,
    epic_replay: (context.action ? 1.6 : 0) + strongest(["impact"]) * 1.4,
    storytime: context.wordsPerSecond >= 2.2 && strongest(["laugh", "shout", "impact"]) < 0.5 ? 1.6 : 0.3,
    before_after: strongest(["impact"]) * 0.8 + (signals.duration <= 25 ? 0.4 : 0),
    hook_punch: 1,
  };
  for (const template of VIRAL_TEMPLATES) points[template] += scores[template] ?? 0;
  return VIRAL_TEMPLATES.reduce((best, template) => (points[template] > points[best] ? template : best), "hook_punch" as ViralTemplate);
}

/** How the creator's published clips did with each template, as a small nudge (−0.6 … +0.6). */
export function templateScores(results: Array<{ template: string; rating: string }>): Partial<Record<ViralTemplate, number>> {
  const scores: Partial<Record<ViralTemplate, number>> = {};
  for (const template of VIRAL_TEMPLATES) {
    const rows = results.filter((row) => row.template === template);
    if (!rows.length) continue;
    const value = rows.reduce((sum, row) => sum + (row.rating === "great" ? 1 : row.rating === "poor" ? -1 : 0), 0) / rows.length;
    scores[template] = Number((value * 0.6 * Math.min(1, rows.length / 3)).toFixed(3));
  }
  return scores;
}
