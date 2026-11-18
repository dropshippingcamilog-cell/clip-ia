"use client";

import { CAPTION_STYLE_LABELS, DEFAULT_CUSTOM_CAPTION_COLOR, type CaptionCustomization, type CaptionStyle } from "@/lib/clips/caption-style";

export type CaptionChoice = CaptionStyle | "none";

export function CaptionStyleSettings({ value, onChange, customization, onCustomizationChange, disabled, allowNone = false }: {
  value: CaptionChoice;
  onChange: (value: CaptionChoice) => void;
  customization: CaptionCustomization;
  onCustomizationChange: (value: CaptionCustomization) => void;
  disabled?: boolean;
  allowNone?: boolean;
}) {
  function updateCustomization(patch: Partial<CaptionCustomization>) {
    onCustomizationChange({ ...customization, ...patch });
  }

  return (
    <div className="caption-style-settings">
      <label>
        Subtítulos
        <select value={value} onChange={(event) => onChange(event.target.value as CaptionChoice)} disabled={disabled}>
          {Object.entries(CAPTION_STYLE_LABELS).map(([style, label]) => <option key={style} value={style}>{label}</option>)}
          {allowNone && <option value="none">Sin subtítulos</option>}
        </select>
      </label>
      <details className="caption-style-customization">
        <summary>Personalizar estilo</summary>
        <label>
          Tamaño del texto: {customization.scale ?? 100}%
          <input type="range" min={70} max={125} step={5} value={customization.scale ?? 100} onChange={(event) => updateCustomization({ scale: Number(event.target.value) })} disabled={disabled} />
        </label>
        <label className="caption-custom-color-toggle">
          <input type="checkbox" checked={Boolean(customization.highlightColor)} onChange={(event) => updateCustomization({ highlightColor: event.target.checked ? DEFAULT_CUSTOM_CAPTION_COLOR : undefined })} disabled={disabled} />
          Color personalizado para la palabra activa
        </label>
        {customization.highlightColor && <label>
          Color de resaltado
          <input type="color" value={customization.highlightColor} onChange={(event) => updateCustomization({ highlightColor: event.target.value })} disabled={disabled} />
        </label>}
        <label>
          Posición
          <select value={customization.position ?? "auto"} onChange={(event) => updateCustomization({ position: event.target.value as NonNullable<CaptionCustomization["position"]> })} disabled={disabled}>
            <option value="auto">Automática, evita tapar la imagen</option>
            <option value="bottom">Parte inferior</option>
            <option value="top">Parte superior</option>
          </select>
        </label>
      </details>
    </div>
  );
}
