import { Readable } from "node:stream";
import { and, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips } from "@/lib/db/schema";
import { getLocalObjectPath } from "@/lib/storage";
import { makeCoverAppendedExport } from "@/lib/video/append-cover";
import { clipFileName } from "@/lib/clips/download-name";
import { uniqueNames, zipChunks, type ZipEntry } from "@/lib/zip-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CLIPS = 200;

/**
 * Every rendered clip of the list in one ZIP, each with its cover appended when it has one (as "Descargar MP4 con
 * portada" does one by one). The download starts at once: each clip is prepared only when the archive reaches it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para descargar los clips." }, { status: 401 });
    const { assetId } = await params;
    const url = new URL(request.url);
    const ids = [...new Set((url.searchParams.get("ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
    if (!ids.length || ids.length > MAX_CLIPS || !ids.every((id) => UUID.test(id))) return NextResponse.json({ message: "Lista de clips no válida." }, { status: 400 });
    const withCover = url.searchParams.get("cover") === "1";

    const rows = await getDatabase().select({ id: clips.id, title: clips.title, renderState: clips.renderState, renderObjectKey: clips.renderObjectKey, thumbnailState: clips.thumbnailState, thumbnailObjectKey: clips.thumbnailObjectKey })
      .from(clips).where(and(eq(clips.assetId, assetId), eq(clips.ownerId, session.user.id), inArray(clips.id, ids)));
    // Same order as the list on screen; clips that are not rendered yet are left out.
    const ready = ids.map((id) => rows.find((row) => row.id === id)).filter((row) => row?.renderState === "completed" && row.renderObjectKey) as Array<(typeof rows)[number] & { renderObjectKey: string }>;
    if (!ready.length) return NextResponse.json({ message: "Ninguno de esos clips está renderizado todavía." }, { status: 409 });

    const covered = ready.map((clip) => withCover && clip.thumbnailState === "completed" && Boolean(clip.thumbnailObjectKey));
    const names = uniqueNames(ready.map((clip, index) => clipFileName(clip.title, covered[index])));
    const entries: ZipEntry[] = ready.map((clip, index) => ({
      name: names[index],
      open: async () => {
        const video = getLocalObjectPath(clip.renderObjectKey);
        if (!covered[index] || !clip.thumbnailObjectKey) return { path: video };
        try {
          return await makeCoverAppendedExport(video, getLocalObjectPath(clip.thumbnailObjectKey));
        } catch (error) {
          // One cover that fails should not cost the whole archive: that clip goes without it.
          console.warn(`Could not append the cover to clip ${clip.id}; adding it without the cover`, error);
          return { path: video };
        }
      },
    }));

    const stream = Readable.toWeb(Readable.from(zipChunks(entries))) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      headers: {
        "Content-Type": "application/zip",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(withCover ? "clips-con-portada.zip" : "clips.zip")}`,
      },
    });
  } catch {
    return NextResponse.json({ message: "No fue posible preparar la descarga." }, { status: 503 });
  }
}
