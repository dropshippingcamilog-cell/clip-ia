// Freezes, slow motion and instant replays change the length of the clip. The timeline lists the pieces of the
// edited clip in order and maps a time of the normal render (where a plan places its effects) to the edited clip.
import type { ViralEffect } from "./plan";

export type TimelinePiece =
  | { kind: "play"; from: number; to: number; speed: number; replay: boolean }
  | { kind: "freeze"; at: number; duration: number };

export type Timeline = {
  pieces: TimelinePiece[];
  /** Output seconds of a moment of the normal render (its first showing). */
  map: (t: number) => number;
  /** Output seconds of a moment inside an instant replay (falls back to `map` when no replay covers it). */
  mapReplay: (t: number) => number;
  duration: number;
  changed: boolean;
};

type Insert = { at: number; piece: TimelinePiece };

export function buildTimeline(effects: readonly ViralEffect[], duration: number): Timeline {
  // Slow motion stretches cannot overlap: the first one wins.
  const slow: Array<{ from: number; to: number; speed: number }> = [];
  for (const effect of [...effects].sort((a, b) => a.t - b.t)) {
    if (effect.type !== "slowmo") continue;
    const from = Math.max(0, effect.t);
    const to = Math.min(duration, effect.t + effect.duration);
    if (to - from < 0.2 || slow.some((other) => from < other.to && to > other.from)) continue;
    slow.push({ from, to, speed: effect.speed });
  }
  const inserts: Insert[] = [];
  for (const effect of effects) {
    if (effect.type === "freeze" && effect.t < duration) inserts.push({ at: effect.t, piece: { kind: "freeze", at: effect.t, duration: effect.duration } });
    if (effect.type === "replay") {
      const to = Math.min(duration, effect.t + effect.duration);
      if (to - effect.t >= 0.4) inserts.push({ at: to, piece: { kind: "play", from: effect.t, to, speed: effect.speed, replay: true } });
    }
  }
  inserts.sort((a, b) => a.at - b.at);

  const cuts = [...new Set([0, duration, ...slow.flatMap((part) => [part.from, part.to]), ...inserts.map((insert) => insert.at)])]
    .filter((value) => value >= 0 && value <= duration)
    .sort((a, b) => a - b);
  const pieces: TimelinePiece[] = [];
  const starts: Array<{ from: number; to: number; speed: number; out: number }> = [];
  const replayStarts: Array<{ from: number; to: number; speed: number; out: number }> = [];
  let out = 0;
  const flushInserts = (at: number) => {
    for (const insert of inserts.filter((item) => Math.abs(item.at - at) < 1e-6)) {
      pieces.push(insert.piece);
      if (insert.piece.kind === "play") {
        replayStarts.push({ from: insert.piece.from, to: insert.piece.to, speed: insert.piece.speed, out });
        out += (insert.piece.to - insert.piece.from) / insert.piece.speed;
      } else out += insert.piece.duration;
    }
  };
  flushInserts(0);
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const from = cuts[index];
    const to = cuts[index + 1];
    if (to - from > 1e-6) {
      const speed = slow.find((part) => from >= part.from - 1e-6 && to <= part.to + 1e-6)?.speed ?? 1;
      pieces.push({ kind: "play", from, to, speed, replay: false });
      starts.push({ from, to, speed, out });
      out += (to - from) / speed;
    }
    flushInserts(to);
  }

  const map = (t: number) => {
    const clamped = Math.max(0, Math.min(duration, t));
    const piece = starts.find((part) => clamped >= part.from - 1e-9 && clamped < part.to) ?? starts[starts.length - 1];
    if (!piece) return clamped;
    return piece.out + (Math.min(clamped, piece.to) - piece.from) / piece.speed;
  };
  const mapReplay = (t: number) => {
    const piece = replayStarts.find((part) => t >= part.from - 1e-9 && t <= part.to + 1e-9);
    return piece ? piece.out + (t - piece.from) / piece.speed : map(t);
  };
  return { pieces, map, mapReplay, duration: out, changed: slow.length > 0 || inserts.length > 0 };
}
