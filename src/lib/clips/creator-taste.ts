// Lo que a este creador le funciona, para guiar la búsqueda de momentos. La base ya existía: los clips con calificación
// («¿Cómo le fue?», o las vistas de sus publicaciones) iban a la IA como ejemplos. Aquí se mejora con tres cosas:
// 1. también cuentan los clips que el creador aprobó o descartó al revisarlos (no hace falta haber publicado),
// 2. los ejemplos del mismo canal van primero (cada canal tiene su público) y cada uno trae la frase con la que abre,
// 3. un resumen de lo que se repite en los que funcionaron (duración, cómo abren) frente a los que no.
// Todo es texto para la IA: no cambia ningún clip por sí solo. Se apaga con CLIPS_TASTE_LEARNING=false.

import type { CreatorResult } from "./select";

export type TasteRow = {
  title: string;
  hook: string;
  reason: string;
  /** Transcript of the clip; its first words are how it opens. */
  excerpt?: string | null;
  start: number;
  end: number;
  performance: { rating: "great" | "ok" | "poor"; views?: number } | null;
  reviewStatus?: string | null;
  /** Channel of the project the clip belongs to. */
  channelId?: string | null;
};

const MAX_OPENING = 140;

/** The first words of a clip, clean, to show how it opens. */
export function openingOf(excerpt: string | null | undefined) {
  const clean = (excerpt ?? "").replace(/[\r\n<>]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  if (clean.length <= MAX_OPENING) return clean;
  const cut = clean.slice(0, MAX_OPENING);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 60)).trimEnd()}…`;
}

const fromRow = (row: TasteRow, rating: CreatorResult["rating"], source: NonNullable<CreatorResult["source"]>): CreatorResult => {
  const opening = openingOf(row.excerpt);
  return {
    title: row.title, hook: row.hook, reason: row.reason, seconds: row.end - row.start, rating, source,
    ...(opening ? { opening } : {}),
    ...(source === "published" && row.performance?.views !== undefined ? { views: row.performance.views } : {}),
  };
};

/** Same-channel rows first, keeping the order they already had inside each group. */
function channelFirst<T extends TasteRow>(rows: T[], channelId: string | null | undefined) {
  if (!channelId) return rows;
  return [...rows.filter((row) => row.channelId === channelId), ...rows.filter((row) => row.channelId !== channelId)];
}

/**
 * The examples sent to the AI. Published clips (rated by hand or by their views) come first exactly as before: up to 6 that
 * worked, the most viewed first, and 4 that did poorly. Clips the creator approved or discarded in the review, with no
 * rating of their own, fill what is left (3 and 3), so a creator who reviews but does not publish still teaches the search.
 */
export function buildCreatorResults(rows: TasteRow[], options: { channelId?: string | null } = {}): CreatorResult[] {
  const rated = rows.filter((row) => row.performance);
  const great = channelFirst(rated.filter((row) => row.performance?.rating === "great").sort((a, b) => (b.performance?.views ?? 0) - (a.performance?.views ?? 0)), options.channelId).slice(0, 6);
  const poor = channelFirst(rated.filter((row) => row.performance?.rating === "poor"), options.channelId).slice(0, 4);
  const unrated = rows.filter((row) => !row.performance);
  const approved = channelFirst(unrated.filter((row) => row.reviewStatus === "approved"), options.channelId).slice(0, 3);
  const discarded = channelFirst(unrated.filter((row) => row.reviewStatus === "discarded"), options.channelId).slice(0, 3);
  return [
    ...great.map((row) => fromRow(row, "great", "published")),
    ...approved.map((row) => fromRow(row, "great", "review")),
    ...poor.map((row) => fromRow(row, "poor", "published")),
    ...discarded.map((row) => fromRow(row, "poor", "review")),
  ];
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** What the good examples have in common compared with the weak ones, in a sentence the AI can use. Empty when there is not enough. */
export function tasteSummary(results: CreatorResult[]) {
  const good = results.filter((result) => result.rating === "great");
  const weak = results.filter((result) => result.rating === "poor");
  const lines: string[] = [];
  if (good.length >= 2) {
    lines.push(`the clips that worked average ${Math.round(mean(good.map((result) => result.seconds)))} s`);
    const questions = good.filter((result) => /[?¿]/.test(result.opening ?? result.hook)).length;
    if (questions >= Math.ceil(good.length * 0.6)) lines.push("most of them open with a question");
    const numbers = good.filter((result) => /\d/.test(result.opening ?? result.hook)).length;
    if (numbers >= Math.ceil(good.length * 0.6)) lines.push("most of them open with a number or a figure");
  }
  if (weak.length >= 2) lines.push(`the ones that did poorly average ${Math.round(mean(weak.map((result) => result.seconds)))} s`);
  return lines.length ? `Pattern in these examples: ${lines.join("; ")}.` : "";
}
