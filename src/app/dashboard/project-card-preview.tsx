"use client";

import { useState } from "react";

export function ProjectCardPreview({ assetId, clipCount, hue }: { assetId: string | null; clipCount: number; hue: number }) {
  const [failed, setFailed] = useState(false);
  const showPoster = Boolean(assetId && !failed);

  return <div className="project-card-thumb" style={{ ["--hue" as string]: `${hue}` }}>
    {showPoster
      // eslint-disable-next-line @next/next/no-img-element -- Private on-demand thumbnails require the authenticated route.
      ? <img className="project-card-thumb-image" src={`/api/assets/${assetId}/thumbnail`} alt="" aria-hidden="true" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      : null}
    <span className="project-thumb-icon" aria-hidden="true">▶</span>
    {clipCount > 0 && <span className="project-badge">{clipCount} clips</span>}
  </div>;
}
