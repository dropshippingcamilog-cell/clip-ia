import { describe, expect, it } from "vitest";
import { parseClipCandidates } from "./json";

const clip = (extra: Record<string, unknown> = {}) => ({ start_seconds: 10, end_seconds: 50, title: "Título", hook: "Gancho", reason: "Motivo", score: 85, hashtags: ["tag"], payoff: "Fin.", ...extra });

describe("respuestas de modelos que no respetan el formato estricto", () => {
  it("acepta el adelanto escrito como texto o como \"null\"", () => {
    const parsed = parseClipCandidates(JSON.stringify({ clips: [clip({ teaser_start_seconds: "30.5", teaser_end_seconds: "33" }), clip({ teaser_start_seconds: "null", teaser_end_seconds: "N/A" })] }))!;
    expect(parsed[0].teaser_start_seconds).toBe(30.5);
    expect(parsed[0].teaser_end_seconds).toBe(33);
    expect(parsed[1].teaser_start_seconds).toBeNull();
  });

  it("acepta los títulos alternativos como un solo texto o mezclados", () => {
    const parsed = parseClipCandidates(JSON.stringify({ clips: [clip({ alt_titles: "Otro título" }), clip({ alt_titles: ["Uno", 3, null] })] }))!;
    expect(parsed[0].alt_titles).toEqual(["Otro título"]);
    expect(parsed[1].alt_titles).toEqual(["Uno"]);
  });

  it("funciona sin los campos nuevos, como antes", () => {
    expect(parseClipCandidates(JSON.stringify({ clips: [clip()] }))).toHaveLength(1);
  });

  it("un clip roto no descarta los demás", () => {
    const parsed = parseClipCandidates(JSON.stringify({ clips: [clip({ title: "Bueno" }), { start_seconds: "diez", title: 5 }, clip({ title: "También bueno" })] }))!;
    expect(parsed.map((item) => item.title)).toEqual(["Bueno", "También bueno"]);
  });
});
