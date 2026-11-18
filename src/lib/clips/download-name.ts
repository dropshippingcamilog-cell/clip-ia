/** The file name a downloaded clip gets: its title without symbols, with "-con-portada" when the cover is appended. */
export function clipFileName(title: string, withCover = false) {
  const base = title.normalize("NFKD").replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/\s+/g, "-").slice(0, 60);
  return `${base || "clip"}${withCover ? "-con-portada" : ""}.mp4`;
}
