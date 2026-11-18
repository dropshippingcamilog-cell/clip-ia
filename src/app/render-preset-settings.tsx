"use client";

import { RENDER_PRESETS, type RenderPresetChoice } from "@/lib/video/render-presets";

export function RenderPresetSettings({ value, onChange, disabled }: {
  value: RenderPresetChoice;
  onChange: (value: RenderPresetChoice) => void;
  disabled?: boolean;
}) {
  const description = value === "automatic"
    ? "Usa el perfil global de CPU y la calidad estándar del servidor."
    : RENDER_PRESETS[value].description;

  return (
    <label className="render-preset-settings">
      Calidad de render
      <select value={value} onChange={(event) => onChange(event.target.value as RenderPresetChoice)} disabled={disabled}>
        <option value="automatic">Automática (perfil del servidor)</option>
        {Object.entries(RENDER_PRESETS).map(([key, preset]) => <option key={key} value={key}>{preset.label}</option>)}
      </select>
      <small>{description}</small>
    </label>
  );
}
