// Link import is limited to well-known video platforms. This keeps the downloader away from internal
// addresses (SSRF) and arbitrary sites; the host must match one of these domains or a subdomain of it.

export const IMPORT_PLATFORMS: Array<{ label: string; domains: string[] }> = [
  { label: "YouTube", domains: ["youtube.com", "youtu.be"] },
  { label: "Facebook", domains: ["facebook.com", "fb.watch", "fb.com"] },
  { label: "Instagram", domains: ["instagram.com"] },
  { label: "TikTok", domains: ["tiktok.com"] },
  { label: "X (Twitter)", domains: ["x.com", "twitter.com"] },
  { label: "Vimeo", domains: ["vimeo.com"] },
  { label: "Twitch", domains: ["twitch.tv"] },
  { label: "Kick", domains: ["kick.com"] },
  { label: "Dailymotion", domains: ["dailymotion.com", "dai.ly"] },
  { label: "Rumble", domains: ["rumble.com"] },
  { label: "LinkedIn", domains: ["linkedin.com"] },
  { label: "Reddit", domains: ["reddit.com", "v.redd.it"] },
  { label: "Loom", domains: ["loom.com"] },
  { label: "Streamable", domains: ["streamable.com"] },
];

export type ImportTarget = { url: string; platform: string };

export function normalizeImportUrl(input: string): ImportTarget | null {
  const raw = input.trim();
  if (!raw || raw.length > 2000) return null;
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); }
  catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  url.protocol = "https:";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const platform = IMPORT_PLATFORMS.find((item) => item.domains.some((domain) => host === domain || host.endsWith(`.${domain}`)));
  if (!platform) return null;
  url.hash = "";
  return { url: url.toString(), platform: platform.label };
}

// Query parameters that only track where a link was shared from (or a start time); they do not change the video.
const TRACKING_PARAMS = /^(si|feature|pp|t|start|utm_.*|fbclid|gclid|igsh|igshid|mibextid|rdid|share_url|s|ref|ref_src|ref_url|is_from_webapp|sender_device|_r|_t)$/i;

/**
 * A key that is the same for every link to one video, so a video imported before is reused instead of downloaded
 * again: "youtu.be/ID?si=…", "youtube.com/watch?v=ID&t=30" and "youtube.com/shorts/ID" all give "youtube:ID".
 */
export function importMatchKey(input: string) {
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/^(www|m|mobile|music)\./, "");
  if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) {
    const id = host === "youtu.be" ? url.pathname.split("/")[1] : url.searchParams.get("v") ?? url.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/)?.[1];
    if (id && /^[\w-]{6,20}$/.test(id)) return `youtube:${id}`;
  }
  const kept = [...url.searchParams.entries()].filter(([name]) => !TRACKING_PARAMS.test(name)).sort(([a], [b]) => a.localeCompare(b));
  const query = new URLSearchParams(kept).toString();
  return `${host}${url.pathname.replace(/\/+$/, "")}${query ? `?${query}` : ""}`;
}

export const MAX_COOKIES_FILE_BYTES = 2 * 1024 * 1024;
export type ParsedCookies = { content: string; count: number; domains: string[] };

/**
 * Validates a Netscape cookies.txt export and keeps only cookies for the import platforms. Everything else
 * (google.com, banks, mail…) is dropped on purpose: YouTube only needs its own cookies, and fewer secrets are stored.
 */
export function parseCookiesFile(text: string): ParsedCookies | { error: string } {
  if (!text.trim()) return { error: "El archivo de cookies está vacío." };
  if (text.length > MAX_COOKIES_FILE_BYTES) return { error: "El archivo de cookies es demasiado grande (máximo 2 MB)." };
  if (/^\s*[[{]/.test(text)) return { error: "Ese archivo está en formato JSON. Expórtalo en formato Netscape (cookies.txt)." };
  const allowed = IMPORT_PLATFORMS.flatMap((platform) => platform.domains);
  const kept: string[] = [];
  const domains = new Set<string>();
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    // Not trimmed: a cookie with an empty value ends in a tab that is part of its seven fields.
    const line = raw;
    if (!line.trim()) continue;
    const httpOnly = line.startsWith("#HttpOnly_");
    if (line.startsWith("#") && !httpOnly) continue;
    const fields = line.split("\t");
    if (fields.length !== 7) continue;
    const domain = fields[0].replace(/^#HttpOnly_/, "").replace(/^\./, "").toLowerCase();
    const platform = allowed.find((item) => domain === item || domain.endsWith(`.${item}`));
    if (!platform) continue;
    kept.push(line);
    domains.add(platform);
  }
  if (!kept.length) return { error: "No se encontraron cookies de YouTube ni de otras plataformas admitidas. Exporta el archivo en formato Netscape (cookies.txt) con la sesión iniciada." };
  return { content: `# Netscape HTTP Cookie File\n${kept.join("\n")}\n`, count: kept.length, domains: [...domains].sort() };
}
