export const MOVIE_NARRATION_VOICES = ["es_MX-claude-high", "es_MX-ald-medium"] as const;
export type MovieNarrationVoice = (typeof MOVIE_NARRATION_VOICES)[number];

export const DEFAULT_MOVIE_NARRATION_VOICE: MovieNarrationVoice = "es_MX-claude-high";

export const MOVIE_NARRATION_VOICE_LABELS: Record<MovieNarrationVoice, string> = {
  "es_MX-claude-high": "Español de México · voz actual (alta calidad)",
  "es_MX-ald-medium": "Español de México · voz alternativa",
};
