// Planos abiertos con dos personas en las esquinas. Cuando dos personas están tan separadas que no caben ni en el plano
// ancho, lo único que muestra sus caras es la pantalla dividida (uno arriba, otro abajo). Pero la división exige
// pruebas de que los DOS hablan, y en un plano abierto eso casi nunca se cumple: las caras son pequeñas, el que
// responde apenas mueve la boca hasta el último segundo antes del corte a su primer plano. Sin división, el plan caía en
// el cuadro completo, con las caras minúsculas sobre un fondo borroso. Medido en un clip real (tres personas sentadas
// en fila): el de la izquierda tenía 12 muestras de habla, el de la derecha 0, y los primeros 6,8 s salían así.
// Aquí basta con que UNA de las dos personas de las esquinas tenga pruebas claras de hablar. Solo cuenta cuando el par no
// cabe en el plano ancho; si cabe, la regla de siempre (dos hablantes) sigue igual.

export type SpanFace = { left: number; right: number; sustained: boolean };

/**
 * Whether this moment has enough speaking evidence to show a split screen.
 * `faces`: the main faces of the moment (source fractions); `cropFraction` / `wideFraction`: width of the 9:16 shot and of
 * the wide shot. With `relaxed` false it is the plain rule: two faces with sustained speech.
 */
export function splitSpeakerEvidence(faces: SpanFace[], cropFraction: number, wideFraction: number, relaxed = true) {
  if (faces.filter((face) => face.sustained).length >= 2) return true;
  return relaxed && cornerSplitEvidence(faces, cropFraction, wideFraction);
}

/**
 * The corners case on its own: two or more people so far apart that not even the wide shot holds them, and the one who clearly
 * speaks is at one end. Two people close together never count here (they fit in a shot, and a split would only crop them
 * tight), whatever their speech.
 */
export function cornerSplitEvidence(faces: SpanFace[], cropFraction: number, wideFraction: number) {
  const sustained = faces.filter((face) => face.sustained);
  if (sustained.length === 0 || faces.length < 2) return false;
  const left = Math.min(...faces.map((face) => face.left));
  const right = Math.max(...faces.map((face) => face.right));
  // The pair must be too far apart even for the wide shot (the same margin the layout plan uses).
  if (right - left + cropFraction * 0.12 <= wideFraction) return false;
  // The one who speaks is at one end: it is the person a split would show, not someone in the middle.
  return sustained.some((face) => face.left === left || face.right === right);
}
