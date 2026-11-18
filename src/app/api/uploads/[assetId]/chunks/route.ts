import { createWriteStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { hasSameOrigin } from "@/lib/http";
import { mediaAssets } from "@/lib/db/schema";
import { getLocalUploadTempPath, getUploadLimit } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const lockRegistry = globalThis as typeof globalThis & { __clipUploadLocks?: Map<string, Promise<void>> };
const uploadLocks = lockRegistry.__clipUploadLocks ??= new Map<string, Promise<void>>();

async function withUploadLock<T>(key: string, work: () => Promise<T>) {
  const previous = uploadLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const lock = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.then(() => lock);
  uploadLocks.set(key, queued);
  await previous;
  try { return await work(); }
  finally {
    release();
    if (uploadLocks.get(key) === queued) uploadLocks.delete(key);
  }
}

async function ownedPendingAsset(request: Request, assetId: string) {
  const session = await getSession(request.headers);
  if (!session) return { response: NextResponse.json({ message: "Inicia sesión para cargar el archivo." }, { status: 401 }) };
  const [asset] = await getDatabase().select().from(mediaAssets).where(and(eq(mediaAssets.id, assetId), eq(mediaAssets.ownerId, session.user.id))).limit(1);
  if (!asset) return { response: NextResponse.json({ message: "No se encontró el archivo." }, { status: 404 }) };
  if (asset.state !== "pending_upload") return { response: NextResponse.json({ message: "Este archivo ya no está esperando una carga." }, { status: 409 }) };
  return { asset };
}

async function currentOffset(path: string) {
  try { return (await stat(path)).size; }
  catch { return 0; }
}

export async function GET(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  // Browsers normally omit `Origin` on same-origin GET requests. This endpoint
  // only reports the authenticated upload offset, so validate a supplied origin
  // while allowing the standard same-origin request without that header.
  if (request.headers.get("origin") && !hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const { assetId } = await params;
    const result = await ownedPendingAsset(request, assetId);
    if (result.response) return result.response;
    const offset = await currentOffset(getLocalUploadTempPath(result.asset.objectKey));
    if (offset > result.asset.sizeBytes) return NextResponse.json({ message: "El archivo temporal supera el tamaño declarado." }, { status: 409 });
    return NextResponse.json({ offset, size: result.asset.sizeBytes }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ message: "No se pudo consultar el avance de la carga." }, { status: 503 });
  }
}

export async function PUT(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const { assetId } = await params;
    const result = await ownedPendingAsset(request, assetId);
    if (result.response) return result.response;
    const asset = result.asset;
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(request.headers.get("content-range") ?? "");
    if (!range || !request.body) return NextResponse.json({ message: "Falta un rango de bytes válido o el cuerpo del fragmento." }, { status: 400 });
    const start = Number(range[1]);
    const end = Number(range[2]);
    const total = Number(range[3]);
    const chunkLength = end - start + 1;
    if (total !== asset.sizeBytes || start < 0 || end < start || end >= total || chunkLength > MAX_CHUNK_BYTES || total > getUploadLimit()) {
      return NextResponse.json({ message: "El fragmento no coincide con el tamaño permitido para este archivo." }, { status: 413 });
    }

    return await withUploadLock(assetId, async () => {
      const temporary = getLocalUploadTempPath(asset.objectKey);
      await mkdir(dirname(temporary), { recursive: true });
      const offset = await currentOffset(temporary);
      if (offset !== start) return NextResponse.json({ message: "La carga cambió de posición; continúa desde el avance confirmado.", offset }, { status: 409, headers: { "Cache-Control": "no-store" } });
      let received = 0;
      const guard = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length;
          if (received > chunkLength) callback(new Error("UPLOAD_CHUNK_TOO_LARGE"));
          else callback(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(request.body as unknown as import("node:stream/web").ReadableStream<Uint8Array>),
        guard,
        createWriteStream(temporary, { flags: start === 0 ? "w" : "r+", start }),
      );
      const newOffset = await currentOffset(temporary);
      if (received !== chunkLength || newOffset !== end + 1) {
        return NextResponse.json({ message: "El fragmento llegó incompleto; se puede continuar desde los bytes recibidos.", offset: newOffset }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json({ offset: newOffset, size: total }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "UPLOAD_CHUNK_TOO_LARGE";
    return NextResponse.json({ message: tooLarge ? "El fragmento supera el tamaño permitido." : "No se pudo guardar el fragmento. Puedes reanudar la carga." }, { status: tooLarge ? 413 : 503 });
  }
}
