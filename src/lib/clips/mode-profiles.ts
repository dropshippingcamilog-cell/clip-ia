// Perfil de cada modo. Cada modo de encuadre o de contenido tiene su propio tipo de material y su propia idea de qué
// momento funciona como short viral: en una charla es una opinión polémica o una confesión, en un partido el gol y la
// celebración, en una canción el estribillo. Este perfil reúne en un solo sitio lo que la búsqueda, la revisión, el
// orden final y los cortes necesitan saber de cada modo, para que ninguna mejora trate todos los vídeos igual.

import type { ClipContentMode, ClipLayout, EditorialProfile, KickStreamerProfile } from "./select";

/** Why people would react to the moment on a short-form feed. */
export type ViralTrigger = "comment" | "share" | "rewatch" | "save";

export type ViralPattern = {
  id: string;
  /** Spanish label shown to the creator. */
  label: string;
  /** English description used in the AI instructions. */
  description: string;
  trigger: ViralTrigger;
};

/** Where a clip may start and end: after a spoken sentence, a musical phrase, a complete play or a complete scene. */
export type CutStyle = "speech" | "music" | "action" | "scene";

/** What has to be on screen for the moment to look good in vertical (used to break ties between candidates). */
export type FramingNeed = "speaker" | "street" | "action" | "strip" | "none" | "webcam" | "singer" | "gesture" | "scene";

export type ModeProfile = {
  id: string;
  label: string;
  viralPatterns: ViralPattern[];
  /** English rule for a strong first 3 seconds in this mode. */
  opening: string;
  cutStyle: CutStyle;
  framing: FramingNeed;
  /**
   * Whether the clip must make sense to someone who never saw the source (false where it does not apply: a song is
   * enjoyed on its own, a narrated film part follows the previous ones).
   */
  coldViewer: boolean;
  /** How much the new review dimensions move the order of the candidates (0-1 of a 10-point scale each). */
  weights: { viral: number; opening: number; coldViewer: number };
  /** Modes that do not pick separate moments (narrated film chapters) skip the reordering steps. */
  reorders: boolean;
};

export type ModeProfileRequest = {
  layout: ClipLayout;
  contentMode?: ClipContentMode;
  editorialProfile?: EditorialProfile;
  kickStreamerProfile?: KickStreamerProfile;
};

const p = (id: string, label: string, description: string, trigger: ViralTrigger): ViralPattern => ({ id, label, description, trigger });

const CONVERSATION_PATTERNS: ViralPattern[] = [
  p("hot_take", "Opinión polémica", "a bold or controversial opinion that people will want to argue for or against", "comment"),
  p("revelation", "Revelación o dato sorprendente", "a surprising fact, number or revelation that changes how the viewer sees something", "share"),
  p("confession", "Confesión", "a personal confession, vulnerable admission or emotional moment", "share"),
  p("clash", "Desacuerdo o discusión", "two people disagreeing, interrupting or challenging each other", "comment"),
  p("quotable", "Frase para citar", "a short, memorable line that works as a quote on its own", "share"),
  p("story_twist", "Historia con giro", "a short story that ends with an unexpected twist or reveal", "rewatch"),
  p("relatable", "Situación identificable", "a situation most viewers recognise from their own life (people tag friends)", "share"),
  p("money_stakes", "Dinero, éxito o fracaso", "concrete money, success or failure with specific numbers or stakes", "comment"),
  p("advice", "Consejo práctico", "a specific, useful tip or how-to the viewer would save for later", "save"),
  p("comedy_beat", "Remate cómico", "a joke, comeback or funny reaction that lands within the clip", "rewatch"),
];

const SPORT_PATTERNS: ViralPattern[] = [
  p("great_goal", "Golazo o jugada imposible", "a spectacular goal, shot or play that looks almost impossible", "rewatch"),
  p("epic_fail", "Fallo épico", "an unbelievable miss, blunder or fail", "share"),
  p("big_save", "Gran parada o defensa", "a decisive save, block or defensive play", "rewatch"),
  p("controversy", "Polémica arbitral o pelea", "a disputed call, a foul or players confronting each other", "comment"),
  p("comeback", "Remontada o momento decisivo", "a comeback, a last-minute decider or a turning point of the match", "share"),
  p("celebration", "Celebración o reacción", "a wild celebration or the crowd's or bench's reaction", "share"),
];

const PROFILES: Record<string, ModeProfile> = {
  follow: {
    id: "follow", label: "Seguir al hablante",
    viralPatterns: CONVERSATION_PATTERNS,
    opening: "The first 3 seconds must already be the hook line: a claim, a question, a reveal or a reaction. Never start on greetings, filler (\"so\", \"well\", \"bueno\", \"entonces\"), or setup that the hook does not need.",
    cutStyle: "speech", framing: "speaker", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0.45 },
  },
  exterior: {
    id: "exterior", label: "Cámara exterior",
    viralPatterns: [
      p("street_reaction", "Reacción de la gente", "a strong, funny or unexpected reaction from people on the street", "share"),
      p("unexpected_answer", "Respuesta inesperada", "a surprising, honest or absurd answer to a simple question", "share"),
      p("awkward", "Situación incómoda", "an awkward or embarrassing moment that people cringe at", "rewatch"),
      p("sudden_event", "Algo que pasa de repente", "something that suddenly happens on camera", "rewatch"),
      ...CONVERSATION_PATTERNS.filter((pattern) => ["hot_take", "relatable", "comedy_beat"].includes(pattern.id)),
    ],
    opening: "Open with the question already asked or the situation already happening; the answer or reaction should follow within a few seconds.",
    cutStyle: "speech", framing: "street", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.4, coldViewer: 0.4 },
  },
  motion: {
    id: "motion", label: "Seguir la acción",
    viralPatterns: SPORT_PATTERNS,
    opening: "Open when the play is already developing, a few seconds before the decisive action; no long build-up or dead ball before it.",
    cutStyle: "action", framing: "action", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.35, coldViewer: 0.2 },
  },
  crop: {
    id: "crop", label: "Recorte fijo 9:16",
    viralPatterns: CONVERSATION_PATTERNS,
    opening: "The first 3 seconds must already be the hook; skip greetings, filler and unnecessary setup.",
    cutStyle: "speech", framing: "strip", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0.45 },
  },
  blur: {
    id: "blur", label: "Cuadro completo",
    viralPatterns: CONVERSATION_PATTERNS,
    opening: "The first 3 seconds must already be the hook; skip greetings, filler and unnecessary setup.",
    cutStyle: "speech", framing: "none", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0.45 },
  },
  kick_streamer: {
    id: "kick_streamer", label: "Streamer de Kick",
    viralPatterns: [
      p("rage", "Rabia o reacción exagerada", "an exaggerated reaction, rage or meltdown of the streamer", "rewatch"),
      p("fail_or_clutch", "Fallo o jugada salvadora", "an in-game fail or a clutch play with a clear result", "share"),
      p("chat_moment", "Momento con el chat", "a funny or tense interaction with the chat or donations", "comment"),
      p("guest_bomb", "El invitado suelta algo", "a guest says something surprising, funny or controversial", "comment"),
      p("achievement", "Logro en el juego", "a rare achievement, win or discovery in the game", "share"),
      ...CONVERSATION_PATTERNS.filter((pattern) => ["hot_take", "comedy_beat"].includes(pattern.id)),
    ],
    opening: "Open on the game event or the reaction itself, not on the streamer explaining what is about to happen.",
    cutStyle: "action", framing: "webcam", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0.25 },
  },
  kick_streamer_charla: {
    id: "kick_streamer_charla", label: "Streamer de Kick: charla",
    viralPatterns: [
      ...CONVERSATION_PATTERNS,
      p("chat_moment", "Momento con el chat", "a funny or tense interaction with the chat or donations", "comment"),
    ],
    opening: "The first 3 seconds must already be the hook of the conversation; skip greetings and filler.",
    cutStyle: "speech", framing: "webcam", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0.4 },
  },
  kick_streamer_gtavi: {
    id: "kick_streamer_gtavi", label: "Streamer de Kick: GTA VI",
    viralPatterns: [
      p("chaos", "Caos en el juego", "a chaotic, absurd or spectacular in-game event", "rewatch"),
      p("fail_or_clutch", "Fallo o jugada salvadora", "an in-game fail or a clutch escape with a clear result", "share"),
      p("discovery", "Descubrimiento", "a secret, easter egg or new thing discovered in the game", "share"),
      p("rage", "Reacción exagerada", "the streamer's exaggerated reaction to what happens", "rewatch"),
    ],
    opening: "Open on the game event already happening, not on menus, loading or explanations.",
    cutStyle: "action", framing: "webcam", coldViewer: false, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0 },
  },
  music: {
    id: "music", label: "Música",
    viralPatterns: [
      p("chorus", "Estribillo", "the catchiest chorus or refrain of the song", "rewatch"),
      p("drop", "Drop o subida de energía", "a drop, build-up release or clear energy change", "rewatch"),
      p("vocal_moment", "Momento vocal", "a striking vocal entrance, high note or run", "share"),
      p("trend_line", "Frase para tendencia", "a lyric line people could use as a sound for their own videos", "share"),
    ],
    opening: "Start just before the strong entrance (chorus, drop or vocal line), never in the middle of a verse or a bar.",
    cutStyle: "music", framing: "singer", coldViewer: false, reorders: true,
    weights: { viral: 0.6, opening: 0.45, coldViewer: 0 },
  },
  hook: {
    id: "hook", label: "Hook",
    viralPatterns: CONVERSATION_PATTERNS,
    opening: "This mode exists for the hook: the very first line must stop the scroll on its own (a claim, a question or a reveal). Anything slower ranks lower.",
    cutStyle: "speech", framing: "speaker", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.7, coldViewer: 0.45 },
  },
  humor: {
    id: "humor", label: "Humor",
    viralPatterns: [
      p("punchline", "Remate", "a joke whose punchline lands clearly", "rewatch"),
      p("reaction", "Reacción", "a funny facial or physical reaction", "share"),
      p("visual_gag", "Gag visual o fallo", "a visual gag, fail or gesture that is funny without words", "rewatch"),
      p("awkward", "Momento incómodo", "an awkward silence or cringe moment", "share"),
      p("relatable", "Situación identificable", "a funny situation most viewers recognise from their own life", "share"),
    ],
    opening: "The setup must be very short: the joke or the funny situation should be clear within the first 3 seconds.",
    cutStyle: "speech", framing: "gesture", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.5, coldViewer: 0.35 },
  },
  king_league_italy: {
    id: "king_league_italy", label: "King League Italy",
    viralPatterns: [
      ...SPORT_PATTERNS,
      p("president_moment", "Momento de presidentes", "a president's or streamer's reaction, bet or statement", "comment"),
      p("special_rule", "Regla especial", "a secret weapon, penalty shootout or special King League rule deciding the play", "share"),
    ],
    opening: "Open with the play already developing or the reaction already happening.",
    cutStyle: "action", framing: "action", coldViewer: true, reorders: true,
    weights: { viral: 0.6, opening: 0.35, coldViewer: 0.2 },
  },
  movie_highlights: {
    id: "movie_highlights", label: "Película: mejores escenas",
    viralPatterns: [
      p("iconic_scene", "Escena icónica", "an iconic or widely remembered scene", "share"),
      p("memorable_line", "Frase memorable", "a memorable, quotable line", "share"),
      p("twist", "Giro", "a plot twist or reveal (respect spoiler-safe settings)", "rewatch"),
      p("emotional", "Momento emocional", "a strongly emotional moment", "share"),
      p("tension", "Tensión o acción", "a tense, suspenseful or action-packed sequence", "rewatch"),
      p("comedy_beat", "Escena cómica", "a comedic scene whose joke lands", "rewatch"),
    ],
    opening: "Start at the natural beginning of the scene, never in the middle of it, with only the context the scene needs.",
    cutStyle: "scene", framing: "scene", coldViewer: true, reorders: true,
    weights: { viral: 0.5, opening: 0.3, coldViewer: 0.3 },
  },
  movie_story: {
    id: "movie_story", label: "Película: resumen narrado",
    viralPatterns: [],
    opening: "Start at the natural beginning of the chapter's first event.",
    cutStyle: "scene", framing: "scene", coldViewer: false, reorders: false,
    weights: { viral: 0, opening: 0, coldViewer: 0 },
  },
};

/** The profile of a search: the content mode decides first, then the framing layout. */
export function resolveModeProfile(request: ModeProfileRequest): ModeProfile {
  const mode = request.contentMode ?? "general";
  if (mode === "kick_streamer") {
    if (request.kickStreamerProfile === "charla") return PROFILES.kick_streamer_charla;
    if (request.kickStreamerProfile === "gtavi") return PROFILES.kick_streamer_gtavi;
    return PROFILES.kick_streamer;
  }
  if (mode !== "general" && PROFILES[mode]) return PROFILES[mode];
  // A sports editorial profile with a talking framing is still a match: the plays are what goes viral.
  if (request.editorialProfile === "sports" && request.layout !== "motion") return { ...PROFILES.motion, framing: PROFILES[request.layout]?.framing ?? "speaker", cutStyle: "action" };
  return PROFILES[request.layout] ?? PROFILES.follow;
}

/** The pattern of a profile with this id, if any. */
export function viralPatternOf(profile: ModeProfile, id: string | null | undefined): ViralPattern | null {
  if (!id) return null;
  const clean = id.trim().toLowerCase();
  return profile.viralPatterns.find((pattern) => pattern.id === clean) ?? null;
}

const TRIGGER_TEXT: Record<ViralTrigger, string> = {
  comment: "people comment (agree, disagree, argue)",
  share: "people share it or tag friends",
  rewatch: "people watch it again",
  save: "people save it for later",
};

/** The viral-pattern catalogue of a profile, written for the AI instructions. */
export function viralCatalogue(profile: ModeProfile) {
  if (!profile.viralPatterns.length) return "";
  return [
    `<viral_patterns mode="${profile.label}">`,
    ...profile.viralPatterns.map((pattern) => `- ${pattern.id}: ${pattern.description} (makes ${TRIGGER_TEXT[pattern.trigger]})`),
    "</viral_patterns>",
  ].join("\n");
}
