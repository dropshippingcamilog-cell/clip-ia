// Sports framing helpers: keep the players of the play whole in the 9:16 shot, and tell the kind of sport from the
// colours of the picture (a grass field, an indoor court, a ring) when the title and the talk do not say it.

export type Player = { cx: number; cy: number; width: number; height: number; confidence: number };

/** People in the stands or on the ad boards: entirely in the top 30 % of the picture. They are not part of the play. */
const inStands = (player: Player) => player.cy + player.height / 2 < 0.3;

/**
 * The densest group of players (people within `radius` of each other, the taller ones weighing more) and where its
 * centre is: after a goal it is the celebration, and when the ball is out of sight it is where the play is. Null when
 * nobody counts. Source fractions.
 */
export function densestPeopleGroup(players: Player[], radius = 0.12): { cx: number; count: number; tallest: number } | null {
  const people = players.filter((player) => player.height >= 0.045 && player.confidence >= 0.35 && !inStands(player));
  let best: { group: Player[]; weight: number } | null = null;
  for (const anchor of people) {
    const group = people.filter((player) => Math.abs(player.cx - anchor.cx) <= radius);
    const weight = group.reduce((sum, player) => sum + player.height * player.height, 0);
    if (!best || weight > best.weight) best = { group, weight };
  }
  if (!best) return null;
  const { group, weight } = best;
  return { cx: group.reduce((sum, player) => sum + player.cx * player.height * player.height, 0) / weight, count: group.length, tallest: Math.max(...group.map((player) => player.height)) };
}

/**
 * Moves the crop centre so the players around the play (within reach of `target`, the ball or the action) stay
 * whole, with a small margin, instead of being cut in half. When they cannot all fit, the ones closest to the play
 * win and `fits` is false (the shot may open up). Source fractions.
 */
export function fitPlayersInCrop(target: number, players: Player[], cropFraction: number): { cx: number; fits: boolean; group: number } {
  const half = cropFraction / 2;
  const clamp = (value: number) => Math.min(1 - half, Math.max(half, value));
  // Players of the play: big enough to matter (not the crowd or far bench) and near the target.
  const relevant = players
    .filter((player) => player.height >= 0.05 && !inStands(player) && Math.abs(player.cx - target) <= cropFraction * 0.85)
    .sort((a, b) => Math.abs(a.cx - target) - Math.abs(b.cx - target))
    .slice(0, 4);
  if (!relevant.length) return { cx: clamp(target), fits: true, group: 0 };
  const margin = cropFraction * 0.06;
  let left = Math.min(target, ...relevant.map((player) => player.cx - player.width / 2));
  let right = Math.max(target, ...relevant.map((player) => player.cx + player.width / 2));
  let group = relevant.length;
  // Drop the farthest players until the rest fit.
  while (right - left + margin * 2 > cropFraction && group > 1) {
    group -= 1;
    const kept = relevant.slice(0, group);
    left = Math.min(target, ...kept.map((player) => player.cx - player.width / 2));
    right = Math.max(target, ...kept.map((player) => player.cx + player.width / 2));
  }
  const fits = group === relevant.length && right - left + margin * 2 <= cropFraction;
  if (right - left + margin * 2 > cropFraction) return { cx: clamp(target), fits: false, group };
  // The window of centres that keeps [left, right] inside the crop; the target stays as central as possible.
  const lowest = right + margin - half;
  const highest = left - margin + half;
  return { cx: clamp(Math.min(highest, Math.max(lowest, target))), fits, group };
}

export type SceneColors = { grass: number; wood: number; blueCourt: number; samples: number };

/** Share of pixels that look like grass, a wooden court or a blue/green hard court, in RGB frames. */
export function measureSceneColors(frames: Uint8Array[]): SceneColors {
  let grass = 0;
  let wood = 0;
  let blue = 0;
  let total = 0;
  for (const frame of frames) {
    for (let index = 0; index < frame.length; index += 3 * 7) {
      const r = frame[index];
      const g = frame[index + 1];
      const b = frame[index + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      total += 1;
      if (max < 40 || max - min < 25) continue;
      if (g === max && g > r + 15 && g > b + 15) grass += 1;
      else if (r === max && r > g + 10 && g > b + 15 && r > 110) wood += 1;
      else if (b === max && b > r + 30 && b > 90) blue += 1;
    }
  }
  const share = (value: number) => (total ? value / total : 0);
  return { grass: share(grass), wood: share(wood), blueCourt: share(blue), samples: frames.length };
}

/** The kind of venue the colours show: a big grass field (football, rugby…), an indoor court, or nothing clear. */
export function venueFromColors(colors: SceneColors): "field" | "court" | null {
  if (colors.samples < 2) return null;
  if (colors.grass >= 0.35) return "field";
  if (colors.wood >= 0.3 || colors.blueCourt >= 0.35) return "court";
  return null;
}
