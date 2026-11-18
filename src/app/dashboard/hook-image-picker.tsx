"use client";

import { useRef } from "react";

export function HookImagePicker({ image, onChange, disabled = false, compact = false }: { image: File | null; onChange: (file: File | null) => void; disabled?: boolean; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className={`hook-image-picker${compact ? " compact" : ""}`}>
    <div><b>Imagen para el panel inferior</b><small>JPG, PNG o WebP; hasta 10 MiB. Se mostrará completa y el panel se ajustará a su proporción.</small></div>
    <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden disabled={disabled} onChange={(event) => { onChange(event.target.files?.[0] ?? null); event.target.value = ""; }} />
    <button type="button" className="button button-secondary button-small" disabled={disabled} onClick={() => input.current?.click()}>{image ? "Cambiar imagen" : "Elegir imagen"}</button>
    {image && <span className="hook-image-name" title={image.name}>{image.name}</span>}
  </div>;
}
