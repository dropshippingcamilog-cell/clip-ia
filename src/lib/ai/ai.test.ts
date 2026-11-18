import { describe, expect, it } from "vitest";
import { filterDeepgramModels, filterGeminiModels, filterGroqModels, filterOpenAiModels, filterOpenRouterModels, isProviderId, modelCost, parameterBillions, parseAiFallbackSelections } from "@/lib/ai/catalog";
import { decryptSecret, encryptSecret, keyHint } from "@/lib/ai/crypto";
import { extractTextContent, parseClipCandidates } from "@/lib/ai/json";
import { mapDiarizedResponse, mapWhisperResponse } from "@/lib/ai/whisper";
import { runConfiguredAiFallback } from "@/lib/ai/fallback";
import { ProviderError } from "@/lib/providers/deepgram";
import { importMatchKey, normalizeImportUrl } from "@/lib/imports";
import { buildYtDlpArgs, describeYtDlpFailure, parseDownloadProgress } from "@/lib/video/ytdlp";

const secret = "x".repeat(48);

describe("provider keys", () => {
  it("encrypts and decrypts, and fails with a different secret", () => {
    const sealed = encryptSecret("sk-test-123456", secret);
    expect(sealed).not.toContain("sk-test");
    expect(decryptSecret(sealed, secret)).toBe("sk-test-123456");
    expect(() => decryptSecret(sealed, "y".repeat(48))).toThrow();
    expect(keyHint("sk-test-123456")).toBe("••••3456");
  });

  it("recognises provider ids", () => {
    expect(isProviderId("openrouter")).toBe(true);
    expect(isProviderId("mistral")).toBe(false);
  });

  it("parses only valid, compatible, unique explicit provider fallbacks", () => {
    expect(parseAiFallbackSelections("clips", "groq:llama-3.3-70b-versatile, openrouter:google/gemma-4-26b-a4b-it:free, groq:llama-3.3-70b-versatile, deepgram:nova-3, invalid"))
      .toEqual([
        { provider: "groq", model: "llama-3.3-70b-versatile" },
        { provider: "openrouter", model: "google/gemma-4-26b-a4b-it:free" },
      ]);
    expect(parseAiFallbackSelections("transcription", "groq:whisper-large-v3, openrouter:model, deepgram:nova-3"))
      .toEqual([{ provider: "groq", model: "whisper-large-v3" }, { provider: "deepgram", model: "nova-3" }]);
  });
});

describe("explicit provider fallback", () => {
  const primary = { provider: "groq", model: "main", apiKey: "primary", source: "panel" as const };
  const backup = { provider: "openrouter", model: "backup", apiKey: "backup", source: "env" as const };

  it("switches to the next configured model after a retryable provider failure", async () => {
    const attempts: string[] = [];
    const result = await runConfiguredAiFallback([primary, backup], async (candidate) => {
      attempts.push(candidate.provider);
      if (candidate === primary) throw new ProviderError("offline", "provider_network_error", true);
      return "ok";
    });
    expect(attempts).toEqual(["groq", "openrouter"]);
    expect(result).toEqual({ value: "ok", candidate: backup });
  });

  it("does not switch providers for a content or input error", async () => {
    const attempts: string[] = [];
    await expect(runConfiguredAiFallback([primary, backup], async (candidate) => {
      attempts.push(candidate.provider);
      throw new ProviderError("empty transcript", "transcript_empty", false);
    })).rejects.toThrow("empty transcript");
    expect(attempts).toEqual(["groq"]);
  });
});

describe("model lists", () => {
  it("keeps OpenAI chat models for clips and Whisper for transcription", () => {
    const models = filterOpenAiModels(["gpt-5", "gpt-4o-mini", "o3", "text-embedding-3-large", "whisper-1", "gpt-4o-transcribe", "gpt-4o-transcribe-diarize", "dall-e-3", "tts-1", "gpt-4o-realtime-preview", "gpt-realtime-whisper"]);
    expect(models.clips.map((model) => model.id)).toEqual(["o3", "gpt-5", "gpt-4o-mini"]);
    expect(models.transcription.map((model) => model.id)).toEqual(["whisper-1", "gpt-4o-transcribe-diarize"]);
  });

  it("splits Groq models and drops guard/tts models", () => {
    const models = filterGroqModels(["llama-3.3-70b-versatile", "whisper-large-v3-turbo", "meta-llama/llama-guard-4-12b", "playai-tts"]);
    expect(models.clips.map((model) => model.id)).toEqual(["llama-3.3-70b-versatile"]);
    expect(models.transcription.map((model) => model.id)).toEqual(["whisper-large-v3-turbo"]);
  });

  it("keeps Gemini text models that support generateContent", () => {
    const models = filterGeminiModels([
      { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-2.5-flash-image", supportedGenerationMethods: ["generateContent"] },
    ]);
    expect(models.clips).toEqual([{ id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (gemini-2.5-pro)" }]);
  });

  it("lists only models that suit each job", () => {
    const openai = filterOpenAiModels(["gpt-5.5", "gpt-5.5-2026-04-23", "gpt-5.5-pro", "o1-pro", "gpt-5.3-codex", "gpt-5.2-chat-latest", "gpt-live-1", "gpt-4", "gpt-4-0613", "gpt-4-turbo", "gpt-3.5-turbo-16k", "o1", "o4-mini", "gpt-4.1-mini", "gpt-image-1"]);
    expect(openai.clips.map((model) => model.id)).toEqual(["o4-mini", "gpt-5.5", "gpt-4.1-mini"]);

    const groq = filterGroqModels([{ id: "qwen/qwen3.8-27b", context_window: 131072 }, { id: "openai/gpt-oss-20b", context_window: 131072 }, { id: "allam-2-7b", context_window: 4096 }, { id: "small-ctx-70b", context_window: 8192 }, { id: "groq/compound" }, { id: "distil-whisper-large-v3-en" }, { id: "whisper-large-v3" }]);
    expect(groq.clips.map((model) => model.id)).toEqual(["small-ctx-70b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"]);
    expect(groq.transcription.map((model) => model.id)).toEqual(["whisper-large-v3"]);

    const gemini = filterGeminiModels(["gemini-3.5-flash", "gemini-robotics-er-2-preview", "gemini-nano-banana-2.1", "gemini-3.5-transcribe", "gemini-2.5-computer-use-preview-10-2025", "gemini-3.1-pro-preview-customtools", "gemini-live-2.5-flash"]
      .map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1_048_576 })).concat([{ name: "models/gemini-small", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 8192 }]));
    expect(gemini.clips.map((model) => model.id)).toEqual(["gemini-small", "gemini-3.5-flash"]);

    const text = { output_modalities: ["text"] };
    const openrouter = filterOpenRouterModels([
      { id: "minimax/minimax-m3.1-flash:free", context_length: 1_000_000, architecture: text },
      { id: "meta-llama/llama-3.3-70b-instruct", context_length: 131_072, architecture: text },
      { id: "google/gemma-4-26b-a4b-it:free", context_length: 262_144, architecture: text },
      { id: "liquid/lfm-2.5-2.6b:free", context_length: 65_536, architecture: text },
      { id: "nvidia/nemotron-3.5-content-safety:free", context_length: 128_000, architecture: text },
      { id: "cohere/north-mini-code:free", context_length: 256_000, architecture: text },
      { id: "poolside/laguna-s-2.1:free", context_length: 262_144, architecture: text },
      { id: "openrouter/free", context_length: 200_000, architecture: text },
      { id: "google/lyria-3-pro-preview", context_length: 1_048_576, architecture: { output_modalities: ["text", "audio"] } },
      { id: "old/short-context", context_length: 16_384, architecture: text },
    ]);
    expect(openrouter.clips.map((model) => model.id)).toEqual(["google/gemma-4-26b-a4b-it:free", "liquid/lfm-2.5-2.6b:free", "meta-llama/llama-3.3-70b-instruct", "minimax/minimax-m3.1-flash:free", "old/short-context"]);
    expect(parameterBillions("google/gemma-4-26b-a4b-it")).toBe(26);
    expect(parameterBillions("minimax/minimax-m3.1-flash")).toBeNull();
  });

  it("keeps OpenRouter text models and Deepgram base families", () => {
    expect(filterOpenRouterModels([{ id: "a/text", architecture: { output_modalities: ["text"] } }, { id: "b/image", architecture: { output_modalities: ["image"] } }]).clips.map((model) => model.id)).toEqual(["a/text"]);
    expect(filterDeepgramModels([{ canonical_name: "nova-3-general" }, { canonical_name: "nova-3-medical" }, { canonical_name: "nova-2-meeting" }, { canonical_name: "aura-asteria-en" }]).transcription.map((model) => model.id)).toEqual(["nova-3", "nova-2"]);
  });

  it("tells free models from paid ones", () => {
    const listed = filterOpenRouterModels([
      { id: "x/free-one:free", pricing: { prompt: "0", completion: "0" } },
      { id: "x/cheap", pricing: { prompt: "0.0000001", completion: "0" } },
      { id: "x/router", pricing: { prompt: "-1", completion: "-1" } },
    ]).clips;
    expect(listed.map((model) => [model.id, model.free])).toEqual([["x/cheap", false], ["x/free-one:free", true], ["x/router", false]]);
    expect(listed.map((model) => modelCost("openrouter", model))).toEqual(["paid", "free", "paid"]);
    // Lists saved before prices were stored fall back to the ":free" suffix.
    expect(modelCost("openrouter", { id: "y/old:free" })).toBe("free");
    expect(modelCost("groq", { id: "llama-3.3-70b-versatile" })).toBe("free");
    expect(modelCost("openai", { id: "gpt-4o" })).toBe("paid");
    expect(modelCost("gemini", { id: "gemini-flash-latest" })).toBe("unknown");
  });
});

describe("model replies", () => {
  const clip = { start_seconds: 1, end_seconds: 30, title: "t", hook: "h", reason: "r", score: 80, hashtags: ["a"] };
  it("accepts plain JSON, fenced JSON, text around it and bare arrays", () => {
    expect(parseClipCandidates(JSON.stringify({ clips: [clip] }))).toHaveLength(1);
    expect(parseClipCandidates("```json\n" + JSON.stringify({ clips: [clip] }) + "\n```")).toHaveLength(1);
    expect(parseClipCandidates("Here you go: " + JSON.stringify({ clips: [clip] }) + " Enjoy")).toHaveLength(1);
    expect(parseClipCandidates(JSON.stringify([clip]))).toHaveLength(1);
  });
  it("normalizes text returned as a string or as provider content parts", () => {
    expect(extractTextContent("plain response")).toBe("plain response");
    expect(extractTextContent([{ type: "text", text: "first " }, { type: "image", data: "ignored" }, { text: "second" }])).toBe("first second");
    expect(extractTextContent(null)).toBe("");
  });
  it("rejects replies that do not match the schema", () => {
    expect(parseClipCandidates("no json here")).toBeNull();
    expect(parseClipCandidates(JSON.stringify({ clips: [{ title: "missing fields" }] }))).toBeNull();
  });

  it("maps Whisper verbose_json with the chunk offset", () => {
    const result = mapWhisperResponse({ language: "spanish", duration: 5, text: " hola mundo ", segments: [{ start: 0, end: 2, text: " hola mundo" }], words: [{ word: "hola", start: 0, end: 0.5 }, { word: "mundo", start: 0.6, end: 1 }] }, 480);
    expect(result.text).toBe("hola mundo");
    expect(result.timedSegments).toEqual([{ start: 480, end: 482, text: "hola mundo" }]);
    expect(result.timedWords[1]).toEqual({ start: 480.6, end: 481, text: "mundo" });
  });

  it("maps diarized segments with the chunk offset without inventing word timings", () => {
    const result = mapDiarizedResponse({ duration: 5, text: "hola mundo", segments: [{ start: 0.5, end: 2, text: "hola mundo", speaker: "speaker_1" }] }, 480);
    expect(result.timedSegments).toEqual([{ start: 480.5, end: 482, text: "hola mundo", speaker: "speaker_1" }]);
    expect(result.timedWords).toEqual([]);
  });
});

describe("link import", () => {
  it("accepts known platforms and normalises to https", () => {
    expect(normalizeImportUrl("youtu.be/abc")).toEqual({ url: "https://youtu.be/abc", platform: "YouTube" });
    expect(normalizeImportUrl("http://m.facebook.com/watch/?v=1#x")).toEqual({ url: "https://m.facebook.com/watch/?v=1", platform: "Facebook" });
    expect(normalizeImportUrl("https://www.tiktok.com/@a/video/1")?.platform).toBe("TikTok");
  });

  it("recognises different links to the same video", () => {
    const same = ["https://youtu.be/V5X64VULAR8?si=Mz-VYmlHe3VAGZyH", "https://www.youtube.com/watch?v=V5X64VULAR8&t=30s", "https://m.youtube.com/watch?feature=share&v=V5X64VULAR8", "https://youtube.com/shorts/V5X64VULAR8", "https://www.youtube.com/live/V5X64VULAR8?si=x"];
    for (const url of same) expect(importMatchKey(url)).toBe("youtube:V5X64VULAR8");
    expect(importMatchKey("https://youtu.be/6t-BShqPbyY")).not.toBe("youtube:V5X64VULAR8");
    expect(importMatchKey("https://www.facebook.com/watch/?v=123&mibextid=abc")).toBe(importMatchKey("https://m.facebook.com/watch?v=123"));
    expect(importMatchKey("https://www.facebook.com/watch/?v=123")).not.toBe(importMatchKey("https://www.facebook.com/watch/?v=456"));
    expect(importMatchKey("https://www.tiktok.com/@a/video/1?is_from_webapp=1&sender_device=pc")).toBe("tiktok.com/@a/video/1");
  });

  it("rejects other hosts, look-alikes, credentials, ports and schemes", () => {
    for (const url of ["https://example.com/v.mp4", "https://youtube.com.evil.io/x", "https://notyoutube.com/x", "https://user:pw@youtube.com/x", "https://youtube.com:8443/x", "file:///etc/passwd", "ftp://youtube.com/x", "http://127.0.0.1/x", ""]) {
      expect(normalizeImportUrl(url)).toBeNull();
    }
  });

  it("builds safe yt-dlp arguments and reads progress", () => {
    const args = buildYtDlpArgs({ url: "https://youtu.be/abc", maxBytes: 1000, ffmpegPath: "C:/tools/ffmpeg/ffmpeg.exe", nodePath: "C:/node/node.exe" });
    expect(args).toContain("--ignore-config");
    expect(args).toContain("--force-ipv4");
    expect(args[args.indexOf("--compat-options") + 1]).toBe("no-certifi");
    expect(args.slice(-2)).toEqual(["--", "https://youtu.be/abc"]);
    expect(args[args.indexOf("--ffmpeg-location") + 1]).toBe("C:/tools/ffmpeg");
    expect(args[args.indexOf("--js-runtimes") + 1]).toBe("node:C:/node/node.exe");
    expect(args[args.indexOf("-S") + 1]).toBe("res:1080,vcodec:h264,acodec:m4a");
    expect(buildYtDlpArgs({ url: "u", maxBytes: 1, ffmpegPath: "ffmpeg", nodePath: "n", forceIpv4: false })).not.toContain("--force-ipv4");
    expect(parseDownloadProgress("[download]  42.3% of 10.00MiB at 1.00MiB/s ETA 00:05")).toBe(42.3);
    expect(parseDownloadProgress("[Merger] Merging formats")).toBeNull();
    expect(describeYtDlpFailure("ERROR: [youtube] x: Private video")).toMatch(/privado/);
    expect(describeYtDlpFailure("ERROR: Unsupported URL: https://x")).toMatch(/no contiene un video/);
  });
});
