import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

// Media lives on this PC only, under LOCAL_STORAGE_DIRECTORY (default ./var/private-media).

export const ALLOWED_MEDIA_TYPES = new Set([
  "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav", "audio/flac", "audio/ogg",
]);

/** Largest file that can be uploaded or imported, in bytes. MAX_UPLOAD_BYTES=0 means no limit (the disk is then the limit). */
export function getUploadLimit() {
  if (process.env.MAX_UPLOAD_BYTES?.trim() === "0") return Number.POSITIVE_INFINITY;
  const configured = Number(process.env.MAX_UPLOAD_BYTES ?? 2_147_483_648);
  if (!Number.isSafeInteger(configured) || configured < 1 || configured > 20 * 1024 ** 3) {
    throw new Error("MAX_UPLOAD_BYTES debe ser un entero entre 1 byte y 20 GiB, o 0 para no poner límite.");
  }
  return configured;
}

const ownerScope = (ownerId: string) => createHash("sha256").update(ownerId).digest("hex").slice(0, 24);

export function buildObjectKey(ownerId: string, assetId: string) {
  return `${ownerScope(ownerId)}/${assetId}/source`;
}

export function buildClipObjectKey(ownerId: string, assetId: string, clipId: string) {
  return `${ownerScope(ownerId)}/${assetId}/clips/${clipId}.mp4`;
}

/** Immutable render snapshot, kept beside the active clip file. */
export function buildClipRenderVersionKey(ownerId: string, assetId: string, clipId: string, version: number) {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error("Versión de render no válida.");
  return `${ownerScope(ownerId)}/${assetId}/clips/${clipId}/v${version}.mp4`;
}

/** Clickbait-style cover of a clip (JPEG), stored next to the rendered video. */
export function buildClipThumbnailKey(ownerId: string, assetId: string, clipId: string) {
  return `${ownerScope(ownerId)}/${assetId}/clips/${clipId}.jpg`;
}

/** Narration audio used only by Movie Story, kept so re-renders do not call TTS again. */
export function buildClipNarrationKey(ownerId: string, assetId: string, clipId: string) {
  return ownerScope(ownerId) + "/" + assetId + "/clips/" + clipId + "/narration.wav";
}

/** Private still image used only by the Hook framing mode. */
export function buildHookImageObjectKey(ownerId: string, assetId: string, extension: "jpg" | "png" | "webp") {
  return `${ownerScope(ownerId)}/${assetId}/hook-image-${randomUUID()}.${extension}`;
}

/** Private campaign logo used only by King League Italy framing. */
export function buildKingLeagueLogoObjectKey(ownerId: string, assetId: string, extension: "jpg" | "png" | "webp") {
  return `${ownerScope(ownerId)}/${assetId}/king-league-logo-${randomUUID()}.${extension}`;
}

/** Logo of a channel profile (see lib/channels). */
export function buildChannelLogoKey(ownerId: string, channelId: string, extension: "png" | "jpg" | "webp") {
  return `${ownerScope(ownerId)}/channels/${channelId}/logo.${extension}`;
}

/** Stores small files received whole (channel logos). Replaces any previous file at the same key. */
export async function writeObject(key: string, bytes: Uint8Array) {
  const target = getLocalObjectPath(key);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
}

/** Preview image shown in the media library, stored next to the source video. */
export function thumbnailKeyFor(sourceKey: string) {
  validateObjectKey(sourceKey);
  if (!sourceKey.endsWith("/source")) throw new Error("Clave de almacenamiento inválida.");
  return sourceKey.replace(/\/source$/, "/thumbnail.jpg");
}

function validateObjectKey(key: string) {
  if (/^[a-f0-9]{24}\/[0-9a-f-]{36}\/king-league-logo(?:-[0-9a-f-]{36})?\.(jpg|png|webp)$/i.test(key)) return;
  if (/^[a-f0-9]{24}\/[0-9a-f-]{36}\/clips\/[0-9a-f-]{36}\/v[1-9]\d*\.mp4$/i.test(key)) return;
  if (/^[a-f0-9]{24}\/[0-9a-f-]{36}\/clips\/[0-9a-f-]{36}\/narration\.wav$/i.test(key)) return;
  if (!/^[a-f0-9]{24}\/[0-9a-f-]{36}\/(source|thumbnail\.jpg|hook-image(?:-[0-9a-f-]{36})?\.(jpg|png|webp)|clips\/[0-9a-f-]{36}\.(mp4|jpg))$/i.test(key) && !/^[a-f0-9]{24}\/channels\/[0-9a-f-]{36}\/logo\.(png|jpg|webp)$/i.test(key)) throw new Error("Clave de almacenamiento inválida.");
}

/** Absolute path of a stored file. Keys are validated so a path can never leave the private media folder. */
export function getLocalObjectPath(key: string) {
  validateObjectKey(key);
  const configured = process.env.LOCAL_STORAGE_DIRECTORY ?? "./var/private-media";
  // Runtime media is user data, not a build asset; let the app resolve these paths only when a request runs.
  const root = resolve(/* turbopackIgnore: true */ process.cwd(), configured);
  const target = resolve(/* turbopackIgnore: true */ root, key);
  if (!target.startsWith(root + sep)) {
    throw new Error("La ruta del archivo queda fuera del almacenamiento privado.");
  }
  return target;
}

/** Bytes of an upload in progress; renamed to the final path once the whole file arrived and was verified. */
export function getLocalUploadTempPath(key: string) {
  return `${getLocalObjectPath(key)}.uploading`;
}

export async function uploadExists(key: string, expectedSize: number) {
  const file = await stat(getLocalObjectPath(key)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return Boolean(file?.isFile() && file.size === expectedSize);
}

/** Stores a file produced by the worker (imports, rendered clips, covers). Replaces any previous file at the same key. */
export async function uploadFileToObject(key: string, sourcePath: string) {
  const target = getLocalObjectPath(key);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(sourcePath, target);
}

/** Copies one validated private object to another without exposing its filesystem path. */
export async function copyObject(sourceKey: string, targetKey: string) {
  const source = getLocalObjectPath(sourceKey);
  const target = getLocalObjectPath(targetKey);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}

export async function removeObject(key: string) {
  const target = getLocalObjectPath(key);
  await unlink(`${target}.uploading`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await unlink(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  // Drop the per-asset folders (…/<asset>/clips, …/<asset>) once they are empty; rmdir refuses non-empty ones.
  const parent = dirname(target);
  const clipSidecar = /\/clips\/[0-9a-f-]{36}\/(?:v[1-9]\d*\.mp4|narration\.wav)$/i.test(key);
  const cleanup = clipSidecar ? [parent, resolve(parent, ".."), resolve(parent, "../..")] : [parent, resolve(parent, "..")];
  for (const directory of cleanup) await rmdir(directory).catch(() => undefined);
}

export async function openObjectForUpload(key: string) {
  const target = getLocalObjectPath(key);
  await mkdir(dirname(target), { recursive: true });
  return target;
}
