import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { rename, stat, unlink } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { fileTypeFromFile } from "file-type";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { hasSameOrigin } from "@/lib/http";
import { mediaAssets } from "@/lib/db/schema";
import { ALLOWED_MEDIA_TYPES, getLocalObjectPath, getLocalUploadTempPath, uploadExists } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ assetId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para confirmar la carga." }, { status: 401 });
    const { assetId } = await params;
    const [asset] = await getDatabase().select().from(mediaAssets).where(eq(mediaAssets.id, assetId)).limit(1);
    if (!asset || asset.ownerId !== session.user.id) return NextResponse.json({ message: "No se encontró el archivo." }, { status: 404 });
    if (asset.state === "uploaded") return NextResponse.json({ asset: { id: asset.id, state: asset.state } });
    if (asset.state === "pending_upload") {
      const temporary = getLocalUploadTempPath(asset.objectKey);
      const partialSize = await stat(temporary).then((result) => result.size).catch(() => 0);
      if (partialSize > 0 && partialSize !== asset.sizeBytes) {
        return NextResponse.json({ message: "La carga quedó incompleta; puedes continuar desde los bytes recibidos.", offset: partialSize }, { status: 409, headers: { "Cache-Control": "no-store" } });
      }
      if (partialSize === asset.sizeBytes) {
        const detected = await fileTypeFromFile(temporary);
        if (!detected || !ALLOWED_MEDIA_TYPES.has(detected.mime)) {
          await unlink(temporary).catch(() => undefined);
          await getDatabase().update(mediaAssets).set({ state: "failed", uploadSessionKey: null }).where(eq(mediaAssets.id, asset.id));
          return NextResponse.json({ message: "El contenido real del archivo no coincide con un formato admitido." }, { status: 415 });
        }
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(temporary)) hash.update(chunk as Buffer);
        await rename(temporary, getLocalObjectPath(asset.objectKey));
        const [updated] = await getDatabase().update(mediaAssets).set({ state: "uploaded", mediaType: detected.mime, sha256: hash.digest("hex"), uploadSessionKey: null }).where(eq(mediaAssets.id, asset.id)).returning({ id: mediaAssets.id, state: mediaAssets.state });
        return NextResponse.json({ asset: updated }, { headers: { "Cache-Control": "no-store" } });
      }
    }
    if (asset.state !== "pending_upload") return NextResponse.json({ message: "El archivo no se encuentra en estado de carga." }, { status: 409 });
    if (!await uploadExists(asset.objectKey, asset.sizeBytes)) return NextResponse.json({ message: "No se encontró un archivo completo en el almacenamiento." }, { status: 409 });
    const [updated] = await getDatabase().update(mediaAssets).set({ state: "uploaded" }).where(eq(mediaAssets.id, asset.id)).returning({ id: mediaAssets.id, state: mediaAssets.state });
    return NextResponse.json({ asset: updated }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ code: "UPLOAD_CONFIRMATION_FAILED", message: "No fue posible confirmar el archivo en el almacenamiento." }, { status: 503 });
  }
}
