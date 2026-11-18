"use client";

import { useEffect, useRef, useState } from "react";

/** Prefills the campaign mark supplied by the creator; a different logo can be selected. */
export function KingLeagueLogoPicker({ image, onChange, existingLogo = false, disabled = false, compact = false }: { image: File | null; onChange: (file: File | null) => void; existingLogo?: boolean; disabled?: boolean; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const defaultRequested = useRef(false);
  const [loadingDefault, setLoadingDefault] = useState(!image && !existingLogo);

  useEffect(() => {
    if (image || existingLogo || defaultRequested.current) return;
    defaultRequested.current = true;
    setLoadingDefault(true);
    void fetch("/king-league-italy-logo.png", { cache: "force-cache" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Campaign logo is unavailable.");
        const blob = await response.blob();
        onChange(new File([blob], "king-league-italy-logo.png", { type: "image/png" }));
      })
      .catch(() => undefined)
      .finally(() => setLoadingDefault(false));
  }, [image, existingLogo, onChange]);

  return <div className={`hook-image-picker${compact ? " compact" : ""}`} aria-busy={loadingDefault}>
    <div><b>Logo de King League Italy</b><small>{image ? `Adjunto: ${image.name}. PNG transparente recomendado; máximo 10 MiB. Se ubicará en la esquina con menos elementos importantes.` : existingLogo ? "Logo de campaña guardado para este video. Puedes reemplazarlo si lo necesitas." : loadingDefault ? "Cargando el logo de campaña adjunto." : "No se pudo cargar el logo predeterminado. Elige un archivo para continuar."}</small></div>
    <input ref={input} type="file" accept="image/png,image/webp" hidden disabled={disabled} onChange={(event) => { onChange(event.target.files?.[0] ?? null); event.target.value = ""; }} />
    <button type="button" className="button button-secondary button-small" disabled={disabled} onClick={() => input.current?.click()}>{image || existingLogo ? "Cambiar logo" : "Elegir logo"}</button>
  </div>;
}
