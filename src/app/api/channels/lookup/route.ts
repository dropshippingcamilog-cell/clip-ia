import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { hasSameOrigin, noStore } from "@/lib/http";
import { channelAvatar, isChannelLink, type ChannelThumbnail } from "@/lib/channels";
import { run } from "@/lib/video/ffmpeg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Looks up the name and picture of a channel from its link (free, with yt-dlp), to fill the channel form. */
export async function POST(request: Request) {
  if (!hasSameOrigin(request)) return NextResponse.json({ message: "Origen de solicitud no permitido." }, { status: 403 });
  const session = await getSession(request.headers).catch(() => null);
  if (!session) return NextResponse.json({ message: "Inicia sesión para buscar canales." }, { status: 401 });
  const parsed = z.object({ url: z.string().trim().url().max(300) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success || !isChannelLink(parsed.data.url)) return NextResponse.json({ message: "Pega el enlace del canal (YouTube, Kick, TikTok, Instagram o Twitch)." }, { status: 400 });
  try {
    const { stdout } = await run(process.env.YTDLP_PATH || "yt-dlp", [
      "--ignore-config", "--no-warnings", "--force-ipv4", "--compat-options", "no-certifi",
      "--js-runtimes", `node:${process.execPath}`,
      "--flat-playlist", "--playlist-items", "0", "--dump-single-json", "--", parsed.data.url,
    ], { tool: "yt-dlp", timeoutMs: 45_000 });
    const info = JSON.parse(stdout) as { channel?: string; uploader?: string; title?: string; thumbnails?: ChannelThumbnail[] };
    const name = (info.channel || info.uploader || info.title || "").replace(/\s+-\s+(Videos|Videos?|Home|Inicio)$/i, "").trim().slice(0, 60);
    const avatarUrl = channelAvatar(info.thumbnails ?? []);
    if (!name && !avatarUrl) return NextResponse.json({ message: "No se encontró información de ese canal." }, { status: 404 });
    return NextResponse.json({ name, avatarUrl }, { headers: noStore });
  } catch {
    return NextResponse.json({ message: "No se pudo leer ese canal. Puedes escribir el nombre y subir el logo a mano." }, { status: 502 });
  }
}
