import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { transcripts } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function timestamp(seconds: number, decimal: "," | ".") {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00:00,000";
  const ms = Math.round(seconds * 1000);
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const wholeSeconds = Math.floor((ms % 60_000) / 1000);
  const fraction = ms % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")}${decimal}${String(fraction).padStart(3, "0")}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ jobId: string }> }) {
  try {
    const session = await getSession(request.headers);
    if (!session) return NextResponse.json({ message: "Inicia sesión para exportar esta transcripción." }, { status: 401 });
    const { jobId } = await params;
    const format = new URL(request.url).searchParams.get("format") ?? "txt";
    if (format !== "txt" && format !== "srt" && format !== "vtt") return NextResponse.json({ message: "Formato de exportación no admitido." }, { status: 400 });
    const [transcript] = await getDatabase().select().from(transcripts).where(and(eq(transcripts.jobId, jobId), eq(transcripts.ownerId, session.user.id))).limit(1);
    if (!transcript) return NextResponse.json({ message: "No se encontró una transcripción para esta tarea." }, { status: 404 });

    let body = transcript.text;
    let contentType = "text/plain; charset=utf-8";
    if (format !== "txt") {
      const segments = transcript.timedSegments ?? [];
      if (!segments.length) return NextResponse.json({ message: "El proveedor no devolvió marcas de tiempo para este material." }, { status: 409 });
      const lines = segments.map((segment, index) => {
        const start = timestamp(segment.start, format === "srt" ? "," : ".");
        const end = timestamp(segment.end, format === "srt" ? "," : ".");
        const text = segment.speaker ? `[${segment.speaker}] ${segment.text}` : segment.text;
        return `${format === "srt" ? `${index + 1}\n` : ""}${start} --> ${end}\n${text}`;
      });
      body = `${format === "vtt" ? "WEBVTT\n\n" : ""}${lines.join("\n\n")}\n`;
      contentType = format === "srt" ? "application/x-subrip; charset=utf-8" : "text/vtt; charset=utf-8";
    }
    return new Response(body, {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="transcript-${transcript.jobId}.${format}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ message: "No fue posible exportar la transcripción." }, { status: 503 });
  }
}
