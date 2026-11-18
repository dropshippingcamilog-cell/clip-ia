import { describe, expect, it } from "vitest";
import { buildMemeEditorPrompt, buildMemePrompt, copiesAnExample, editMemeDraft, FOOTAGE_PAYOFF, HUMAN_VOICE_RULES, LITERAL_VS_RELATABLE, MEME_EXAMPLES, parseMemeReply, writeMemeText } from "./meme-text";
import { MEME_FORMATS } from "../clips/humor";

const draftOptions = [
  { format: "when_me", setup: "Cuando mi mamá dice que ya vamos a salir", punch: "Tres horas después:", punch_at_seconds: 3 },
  { format: "nobody_me", setup: "Nadie:", punch: "Yo bailando en la sala:", punch_at_seconds: 2.5 },
  { format: "single_line", setup: "Eso era un ensayo, supongo", punch: null },
];
const baseInfo = { language: "es", seconds: 10, level: "soft" as const };

const reply = (options: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ summary: "Una persona baila en la sala.", title: "Baila en la sala", options, best: 1, ...extra });

describe("parseMemeReply", () => {
  it("reads the options, fixes their times and keeps the recommended one", () => {
    const result = parseMemeReply(reply([
      { format: "when_me", setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punch_at_seconds: 3.5 },
      { format: "nobody_me", setup: "Nadie:", punch: "Yo cuando suena mi canción:", punch_at_seconds: 0 },
      { format: "single_line", setup: "Eso no lo dijo mi mamá", punch: null },
    ]), 10);
    expect(result?.options).toHaveLength(3);
    expect(result?.options[0]).toMatchObject({ setup: "Cuando mi mamá me da permiso hasta las 11pm", punch: "Yo a las 3am:", punchAt: 3.5, format: "when_me" });
    expect(result?.options[1].punchAt).toBe(1.2);
    expect(result?.options[2]).toMatchObject({ punch: null, punchAt: null });
    expect(result?.best).toBe(1);
    expect(result?.summary).toBe("Una persona baila en la sala.");
    expect(result?.title).toBe("Baila en la sala");
  });

  it("finds the JSON inside prose or code fences", () => {
    const text = `Claro, aquí va:\n\`\`\`json\n${reply([{ setup: "Mi cara cuando llega el viernes", punch: null }])}\n\`\`\``;
    expect(parseMemeReply(text, 8)?.options[0].setup).toBe("Mi cara cuando llega el viernes");
  });

  it("drops options that cannot be drawn and repeated ones, and moves the recommendation with them", () => {
    const result = parseMemeReply(reply([
      { setup: "x" },
      { setup: "Cuando dicen que ya es tarde", punch: null },
      { setup: "cuando dicen que ya es tarde", punch: null },
      { setup: "a".repeat(200) },
    ], { best: 1 }), 10);
    expect(result?.options).toHaveLength(1);
    expect(result?.best).toBe(0);
  });

  it("is null when nothing usable arrives", () => {
    expect(parseMemeReply("no tengo ideas", 10)).toBeNull();
    expect(parseMemeReply("{broken", 10)).toBeNull();
    expect(parseMemeReply(reply([{ setup: "" }]), 10)).toBeNull();
    expect(parseMemeReply(JSON.stringify({ options: [] }), 10)).toBeNull();
  });

  it("keeps at most three options", () => {
    const options = [1, 2, 3, 4, 5].map((n) => ({ setup: `Opción número ${n} del meme`, punch: null }));
    expect(parseMemeReply(reply(options, { best: 4 }), 10)?.options).toHaveLength(3);
    expect(parseMemeReply(reply(options, { best: 4 }), 10)?.best).toBe(2);
  });
});

describe("buildMemePrompt", () => {
  const base = { language: "es", seconds: 12, level: "soft" as const };

  it("asks for the clip's language, three options and the limits of the text", () => {
    const prompt = buildMemePrompt(base);
    expect(prompt).toContain("(es)");
    expect(prompt).toContain("3 different captions");
    expect(prompt).toContain("at most 90 characters");
    expect(prompt).toContain("at most 60 characters");
    expect(prompt).toContain("No images are attached");
  });

  it("tells the model when the frames are attached, and at which seconds", () => {
    expect(buildMemePrompt({ ...base, frameTimes: [1, 4.4, 8] })).toContain("1.0, 4.4, 8.0");
  });

  it("changes the cheekiness with the level, never allowing explicit content", () => {
    const soft = buildMemePrompt(base);
    const medium = buildMemePrompt({ ...base, level: "medium" });
    expect(soft).not.toBe(medium);
    expect(medium).toContain("Cheeky is welcome");
    for (const prompt of [soft, medium]) {
      expect(prompt).toContain("Never write anything sexually explicit");
      expect(prompt).toContain("minor");
    }
  });

  it("rotates the first structure and avoids what sibling clips already use", () => {
    expect(buildMemePrompt({ ...base, style: 0 })).toContain("numbered 1)");
    expect(buildMemePrompt({ ...base, style: 2 })).toContain("numbered 3)");
    expect(buildMemePrompt({ ...base, taken: ["Cuando mi mamá dice no"] })).toContain('"Cuando mi mamá dice no"');
  });

  it("adds what is known about the clip", () => {
    const prompt = buildMemePrompt({ ...base, title: "Baile en la sala", hook: "Mira esto", excerpt: "no puedo parar", sourceTitle: "fiesta.mp4" });
    for (const text of ["Baile en la sala", "Mira esto", "no puedo parar", "fiesta.mp4"]) expect(prompt).toContain(text);
  });
});

describe("writeMemeText", () => {
  it("does not invent a joke when there is nothing to base it on (no picture and no words)", async () => {
    const config = { provider: "openai" as const, model: "gpt-4o-mini", apiKey: "test" };
    await expect(writeMemeText(config, { language: "es", seconds: 10, level: "soft" }, [])).resolves.toBeNull();
    // Frames for a model that cannot see them, and no words either: nothing to go on.
    await expect(writeMemeText({ provider: "openai", model: "gpt-3.5-turbo", apiKey: "test" }, { language: "es", seconds: 10, level: "soft" }, [Buffer.from("x")])).resolves.toBeNull();
  });
});

describe("worked examples in the prompt", () => {
  it("shows an example for every structure and says not to copy them", () => {
    const prompt = buildMemePrompt(baseInfo);
    for (const format of MEME_FORMATS) expect(MEME_EXAMPLES.some((example) => example.startsWith(`${format.split(":")[0]} |`))).toBe(true);
    expect(prompt).toContain(MEME_EXAMPLES[0]);
    expect(prompt).toContain("never copy their words");
  });

  it("teaches that the footage is the punchline: first person, short, usually a setup alone", () => {
    const prompt = buildMemePrompt(baseInfo);
    for (const text of ["punchline", "first person", "setup alone"]) expect(prompt).toContain(text);
    // Most worked examples are a setup alone, like the real memes this mode imitates.
    expect(MEME_EXAMPLES.filter((example) => example.endsWith("| (sin punch)")).length).toBeGreaterThanOrEqual(4);
  });

  it("asks for human, relatable moments in both the writer and the editor prompts", () => {
    expect(HUMAN_VOICE_RULES).toContain("Make it human");
    expect(buildMemePrompt(baseInfo)).toContain(HUMAN_VOICE_RULES);
    const draft = parseMemeReply(reply(draftOptions), 10)!;
    const editor = buildMemeEditorPrompt(baseInfo, draft);
    expect(editor).toContain(HUMAN_VOICE_RULES);
    expect(editor).toContain("(6) human");
  });

  it("forbids literal captions: the caption is an everyday situation, not a description of the footage", () => {
    expect(HUMAN_VOICE_RULES).toContain("Never be literal");
    const writer = buildMemePrompt(baseInfo);
    expect(writer).toContain(HUMAN_VOICE_RULES);
    for (const pair of LITERAL_VS_RELATABLE.split("\n")) expect(writer).toContain(pair);
    expect(writer).toContain("too literal");
    const draft = parseMemeReply(reply(draftOptions), 10)!;
    const editor = buildMemeEditorPrompt(baseInfo, draft);
    expect(editor).toContain(LITERAL_VS_RELATABLE);
    expect(editor).toContain("(7) literal");
  });

  it("only uses examples that fit the length limits", () => {
    for (const example of MEME_EXAMPLES) {
      const [, setup, punch] = example.split(" | ");
      expect(setup.length).toBeLessThanOrEqual(90);
      if (!punch.startsWith("(")) expect(punch.length).toBeLessThanOrEqual(60);
    }
  });
});

describe("captions must pay off with the footage and never copy an example", () => {
  it("flags the worked examples, word for word or lightly reworded", () => {
    expect(copiesAnExample("yo cuando mi mamá dice que la comida ya casi está:")).toBe(true);
    expect(copiesAnExample("Yo cuando mi mamá dice que la comida ya casi está")).toBe(true);
    expect(copiesAnExample("Yo cuando mi mamá dice que la cena ya casi está")).toBe(true);
    // Very short openers like "Nadie:" are shared by every caption of that kind, so only the longer ones count.
    for (const example of MEME_EXAMPLES) {
      const setup = example.split(" | ")[1];
      if (setup.split(/\s+/).length >= 4) expect(copiesAnExample(setup)).toBe(true);
    }
  });

  it("does not flag fresh captions, short ones or empty ones", () => {
    for (const text of ["Cuando mi mamá me da permiso hasta las 11pm", "Yo a las 3am:", "Nadie:", "Eso no lo dijo mi mamá", "Mi cara cuando llega el viernes", "Cuando mi mamá dice que ya vamos a salir", "Yo, una hora después:"]) {
      expect(copiesAnExample(text)).toBe(false);
    }
    expect(copiesAnExample(null)).toBe(false);
    expect(copiesAnExample("")).toBe(false);
  });

  it("drops copied options from a reply and is null when every option is a copy", () => {
    const copy = { format: "when_me", setup: "Yo cuando mi mamá dice que la comida ya casi está:", punch: null };
    const fresh = { format: "single_line", setup: "Eso era un ensayo, supongo", punch: null };
    expect(parseMemeReply(reply([copy, fresh]), 10)?.options.map((option) => option.setup)).toEqual(["Eso era un ensayo, supongo"]);
    expect(parseMemeReply(reply([copy]), 10)).toBeNull();
  });

  it("teaches the payoff and the no-copy rule to both the writer and the editor", () => {
    const writer = buildMemePrompt(baseInfo);
    const editor = buildMemeEditorPrompt(baseInfo, parseMemeReply(reply(draftOptions), 10)!);
    for (const prompt of [writer, editor]) {
      expect(prompt).toContain("Footage payoff examples");
      for (const line of FOOTAGE_PAYOFF.split("\n")) expect(prompt).toContain(line);
    }
    expect(editor).toContain("(8) payoff");
    expect(editor).toContain("(9) copy");
  });
});

describe("buildMemeEditorPrompt", () => {
  const draft = parseMemeReply(reply(draftOptions), 10)!;

  it("hands the editor the draft, the limits and the safety rules", () => {
    const prompt = buildMemeEditorPrompt(baseInfo, draft);
    for (const text of ["Una persona baila en la sala.", "Cuando mi mamá dice que ya vamos a salir", "at most 90 characters", "at most 60 characters", "exactly 3 different captions", "No images are attached", "Never write anything sexually explicit"]) expect(prompt).toContain(text);
  });

  it("judges the draft on framing, brevity and natural first-person voice", () => {
    const prompt = buildMemeEditorPrompt(baseInfo, draft);
    for (const text of ["framing", "first person"]) expect(prompt).toContain(text);
  });

  it("mentions the frames and the captions already used by sibling clips when there are any", () => {
    const prompt = buildMemeEditorPrompt({ ...baseInfo, frameTimes: [1, 4.4, 8], taken: ["Nadie:"] }, draft);
    expect(prompt).toContain("1.0, 4.4, 8.0");
    expect(prompt).not.toContain("No images are attached");
    expect(prompt).toContain('"Nadie:"');
  });
});

describe("editMemeDraft", () => {
  const draft = parseMemeReply(reply(draftOptions), 10)!;

  it("returns the editor's sharper captions, checked against the same limits", async () => {
    const better = reply([
      { format: "when_me", setup: "Cuando dicen cinco minutos", punch: "Yo, una hora después:", punch_at_seconds: 0 },
      { format: "single_line", setup: "a".repeat(200) },
    ], { best: 0, summary: "", title: "" });
    const result = await editMemeDraft(baseInfo, draft, async () => better);
    expect(result.options).toHaveLength(1);
    expect(result.options[0]).toMatchObject({ setup: "Cuando dicen cinco minutos", punchAt: 1.2 });
    expect(result.summary).toBe(draft.summary);
    expect(result.title).toBe(draft.title);
  });

  it("keeps the first draft when the editor answers with prose, nothing, or fails", async () => {
    expect(await editMemeDraft(baseInfo, draft, async () => "me parece bien")).toBe(draft);
    expect(await editMemeDraft(baseInfo, draft, async () => null)).toBe(draft);
    expect(await editMemeDraft(baseInfo, draft, async () => { throw new Error("boom"); })).toBe(draft);
  });
});
