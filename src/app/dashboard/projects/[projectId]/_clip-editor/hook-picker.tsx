"use client";

import { useEffect, useRef, useState } from "react";
import { preciseClock, send } from "@/app/dashboard/projects/[projectId]/_clip-editor/helpers";
import { inClipSeconds, spokenIn, withEdge, type TextSegment } from "@/lib/clips/hook-edit";
import { manualHook } from "@/lib/clips/hook-manual";

type Span = { start: number; end: number };
type Option = Span & { kind: "frase" | "pico" | "gol" | "propuesta"; score: number; text: string; notes: string[] };
/** What the editor learns when a hook is saved (or taken away): the new hook, and whether to render right away. */
export type SavedHook = { teaser: Span | null; render: boolean };

const KIND_LABELS: Record<Option["kind"], string> = { frase: "Frase", pico: "Pico de sonido", gol: "Gol o marcador", propuesta: "Propuesta de la IA" };

/**
 * The hook of the clip (the moment shown first, before the clip starts): what it is now, other moments that would work
 * (the sound, what the audience replayed, the words), setting its start and end by hand with its own player (or typing the
 * seconds), or taking it away. Times are shown from the start of the clip. Saving it does not render: the next render uses
 * it, unless «Guardar y renderizar» is pressed.
 */
export function HookPicker({ clipId, clipStart, clipEnd, teaser, currentTime, sourceUrl, segments, enabled, note, disabled, onSaved, hookMode = false, bottomVideoUrl, bottomVideoFile, bottomStartSeconds = 0, onBottomStartChange, onTopStartChange }: {
  clipId: string;
  clipStart: number;
  clipEnd: number;
  teaser: Span | null;
  /** Second of the whole video another player is at, or null when it cannot be read (used only when there is no own player). */
  currentTime?: () => number | null;
  /** The video to show in the hook's own player; without it the editor's other player is used to mark the edges. */
  sourceUrl?: string;
  /** What is said in the clip (seconds of the whole video), to show what the chosen moment says. */
  segments?: TextSegment[];
  /** Whether "Adelanto del mejor momento" is on for the next render. */
  enabled: boolean;
  /** What the creator's ratings say about the hook in this channel, if anything. */
  note: string | null;
  disabled: boolean;
  onSaved: (saved?: SavedHook) => void;
  /** Hook-only panel controls; the original top and lower sources have independent in-points. */
  hookMode?: boolean;
  bottomVideoUrl?: string | null;
  bottomVideoFile?: File | null;
  bottomStartSeconds?: number;
  onBottomStartChange?: (seconds: number) => void;
  onTopStartChange?: (seconds: number) => void;
}) {
  const [options, setOptions] = useState<Option[] | null>(null);
  const [draft, setDraft] = useState<{ start: number | null; end: number | null }>({ start: null, end: null });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const bottomVideo = useRef<HTMLVideoElement>(null);
  const [bottomLocalUrl, setBottomLocalUrl] = useState<string | null>(null);
  const [bottomDuration, setBottomDuration] = useState(0);
  const [bottomPosition, setBottomPosition] = useState(bottomStartSeconds);
  const [position, setPosition] = useState(clipStart);
  const [topDuration, setTopDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  // While the hook plays on repeat, the stretch it repeats.
  const [loop, setLoop] = useState<Span | null>(null);

  useEffect(() => {
    if (!bottomVideoFile) return;
    const url = URL.createObjectURL(bottomVideoFile);
    // This effect synchronizes a browser-managed object URL with the selected file.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBottomLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [bottomVideoFile]);
  useEffect(() => {
    if (bottomVideo.current && Number.isFinite(bottomStartSeconds)) bottomVideo.current.currentTime = bottomStartSeconds;
  }, [bottomStartSeconds, bottomLocalUrl, bottomVideoUrl]);
  const bottomSourceUrl = bottomVideoFile ? bottomLocalUrl : bottomVideoUrl;

  const range = { start: clipStart, end: clipEnd };
  const inClip = (seconds: number) => preciseClock(seconds - clipStart);
  const lengthOf = (span: Span) => `${(span.end - span.start).toFixed(1)} s`;

  async function save(next: Span | null, done: string, render = false) {
    setBusy(true);
    setMessage("");
    try {
      await send(`/api/clips/${clipId}`, "PATCH", { teaser: next });
      setOptions(null);
      setDraft({ start: null, end: null });
      setLoop(null);
      video.current?.pause();
      setMessage(render ? "Adelanto guardado. Renderizando…" : done);
      onSaved({ teaser: next, render });
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo guardar el adelanto.");
    } finally {
      setBusy(false);
    }
  }

  async function search() {
    setBusy(true);
    setMessage("");
    try {
      const payload = await send(`/api/clips/${clipId}/hook`, "POST", {}) as { options: Option[] };
      setOptions(payload.options);
      if (!payload.options.length) setMessage("No encontré otro momento con suficiente fuerza. Puedes marcar uno con el video.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudieron buscar opciones.");
    } finally {
      setBusy(false);
    }
  }

  // The hook being edited: the draft once both edges are set, otherwise the saved one.
  const draftSpan = draft.start !== null && draft.end !== null ? { start: draft.start, end: draft.end } : null;
  const shown = draftSpan ?? teaser;
  const draftValid = draftSpan ? manualHook(draftSpan, range) : null;
  const disabledAll = disabled || busy;

  function setEdge(edge: "start" | "end", at: number) {
    if (!Number.isFinite(at)) return;
    setMessage("");
    setDraft(withEdge(shown, edge, at, range));
  }

  function mark(edge: "start" | "end") {
    const at = video.current ? video.current.currentTime : currentTime?.() ?? null;
    if (at === null || !Number.isFinite(at)) { setMessage("Pausa el video en el momento que quieres y vuelve a pulsar."); return; }
    if (at < clipStart || at > clipEnd) { setMessage("Ese momento queda fuera del clip. Mueve el video dentro del tramo del clip."); return; }
    setMessage("");
    setDraft((previous) => {
      const base = previous.start !== null && previous.end !== null ? { start: previous.start, end: previous.end } : teaser;
      const next = base ? { ...base, [edge]: Math.round(at * 100) / 100 } : withEdge(null, edge, at, range);
      return { start: next.start, end: next.end };
    });
  }

  function seek(at: number) {
    const player = video.current;
    if (!player) return;
    const clipLength = clipEnd - clipStart;
    const bounded = hookMode
      ? Math.min(Math.max(0, topDuration - clipLength), Math.max(0, at))
      : Math.min(clipEnd, Math.max(clipStart, at));
    player.currentTime = bounded;
    setPosition(bounded);
  }

  function togglePlay() {
    const player = video.current;
    if (!player) return;
    setLoop(null);
    if (player.paused) {
      if (player.currentTime < clipStart || player.currentTime >= clipEnd) player.currentTime = clipStart;
      void player.play();
    } else player.pause();
  }

  function playHook() {
    const player = video.current;
    if (!player || !shown || !(shown.end > shown.start)) return;
    setLoop({ start: shown.start, end: shown.end });
    player.currentTime = shown.start;
    void player.play();
  }

  function onTimeUpdate(player: HTMLVideoElement) {
    setPosition(player.currentTime);
    if (loop && player.currentTime >= loop.end) player.currentTime = loop.start;
    else if (player.currentTime >= clipEnd) player.pause();
  }

  function setBottomInpoint(at: number) {
    if (!Number.isFinite(at)) return;
    const bounded = Math.max(0, Math.min(bottomDuration > 0 ? Math.max(0, bottomDuration - 0.05) : Number.MAX_SAFE_INTEGER, at));
    setBottomPosition(bounded);
    onBottomStartChange?.(Math.round(bounded * 1000) / 1000);
    if (bottomVideo.current) bottomVideo.current.currentTime = bounded;
  }

  const said = spokenIn(segments, shown);
  const editing = Boolean(draftSpan);

  return <section id="editor-hook" className="clip-editor-hook" aria-label="Adelanto del clip">
    <div className="clip-editor-hook-head">
      <div>
        <b>Adelanto</b>
        <p>{teaser ? <>De {inClip(teaser.start)} a {inClip(teaser.end)} del clip · {lengthOf(teaser)}</> : "Este clip no tiene adelanto."}</p>
        {!enabled && teaser && <small>Está apagado: activa «Adelanto del mejor momento» en las mejoras opcionales para que salga.</small>}
      </div>
      <div className="clip-editor-hook-actions">
        <button type="button" className="clip-link" disabled={disabledAll} onClick={() => void search()}>{busy && options === null ? "Buscando…" : "Otra opción"}</button>
        {teaser && <button type="button" className="clip-link" disabled={disabledAll} onClick={() => void save(null, "Adelanto quitado. Vuelve a renderizar para verlo.")}>Quitar</button>}
      </div>
    </div>

    {options && options.length > 0 && <ul className="clip-editor-hook-options">{options.map((option) => <li key={`${option.start}-${option.end}`}>
      <div>
        <span>{KIND_LABELS[option.kind]} · {inClip(option.start)}–{inClip(option.end)} · {lengthOf(option)}</span>
        {option.text && <q>{option.text}</q>}
        {option.notes.length > 0 && <small>{option.notes.join(" · ")}</small>}
      </div>
      <button type="button" className="clip-link" disabled={disabledAll} onClick={() => void save({ start: option.start, end: option.end }, "Adelanto cambiado. Vuelve a renderizar para verlo.")}>Usar este</button>
    </li>)}</ul>}

    {hookMode && <section className="hook-panel-timing" aria-label="Momentos de los videos de Hook">
      <div>
        <b>Video superior</b>
        <small>El inicio que marcas aquí mueve el comienzo del clip principal. Su encuadre sigue a quien habla.</small>
      </div>
      {sourceUrl && <div className="clip-editor-hook-player">
        <video
          ref={video}
          src={sourceUrl}
          preload="metadata"
          playsInline
          aria-label="Video superior para elegir el inicio del clip Hook"
          onLoadedMetadata={(event) => { setTopDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0); event.currentTarget.currentTime = clipStart; setPosition(clipStart); }}
          onTimeUpdate={(event) => onTimeUpdate(event.currentTarget)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
        <input type="range" aria-label="Momento del video superior" min={0} max={Math.max(0, topDuration - (clipEnd - clipStart))} step="0.05" value={Math.min(Math.max(0, topDuration - (clipEnd - clipStart)), Math.max(0, position))} disabled={disabledAll || topDuration <= 0} onChange={(event) => { setLoop(null); seek(Number(event.target.value)); }} />
        <div className="clip-editor-hook-manual">
          <button type="button" className="clip-link" disabled={disabledAll || topDuration <= 0 || position + (clipEnd - clipStart) > topDuration} onClick={() => onTopStartChange?.(position)}>Usar este inicio arriba</button>
          <span>{preciseClock(position)} / {preciseClock(topDuration)}</span>
        </div>
      </div>}
      <div>
        <b>Video inferior</b>
        <small>Elige un momento diferente. El panel inferior analiza y sigue a su propio hablante.</small>
      </div>
      {bottomSourceUrl ? <div className="clip-editor-hook-player">
        <video
          ref={bottomVideo}
          src={bottomSourceUrl}
          preload="metadata"
          playsInline
          controls
          aria-label="Video inferior para elegir su inicio"
          onLoadedMetadata={(event) => {
            const length = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
            setBottomDuration(length);
            const at = Math.min(length > 0 ? Math.max(0, length - 0.05) : bottomStartSeconds, bottomStartSeconds);
            event.currentTarget.currentTime = at;
            setBottomPosition(at);
            if (at !== bottomStartSeconds) onBottomStartChange?.(at);
          }}
          onTimeUpdate={(event) => setBottomPosition(event.currentTarget.currentTime)}
        />
        <input type="range" aria-label="Momento del video inferior" min={0} max={Math.max(0.1, bottomDuration - 0.05)} step="0.05" value={Math.min(Math.max(0, bottomDuration - 0.05), bottomPosition)} disabled={disabledAll || bottomDuration <= 0} onChange={(event) => setBottomInpoint(Number(event.target.value))} />
        <div className="clip-editor-hook-manual">
          <label>Inicio inferior (s)<input type="number" min={0} max={bottomDuration > 0 ? Math.max(0, bottomDuration - 0.05) : undefined} step="0.1" value={bottomPosition.toFixed(1)} disabled={disabledAll} onChange={(event) => setBottomInpoint(Number(event.target.value))} /></label>
          <button type="button" className="clip-link" disabled={disabledAll || bottomDuration <= 0} onClick={() => setBottomInpoint(bottomVideo.current?.currentTime ?? bottomPosition)}>Usar este inicio abajo</button>
        </div>
      </div> : <p className="clip-editor-hook-note">Selecciona un video en el medio del panel inferior para definir su momento y activar su seguimiento independiente.</p>}
    </section>}

    {!hookMode && sourceUrl && <div className="clip-editor-hook-player">
      <video
        ref={video}
        src={sourceUrl}
        preload="metadata"
        playsInline
        aria-label="Video del clip para elegir el adelanto"
        onLoadedMetadata={(event) => { event.currentTarget.currentTime = clipStart; setPosition(clipStart); }}
        onTimeUpdate={(event) => onTimeUpdate(event.currentTarget)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <input type="range" aria-label="Momento del clip" min={clipStart} max={clipEnd} step="0.05" value={Math.min(clipEnd, Math.max(clipStart, position))} disabled={disabledAll} onChange={(event) => { setLoop(null); seek(Number(event.target.value)); }} />
      <div className="clip-editor-hook-manual">
        <button type="button" className="clip-link" disabled={disabledAll} onClick={togglePlay}>{playing && !loop ? "Pausar" : "Reproducir"}</button>
        <button type="button" className="clip-link" disabled={disabledAll || !shown} onClick={playHook}>{loop && playing ? "Repitiendo el adelanto" : "Reproducir adelanto"}</button>
        <button type="button" className="clip-link" disabled={disabledAll} onClick={() => seek(position - 0.1)} aria-label="Retroceder una décima de segundo">− 0,1 s</button>
        <button type="button" className="clip-link" disabled={disabledAll} onClick={() => seek(position + 0.1)} aria-label="Avanzar una décima de segundo">+ 0,1 s</button>
        <span>{inClip(position)} / {inClip(clipEnd)}</span>
      </div>
    </div>}

    <div className="clip-editor-hook-range">
      <label>Inicio (s del clip)
        <input type="number" min={0.1} max={Math.max(0.1, clipEnd - clipStart)} step="0.1" value={shown ? inClipSeconds(shown.start, clipStart) : ""} placeholder="-" disabled={disabledAll} onChange={(event) => event.target.value !== "" && setEdge("start", clipStart + Number(event.target.value))} />
      </label>
      <label>Final (s del clip)
        <input type="number" min={0.1} max={Math.max(0.1, clipEnd - clipStart)} step="0.1" value={shown ? inClipSeconds(shown.end, clipStart) : ""} placeholder="-" disabled={disabledAll} onChange={(event) => event.target.value !== "" && setEdge("end", clipStart + Number(event.target.value))} />
      </label>
      {shown && <small>{lengthOf(shown)} · de 0,1 a 5 s</small>}
    </div>
    {said && <small className="clip-editor-hook-said">Dice: <q>{said}</q></small>}

    <div className="clip-editor-hook-manual">
      <span>Marcarlo con el video:</span>
      <button type="button" className="clip-link" disabled={disabledAll} onClick={() => mark("start")}>Inicio aquí{draft.start !== null ? ` (${inClip(draft.start)})` : ""}</button>
      <button type="button" className="clip-link" disabled={disabledAll} onClick={() => mark("end")}>Final aquí{draft.end !== null ? ` (${inClip(draft.end)})` : ""}</button>
      <button type="button" className="clip-link" disabled={disabledAll || !draftValid} onClick={() => draftValid && void save(draftValid, "Adelanto guardado. Vuelve a renderizar para verlo.")}>Guardar</button>
      <button type="button" className="clip-link" disabled={disabledAll || !draftValid} onClick={() => draftValid && void save(draftValid, "Adelanto guardado.", true)}>Guardar y renderizar</button>
      {editing && <button type="button" className="clip-link" disabled={disabledAll} onClick={() => { setDraft({ start: null, end: null }); setMessage(""); }}>Descartar cambios</button>}
    </div>
    {draftSpan && !draftValid && <small className="clip-editor-hook-warning">Debe durar de 0,1 a 5 segundos y quedar dentro del clip, después de su primer medio segundo.</small>}
    {note && <small className="clip-editor-hook-note">{note}</small>}
    {message && <small role="status">{message}</small>}
  </section>;
}
