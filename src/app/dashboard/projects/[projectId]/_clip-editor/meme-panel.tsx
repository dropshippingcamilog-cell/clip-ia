"use client";

import { useState } from "react";
import { send } from "@/app/dashboard/projects/[projectId]/_clip-editor/helpers";
import { DEFAULT_HUMOR_LEVEL, defaultPunchAt, MEME_PUNCH_MAX_CHARS, MEME_SETUP_MAX_CHARS, type HumorLevel, type MemeOption, type MemeStyle, type MemeText } from "@/lib/clips/humor";

/** The meme text as the inputs hold it: everything is a string until the clip is rendered. */
export type MemeDraft = { setup: string; punch: string; punchAt: string };

export const memeToDraft = (meme: MemeText | null | undefined): MemeDraft => ({ setup: meme?.setup ?? "", punch: meme?.punch ?? "", punchAt: meme?.punchAt != null ? String(meme.punchAt) : "" });

export const sameDraft = (a: MemeDraft, b: MemeDraft) => a.setup === b.setup && a.punch === b.punch && a.punchAt === b.punchAt;

/** What is sent to render: null when the first part is empty (the clip then has no meme text). */
export function draftToMeme(draft: MemeDraft): MemeText | null {
  const setup = draft.setup.trim();
  if (!setup) return null;
  const punch = draft.punch.trim();
  const at = Number(draft.punchAt);
  return { setup, punch: punch || null, punchAt: punch && draft.punchAt.trim() !== "" && Number.isFinite(at) ? at : null };
}

const LEVEL_LABELS: Record<HumorLevel, string> = { soft: "Suave", medium: "Picante (sin groserías)" };

/**
 * Humor: the text drawn over the top of the clip. The first part shows from the start and the second appears at the second
 * you choose. The AI can write other versions (with the cheekiness you pick); nothing changes in the video until the next render.
 */
export function MemePanel({ clipId, clipSeconds, draft, onDraft, style, onStyle, options, onOptions, disabled }: {
  clipId: string;
  clipSeconds: number;
  draft: MemeDraft;
  onDraft: (next: MemeDraft) => void;
  style: MemeStyle;
  onStyle: (next: MemeStyle) => void;
  options: MemeOption[];
  onOptions: (next: MemeOption[]) => void;
  disabled: boolean;
}) {
  const [level, setLevel] = useState<HumorLevel>(DEFAULT_HUMOR_LEVEL);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const locked = disabled || busy;

  async function rewrite() {
    setBusy(true);
    setMessage("");
    try {
      const avoid = [draft.setup.trim(), ...options.map((option) => option.setup)].filter(Boolean).slice(0, 8);
      const payload = await send(`/api/clips/${clipId}/meme`, "POST", { level, avoid }) as { options: MemeOption[] };
      onOptions(payload.options);
      setMessage(payload.options.length ? "Elige una de las versiones o escribe la tuya." : "La IA no encontró nada nuevo.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "No se pudo escribir el texto.");
    } finally {
      setBusy(false);
    }
  }

  function use(option: MemeOption) {
    onDraft({ setup: option.setup, punch: option.punch ?? "", punchAt: option.punchAt != null ? String(option.punchAt) : "" });
    setMessage("Texto cambiado. Vuelve a renderizar para verlo en el video.");
  }

  return <section className="clip-editor-hook" aria-label="Texto del meme">
    <div className="clip-editor-hook-head">
      <div>
        <b>Texto del meme</b>
        <p>Sale en la parte de arriba del video. La primera parte desde el inicio y la segunda aparece en el segundo que elijas.</p>
      </div>
    </div>
    <label>Primera parte
      <input type="text" value={draft.setup} maxLength={MEME_SETUP_MAX_CHARS} placeholder="Cuando mi mamá me da permiso hasta las 11pm" disabled={locked} onChange={(event) => onDraft({ ...draft, setup: event.target.value })} />
      <small>{draft.setup.length}/{MEME_SETUP_MAX_CHARS}</small>
    </label>
    <label>Segunda parte (opcional)
      <input type="text" value={draft.punch} maxLength={MEME_PUNCH_MAX_CHARS} placeholder="Yo a las 3am:" disabled={locked} onChange={(event) => onDraft({ ...draft, punch: event.target.value, punchAt: draft.punchAt || String(defaultPunchAt(clipSeconds) ?? "") })} />
      <small>{draft.punch.length}/{MEME_PUNCH_MAX_CHARS}</small>
    </label>
    {draft.punch.trim() && <label>Aparece en el segundo
      <input type="number" min={1.2} max={Math.max(1.2, Math.floor((clipSeconds - 1.2) * 10) / 10)} step={0.1} value={draft.punchAt} disabled={locked} onChange={(event) => onDraft({ ...draft, punchAt: event.target.value })} />
      <small>De 0 a {clipSeconds.toFixed(1)} s del clip. Mira el video y pon el segundo en que llega el chiste.</small>
    </label>}
    <label>Estilo
      <select value={style} onChange={(event) => onStyle(event.target.value as MemeStyle)} disabled={locked}>
        <option value="outline">Letra blanca con borde negro (como TikTok)</option>
        <option value="bar">Franja blanca con letra negra</option>
      </select>
    </label>
    <div className="clip-editor-hook-manual">
      <label>Picardía
        <select value={level} onChange={(event) => setLevel(event.target.value as HumorLevel)} disabled={locked}>
          {(Object.keys(LEVEL_LABELS) as HumorLevel[]).map((key) => <option key={key} value={key}>{LEVEL_LABELS[key]}</option>)}
        </select>
      </label>
      <button type="button" className="clip-link" disabled={locked} onClick={() => void rewrite()}>{busy ? "Escribiendo…" : "Escribir otras versiones con la IA"}</button>
    </div>
    {options.length > 0 && <ul className="clip-editor-hook-options">{options.map((option) => <li key={`${option.setup}|${option.punch ?? ""}`}>
      <div>
        <span>{option.setup}</span>
        {option.punch && <q>{option.punch}{option.punchAt != null ? ` · segundo ${option.punchAt}` : ""}</q>}
      </div>
      <button type="button" className="clip-link" disabled={locked} onClick={() => use(option)}>Usar este</button>
    </li>)}</ul>}
    {message && <small role="status">{message}</small>}
  </section>;
}
