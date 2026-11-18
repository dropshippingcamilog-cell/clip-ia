import "server-only";

// What happens in a rendered clip, measured on the clip itself: loud moments (laughs, shouts, impacts), the beats
// and the drop of the music, sound classes when the local audio model is installed, and where the face is at the key
// moments (so a zoom punch lands on it). Every part is optional: a failure leaves that signal empty.
import { audioCuesFromLevels, measureAudioLevels } from "@/lib/video/audio-energy";
import { audioEventsFor } from "@/lib/video/audio-events";
import { measureMusicAudio } from "@/lib/video/music-audio";
import { scanClip } from "@/lib/video/tracking/clip-scan";
import { analyseBeats, type EditMoment, type EditSignals } from "./signals-core";

export async function measureEditSignals(path: string, duration: number, cacheKey: string): Promise<EditSignals> {
  const levels = await measureAudioLevels(path).catch(() => [] as number[]);
  const cues = levels.length ? audioCuesFromLevels(levels, 12, { margin: 0, perMinute: 14, minimumLevels: 4 }) : [];
  const moments: EditMoment[] = cues.map((cue) => ({ t: cue.peakSeconds, kind: "loud", strength: Math.min(1, cue.excessDb / 14) }));
  const events = cues.length ? await audioEventsFor(`viral:${cacheKey}`, path, cues).catch(() => []) : [];
  for (const event of events) {
    const kind = /laugh/.test(event.label) ? "laugh" : /shout|gasp|cheer/.test(event.label) ? "shout" : /impact|burst/.test(event.label) ? "impact" : /applause/.test(event.label) ? "shout" : null;
    if (kind && event.confidence >= 0.3) moments.push({ t: event.peakSeconds, kind, strength: Math.min(1, event.confidence + 0.2) });
  }
  const music = await measureMusicAudio(path).then((profile) => analyseBeats(profile.onset, profile.rmsDb, profile.stepSeconds, duration)).catch(() => ({ beats: [] as number[], drop: null as number | null, musical: false }));
  if (music.drop !== null) moments.push({ t: music.drop, kind: "drop", strength: 0.9 });
  return { duration, moments: moments.filter((moment) => moment.t > 0.2 && moment.t < duration - 0.2).sort((a, b) => a.t - b.t), beats: music.beats, drop: music.drop, musical: music.musical, faces: [] };
}

/** Where the main face is around each time (0..1 of the frame), for the zoom punches. Times with no face are left out. */
export async function facesAt(path: string, times: number[]): Promise<Array<{ t: number; cx: number; cy: number }>> {
  const found: Array<{ t: number; cx: number; cy: number }> = [];
  for (const t of times.slice(0, 8)) {
    const scan = await scanClip(path, Math.max(0, t - 0.4), t + 0.4, { faces: true, voice: false }).catch(() => null);
    if (!scan) continue;
    const boxes = scan.faces.flat().filter((face) => face.score >= 0.55);
    if (!boxes.length) continue;
    const biggest = boxes.reduce((best, face) => ((face.x2 - face.x1) * (face.y2 - face.y1) > (best.x2 - best.x1) * (best.y2 - best.y1) ? face : best));
    const normalized = biggest.x2 <= 1.5;
    const width = normalized ? 1 : scan.sourceWidth;
    const height = normalized ? 1 : scan.sourceHeight;
    found.push({ t, cx: Math.min(1, Math.max(0, (biggest.x1 + biggest.x2) / 2 / width)), cy: Math.min(1, Math.max(0, (biggest.y1 + biggest.y2) / 2 / height)) });
  }
  return found;
}
