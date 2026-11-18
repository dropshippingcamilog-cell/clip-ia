// Modo Humor: videos tipo meme con un texto encima que hace el chiste («Cuando mi mamá me da permiso hasta las 11pm» y,
// en el giro, «Yo a las 3am:»). El texto va arriba en dos tiempos: la primera parte desde el inicio y la segunda aparece
// cuando llega el giro. Se dibuja con el mismo archivo de subtítulos del clip (ASS), así que no cuesta nada extra al render.
// Este archivo solo tiene lo que no depende de la IA ni del video: limpiar el texto, repartir el tiempo y dibujarlo.

export const HUMOR_LEVELS = ["soft", "medium"] as const;
/** Cuánta picardía admite el chiste: «soft» insinúa, «medium» juega con el doble sentido sin decir nada explícito. */
export type HumorLevel = (typeof HUMOR_LEVELS)[number];
export const DEFAULT_HUMOR_LEVEL: HumorLevel = "soft";

export const MEME_STYLES = ["outline", "bar"] as const;
/**
 * «outline»: letra blanca de grosor normal con un borde negro fino, sin franja, en el tercio de arriba del video: así se ven los
 * memes de TikTok (es el predeterminado). «bar»: franja blanca con letra negra gruesa pegada arriba.
 */
export type MemeStyle = (typeof MEME_STYLES)[number];
export const DEFAULT_MEME_STYLE: MemeStyle = "outline";

/** El texto del meme de un clip: la primera parte, y la segunda con el segundo (del clip) en que aparece. */
export type MemeText = { setup: string; punch: string | null; punchAt: number | null };
/** Una propuesta de la IA: el texto y el formato de meme que usa («cuando yo», «POV», «nadie:»…). */
export type MemeOption = MemeText & { format: string };

export const MEME_SETUP_MAX_CHARS = 90;
export const MEME_PUNCH_MAX_CHARS = 60;
/** El giro no aparece antes de este segundo del clip, ni deja menos de esto para leerse. */
export const MEME_MIN_SETUP_SECONDS = 1.2;
export const MEME_MIN_PUNCH_SECONDS = 1.2;

/** La estructura de meme con la que la IA escribe el texto; rota para que los clips de un video no se parezcan. */
export const MEME_FORMATS = [
  "when_me: «Cuando <situación>» y luego «Yo:» con lo que de verdad pasa",
  "nobody_me: «Nadie:» y luego «Yo a las 3am:» (o lo que haga el protagonista)",
  "pov: «POV: <situación en segunda persona>»",
  "expectation_reality: «Lo que digo que voy a hacer:» y «Lo que hago:»",
  "what_they_say: «Lo que dice mi mamá:» y «Lo que escucho yo:»",
  "my_face_when: «Mi cara cuando <situación>»",
  "single_line: una sola frase con doble sentido, sin segunda parte",
] as const;

/** Lo que la IA debe saber de la picardía que pidió el creador. */
export function humorLevelGuidance(level: HumorLevel): string {
  const common = "Never write anything sexually explicit, never make jokes sexual about anyone who could be a minor, and never mock a disability, an illness, a tragedy or a real person by name.";
  if (level === "medium") {
    return `Cheeky is welcome: playful double meanings and winks that the viewer completes in their head, the kind that make people comment «jajaja ¿qué?». The wink stays in the implication, never in an explicit word. ${common}`;
  }
  return `Keep it light: a harmless double meaning or an everyday exaggeration is enough, nothing a grandmother could not read aloud. ${common}`;
}

/** Quita lo que rompe el dibujo del texto (llaves y barras de ASS, emojis que la letra no tiene) y ordena los espacios. */
export function cleanMemeLine(raw: string | null | undefined, maxChars: number): string | null {
  if (typeof raw !== "string") return null;
  const text = raw
    .replace(/[{}\\#]/g, "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[‍️]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < 3 || text.length > maxChars) return null;
  return text;
}

/** Fija cuándo aparece el giro: dentro del clip y con tiempo para leer las dos partes; null si el clip no da para dos tiempos. */
export function clampPunchAt(punchAt: number | null | undefined, clipSeconds: number): number | null {
  if (typeof punchAt !== "number" || !Number.isFinite(punchAt)) return null;
  const latest = clipSeconds - MEME_MIN_PUNCH_SECONDS;
  if (latest < MEME_MIN_SETUP_SECONDS) return null;
  return Math.round(Math.min(latest, Math.max(MEME_MIN_SETUP_SECONDS, punchAt)) * 100) / 100;
}

/** Cuándo entra el giro si nadie dijo un momento: justo cuando se alcanzó a leer la primera parte. */
export const MEME_DEFAULT_PUNCH_SECONDS = 2;

export function defaultPunchAt(clipSeconds: number): number | null {
  return clampPunchAt(MEME_DEFAULT_PUNCH_SECONDS, clipSeconds);
}

/** Un texto limpio y listo para dibujar, o null si no sirve (sin primera parte o con partes demasiado largas). */
export function normalizeMeme(raw: { setup?: unknown; punch?: unknown; punchAt?: unknown }, clipSeconds: number): MemeText | null {
  const setup = cleanMemeLine(typeof raw.setup === "string" ? raw.setup : null, MEME_SETUP_MAX_CHARS);
  if (!setup) return null;
  const punch = cleanMemeLine(typeof raw.punch === "string" ? raw.punch : null, MEME_PUNCH_MAX_CHARS);
  if (!punch) return { setup, punch: null, punchAt: null };
  const punchAt = clampPunchAt(typeof raw.punchAt === "number" ? raw.punchAt : null, clipSeconds);
  // Con segunda parte pero sin momento válido, el giro entra pronto (no a la mitad): en los memes reales el texto se lee
  // completo en los primeros segundos y lo demás lo hace el video.
  return { setup, punch, punchAt: punchAt ?? defaultPunchAt(clipSeconds) };
}

export type MemeEvent = { start: number; end: number; lines: string[] };

/** Reparte las palabras en renglones de a lo sumo `maxChars` letras; una palabra más larga ocupa su propio renglón. */
export function wrapMeme(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(" ").filter(Boolean)) {
    if (current && `${current} ${word}`.length > maxChars) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

const LINE_CHARS = 24;

/**
 * Los momentos en que cambia el texto: la primera parte desde el inicio, y desde el giro las dos partes juntas (así la
 * franja crece sin que la primera parte salte de lugar). Sin segunda parte, la primera dura todo el clip.
 */
export function memeEvents(meme: MemeText, clipSeconds: number): MemeEvent[] {
  if (!(clipSeconds > 0) || !meme.setup.trim()) return [];
  const setupLines = wrapMeme(meme.setup, LINE_CHARS);
  const punchAt = meme.punch ? clampPunchAt(meme.punchAt, clipSeconds) : null;
  if (!meme.punch || punchAt === null) return [{ start: 0, end: clipSeconds, lines: setupLines }];
  return [
    { start: 0, end: punchAt, lines: setupLines },
    { start: punchAt, end: clipSeconds, lines: [...setupLines, ...wrapMeme(meme.punch, LINE_CHARS)] },
  ];
}

const assTime = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(total / 360000);
  const minutes = Math.floor((total % 360000) / 6000);
  const secs = Math.floor((total % 6000) / 100);
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(total % 100).padStart(2, "0")}`;
};

/** Margen de arriba: las apps de video tapan los primeros pixeles con su propia barra. */
const TOP_MARGIN = 150;
const SIDE_MARGIN = 60;
const BAR_PADDING = 26;
/** Ancho medio de una letra de la fuente gruesa, en veces su tamaño: pesimista, para que el texto nunca se salga. */
const GLYPH_WIDTH = 0.7;

const FONT = "Arial Black";
/** El meme de TikTok usa una letra normal (no la gruesa), casi del mismo tamaño que un subtítulo, con un borde fino. */
const OUTLINE_FONT = "Arial";
const OUTLINE_GLYPH_WIDTH = 0.6;
/** Dónde empieza el texto con borde, como parte del alto del video: arriba del centro, lejos de los subtítulos de abajo. */
const OUTLINE_TOP_RATIO = 0.3;

const memeStyles = () => [
  "Style: MemeBar,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1",
  `Style: MemeBarText,${FONT},60,&H00000000,&H00000000,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,8,0,0,0,1`,
  `Style: MemeOutlineText,${OUTLINE_FONT},56,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3.5,1.5,8,0,0,0,1`,
];

/** Tamaño de la letra con borde: el mayor que deja el renglón más largo dentro del ancho, entre 46 y 58 px. */
export function memeOutlineSize(lines: string[], width: number): number {
  const longest = Math.max(1, ...lines.map((line) => line.length));
  const fit = Math.floor((width - 2 * SIDE_MARGIN) / (longest * OUTLINE_GLYPH_WIDTH));
  return Math.max(46, Math.min(58, fit));
}

/** Tamaño de letra: el mayor que deja el renglón más largo dentro del ancho, entre 44 y 72 px. */
export function memeFontSize(lines: string[], width: number): number {
  const longest = Math.max(1, ...lines.map((line) => line.length));
  const fit = Math.floor((width - 2 * SIDE_MARGIN) / (longest * GLYPH_WIDTH));
  return Math.max(44, Math.min(72, fit));
}

function eventLines(event: MemeEvent, style: MemeStyle, width: number, videoHeight: number): string[] {
  const size = style === "outline" ? memeOutlineSize(event.lines, width) : memeFontSize(event.lines, width);
  // The fat font advances one line by about its own size (measured with libass), so the bar is as tall as its lines plus padding.
  const lineHeight = size;
  const text = event.lines.join("\\N");
  const start = assTime(event.start);
  const end = assTime(event.end);
  const centre = Math.round(width / 2);
  if (style === "outline") {
    const top = Math.round(videoHeight * OUTLINE_TOP_RATIO);
    return [`Dialogue: 4,${start},${end},MemeOutlineText,,0,0,0,,{\\an8\\pos(${centre},${top})\\fs${size}}${text}`];
  }
  const height = event.lines.length * lineHeight + BAR_PADDING * 2;
  return [
    `Dialogue: 3,${start},${end},MemeBar,,0,0,0,,{\\an7\\pos(0,${TOP_MARGIN})\\p1}m 0 0 l ${width} 0 ${width} ${height} 0 ${height}{\\p0}`,
    `Dialogue: 4,${start},${end},MemeBarText,,0,0,0,,{\\an8\\pos(${centre},${TOP_MARGIN + BAR_PADDING})\\fs${size}}${text}`,
  ];
}

/**
 * Agrega el texto del meme a un archivo de subtítulos ASS (o hace uno con solo el texto si el clip no tiene subtítulos).
 * Sin texto devuelve los subtítulos tal cual.
 */
export function withMemeText(subtitles: string | null, meme: MemeText | null | undefined, style: MemeStyle, clipSeconds: number, width: number, height: number): string | null {
  const events = meme ? memeEvents(meme, clipSeconds) : [];
  if (!events.length) return subtitles;
  const dialogue = events.flatMap((event) => eventLines(event, style, width, height));
  const styles = memeStyles().join("\n");
  if (!subtitles) {
    return [
      "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${width}`, `PlayResY: ${height}`, "WrapStyle: 2", "ScaledBorderAndShadow: yes", "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      styles, "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      ...dialogue, "",
    ].join("\n");
  }
  // Los estilos van justo antes de la línea en blanco que cierra la sección de estilos.
  const withStyles = subtitles.includes("\n\n[Events]") ? subtitles.replace("\n\n[Events]", `\n${styles}\n\n[Events]`) : subtitles.replace("\n[Events]", `\n${styles}\n[Events]`);
  return `${withStyles.replace(/\s*$/, "")}\n${dialogue.join("\n")}\n`;
}
