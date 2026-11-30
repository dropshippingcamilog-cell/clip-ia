/** Preguntas de seguridad para la recuperación de la cuenta propietaria (flujo hoy deshabilitado). */
export const QUESTION_COUNT = 3;

export const SECURITY_QUESTIONS = [
  "¿Cómo se llamaba tu primera mascota?",
  "¿En qué ciudad naciste?",
  "¿Cuál era el apellido de tu mejor amigo de la infancia?",
  "¿Cómo se llamaba tu primera escuela?",
  "¿Cuál es el segundo nombre de tu madre?",
  "¿En qué calle vivías a los diez años?",
];

/** Ignora mayúsculas, tildes, signos y espacios repetidos para comparar respuestas. */
export function normalizeAnswer(value: string) {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
