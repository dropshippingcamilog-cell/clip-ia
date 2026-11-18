import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clipRenderVersions, clips } from "@/lib/db/schema";
import { parseRange } from "@/lib/range";
import { getLocalObjectPath } from "@/lib/storage";
import { makeCoverAppendedExport } from "@/lib/video/append-cover";
import { clipFileName as fileName } from "@/lib/clips/download-name";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para ver este clip." }, { status: 401 });
    const { clipId } = await params;
    const [clip] = await getDatabase().select().from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    const versionId = new URL(request.url).searchParams.get("version");
    if (versionId) {
      const [version] = await getDatabase().select({ objectKey: clipRenderVersions.objectKey }).from(clipRenderVersions)
        .where(and(eq(clipRenderVersions.id, versionId), eq(clipRenderVersions.clipId, clipId), eq(clipRenderVersions.ownerId, session.user.id))).limit(1);
      if (!version) return NextResponse.json({ message: "No se encontró esa versión." }, { status: 404 });
      clip.renderObjectKey = version.objectKey;
      clip.renderState = "completed";
    }
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (clip.renderState !== "completed" || !clip.renderObjectKey) return NextResponse.json({ message: "El clip todavía no está renderizado." }, { status: 409 });

    const url = new URL(request.url);
    const disposition = url.searchParams.get("download") === "1" ? "attachment" : "inline";
    const appendCover = url.searchParams.get("appendCover") === "1";
    if (appendCover && disposition !== "attachment") return NextResponse.json({ message: "La portada se añade solo al archivo descargado." }, { status: 400 });
    if (appendCover && (clip.thumbnailState !== "completed" || !clip.thumbnailObjectKey)) {
      return NextResponse.json({ message: "Espera a que la miniatura termine de crearse para añadirla al video." }, { status: 409 });
    }
    const name = fileName(clip.title, appendCover);
    const path = getLocalObjectPath(clip.renderObjectKey);
    if (appendCover && clip.thumbnailObjectKey) {
      const exported = await makeCoverAppendedExport(path, getLocalObjectPath(clip.thumbnailObjectKey));
      try {
        const { size } = await stat(exported.path);
        const stream = createReadStream(exported.path);
        const cleanup = () => { void exported.cleanup().catch(() => undefined); };
        stream.once("close", cleanup);
        stream.once("error", cleanup);
        return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": String(size),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          },
        });
      } catch (error) {
        await exported.cleanup().catch(() => undefined);
        throw error;
      }
    }
    const { size } = await stat(path);
    const headers: Record<string, string> = {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
    };
    const range = parseRange(request.headers.get("range"), size);
    if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    if (range) {
      const stream = Readable.toWeb(createReadStream(path, { start: range.start, end: range.end })) as ReadableStream<Uint8Array>;
      return new Response(stream, { status: 206, headers: { ...headers, "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) } });
    }
    const stream = Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>;
    return new Response(stream, { headers: { ...headers, "Content-Length": String(size) } });
  } catch {
    return NextResponse.json({ message: "No fue posible abrir el clip." }, { status: 503 });
  }
}
