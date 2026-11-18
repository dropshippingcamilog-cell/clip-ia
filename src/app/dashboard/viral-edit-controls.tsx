"use client";

import { INTENSITY_INFO, TEMPLATE_INFO, TONE_LABELS, VIRAL_INTENSITIES, VIRAL_TEMPLATES, VIRAL_TONES, type ViralEditRequest, type ViralIntensity, type ViralTone } from "@/lib/viral-edit/plan";

export const DEFAULT_VIRAL_EDIT: ViralEditRequest = { template: "auto", intensity: "normal", tone: "funny" };

/** "Edición viral con efectos" in the clip search: off, or the template, intensity and tone for the new clips. */
export function ViralEditControls({ value, onChange, disabled, compact }: { value: ViralEditRequest | null; onChange: (value: ViralEditRequest | null) => void; disabled?: boolean; compact?: boolean }) {
  const current = value ?? DEFAULT_VIRAL_EDIT;
  const set = (patch: Partial<ViralEditRequest>) => onChange({ ...current, ...patch });
  return <fieldset className={`viral-edit-controls${compact ? " compact" : ""}`} disabled={disabled}>
    <label className="viral-edit-toggle">
      <input type="checkbox" checked={Boolean(value)} onChange={(event) => onChange(event.target.checked ? current : null)} />
      <span><b>Edición viral con efectos</b><small>Zooms, congelados, repeticiones, textos y sonidos al estilo de las plantillas virales, puestos en los momentos clave de cada clip.</small></span>
    </label>
    {value && <div className="viral-edit-options">
      <label>Plantilla<select value={current.template} onChange={(event) => set({ template: event.target.value as ViralEditRequest["template"] })}>
        <option value="auto">Automática (la IA elige)</option>
        {VIRAL_TEMPLATES.map((template) => <option key={template} value={template}>{TEMPLATE_INFO[template].label}</option>)}
      </select></label>
      <label>Intensidad<select value={current.intensity} onChange={(event) => set({ intensity: event.target.value as ViralIntensity })}>
        {VIRAL_INTENSITIES.map((intensity) => <option key={intensity} value={intensity}>{INTENSITY_INFO[intensity].label}</option>)}
      </select></label>
      <label>Tono de las frases<select value={current.tone} onChange={(event) => set({ tone: event.target.value as ViralTone })}>
        {VIRAL_TONES.map((tone) => <option key={tone} value={tone}>{TONE_LABELS[tone]}</option>)}
      </select></label>
      <small className="viral-edit-note">{current.template === "auto" ? "La IA elige la plantilla de cada clip según lo que pasa en él." : TEMPLATE_INFO[current.template].description}</small>
    </div>}
  </fieldset>;
}
