import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composePost, mergeHashtags, normalizeHashtag, postProblems, queueStart } from "./platforms";
import { authorizeUrl, signState, verifyState } from "./oauth";
import { checkTikTok, finishInstagram, publishYouTube, startTikTok, tiktokChunks, youtubeStatus } from "./publishers";
import { rateByViews } from "./run";
import { buildCopyPrompt, fallbackCopy, parseCopyReply } from "@/lib/ai/social-copy";

const SECRET = "x".repeat(40);

describe("post texts", () => {
  it("cleans hashtags and keeps the channel's first, without repeats", () => {
    expect(normalizeHashtag("#Gol del año!")).toBe("Goldelaño");
    expect(mergeHashtags(["gol", "Futbol", "messi"], ["futbol", "#ClipDeportes"], 3)).toEqual(["futbol", "ClipDeportes", "gol"]);
  });

  it("composes the final text within each network's limits", () => {
    const youtube = composePost("youtube", { title: "El gol imposible", caption: "Mira cómo la pone en el ángulo.", hashtags: ["gol", "futbol"] }, ["deportes"]);
    expect(youtube.title).toBe("El gol imposible");
    expect(youtube.text).toBe("Mira cómo la pone en el ángulo.\n\n#deportes #gol #futbol #Shorts");
    const long = composePost("tiktok", { caption: "a".repeat(3000), hashtags: ["uno", "dos"] });
    expect(long.text.length).toBeLessThanOrEqual(2200);
    expect(long.text.endsWith("#uno #dos")).toBe(true);
  });

  it("stops a YouTube post without a title or with < >", () => {
    expect(postProblems("youtube", { title: "", caption: "x", hashtags: [] })).toHaveLength(1);
    expect(postProblems("youtube", { title: "a <b>", caption: "x", hashtags: [] })).toHaveLength(1);
    expect(postProblems("instagram", { caption: "Hola", hashtags: [] })).toEqual([]);
  });

  it("uploads YouTube at once (it publishes at its time) and holds the others until their time", () => {
    const now = Date.UTC(2026, 9, 27, 12);
    const later = new Date(now + 3600_000);
    expect(queueStart("youtube", later, now).getTime()).toBe(now);
    expect(queueStart("instagram", later, now).getTime()).toBe(later.getTime());
    expect(queueStart("tiktok", new Date(now - 1000), now).getTime()).toBe(now);
  });
});

describe("AI post texts", () => {
  const clip = { title: "El gol imposible", hook: "Nadie esperaba este remate", excerpt: "y la pone en el ángulo", hashtags: ["#gol", "fútbol"], language: "es" };
  it("asks for every network with the channel's tone", () => {
    const prompt = buildCopyPrompt(clip, { name: "Clip Deportes", tone: "con humor" });
    expect(prompt).toContain("Channel tone: con humor");
    expect(prompt).toContain("\"tiktok\"");
  });

  it("reads the AI reply and falls back to the clip's own texts", () => {
    const reply = "```json\n{\"youtube\":{\"title\":\"Golazo <imposible>\",\"caption\":\"Mira\",\"hashtags\":[\"#gol\"]},\"instagram\":{\"caption\":\"Qué gol\",\"hashtags\":[\"fútbol\"]},\"tiktok\":{\"caption\":\"Mira esto\",\"hashtags\":[]}}\n```";
    const copy = parseCopyReply(reply)!;
    expect(copy.youtube?.title).toBe("Golazo imposible");
    expect(copy.youtube?.hashtags).toEqual(["gol"]);
    expect(parseCopyReply("no sé")).toBeNull();
    expect(fallbackCopy(clip).youtube?.title).toBe("El gol imposible");
  });
});

describe("connecting accounts", () => {
  it("signs who asked and rejects a changed or expired state", () => {
    const state = signState({ ownerId: "owner-1", channelId: "c1", platform: "youtube" }, 60, SECRET);
    expect(verifyState(state, "youtube", SECRET)?.ownerId).toBe("owner-1");
    expect(verifyState(state, "tiktok", SECRET)).toBeNull();
    const [payload, signature] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), ownerId: "someone-else" })).toString("base64url");
    expect(verifyState(`${forged}.${signature}`, "youtube", SECRET)).toBeNull();
    expect(verifyState(signState({ ownerId: "o", channelId: null, platform: "youtube" }, -10, SECRET), "youtube", SECRET)).toBeNull();
  });

  it("builds each network's sign-in address", () => {
    const app = { clientId: "id-1", clientSecret: "s" };
    const youtube = new URL(authorizeUrl("youtube", app, "http://localhost:3100/api/social/callback/youtube", "st"));
    expect(youtube.searchParams.get("access_type")).toBe("offline");
    expect(youtube.searchParams.get("scope")).toContain("youtube.upload");
    expect(new URL(authorizeUrl("tiktok", app, "https://x/cb", "st")).searchParams.get("client_key")).toBe("id-1");
    expect(new URL(authorizeUrl("instagram", app, "https://x/cb", "st")).searchParams.get("scope")).toBe("instagram_business_basic,instagram_business_content_publish");
  });
});

describe("publishing", () => {
  let directory = "";
  afterEach(async () => { vi.unstubAllGlobals(); if (directory) await rm(directory, { recursive: true, force: true }); directory = ""; });
  const clipFile = async (bytes = 1000) => {
    directory = await mkdtemp(join(tmpdir(), "clipia-social-"));
    const path = join(directory, "clip.mp4");
    await writeFile(path, Buffer.alloc(bytes, 1));
    return path;
  };

  it("schedules on YouTube as private with a publish date", () => {
    const now = Date.UTC(2026, 9, 27, 12);
    expect(youtubeStatus("public", new Date(now + 3600_000), now)).toMatchObject({ privacyStatus: "private", publishAt: new Date(now + 3600_000).toISOString() });
    expect(youtubeStatus("public", null, now)).toMatchObject({ privacyStatus: "public" });
    expect(youtubeStatus("private", null, now).privacyStatus).toBe("private");
  });

  it("uploads to YouTube in two steps and returns the Short's link", async () => {
    const path = await clipFile();
    const calls: Array<{ url: string; method?: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method });
      if (url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.example/session" } });
      return new Response(JSON.stringify({ id: "abc123" }), { status: 200 });
    }));
    const step = await publishYouTube({ token: "t", accountExternalId: "ch", filePath: path, title: "Gol", text: "Mira #gol", tags: ["gol"], mode: "public" });
    expect(step).toMatchObject({ state: "published", externalId: "abc123", url: "https://youtube.com/shorts/abc123" });
    expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
  });

  it("splits big videos for TikTok and sends a draft", async () => {
    expect(tiktokChunks(10 * 1024 * 1024)).toEqual({ chunkSize: 10 * 1024 * 1024, count: 1 });
    expect(tiktokChunks(100 * 1024 * 1024)).toEqual({ chunkSize: 32 * 1024 * 1024, count: 3 });
    const path = await clipFile(5000);
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      if (url.endsWith("/inbox/video/init/")) return new Response(JSON.stringify({ data: { publish_id: "p1", upload_url: "https://upload.tiktok/x" }, error: { code: "ok" } }), { status: 200 });
      if (url.includes("status/fetch")) return new Response(JSON.stringify({ data: { status: "SEND_TO_USER_INBOX" }, error: { code: "ok" } }), { status: 200 });
      return new Response(null, { status: 201 });
    }));
    expect(await startTikTok({ token: "t", accountExternalId: "u", filePath: path, text: "hola", tags: [], mode: "draft" })).toMatchObject({ state: "processing", externalId: "p1" });
    expect(urls).toEqual(["https://open.tiktokapis.com/v2/post/publish/inbox/video/init/", "https://upload.tiktok/x"]);
    expect(await checkTikTok("t", "p1")).toMatchObject({ state: "draft_sent" });
  });

  it("posts privately on TikTok while the app is not approved, and says so", async () => {
    const path = await clipFile();
    let privacy = "";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("creator_info")) return new Response(JSON.stringify({ data: { privacy_level_options: ["SELF_ONLY"] }, error: { code: "ok" } }), { status: 200 });
      if (url.endsWith("/post/publish/video/init/")) { privacy = JSON.parse(String(init?.body)).post_info.privacy_level; return new Response(JSON.stringify({ data: { publish_id: "p2", upload_url: "https://upload.tiktok/y" }, error: { code: "ok" } }), { status: 200 }); }
      return new Response(null, { status: 201 });
    }));
    const step = await startTikTok({ token: "t", accountExternalId: "u", filePath: path, text: "hola", tags: [], mode: "public" });
    expect(privacy).toBe("SELF_ONLY");
    expect(step.note).toContain("privado");
  });

  it("publishes an Instagram Reel only once it is processed", async () => {
    let status = "IN_PROGRESS";
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("fields=status_code")) return new Response(JSON.stringify({ status_code: status }), { status: 200 });
      if (url.includes("media_publish")) return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
      return new Response(JSON.stringify({ permalink: "https://instagram.com/reel/m1" }), { status: 200 });
    }));
    expect(await finishInstagram("t", "ig", "c1")).toBeNull();
    status = "FINISHED";
    expect(await finishInstagram("t", "ig", "c1")).toEqual({ state: "published", externalId: "m1", url: "https://instagram.com/reel/m1" });
  });
});

describe("learning from results", () => {
  it("rates clips against the channel's usual views, once there are enough", () => {
    expect(rateByViews(new Map([["a", 100], ["b", 200]])).size).toBe(0);
    const ratings = rateByViews(new Map([["a", 1000], ["b", 1100], ["c", 5000], ["d", 300], ["e", 900]]));
    expect(ratings.get("c")).toBe("great");
    expect(ratings.get("d")).toBe("poor");
    expect(ratings.get("a")).toBe("ok");
  });
});
