export const CAPTION_STYLES = [
  "bold",
  "clean",
  "podcast",
  "streamer",
  "entertainment",
  "sports",
  "educational",
  "minimal",
] as const;

export type CaptionStyle = (typeof CAPTION_STYLES)[number];

export type CaptionCustomization = {
  /** Relative size of the selected preset's font, in percent. */
  scale?: number;
  /** Optional word-highlight colour in CSS hex format. */
  highlightColor?: string;
  /** Keep automatic collision placement, or pin captions to a safe top/bottom lane. */
  position?: "auto" | "top" | "bottom";
};

export const DEFAULT_CUSTOM_CAPTION_COLOR = "#FFE500";

export const CAPTION_STYLE_LABELS: Record<CaptionStyle, string> = {
  bold: "Dinámicos",
  clean: "Con fondo",
  podcast: "Podcast profesional",
  streamer: "Streamer",
  entertainment: "Entretenimiento",
  sports: "Deportivo",
  educational: "Educativo",
  minimal: "Minimalista",
};

export function captionStyleForEditorialProfile(profile?: string): CaptionStyle {
  switch (profile) {
    case "podcast": return "podcast";
    case "streamer": return "streamer";
    case "sports": return "sports";
    case "entertainment": return "entertainment";
    case "educational": return "educational";
    default: return "bold";
  }
}
