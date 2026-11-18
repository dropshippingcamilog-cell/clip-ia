import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { fileTypeFromFile } from "file-type";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { mediaAssets } from "@/lib/db/schema";
import { parseRange } from "@/lib/range";
import { getLocalObjectPath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function contentDisposition(name: string) {
  const safe = name.replace(/[\r\n\u0000-\u001f\u007f]/g, "_");
  return `attachment; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para descargar este archivo." }, { status: 401 });
    const { assetId } = await params;
    const [asset] = await getDatabase().select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).limit(1);
    if (!asset || asset.ownerId !== session.user.id) return NextResponse.json({ message: "No se encontró el archivo." }, { status: 404 });
    if (asset.state !== "uploaded") return NextResponse.json({ message: "El archivo todavía no está disponible." }, { status: 409 });

    const inline = new URL(request.url).searchParams.get("preview") === "1";
    const headers = {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": inline ? "inline" : contentDisposition(asset.originalName),
    };
    const localPath = getLocalObjectPath(asset.objectKey);
    const detected = await fileTypeFromFile(localPath);
    if (!detected) return NextResponse.json({ message: "El contenido del archivo no es válido." }, { status: 415 });
    const { size } = await stat(localPath);
    const rangeHeaders = { ...headers, "Content-Type": detected.mime, "Accept-Ranges": "bytes" };
    const range = parseRange(request.headers.get("range"), size);
    if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...rangeHeaders, "Content-Range": `bytes */${size}` } });
    if (range) {
      const stream = Readable.toWeb(createReadStream(localPath, { start: range.start, end: range.end })) as ReadableStream<Uint8Array>;
      return new Response(stream, { status: 206, headers: { ...rangeHeaders, "Content-Range": `bytes ${range.start}-${range.end}/${size}`, "Content-Length": String(range.end - range.start + 1) } });
    }
    const stream = Readable.toWeb(createReadStream(localPath)) as ReadableStream<Uint8Array>;
    return new Response(stream, { headers: { ...rangeHeaders, "Content-Length": String(size) } });
  } catch {
    return NextResponse.json({ message: "No fue posible descargar el archivo." }, { status: 503 });
  }
}
