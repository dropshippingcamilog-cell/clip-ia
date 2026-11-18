// Spanish accents for the cover text. The AI writes the cover in capitals and now and then drops an accent
// («GINECOLOGO», «¿POR QUE…?»), which is plain to see on a thumbnail. The fix is deliberately conservative: it only
// touches words that have no other meaning without the accent, so it can never turn a correct word into a wrong one.

const strip = (word: string) => word.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const isLetter = (character: string) => /\p{L}/u.test(character);

/** Words with no valid meaning without their accent (so the plain form is always a slip). */
const ALWAYS_ACCENTED: Record<string, string> = {
  tambien: "también", despues: "después", aqui: "aquí", alli: "allí", ahi: "ahí", asi: "así", ademas: "además", segun: "según", jamas: "jamás",
  facil: "fácil", dificil: "difícil", pais: "país", paises: "países", dia: "día", dias: "días", ultimo: "último", ultima: "última", ultimos: "últimos",
  ultimas: "últimas", unico: "único", unica: "única", rapido: "rápido", rapida: "rápida", telefono: "teléfono", musica: "música", pelicula: "película",
  peliculas: "películas", camara: "cámara", estan: "están", podria: "podría", tendria: "tendría", deberia: "debería", haria: "haría", diria: "diría",
  queria: "quería", habia: "había", habian: "habían", corazon: "corazón", razon: "razón", melodia: "melodía", energia: "energía", economia: "economía",
  tecnologia: "tecnología", biologia: "biología", psicologia: "psicología", ginecologia: "ginecología", dolar: "dólar", dolares: "dólares", ingles: "inglés",
  frances: "francés", aleman: "alemán", cancion: "canción", relacion: "relación", situacion: "situación", mujer: "mujer",
};
delete ALWAYS_ACCENTED.mujer;

/** Interrogative words, accented when they open a question or follow a preposition inside «¿…?» / «¡…!». */
const INTERROGATIVES: Record<string, string> = {
  que: "qué", como: "cómo", cuando: "cuándo", donde: "dónde", cuanto: "cuánto", cuanta: "cuánta", cuantos: "cuántos", cuantas: "cuántas",
  quien: "quién", quienes: "quiénes", cual: "cuál", cuales: "cuáles", adonde: "adónde",
};
const BEFORE_INTERROGATIVE = new Set(["por", "a", "de", "para", "desde", "hasta", "con", "en", "sobre", "hacia", "y"]);

function matchCase(original: string, fixed: string) {
  const letters = [...original].filter(isLetter);
  if (letters.length > 1 && letters.every((letter) => letter === letter.toLocaleUpperCase("es"))) return fixed.toLocaleUpperCase("es");
  if (letters[0] && letters[0] === letters[0].toLocaleUpperCase("es")) return fixed.charAt(0).toLocaleUpperCase("es") + fixed.slice(1);
  return fixed;
}

/** A word's accented form from the clip's own text (its title, hook and transcript), when that text is clear about it. */
function accentsFromContext(context: string) {
  const forms = new Map<string, Set<string>>();
  const plain = new Set<string>();
  for (const raw of context.split(/[^\p{L}]+/u)) {
    if (raw.length < 4) continue;
    const word = raw.toLocaleLowerCase("es");
    const key = strip(word);
    if (key === word) plain.add(word);
    else forms.set(key, (forms.get(key) ?? new Set()).add(word));
  }
  const clear = new Map<string, string>();
  // Only when the text always writes it with the accent (never plain) and in a single way.
  for (const [key, set] of forms) if (set.size === 1 && !plain.has(key)) clear.set(key, [...set][0]);
  return clear;
}

function fixWord(word: string, context: Map<string, string>) {
  const lower = word.toLocaleLowerCase("es");
  if (lower !== strip(lower)) return word;
  const clean = lower.replace(/[^\p{L}]/gu, "");
  if (!clean) return word;
  let fixed: string | undefined = context.get(clean) ?? ALWAYS_ACCENTED[clean];
  // «-ción», «-sión», «-gión» and «-xión» are always accented in the singular.
  if (!fixed && /[csgx]ion$/.test(clean)) fixed = clean.replace(/ion$/, "ión");
  if (!fixed && /olog[oa]s?$/.test(clean)) fixed = clean.replace(/olog([oa]s?)$/, "ólog$1");
  if (!fixed || fixed === clean) return word;
  const start = word.search(/\p{L}/u);
  const end = word.length - [...word].reverse().findIndex((character) => isLetter(character));
  return word.slice(0, start) + matchCase(word.slice(start, end), fixed) + word.slice(end);
}

/**
 * Puts back the accents a Spanish cover text lost. Other languages are left alone. `context` is the clip's own text, where
 * Whisper/Deepgram already wrote words such as «ginecólogo» correctly.
 */
export function fixCoverAccents(text: string, options: { language?: string | null; context?: string } = {}): string {
  const language = (options.language ?? "").toLowerCase();
  const spanish = /^es\b|spanish|español/.test(language) || (!language && /[¿¡ñáéíóú]/i.test(text));
  if (!spanish) return text;
  const context = accentsFromContext(options.context ?? "");
  const words = text.split(" ");
  let inClause = false;
  let clauseIndex = 0;
  const fixed = words.map((word, index) => {
    const opens = /[¿¡]/.test(word);
    if (opens) { inClause = true; clauseIndex = 0; }
    let result = fixWord(word, context);
    const lower = word.toLocaleLowerCase("es").replace(/[^\p{L}]/gu, "");
    if (inClause && result === word && lower in INTERROGATIVES) {
      const previous = index > 0 ? words[index - 1].toLocaleLowerCase("es").replace(/[^\p{L}]/gu, "") : "";
      if (clauseIndex === 0 || BEFORE_INTERROGATIVE.has(previous)) {
        const start = word.search(/\p{L}/u);
        const end = word.length - [...word].reverse().findIndex((character) => isLetter(character));
        result = word.slice(0, start) + matchCase(word.slice(start, end), INTERROGATIVES[lower]) + word.slice(end);
      }
    }
    clauseIndex += 1;
    if (/[?!]/.test(word)) inClause = false;
    return result;
  });
  return fixed.join(" ");
}
