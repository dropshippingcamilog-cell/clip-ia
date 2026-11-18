import { readFile } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { clips } from "@/lib/db/schema";
import { hasSameOrigin, noStore } from "@/lib/http";
import { getJobQueue, THUMBNAIL_QUEUE } from "@/lib/queue";
import { getLocalObjectPath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fileName(title: string) {
  const base = title.normalize("NFKD").replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/\s+/g, "-").slice(0, 60);
  return `${base || "clip"}-miniatura.jpg`;
}

/** The clip's cover image, inline or as a download (?download=1). */
export async function GET(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const { clipId } = await params;
    const [clip] = await getDatabase().select({ title: clips.title, state: clips.thumbnailState, key: clips.thumbnailObjectKey }).from(clips).where(and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id))).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (!clip.key) return NextResponse.json({ message: "Este clip todavía no tiene miniatura." }, { status: 409 });

    const disposition = new URL(request.url).searchParams.get("download") === "1" ? "attachment" : "inline";
    const name = fileName(clip.title);
    const image = await readFile(getLocalObjectPath(clip.key));
    return new Response(new Uint8Array(image), {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(image.length),
        // The page adds ?v=<variant>, so a new cover never shows a cached old one.
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
      },
    });
  } catch {
    return NextResponse.json({ message: "No fue posible abrir la miniatura." }, { status: 503 });
  }
}

/** Makes the clip's cover, or a different one (new text, another moment and colour) when it already has one. */
export async function POST(request: Request, { params }: { params: Promise<{ clipId: string }> }) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión." }, { status: 401 });
    const { clipId } = await params;
    // «Otra sin flecha»: the body may say arrow: false; no body is the usual request.
    const body = await request.json().catch(() => null) as { arrow?: unknown } | null;
    const arrow = body?.arrow === false ? false : undefined;
    const db = getDatabase();
    const owned = and(eq(clips.id, clipId), eq(clips.ownerId, session.user.id));
    const [clip] = await db.select({ id: clips.id, ownerId: clips.ownerId, state: clips.thumbnailState, text: clips.thumbnailText }).from(clips).where(owned).limit(1);
    if (!clip) return NextResponse.json({ message: "No se encontró el clip." }, { status: 404 });
    if (clip.state === "queued" || clip.state === "running") return NextResponse.json({ ok: true, state: clip.state }, { status: 202, headers: noStore });
    // A clip that already had a cover (or a failed try with text) gets a new text and another moment. The saved text
    // is cleared here, so whichever queued job makes the cover writes a new one; the old text goes along to avoid it.
    const fresh = clip.state === "completed" || Boolean(clip.text);
    await db.update(clips).set({ thumbnailState: "queued", thumbnailErrorMessage: null, ...(fresh ? { thumbnailText: null } : {}), updatedAt: new Date() }).where(owned);
    const queue = await getJobQueue();
    await queue.send(THUMBNAIL_QUEUE, { clipId: clip.id, ownerId: clip.ownerId, fresh, avoid: clip.text, ...(arrow === false ? { arrow } : {}) }, { singletonKey: `cover:${clip.id}` });
    return NextResponse.json({ ok: true, state: "queued" }, { status: 202, headers: noStore });
  } catch (error) {
    console.error("Cover request failed", { error: error instanceof Error ? error.message : String(error) });
    return NextResponse.json({ message: "No se pudo pedir la miniatura. Revisa que Clip IA esté funcionando." }, { status: 503 });
  }
}
