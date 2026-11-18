// What the clip's timeline shows: one row per kind of mark (the clip, the hook, the camera, scenes, subtitles, the meme text),
// every mark placed as a percentage of the clip's length. Pure, so it can be tested without a screen.
import type { EditorTab } from "./editor-tabs";

export type TimelineTone = "clip" | "hook" | "camera" | "scene" | "scene-camera" | "split" | "caption" | "meme";
export type TimelineBlock = {
  key: string;
  /** Where it starts and how long it is, as a percentage of the clip. */
  left: number;
  width: number;
  /** A single moment (a camera point) rather than a stretch. */
  point: boolean;
  label: string;
  tone: TimelineTone;
  /** Seconds from the start of the clip, to move the video to when the mark is pressed. */
  at: number;
  /** The tab that edits this mark. */
  tab: EditorTab;
};
export type TimelineTrack = { id: string; label: string; blocks: TimelineBlock[] };
export type Timeline = { duration: number; tracks: TimelineTrack[]; ticks: { left: number; label: string }[] };

export type TimelineInput = {
  /** The stretch of the whole video the clip covers, in seconds. */
  start: number;
  end: number;
  /** The hook (seconds of the whole video) and whether it will be used. */
  teaser?: { start: number; end: number } | null;
  keyframes?: { t: number }[];
  splitShots?: { start: number; end: number }[];
  streamer?: { cameraShots?: { start: number; end: number }[]; scenes?: { start: number; end: number; mode: string }[] } | null;
  /** The subtitle blocks (seconds of the whole video). */
  captions?: { start: number; end: number; text: string }[];
  /** Humor: the two parts of the meme text and the second (of the clip) where the second appears. */
  meme?: { setup: string; punch: string; punchAt: number | null } | null;
};

const round = (value: number) => Math.round(value * 100) / 100;

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The distance between marks on the ruler: about six marks along the clip, on round numbers. */
function tickStep(duration: number): number {
  for (const step of [1, 2, 5, 10, 15, 30, 60, 120, 300]) if (duration / step <= 8) return step;
  return 600;
}

export function buildTimeline(input: TimelineInput): Timeline {
  const duration = Math.max(0.1, input.end - input.start);
  const pct = (seconds: number) => round(Math.min(100, Math.max(0, (seconds / duration) * 100)));
  const span = (key: string, from: number, to: number, label: string, tone: TimelineTone, tab: EditorTab): TimelineBlock | null => {
    const a = Math.max(0, from);
    const b = Math.min(duration, to);
    if (!(b > a)) return null;
    return { key, left: pct(a), width: Math.max(0.6, round(pct(b) - pct(a))), point: false, label, tone, at: round(a), tab };
  };
  const present = (blocks: (TimelineBlock | null)[]) => blocks.filter((block): block is TimelineBlock => block !== null);
  const rel = (seconds: number) => seconds - input.start;

  const tracks: TimelineTrack[] = [{ id: "clip", label: "Clip", blocks: present([span("clip", 0, duration, `${duration.toFixed(1).replace(".", ",")} s`, "clip", "trim")]) }];

  if (input.teaser) {
    const block = span("hook", rel(input.teaser.start), rel(input.teaser.end), `${(input.teaser.end - input.teaser.start).toFixed(1).replace(".", ",")} s`, "hook", "hook");
    if (block) tracks.push({ id: "hook", label: "Adelanto", blocks: [block] });
  }

  const points: TimelineBlock[] = (input.keyframes ?? []).filter((frame) => frame.t >= 0 && frame.t <= duration).map((frame, index) => ({ key: `camera-${index}`, left: pct(frame.t), width: 0, point: true, label: `Toma ${index + 1}`, tone: "camera" as const, at: round(frame.t), tab: "frame" as const }));
  const shots = present((input.streamer?.cameraShots ?? []).map((shot, index) => span(`camera-shot-${index}`, shot.start, shot.end, "Cámara en otro lugar", "camera", "frame")));
  if (points.length || shots.length) tracks.push({ id: "camera", label: "Cámara", blocks: [...shots, ...points] });

  const scenes = present([
    ...(input.streamer?.scenes ?? []).map((scene, index) => span(`scene-${index}`, scene.start, scene.end, scene.mode === "camera" ? "Solo cámara" : "Solo juego", scene.mode === "camera" ? "scene-camera" as const : "scene" as const, "frame")),
    ...(input.splitShots ?? []).map((shot, index) => span(`split-${index}`, shot.start, shot.end, "División", "split", "frame")),
  ]);
  if (scenes.length) tracks.push({ id: "scenes", label: "Escenas", blocks: scenes });

  if (input.meme && (input.meme.setup.trim() || input.meme.punch.trim())) {
    const at = input.meme.punch.trim() && input.meme.punchAt !== null && input.meme.punchAt > 0 && input.meme.punchAt < duration ? input.meme.punchAt : null;
    tracks.push({ id: "meme", label: "Meme", blocks: present([
      span("meme-setup", 0, at ?? duration, input.meme.setup.trim() || "Primera parte", "meme", "meme"),
      at === null ? null : span("meme-punch", at, duration, input.meme.punch.trim(), "meme", "meme"),
    ]) });
  }

  const captions = present((input.captions ?? []).map((segment, index) => span(`caption-${index}`, rel(segment.start), rel(segment.end), segment.text.trim(), "caption", "captions")));
  if (captions.length) tracks.push({ id: "captions", label: "Subtítulos", blocks: captions });

  const step = tickStep(duration);
  const ticks: Timeline["ticks"] = [];
  for (let seconds = 0; seconds <= duration + 1e-9; seconds += step) ticks.push({ left: pct(seconds), label: formatClock(seconds) });
  return { duration, tracks, ticks };
}
