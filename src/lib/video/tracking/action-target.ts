import type { CutMarks } from "@/lib/video/reframe";
import type { MotionAction } from "./object-tracking";

type ActionGroup = { cx: number; energy: number };

function groupActions(actions: MotionAction[], radius: number): ActionGroup[] {
  const groups: Array<ActionGroup & { mass: number }> = [];
  for (const action of [...actions].sort((a, b) => a.cx - b.cx)) {
    const group = groups.find((candidate) => Math.abs(candidate.cx - action.cx) <= radius);
    if (!group) {
      groups.push({ cx: action.cx, energy: action.energy, mass: action.energy });
      continue;
    }
    group.cx = (group.cx * group.mass + action.cx * action.energy) / Math.max(1, group.mass + action.energy);
    group.energy += action.energy;
    group.mass += action.energy;
  }
  return groups;
}

/** Builds a stable horizontal action path and confidence values without changing the source action samples. */
export function planActionTargetPath(
  actions: MotionAction[][],
  times: number[],
  cuts: CutMarks,
  options: { groupRadius: number; continuityRadius: number; targetBlend: number; minimumEnergy: number; fps: number; handoffSeconds?: number },
) {
  const confirmFrames = Math.max(1, Math.min(5, Math.ceil(options.fps * (options.handoffSeconds ?? 0.25))));
  const points: Array<{ t: number; cx: number }> = [];
  const confidence: number[] = [];
  const uncertain: boolean[] = [];
  let target = 0.5;
  let started = false;
  let observedAction = false;
  let missingSince: number | null = null;
  let pendingCenter: number | null = null;
  let pendingFrames = 0;
  let switches = 0;

  actions.forEach((frame, index) => {
    if (cuts[index] != null) {
      target = 0.5;
      started = false;
      observedAction = false;
      missingSince = null;
      pendingCenter = null;
      pendingFrames = 0;
    }
    const groups = groupActions(frame.filter((candidate) => candidate.energy >= options.minimumEnergy), options.groupRadius);
    if (!groups.length) {
      points.push({ t: times[index] ?? index / Math.max(1, options.fps), cx: target });
      confidence.push(started ? 0.25 : 0);
      const time = times[index] ?? index / Math.max(1, options.fps);
      if (observedAction) {
        missingSince ??= time;
        uncertain.push(time - missingSince >= 1);
      } else uncertain.push(false);
      return;
    }
    observedAction = true;
    missingSince = null;

    const score = (group: ActionGroup) => group.energy * (0.38 + 0.62 * Math.exp(-Math.abs(group.cx - target) / options.continuityRadius));
    const ranked = groups.map((group) => ({ group, score: score(group) })).sort((a, b) => b.score - a.score);
    const winner = ranked[0].group;
    const current = ranked.find(({ group }) => Math.abs(group.cx - target) <= options.continuityRadius * 0.8)?.group ?? null;
    const farWinner = Math.abs(winner.cx - target) > options.continuityRadius * 1.15;
    const strongChallenge = farWinner && winner.energy >= Math.max(options.minimumEnergy, current?.energy ?? 0) * 1.35;
    let chosen: ActionGroup | null = current;
    let waitingForHandoff = false;

    if (!started) {
      chosen = groups.sort((a, b) => b.energy - a.energy)[0];
      target = chosen.cx;
      started = true;
      pendingCenter = null;
      pendingFrames = 0;
    } else if (strongChallenge) {
      if (pendingCenter != null && Math.abs(pendingCenter - winner.cx) <= options.groupRadius * 1.5) pendingFrames += 1;
      else { pendingCenter = winner.cx; pendingFrames = 1; }
      if (pendingFrames >= confirmFrames) {
        chosen = winner;
        switches += 1;
        pendingCenter = null;
        pendingFrames = 0;
      } else waitingForHandoff = true;
    } else {
      pendingCenter = null;
      pendingFrames = 0;
      // A nearby action may continue the same play. A distant weak event never pulls the camera away.
      if (!chosen && !farWinner) chosen = winner;
    }

    if (chosen && (chosen === current || !waitingForHandoff)) {
      target += (chosen.cx - target) * options.targetBlend;
    }
    target = Math.max(0, Math.min(1, target));
    points.push({ t: times[index] ?? index / Math.max(1, options.fps), cx: target });
    confidence.push(waitingForHandoff ? 0.35 : chosen ? Math.min(1, 0.6 + chosen.energy / Math.max(1, options.minimumEnergy * 4)) : 0.2);
    uncertain.push(false);
  });

  return { points, confidence, uncertain, switches };
}

/** Converts sustained target loss into a wide-context interval; brief detector dropouts stay inside the tight crop. */
export function actionUncertaintySpans(uncertain: boolean[], times: number[], cuts: CutMarks, duration: number) {
  const spans: Array<{ start: number; end: number }> = [];
  let start = -1;
  const close = (endIndex: number) => {
    if (start < 0) return;
    const end = Math.min(duration, (times[endIndex] ?? duration) + 0.35);
    const from = Math.max(0, (times[start] ?? 0) - 0.35);
    if (end - from >= 1.5) spans.push({ start: from, end });
    start = -1;
  };
  for (let index = 0; index < uncertain.length; index += 1) {
    if (cuts[index] != null) close(index - 1);
    if (uncertain[index]) { if (start < 0) start = index; }
    else close(index - 1);
  }
  close(uncertain.length - 1);
  return spans;
}

/** Add a bounded detector sample when strong motion occurs between regular long-clip samples. */
export function shouldSampleAdaptiveAction(index: number, highMotion: boolean, lastDetection: number, used: number, budget: number) {
  return highMotion && used < budget && index > lastDetection;
}
