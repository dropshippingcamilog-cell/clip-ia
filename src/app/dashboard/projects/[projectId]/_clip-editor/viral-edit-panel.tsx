"use client";

import { EFFECT_LABELS, INTENSITY_INFO, nextTemplate, SFX_KINDS, SFX_LABELS, TEMPLATE_INFO, TONE_LABELS, VIRAL_INTENSITIES, VIRAL_TEMPLATES, VIRAL_TONES, type ViralEditOptions, type ViralEffect, type ViralIntensity, type ViralTone } from "@/lib/viral-edit/plan";

const DEFAULT_OPTIONS: ViralEditOptions = { enabled: true, template: "auto", intensity: "normal", tone: "funny" };

function detailOf(effect: ViralEffect) {
  switch (effect.type) {
    case "punch": case "slowzoom": return `×${effect.scale.toFixed(2)} · ${effect.duration.toFixed(1)} s`;
    case "slowmo": return `${Math.round(effect.speed * 100)} % · ${effect.duration.toFixed(1)} s`;
    case "replay": return `${Math.round(effect.speed * 100)} % · ${effect.duration.toFixed(1)} s`;
    case "text": case "sfx": return "";
    default: return "duration" in effect ? `${effect.duration.toFixed(1)} s` : "";
  }
}

/**
 * "Edición viral" in the clip editor: turn the template effects on or off, choose template, intensity and tone, try
 * another template, and review the effects of the last render (move, change the text or the sound, remove).
 * Any change to the list keeps that exact list on the next render instead of asking the director again.
 */
export function ViralEditPanel({ value, saved, onChange, onRender, onTryAnother, busy }: {
  value: ViralEditOptions | null;
  saved: ViralEditOptions | null;
  onChange: (value: ViralEditOptions | null) => void;
  onRender: () => void;
  onTryAnother: (value: ViralEditOptions) => void;
  busy: boolean;
}) {
  const current = value ?? saved ?? DEFAULT_OPTIONS;
  const enabled = Boolean(value?.enabled);
  const plan = current.plan;
  const set = (patch: Partial<ViralEditOptions>) => onChange({ ...current, enabled: true, ...patch });
  // Template, intensity or tone changes ask the director again on the next render.
  const restyle = (patch: Partial<ViralEditOptions>) => set({ ...patch, custom: false });
  const editEffect = (index: number, effect: ViralEffect | null) => {
    if (!plan) return;
    const effects = plan.effects.flatMap((item, position) => (position === index ? (effect ? [effect] : []) : [item]));
    set({ plan: { ...plan, effects }, custom: true });
  };
  const usedTemplate = plan?.template ?? (current.template === "auto" ? null : current.template);
  const changed = JSON.stringify(value) !== JSON.stringify(saved);

  return <div className="viral-edit-panel">
    <label className="viral-edit-toggle">
      <input type="checkbox" checked={enabled} disabled={busy} onChange={(event) => onChange(event.target.checked ? { ...current, enabled: true } : saved ? { ...saved, enabled: false } : null)} />
      <span><b>Edición viral con efectos</b><small>Zooms, congelados, repeticiones, textos y sonidos en los momentos clave del clip. Se aplica encima del encuadre que elijas.</small></span>
    </label>
    {enabled && <>
      <div className="viral-edit-options">
        <label>Plantilla<select value={current.template} disabled={busy} onChange={(event) => restyle({ template: event.target.value as ViralEditOptions["template"] })}>
          <option value="auto">Automática (la IA elige)</option>
          {VIRAL_TEMPLATES.map((template) => <option key={template} value={template}>{TEMPLATE_INFO[template].label}</option>)}
        </select></label>
        <label>Intensidad<select value={current.intensity} disabled={busy} onChange={(event) => restyle({ intensity: event.target.value as ViralIntensity })}>
          {VIRAL_INTENSITIES.map((intensity) => <option key={intensity} value={intensity}>{INTENSITY_INFO[intensity].label}</option>)}
        </select></label>
        <label>Tono de las frases<select value={current.tone ?? "funny"} disabled={busy} onChange={(event) => restyle({ tone: event.target.value as ViralTone })}>
          {VIRAL_TONES.map((tone) => <option key={tone} value={tone}>{TONE_LABELS[tone]}</option>)}
        </select></label>
        <small className="viral-edit-note">{plan ? `Último render: ${TEMPLATE_INFO[plan.template].label}. ${TEMPLATE_INFO[plan.template].description}` : current.template === "auto" ? "La IA elige la plantilla según lo que pasa en el clip." : TEMPLATE_INFO[current.template].description}</small>
      </div>
      <div className="viral-edit-actions">
        <button type="button" className="asset-action-button" disabled={busy} onClick={onRender}>{changed ? "Renderizar con estos efectos" : "Volver a renderizar"}</button>
        <button type="button" className="clip-link" disabled={busy} title="Vuelve a renderizar con una plantilla distinta a las ya probadas" onClick={() => {
          const template = nextTemplate(usedTemplate, current.tried ?? []);
          onTryAnother({ ...current, enabled: true, template, custom: false });
        }}>Probar otra plantilla</button>
        {current.custom && <button type="button" className="clip-link" disabled={busy} title="Descarta tus cambios en la lista y deja que la IA vuelva a colocar los efectos" onClick={() => restyle({})}>Volver a la propuesta de la IA</button>}
      </div>
      {plan && plan.effects.length > 0 && <>
        <small className="viral-edit-note">Efectos del último render. Los segundos son del clip sin efectos; si cambias algo, el próximo render usa exactamente esta lista.</small>
        <div className="viral-effects" role="list">
          {plan.effects.map((effect, index) => <div key={`${index}:${effect.type}:${effect.t}`} className="viral-effect-row" role="listitem">
            <span className="viral-effect-kind">{EFFECT_LABELS[effect.type]}{"onReplay" in effect && effect.onReplay ? <small>en la repetición</small> : effect.type === "text" ? <small>{effect.kind === "hook" ? "gancho" : effect.kind === "keyword" ? "palabra clave" : effect.kind === "punch" ? "remate" : effect.kind === "reaction" ? "reacción" : "rótulo"}</small> : null}</span>
            <input type="number" min={0} step={0.1} value={effect.t} disabled={busy} aria-label="Segundo" onChange={(event) => {
              const t = Number(event.target.value);
              if (Number.isFinite(t) && t >= 0) editEffect(index, { ...effect, t: Number(t.toFixed(2)) });
            }} />
            <span className="viral-effect-detail">
              {effect.type === "text"
                ? <input type="text" maxLength={60} value={effect.text} disabled={busy} aria-label="Texto" onChange={(event) => editEffect(index, { ...effect, text: event.target.value })} />
                : effect.type === "sfx"
                ? <select value={effect.sound} disabled={busy} aria-label="Sonido" onChange={(event) => editEffect(index, { ...effect, sound: event.target.value as typeof effect.sound })}>{SFX_KINDS.map((sound) => <option key={sound} value={sound}>{SFX_LABELS[sound]}</option>)}</select>
                : detailOf(effect)}
            </span>
            <button type="button" className="clip-link" disabled={busy} aria-label={`Quitar ${EFFECT_LABELS[effect.type]}`} onClick={() => editEffect(index, null)}>Quitar</button>
          </div>)}
        </div>
      </>}
    </>}
  </div>;
}
