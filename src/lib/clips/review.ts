import { z } from "zod";

export const CLIP_REVIEW_STATUSES = ["pending", "approved", "discarded"] as const;
export type ClipReviewStatus = (typeof CLIP_REVIEW_STATUSES)[number];

export const CLIP_REVIEW_LABELS: Record<ClipReviewStatus, string> = {
  pending: "Por revisar",
  approved: "Aprobado",
  discarded: "Descartado",
};

export const clipReviewSchema = z.object({ status: z.enum(CLIP_REVIEW_STATUSES) }).strict();

export const projectTagsSchema = z.array(z.string().trim().min(1).max(24))
  .max(12)
  .transform((tags) => [...new Set(tags.map((tag) => tag.replace(/^#/, "").trim()).filter(Boolean))].slice(0, 12));

export function matchesClipReviewFilters<T extends {
  title: string;
  renderState: string;
  reviewStatus?: string;
  renderOptions?: { layout?: string | null; contentMode?: string | null } | null;
}>(clip: T, filters: { query?: string; review?: string; mode?: string; render?: string }) {
  const query = filters.query?.trim().toLocaleLowerCase("es") ?? "";
  if (query && !`${clip.title}`.toLocaleLowerCase("es").includes(query)) return false;
  if (filters.review && filters.review !== "all" && (clip.reviewStatus ?? "pending") !== filters.review) return false;
  if (filters.render && filters.render !== "all" && clip.renderState !== filters.render) return false;
  if (filters.mode && filters.mode !== "all") {
    const mode = clip.renderOptions?.contentMode === "music" || clip.renderOptions?.contentMode === "hook" || clip.renderOptions?.contentMode === "humor" || clip.renderOptions?.contentMode === "king_league_italy"
      ? clip.renderOptions.contentMode
      : clip.renderOptions?.layout ?? "pending";
    if (mode !== filters.mode) return false;
  }
  return true;
}
