import { describe, expect, it } from "vitest";
import { planProtagonistTargets, type ProtagonistFace } from "./protagonist";

const RATE = 8;
const L = 0;
const R = 1;
const left = (activity: number): ProtagonistFace => ({ x1: 0.28, x2: 0.32, score: 0.98, activity, track: L });
const right = (activity: number): ProtagonistFace => ({ x1: 0.82, x2: 0.86, score: 0.95, activity, track: R });

/** `seconds` of video at 8 samples per second; `faces(t)` gives who is in the picture and how much their mouth moves. */
function scene(seconds: number, faces: (t: number) => ProtagonistFace[]) {
  const count = seconds * RATE;
  const times = Array.from({ length: count }, (_, index) => index / RATE);
  return { frames: times.map(faces), times, cuts: times.map(() => null) as Array<number | null> };
}
/** Who is framed, by place (the ids are assigned by the plan): L on the left, R on the right, 2 in the middle. */
const sideAt = (plan: ReturnType<typeof planProtagonistTargets>, t: number) => {
  const target = plan.targets[Math.round(t * RATE)];
  return target ? (target.x1 < 0.4 ? L : target.x1 > 0.7 ? R : 2) : null;
};
const kindAt = (plan: ReturnType<typeof planProtagonistTargets>, t: number) => plan.targets[Math.round(t * RATE)]?.kind ?? null;

describe("identidad por posición", () => {
  it("une en una sola persona las pistas rotas de una cara que se queda en su sitio, y separa a las personas", () => {
    // La misma cara de L llega con identificadores distintos en cada muestra.
    const { frames, times, cuts } = scene(30, (t) => [{ ...left(t < 15 ? 8 : 0), track: 100 + Math.floor(t * RATE) }, { ...right(t < 15 ? 0 : 8), track: 500 + Math.floor(t * RATE) }]);
    const plan = planProtagonistTargets(frames, times, cuts);
    // L habla la primera mitad y R la segunda: sin fusionar las pistas nadie acumularía 2 s seguidos.
    expect(plan.targets[Math.round(5 * RATE)]?.x1).toBeCloseTo(0.28);
    expect(plan.targets[Math.round(10 * RATE)]?.x1).toBeCloseTo(0.28);
  });
});

describe("planProtagonistTargets", () => {
  // L habla casi todo el tiempo; R interviene de 24 a 28,5 s con pausas cortas.
  const talkingL = (t: number) => (t < 24 || t > 29 ? ((t * 3) % 2 < 1.4 ? 8 : 0) : 0.5);
  const talkingR = (t: number) => (t >= 24 && t <= 28.5 && ((t * 2) % 1) < 0.6 ? 9 : 0);

  it("mantiene al protagonista y muestra al otro solo durante su intervención relevante", () => {
    const { frames, times, cuts } = scene(36, (t) => [left(talkingL(t)), right(talkingR(t))]);
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 5)).toBe(L);
    expect(sideAt(plan, 15)).toBe(L);
    expect(sideAt(plan, 26)).toBe(R);
    expect(kindAt(plan, 26)).toBe("secondary");
    expect(sideAt(plan, 33)).toBe(L);
    expect(plan.transitions.length).toBe(2);
  });

  it("no cambia de persona por una palabra suelta del otro", () => {
    const { frames, times, cuts } = scene(30, (t) => [left(talkingL(t)), right(t >= 12 && t < 12.5 ? 9 : 0)]);
    const plan = planProtagonistTargets(frames, times, cuts);
    expect([5, 12.2, 20].every((t) => sideAt(plan, t) === L)).toBe(true);
    expect(plan.transitions).toEqual([]);
  });

  it("si el protagonista desaparece un momento, conserva su lugar en vez de saltar al otro", () => {
    // L no se detecta entre 9 y 10 s; R aparece solo, sin hablar.
    const { frames, times, cuts } = scene(30, (t) => (t >= 9 && t < 10 ? [right(0)] : [left(talkingL(t)), right(0)]));
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 9.5)).toBe(L);
    expect(kindAt(plan, 9.5)).toBe("hold");
    expect(plan.targets[Math.round(9.5 * RATE)]?.x1).toBeCloseTo(0.28);
    expect(plan.transitions).toEqual([]);
  });

  it("si el protagonista falta mucho tiempo, deja de forzar su posición", () => {
    const { frames, times, cuts } = scene(30, (t) => (t >= 9 && t < 15 ? [right(0)] : [left(talkingL(t)), right(0)]));
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 13)).toBeNull();
  });

  it("deja las tomas cortas y las de una sola persona sin habla al seguimiento habitual", () => {
    const short = scene(5, () => [left(8), right(0)]);
    expect(planProtagonistTargets(short.frames, short.times, short.cuts).targets.every((target) => target === null)).toBe(true);
    const alone = scene(30, () => [left(0.2)]);
    expect(planProtagonistTargets(alone.frames, alone.times, alone.cuts).targets.every((target) => target === null)).toBe(true);
  });

  it("en un grupo donde nadie lleva la voz, se queda quieta con una persona en vez de saltar", () => {
    const silent = scene(30, () => [left(0.2), right(0.1)]);
    const plan = planProtagonistTargets(silent.frames, silent.times, silent.cuts);
    expect(new Set(plan.targets.filter(Boolean).map((target) => target!.track)).size).toBe(1);
    expect(plan.transitions).toEqual([]);
  });

  it("sin habla en la transcripción, ignora las bocas que apenas se mueven", () => {
    const { frames, times, cuts } = scene(30, () => [left(5), right(0)]);
    const noSpeech = times.map(() => false);
    const plan = planProtagonistTargets(frames, times, cuts, noSpeech);
    expect(plan.splitWorthy.every((value) => value === null)).toBe(true);
    expect(plan.transitions).toEqual([]);
  });

  it("en un grupo que se pasa la palabra, muestra solo la intervención más grande", () => {
    const middle = (activity: number): ProtagonistFace => ({ x1: 0.55, x2: 0.59, score: 0.95, activity, track: 2 });
    // L habla casi todo; R interviene de 14 a 18 s y el del medio justo después, de 18,5 a 21 s.
    const { frames, times, cuts } = scene(36, (t) => [
      left(t < 14 || t > 22 ? ((t * 3) % 2 < 1.4 ? 8 : 0) : 0.5),
      right(t >= 14 && t <= 18 && ((t * 2) % 1) < 0.6 ? 9 : 0),
      middle(t >= 18.5 && t <= 21 && ((t * 2) % 1) < 0.6 ? 9 : 0),
    ]);
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 16)).toBe(R);
    expect(sideAt(plan, 20)).toBe(L);
    expect(plan.transitions.length).toBe(2);
  });

  it("no cambia de persona por bocas que apenas se mueven", () => {
    const { frames, times, cuts } = scene(30, (t) => [left(talkingL(t)), right(t >= 12 && t < 16 ? 4 : 0)]);
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 14)).toBe(L);
  });

  it("no permite pantalla dividida si el segundo aporta poco", () => {
    const { frames, times, cuts } = scene(36, (t) => [left(talkingL(t)), right(talkingR(t))]);
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(plan.splitWorthy[Math.round(10 * RATE)]).toBe(false);
  });

  it("permite pantalla dividida cuando los dos hablan mucho", () => {
    // Se turnan cada 4 s durante todo el plano.
    const { frames, times, cuts } = scene(32, (t) => (Math.floor(t / 4) % 2 === 0 ? [left(8), right(0)] : [left(0), right(8)]));
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(plan.splitWorthy[Math.round(10 * RATE)]).toBe(true);
  });

  it("sin evaluar (toma corta) no decide sobre la pantalla dividida", () => {
    const short = scene(5, () => [left(8), right(8)]);
    expect(planProtagonistTargets(short.frames, short.times, short.cuts).splitWorthy.every((value) => value === null)).toBe(true);
  });

  it("evalúa cada toma por separado", () => {
    const { frames, times, cuts } = scene(40, (t) => (t < 20 ? [left(8), right(0)] : [left(0), right(8)]));
    cuts[20 * RATE] = 20;
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 10)).toBe(L);
    expect(sideAt(plan, 30)).toBe(R);
  });
});

describe("toma sin habla según la transcripción", () => {
  it("si la transcripción no marca habla en la toma, decide por las bocas que hablan claro", () => {
    const { frames, times, cuts } = scene(20, (t) => [left((t * 3) % 2 < 1.4 ? 9 : 0), right((t * 5) % 2 < 0.3 ? 4 : 0)]);
    const noSpeech = times.map(() => false);
    const plan = planProtagonistTargets(frames, times, cuts, noSpeech);
    expect(sideAt(plan, 10)).toBe(L);
  });
});

describe("persona que se inclina y gira", () => {
  it("cuenta como una sola persona a quien mueve mucho la cabeza, y la muestra cuando habla", () => {
    // A (izquierda, cara pequeña) bebe con la boca algo activa; B (derecha, cara grande) se mueve entre 0,48 y 0,66
    // y habla de 10 a 15 s.
    const { frames, times, cuts } = scene(24, (t) => {
      const lean = 0.57 + 0.09 * Math.sin(t * 2.3);
      return [
        { x1: 0.28, x2: 0.32, score: 0.98, activity: (t < 10 || t > 16) && (t * 3) % 2 < 1.2 ? 8 : 0, track: 100 + Math.floor(t) },
        { x1: lean - 0.035, x2: lean + 0.035, score: 0.97, activity: t >= 10 && t <= 15 && (t * 2) % 1 < 0.7 ? 14 : 0, track: 200 + Math.floor(t * 3) },
      ];
    });
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(sideAt(plan, 5)).toBe(L);
    expect(sideAt(plan, 12.5)).not.toBe(L);
    expect(sideAt(plan, 20)).toBe(L);
  });
});

/** Left edge of the person chosen as protagonist (the one framed as "main"). */
const mostFramed = (plan: ReturnType<typeof planProtagonistTargets>) => plan.targets.find((target) => target?.kind === "main")?.x1 ?? null;

describe("protagonista cerca de la cámara", () => {
  // A mueve la boca de 1 a 5 s (más tiempo); B habla de 8 a 11 s.
  const busyMouth = (t: number) => (t >= 1 && t < 5 && (t * 2) % 1 < 0.8 ? 8 : 0);
  const talks = (t: number) => (t >= 8 && t < 11 && (t * 2) % 1 < 0.8 ? 12 : 0);

  it("quien mueve la boca al fondo (cara pequeña) no gana al que habla delante", () => {
    const { frames, times, cuts } = scene(20, (t) => [
      { x1: 0.28, x2: 0.32, score: 0.98, activity: busyMouth(t), track: 0 },
      { x1: 0.55, x2: 0.625, score: 0.98, activity: talks(t), track: 1 },
    ]);
    expect(mostFramed(planProtagonistTargets(frames, times, cuts))).toBeCloseTo(0.55);
  });

  it("entre caras de tamaño parecido manda solo el tiempo de habla", () => {
    const { frames, times, cuts } = scene(20, (t) => [
      { x1: 0.28, x2: 0.33, score: 0.98, activity: busyMouth(t), track: 0 },
      { x1: 0.55, x2: 0.61, score: 0.98, activity: talks(t), track: 1 },
    ]);
    expect(mostFramed(planProtagonistTargets(frames, times, cuts))).toBeCloseTo(0.28);
  });
});

describe("entrada en cada toma", () => {
  it("marca el primer momento de cada toma con protagonista para que la cámara vaya a él enseguida", () => {
    const { frames, times, cuts } = scene(40, (t) => (t < 20 ? [left(8), right(0)] : [left(0), right(8)]));
    cuts[20 * RATE] = 20;
    const plan = planProtagonistTargets(frames, times, cuts);
    expect(plan.entries.map((entry) => entry.start)).toEqual([0, 20]);
  });
});
