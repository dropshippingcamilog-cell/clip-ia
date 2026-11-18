// The framings "Automático" can choose, and how the owner's changes are counted. Light on purpose: the web routes use
// it without loading the video analysis (lib/video/tracking/auto-framing).

export const AUTO_FRAMING_LAYOUTS = ["follow", "motion", "kick_streamer", "blur"] as const;
export type AutoFramingLayout = (typeof AUTO_FRAMING_LAYOUTS)[number];

/** The owner's corrections in a channel: "from>to" → how many times they changed "Automático"'s framing that way. */
export type AutoLearning = Record<string, number>;
export const learningKey = (from: AutoFramingLayout, to: AutoFramingLayout) => `${from}>${to}`;

export const isAutoFraming = (layout: string | null | undefined): layout is AutoFramingLayout => (AUTO_FRAMING_LAYOUTS as readonly string[]).includes(layout ?? "");

/** Names of the framings, as the clip card shows them. */
export const AUTO_FRAMING_LABELS: Record<AutoFramingLayout, string> = {
  follow: "seguir al hablante",
  motion: "seguir el movimiento",
  kick_streamer: "cámara y juego",
  blur: "cuadro completo",
};
