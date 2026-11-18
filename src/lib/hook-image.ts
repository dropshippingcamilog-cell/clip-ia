import "server-only";

import { fileTypeFromBuffer } from "file-type";
import { buildHookImageObjectKey, getLocalObjectPath, removeObject, writeObject } from "@/lib/storage";
import { probeImageDimensions } from "@/lib/video/ffmpeg";

export const HOOK_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const hookImageTypes = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
} as const;

/** Validates and stores the private still image used in the lower panel of Hook renders. */
export async function storeHookImage(ownerId: string, assetId: string, file: File) {
  if (file.size < 1 || file.size > HOOK_IMAGE_MAX_BYTES) throw new Error("La imagen Hook debe pesar como máximo 10 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(bytes);
  const extension = detected?.mime && hookImageTypes[detected.mime as keyof typeof hookImageTypes];
  if (!extension) throw new Error("La imagen Hook debe ser JPG, PNG o WebP.");
  const key = buildHookImageObjectKey(ownerId, assetId, extension);
  await writeObject(key, bytes);
  try {
    const { width, height } = await probeImageDimensions(getLocalObjectPath(key));
    return { key, aspectRatio: width / height, width, height };
  } catch (error) {
    await removeObject(key).catch(() => undefined);
    throw error;
  }
}

