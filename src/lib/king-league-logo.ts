import "server-only";

import { fileTypeFromBuffer } from "file-type";
import { buildKingLeagueLogoObjectKey, getLocalObjectPath, removeObject, writeObject } from "@/lib/storage";
import { probeImageDimensions } from "@/lib/video/ffmpeg";

export const KING_LEAGUE_LOGO_MAX_BYTES = 10 * 1024 * 1024;
const acceptedTypes = { "image/png": "png", "image/webp": "webp" } as const;

/** Validates and stores the private campaign logo attached to a source asset. */
export async function storeKingLeagueLogo(ownerId: string, assetId: string, file: File) {
  if (file.size < 1 || file.size > KING_LEAGUE_LOGO_MAX_BYTES) throw new Error("El logo debe pesar como máximo 10 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = await fileTypeFromBuffer(bytes);
  const extension = detected?.mime && acceptedTypes[detected.mime as keyof typeof acceptedTypes];
  if (!extension) throw new Error("El logo debe ser PNG o WebP; se recomienda PNG transparente.");
  const key = buildKingLeagueLogoObjectKey(ownerId, assetId, extension);
  await writeObject(key, bytes);
  try {
    const { width, height } = await probeImageDimensions(getLocalObjectPath(key));
    return { key, aspectRatio: width / height, width, height };
  } catch (error) {
    await removeObject(key).catch(() => undefined);
    throw error;
  }
}
