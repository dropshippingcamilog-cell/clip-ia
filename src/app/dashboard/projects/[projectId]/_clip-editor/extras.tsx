// Optional render improvements. All start switched off: each one is turned on per clip, so its effect can be compared.
import type { Layout } from "./types";

export type RenderExtras = {
  autoZoom: boolean;
  tightenPauses: boolean;
  coldOpen: boolean;
  /** The hook without its marks (flash and label); on by default means the marks are shown. */
  plainHook: boolean;
  fps60: boolean;
  smoothCamera: boolean;
  /** «Escena movida»: set by the framing selector (follow + steadier framing), not listed as an improvement. */
  busyScene: boolean;
  wideShotFaces: boolean;
  streamerLayout: boolean;
  captionKeywords: boolean;
  softColorCorrection: boolean;
  audioNoiseReduction: boolean;
  focusMonologues: boolean;
  /** «Rostro seguro»: corrects the follow camera sooner when a face drifts toward the edge. */
  edgeSafety: boolean;
  /** «Saltos suaves»: stretches abrupt camera jumps (not cuts) so they are not sudden. */
  smoothJumps: boolean;
  /** «Subtítulos esquivan»: an extra high caption lane when top and bottom are both crowded. */
  captionAvoidance: boolean;
  /** Streamer de Kick · GTAVI only. The webcam box follows the face and keeps a steady face size. */
  gtaviFaceFollow: boolean;
  /** GTAVI only. A short zoom to the face while the streamer shouts or laughs. */
  gtaviReactionZoom: boolean;
  /** GTAVI only. The game panel keeps to the main character instead of drifting to others. */
  gtaviMainCharacter: boolean;
  /** GTAVI only. In chases the game panel follows the car or bike. */
  gtaviVehicleFollow: boolean;
  /** GTAVI only. The game panel leans toward crashes, explosions and shooting, then returns. */
  gtaviActionFollow: boolean;
  /** GTAVI only. Smaller webcam box, more gameplay visible. */
  gtaviMoreGameplay: boolean;
  /** GTAVI only. Steadier game crop during chases and crashes. */
  gtaviSteadyChase: boolean;
  /** Split screen: auto (only when two people cannot fit one shot), never, or always when possible. */
  splitMode: "auto" | "never" | "always";
};

const KEYS = ["autoZoom", "tightenPauses", "coldOpen", "plainHook", "fps60", "smoothCamera", "busyScene", "wideShotFaces", "streamerLayout", "captionKeywords", "softColorCorrection", "audioNoiseReduction", "focusMonologues", "edgeSafety", "smoothJumps", "captionAvoidance", "gtaviFaceFollow", "gtaviReactionZoom", "gtaviMainCharacter", "gtaviVehicleFollow", "gtaviActionFollow", "gtaviMoreGameplay", "gtaviSteadyChase"] as const;
type BooleanExtra = Exclude<(typeof KEYS)[number], "busyScene">;
const SPLIT_MODES = ["auto", "never", "always"] as const;

/** What the clip was last rendered with; anything not explicitly switched on is off. */
export function savedExtras(options: Partial<Record<keyof RenderExtras, unknown>> | null | undefined): RenderExtras {
  const splitMode = SPLIT_MODES.find((mode) => mode === options?.splitMode) ?? "never";
  return { ...Object.fromEntries(KEYS.map((key) => [key, options?.[key] === true])), splitMode } as RenderExtras;
}

export const sameExtras = (a: RenderExtras, b: RenderExtras) => KEYS.every((key) => a[key] === b[key]) && a.splitMode === b.splitMode;

/** The improvements that change something for this clip and framing, with what each one does. */
function applicable(layout: Layout, hasTeaser: boolean, captions: boolean, musicMode: boolean, hookMode: boolean, humorMode = false, gtavi = false): Array<{ key: BooleanExtra; label: string; hint: string }> {
  const talking = layout === "follow" || layout === "kick_streamer" || layout === "crop";
  const tracking = layout === "follow" || layout === "exterior" || layout === "kick_streamer";
  const action = layout === "motion" || layout === "kick_streamer";
  return [
    ...(talking ? [{ key: "autoZoom" as const, label: "Acercamientos automáticos", hint: "Hace un acercamiento sutil en una pausa natural y lo mantiene." }] : []),
    // Humor: cutting pauses and the flash-forward move the timeline, and the meme text has its own times, so they are not offered there.
    // Kick: off by default and only when the creator switches it on; it trims dead silences and fillers of talk-heavy clips.
    ...(layout !== "motion" && !humorMode ? [{ key: "tightenPauses" as const, label: layout === "kick_streamer" ? "Quitar silencios muertos" : "Recortar pausas y muletillas", hint: layout === "kick_streamer" ? "Acorta los silencios largos y quita «eh», «mmm». Viene apagado; no toca el final." : "Acorta pausas largas y quita «eh», «mmm». El final no se toca." }] : []),
    ...(hasTeaser && !humorMode ? [{ key: "coldOpen" as const, label: "Adelanto del mejor momento", hint: "Empieza con la frase más fuerte y luego arranca desde el principio." }] : []),
    ...(hasTeaser && !humorMode ? [{ key: "plainHook" as const, label: "Adelanto sin marcas", hint: "Sin el destello ni la etiqueta «ADELANTO»; queda solo el corte." }] : []),
    ...(captions ? [{ key: "captionKeywords" as const, label: "Resaltar palabras clave", hint: "Números y palabras del título en otro color y más grandes." }] : []),
    ...(!musicMode && !hookMode && layout !== "kick_streamer" && layout !== "blur" ? [{ key: "softColorCorrection" as const, label: "Ajuste de color sutil", hint: "Añade un poco de contraste y saturación al video. No modifica Música, Hook, pantallas de texto ni el juego." }] : []),
    ...(!musicMode && !hookMode && (layout === "follow" || layout === "exterior" || layout === "crop") ? [{ key: "audioNoiseReduction" as const, label: "Reducir ruido constante", hint: "Limpieza ligera para voz. Déjala apagada si el ambiente o la música forman parte del momento." }] : []),
    ...(tracking && layout !== "exterior" ? [{ key: "smoothCamera" as const, label: "Cámara suave", hint: "Se mueve menos y con más suavidad; puede tardar un poco más en seguir." }] : []),
    ...(layout === "follow" ? [{ key: "focusMonologues" as const, label: "Acercarse a quien habla en monólogos", hint: "Si dos personas caben juntas pero una habla largo rato, se acerca a ella. Sin saber quién habla, se guía por el movimiento de la boca." }] : []),
    ...(layout === "follow" ? [{ key: "edgeSafety" as const, label: "Rostro seguro", hint: "Corrige la cámara antes cuando una cara se acerca al borde del encuadre, para que no quede cortada." }] : []),
    ...(layout === "follow" ? [{ key: "smoothJumps" as const, label: "Saltos suaves", hint: "Si la cámara da un salto brusco sin que haya un corte, lo alarga un poco para que no sea tan repentino." }] : []),
    ...(captions && tracking ? [{ key: "captionAvoidance" as const, label: "Subtítulos esquivan", hint: "Si arriba y abajo hay caras o acción, los subtítulos usan una franja más alta para no taparlas." }] : []),
    ...(tracking ? [{ key: "wideShotFaces" as const, label: "Caras pequeñas en planos abiertos", hint: "Encuentra más caras lejanas, pero el análisis tarda bastante más." }] : []),
    ...(layout === "kick_streamer" ? [{ key: "streamerLayout" as const, label: "Cámara arriba y juego abajo", hint: "Si el directo tiene la cámara del streamer en un recuadro sobre el juego." }] : []),
    // Streamer de Kick · GTAVI only: framing aids for the game panel, all off by default. «Cámara sigue la cara» and
    // «Acercar en reacciones» stay hidden until the worker can move the webcam panel (their saved values are kept).
    ...(gtavi && layout === "kick_streamer" ? [
      { key: "gtaviMainCharacter" as const, label: "GTAVI · Seguir al personaje principal", hint: "El juego sigue al personaje que maneja el jugador y no se va a los secundarios." },
      { key: "gtaviVehicleFollow" as const, label: "GTAVI · Seguir el vehículo", hint: "En persecuciones sigue el carro o la moto del personaje principal." },
      { key: "gtaviActionFollow" as const, label: "GTAVI · Seguir la acción", hint: "Se mueve hacia choques, explosiones y disparos fuertes y luego vuelve al personaje." },
      { key: "gtaviMoreGameplay" as const, label: "GTAVI · Cámara pequeña, más juego", hint: "Reduce el recuadro del streamer para que se vea más gameplay." },
      { key: "gtaviSteadyChase" as const, label: "GTAVI · Juego más firme en persecuciones", hint: "Mueve menos el encuadre del juego durante persecuciones y choques." },
    ] : []),
    ...(action ? [{ key: "fps60" as const, label: "60 fps", hint: "Más fluido si el video original es de 60 fps; el render tarda el doble." }] : []),
  ];
}

export function RenderExtrasPanel({ extras, onChange, layout, hasTeaser, captions, disabled, musicMode = false, hookMode = false, humorMode = false, gtavi = false }: {
  extras: RenderExtras;
  onChange: (next: RenderExtras) => void;
  layout: Layout;
  hasTeaser: boolean;
  captions: boolean;
  disabled: boolean;
  musicMode?: boolean;
  hookMode?: boolean;
  humorMode?: boolean;
  /** The clip uses the GTAVI profile of Streamer de Kick. */
  gtavi?: boolean;
}) {
  const options = applicable(layout, hasTeaser, captions, musicMode, hookMode, humorMode, gtavi);
  if (!options.length) return null;
  const active = options.filter((option) => extras[option.key]).length;
  // The split-screen choice belongs to "follow the speaker" only.
  const speakerMode = layout === "follow" && !musicMode;
  return <details className="clip-editor-extras" open={active > 0}>
    <summary>Mejoras opcionales <small>{active ? `${active} activa${active === 1 ? "" : "s"}` : "todas apagadas"}</small></summary>
    <p>Están apagadas por defecto. Activa una, renderiza y compara con el resultado anterior.</p>
    {speakerMode && <label className="clip-editor-extra clip-editor-split-mode"><span><b>Pantalla dividida</b><small>Por defecto sigue a una sola persona. Activa Automática o Siempre para mostrar a ambos participantes.</small></span>
      <select value={extras.splitMode} disabled={disabled} onChange={(event) => onChange({ ...extras, splitMode: event.target.value as RenderExtras["splitMode"] })}>
        <option value="auto">Automática</option><option value="never">Nunca</option><option value="always">Siempre que haya dos personas</option>
      </select></label>}
    {options.map((option) => <label key={option.key} className="clip-editor-extra">
      <input type="checkbox" checked={extras[option.key]} disabled={disabled} onChange={(event) => onChange({ ...extras, [option.key]: event.target.checked })} />
      <span><b>{option.label}</b><small>{option.hint}</small></span>
    </label>)}
  </details>;
}
