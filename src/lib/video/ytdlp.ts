import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { run, VideoProcessingError } from "@/lib/video/ffmpeg";
import { parseHeatmap, type HeatSegment } from "@/lib/clips/replay-heatmap";
import { commentMoments, type CommentMoment } from "@/lib/clips/comment-moments";

const binary = () => process.env.YTDLP_PATH || "yt-dlp";
const isYouTube = (url: string) => /^https?:\/\/([a-z0-9-]+\.)*(youtube\.com|youtu\.be)(\/|$)/i.test(url);

export function buildYtDlpArgs(options: { url: string; maxBytes: number; ffmpegPath: string; nodePath: string; forceIpv4?: boolean; cookiesPath?: string | null }) {
  const ffmpegLocation = /[\\/]/.test(options.ffmpegPath) ? dirname(options.ffmpegPath) : null;
  return [
    "--ignore-config", "--no-playlist", "--no-color", "--newline", "--restrict-filenames",
    // Networks with broken IPv6 make each request wait for a long timeout before falling back.
    ...(options.forceIpv4 === false ? [] : ["--force-ipv4"]),
    // Trust the Windows certificate store instead of yt-dlp's own bundle: networks that inspect HTTPS (company
    // proxies, antivirus) sign with a root that only Windows knows, and a failed handshake ends in a bot check.
    "--compat-options", "no-certifi",
    // Best quality up to 1080p is plenty for 1080x1920 clips and keeps downloads reasonable.
    "-f", "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
    // Among those, prefer H.264: YouTube serves AV1 by default and FFmpeg's software AV1 decoder reads it about
    // 3.5× slower, which slows every analysis and render. Same resolution and fps; the file is about twice as big.
    // Only a preference: a site without H.264 still gives its best format (the import then converts AV1 once).
    "-S", "res:1080,vcodec:h264,acodec:m4a",
    "--merge-output-format", "mp4",
    // No size limit when maxBytes is not finite (MAX_UPLOAD_BYTES=0); live streams have no end, so they are never taken.
    ...(Number.isFinite(options.maxBytes) ? ["--max-filesize", String(options.maxBytes)] : []),
    "--match-filters", "!is_live",
    "--write-info-json",
    // YouTube comments that cite a minute ("3:45 jajaja") point at the moments viewers liked (lib/clips/comment-moments).
    // Only the top comments, to keep the import quick. Off with CLIPS_YT_COMMENTS=false.
    ...(isYouTube(options.url) && process.env.CLIPS_YT_COMMENTS !== "false" ? ["--write-comments", "--extractor-args", "youtube:max_comments=300,all,30,0;comment_sort=top"] : []),
    // YouTube needs a JavaScript runtime; reuse the Node.js that runs the worker.
    "--js-runtimes", `node:${options.nodePath}`,
    ...(ffmpegLocation ? ["--ffmpeg-location", ffmpegLocation] : []),
    // A signed-in browser session (set in Administración) gets past "confirm you're not a bot" checks.
    ...(options.cookiesPath ? ["--cookies", options.cookiesPath] : []),
    "-o", "source.%(ext)s",
    "--", options.url,
  ];
}

export function parseDownloadProgress(line: string) {
  const match = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
  return match ? Math.min(100, Number(match[1])) : null;
}

/** yt-dlp could not turn a server name into an address: the DNS of the network (the router's, usually) failed. */
export function isNameResolutionFailure(detail: string) {
  return /getaddrinfo failed|Failed to resolve|Temporary failure in name resolution|Name or service not known|nodename nor servname|\[Errno 1100[14]\]/i.test(detail);
}

/** Turns yt-dlp's stderr into a message the user can act on. */
export function describeYtDlpFailure(detail: string, usedCookies = false) {
  if (/Unsupported URL/i.test(detail)) return "Esa página no contiene un video que se pueda importar.";
  if (isNameResolutionFailure(detail)) return "Tu red no pudo encontrar el servidor del video (falla del DNS). Se reintenta solo; si sigue fallando, prueba otra red o cambia el DNS de tu conexión.";
  // YouTube's anti-bot check affects every video from the network, not just this one.
  if (/not a bot|confirm you.?re not a bot/i.test(detail)) {
    return usedCookies
      ? "YouTube sigue pidiendo verificar que no eres un bot: las cookies guardadas parecen vencidas o de una sesión cerrada. Expórtalas de nuevo en Administración."
      : "YouTube está bloqueando las descargas desde tu red (pide verificar que no eres un bot). Espera unas horas, usa otra red o carga cookies de YouTube en Administración.";
  }
  if (/No space left|ENOSPC|not enough (disk )?space|disk full/i.test(detail)) return "No hay espacio en el disco para descargar el video. Libera espacio y vuelve a importarlo.";
  if (/Private video|private/i.test(detail)) return "El video es privado; no se puede importar.";
  if (/\bage\b|age-restricted|inappropriate/i.test(detail)) return "El video tiene restricción de edad; carga cookies de una cuenta mayor de edad en Administración para importarlo.";
  if (/login required|Sign in|cookies|requires authentication|logged-in/i.test(detail)) return "La plataforma exige iniciar sesión para ver este video; carga cookies de esa plataforma en Administración.";
  if (/not available|unavailable|removed|does not exist|404/i.test(detail)) return "El video no está disponible o fue eliminado.";
  if (/geo|country/i.test(detail)) return "El video no está disponible desde tu país.";
  if (/HTTP Error 429|Too Many Requests|rate/i.test(detail)) return "La plataforma limitó las descargas temporalmente; intenta más tarde.";
  return "No se pudo descargar el video desde el enlace.";
}

export async function downloadFromUrl(options: { url: string; workDirectory: string; maxBytes: number; ffmpegPath: string; cookiesPath?: string | null; onProgress?: (percent: number) => void }) {
  let last = -1;
  const attempt = (forceIpv4: boolean) => run(binary(), buildYtDlpArgs({ url: options.url, maxBytes: options.maxBytes, ffmpegPath: options.ffmpegPath, nodePath: process.execPath, forceIpv4, cookiesPath: options.cookiesPath }), {
    cwd: options.workDirectory,
    timeoutMs: 6 * 60 * 60 * 1000,
    tool: "yt-dlp",
    onStdout: (chunk) => {
      for (const line of chunk.split(/\r?\n/)) {
        const percent = parseDownloadProgress(line);
        if (percent !== null && percent - last >= 2) { last = percent; options.onProgress?.(percent); }
      }
    },
  });
  try {
    const forceIpv4 = process.env.YTDLP_FORCE_IPV4 !== "false";
    try {
      await attempt(forceIpv4);
    } catch (error) {
      // With IPv4 forced, a network whose DNS fails the IPv4 lookup of a video server (and answers only the IPv6 one) leaves
      // yt-dlp with no way in. A second try lets the system choose; yt-dlp resumes what it already downloaded.
      if (!forceIpv4 || !(error instanceof VideoProcessingError) || error.code !== "yt-dlp_process_failed" || !isNameResolutionFailure(error.detail ?? "")) throw error;
      console.warn("yt-dlp could not resolve a server name with IPv4 forced; trying once more without forcing it");
      await attempt(false);
    }
  } catch (error) {
    if (error instanceof VideoProcessingError && error.code === "yt-dlp_not_installed") throw new VideoProcessingError("La importación desde enlaces requiere yt-dlp; revisa YTDLP_PATH.", "ytdlp_not_installed");
    if (error instanceof VideoProcessingError && error.code === "yt-dlp_process_failed") throw new VideoProcessingError(describeYtDlpFailure(error.detail ?? "", Boolean(options.cookiesPath)), /not a bot/i.test(error.detail ?? "") ? "import_bot_check" : "import_failed", /429|Too Many|timed out|Connection/i.test(error.detail ?? ""), error.detail);
    throw error;
  }
  const names = await readdir(options.workDirectory);
  const media = names.find((name) => /^source\.(mp4|webm|mkv|mov|m4a|mp3)$/i.test(name));
  if (!media) {
    // yt-dlp exits successfully but skips the download when a filter (size, live) rejects the video.
    throw new VideoProcessingError(`El video no se descargó: ${Number.isFinite(options.maxBytes) ? "puede superar el tamaño máximo o " : "puede "}ser una transmisión en vivo.`, "import_filtered");
  }
  let title: string | null = null;
  // "Most replayed" graph of YouTube videos with enough views: real audience data for the clip search (see lib/clips/replay-heatmap).
  let heatmap: HeatSegment[] = [];
  let comments: CommentMoment[] = [];
  try {
    const info = JSON.parse(await readFile(join(options.workDirectory, "source.info.json"), "utf8")) as { title?: unknown; heatmap?: unknown; comments?: unknown; duration?: unknown };
    if (typeof info.title === "string") title = info.title.trim().slice(0, 200) || null;
    heatmap = parseHeatmap(info.heatmap);
    if (Array.isArray(info.comments)) comments = commentMoments(info.comments, typeof info.duration === "number" ? info.duration : null);
  } catch { /* the title, the graph and the comments are optional */ }
  return { path: join(options.workDirectory, media), title, heatmap, comments };
}
