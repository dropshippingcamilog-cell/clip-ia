// Keyword emphasis in captions: one word per phrase can stand out (colour and size), the way short-form editors
// highlight numbers and the words that carry the idea. Too many highlighted words would cancel each other out.

type Word = { text: string };

const STOPWORDS = new Set([
  // Spanish
  "algo", "ahora", "antes", "aquel", "aqui", "cada", "como", "cosas", "cosa", "cuando", "desde", "donde", "despues", "entre", "ellos", "ellas", "esta", "estas", "este", "estos", "esto", "eso", "esos", "esas", "estaba", "estar", "estoy", "hacer", "hasta", "mismo", "mucho", "muchos", "nada", "nosotros", "otra", "otro", "otros", "para", "pero", "porque", "puede", "pues", "quien", "sobre", "solo", "tambien", "tanto", "tenia", "tener", "tengo", "todo", "todos", "usted", "vamos", "verdad", "bueno", "entonces", "siempre", "nunca", "fueron", "tiene", "tienen", "hacia", "cual", "cuales", "dijo", "decir",
  // English
  "about", "after", "again", "because", "before", "being", "could", "every", "going", "their", "there", "these", "thing", "things", "think", "those", "where", "which", "while", "would", "really", "should", "something", "people", "never", "always",
]);

export const normalizeWord = (text: string) => text.toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]/gu, "");

/** Content words of the clip's title and hook: the idea the captions should make stand out. */
export function captionKeywords(...texts: Array<string | null | undefined>) {
  const keywords = new Set<string>();
  for (const text of texts) for (const raw of (text ?? "").split(/\s+/)) {
    const word = normalizeWord(raw);
    if (word.length >= 5 && !STOPWORDS.has(word) && !/^\d+$/.test(word)) keywords.add(word);
  }
  return keywords;
}

/** How strongly a word deserves emphasis: numbers and money first, then the clip's keywords and shouted words. */
function emphasisScore(text: string, keywords: Set<string>) {
  const word = normalizeWord(text);
  if (!word) return 0;
  if (/\d/.test(word) || /[$€%]/.test(text)) return 3;
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 3 && letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase()) return 2;
  if (keywords.has(word)) return 2;
  return 0;
}

/**
 * For each page of caption words, the index of the word to emphasise, or -1. At most one per page, and a page right
 * after an emphasised one only gets one for a number, so the effect stays rare enough to mean something.
 */
export function emphasisPerPage(pages: Word[][], keywords: Set<string>) {
  let previous = false;
  return pages.map((page) => {
    let best = -1;
    let bestScore = 0;
    page.forEach((word, index) => {
      const score = emphasisScore(word.text, keywords);
      if (score > bestScore) { best = index; bestScore = score; }
    });
    const chosen = bestScore >= 2 && (!previous || bestScore >= 3) ? best : -1;
    previous = chosen >= 0;
    return chosen;
  });
}
