import { clipCandidatesSchema, type ClipCandidate } from "@/lib/clips/select";

/** Normalizes text returned by OpenAI-compatible APIs, including providers that return content parts. */
export function extractTextContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value.flatMap((part) => {
    if (!part || typeof part !== "object") return [];
    const record = part as { type?: unknown; text?: unknown };
    return (record.type === "text" || record.type === undefined) && typeof record.text === "string" ? [record.text] : [];
  }).join("");
}

/** JSON Schema of the clip list, written by hand so it is valid for strict modes (all fields required, no extras). */
export const CLIP_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["clips"],
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start_seconds", "end_seconds", "title", "hook", "reason", "score", "hashtags", "payoff", "teaser_start_seconds", "teaser_end_seconds", "alt_titles", "viral_pattern"],
        properties: {
          start_seconds: { type: "number" },
          end_seconds: { type: "number" },
          title: { type: "string" },
          hook: { type: "string" },
          reason: { type: "string" },
          score: { type: "number" },
          hashtags: { type: "array", items: { type: "string" } },
          payoff: { type: "string" },
          teaser_start_seconds: { type: ["number", "null"] },
          teaser_end_seconds: { type: ["number", "null"] },
          alt_titles: { type: "array", items: { type: "string" } },
          viral_pattern: { type: "string" },
        },
      },
    },
  },
} as const;

export const JSON_ONLY_INSTRUCTION = `Reply with minified JSON on a single line (no indentation), no prose and no code fences, using exactly this shape: {"clips":[{"start_seconds":number,"end_seconds":number,"title":string,"hook":string,"reason":string,"score":number,"hashtags":[string],"payoff":string,"teaser_start_seconds":number|null,"teaser_end_seconds":number|null,"alt_titles":[string],"viral_pattern":string}]}. Keep each reason under 20 words. List the clips from best to worst.`;

/**
 * Recovers the complete clip objects from a reply that was cut off (output token limit).
 * Scans for top-level objects inside the "clips" array and keeps those that are whole and valid.
 */
export function salvageClipCandidates(text: string): ClipCandidate[] {
  const start = text.indexOf("[");
  if (start < 0) return [];
  const item = clipCandidatesSchema.shape.clips.element;
  const found: ClipCandidate[] = [];
  let depth = 0;
  let objectStart = -1;
  let inString = false;
  let escaped = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") { if (depth === 0) objectStart = index; depth += 1; }
    else if (char === "}") {
      depth -= 1;
      if (depth === 0 && objectStart >= 0) {
        try {
          const parsed = item.safeParse(JSON.parse(text.slice(objectStart, index + 1)));
          if (parsed.success) found.push(parsed.data);
        } catch { /* incomplete or malformed object */ }
        objectStart = -1;
      }
    } else if (char === "]" && depth === 0) break;
  }
  return found;
}

/** Extracts and validates the clip list from a model reply, tolerating code fences or text around the JSON. */
export function parseClipCandidates(text: string): ClipCandidate[] | null {
  // Reasoning models may prepend their thinking; only the answer after it is parsed.
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const candidates = [cleaned];
  const objectStart = cleaned.indexOf("{");
  const objectEnd = cleaned.lastIndexOf("}");
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(cleaned.slice(objectStart, objectEnd + 1));
  const arrayStart = cleaned.indexOf("[");
  const arrayEnd = cleaned.lastIndexOf("]");
  if (arrayStart >= 0 && arrayEnd > arrayStart) candidates.push(cleaned.slice(arrayStart, arrayEnd + 1));
  for (const candidate of candidates) {
    let value: unknown;
    try { value = JSON.parse(candidate); }
    catch { continue; }
    const parsed = clipCandidatesSchema.safeParse(Array.isArray(value) ? { clips: value } : value);
    if (parsed.success) return parsed.data.clips;
  }
  // One malformed clip must not discard the others: keep every clip object that is valid on its own.
  const valid = salvageClipCandidates(cleaned);
  return valid.length ? valid : null;
}
