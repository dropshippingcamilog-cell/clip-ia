import { readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { getLocalObjectPath, thumbnailKeyFor } from "@/lib/storage";
import { run } from "@/lib/video/ffmpeg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One extraction per video at a time, even when the library asks for the same image twice.
const inFlight = new Map<string, Promise<void>>();

async function exists(path: string) {
  return stat(path).then((file) => file.isFile() && file.size > 0, () => false);
}

/** Grabs one frame a little into the video (the first seconds are often black or a logo) as a small JPEG. */
async function extractThumbnail(sourcePath: string, targetPath: string, durationSeconds: number | null) {
  const at = durationSeconds && durationSeconds > 0 ? Math.min(30, durationSeconds * 0.1) : 1;
  const temporary = join(dirname(targetPath), `thumbnail-${process.pid}-${Date.now()}.jpg`);
  try {
    await run(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin", "-loglevel", "error", "-y", "-ss", at.toFixed(2), "-i", sourcePath, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", temporary], { timeoutMs: 30_000 });
    await rename(temporary, targetPath);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function GET(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const { assetId } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(assetId)) return NextResponse.json({ message: "No se encontró el archivo." }, { status: 404 });
    const [asset] = await getDatabase().select({ id: mediaAssets.id, objectKey: mediaAssets.objectKey, state: mediaAssets.state, hasVideo: mediaAssets.hasVideo, mediaType: mediaAssets.mediaType, durationSeconds: mediaAssets.durationSeconds })
      .from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
    // Audio files and videos still downloading have no picture; the library shows an icon instead.
    if (!asset || asset.state !== "uploaded" || asset.hasVideo === false || asset.mediaType.startsWith("audio")) {
      return NextResponse.json({ message: "Sin miniatura." }, { status: 404 });
    }

    const target = getLocalObjectPath(thumbnailKeyFor(asset.objectKey));
    if (!await exists(target)) {
      let job = inFlight.get(asset.id);
      if (!job) {
        job = extractThumbnail(getLocalObjectPath(asset.objectKey), target, asset.durationSeconds).finally(() => inFlight.delete(asset.id));
        inFlight.set(asset.id, job);
      }
      await job;
    }
    const image = await readFile(target);
    return new Response(new Uint8Array(image), { headers: { "Content-Type": "image/jpeg", "Content-Length": String(image.length), "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return NextResponse.json({ message: "No se pudo preparar la miniatura." }, { status: 404 });
  }
}
