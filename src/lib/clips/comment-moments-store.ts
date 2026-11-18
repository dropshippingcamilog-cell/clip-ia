// Guarda y lee los momentos citados en los comentarios de un vídeo (ver ./comment-moments). Solo servidor: se separa del
// resto para que las páginas que usan la búsqueda de clips no arrastren módulos de archivos al navegador.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CommentMoment } from "./comment-moments";

const directory = () => join(process.cwd(), "var", "cache", "comment-moments");
const fileFor = (assetId: string) => (/^[0-9a-f-]{36}$/i.test(assetId) ? join(directory(), `${assetId}.json`) : null);

export async function saveCommentMoments(assetId: string, moments: CommentMoment[]) {
  const file = fileFor(assetId);
  if (!file || !moments.length) return;
  await mkdir(directory(), { recursive: true });
  await writeFile(file, JSON.stringify(moments), "utf8");
}

export async function loadCommentMoments(assetId: string): Promise<CommentMoment[]> {
  const file = fileFor(assetId);
  if (!file) return [];
  const text = await readFile(file, "utf8").catch(() => null);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is CommentMoment => typeof item?.seconds === "number" && typeof item?.mentions === "number") : [];
  } catch {
    return [];
  }
}
