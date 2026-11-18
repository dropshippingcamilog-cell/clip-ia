/** Rules that belong only to «Cámara exterior». Other framing modes keep their own tracking settings. */
export const EXTERIOR_CAMERA_TRACKING = {
  busyScene: true,
  smoothCamera: true,
  splitMode: "never",
  exteriorMode: true,
} as const;

/** A little more confirmation prevents a passer-by or a brief reaction from taking over the crop. */
export const EXTERIOR_SPEAKER_POLICY = {
  minimumActiveTurn: 2.2,
  minimumLeadTurn: 3.4,
  leadWindowSeconds: 10,
  minimumLeadShare: 0.62,
  holdOcclusionSeconds: 0.75,
} as const;
