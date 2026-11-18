import { describe, expect, it } from "vitest";
import { parseCookiesFile } from "@/lib/imports";
import { buildYtDlpArgs, describeYtDlpFailure } from "@/lib/video/ytdlp";

const line = (domain: string, name: string, value = "v") => [domain, "TRUE", "/", "TRUE", "1999999999", name, value].join("\t");

describe("cookies.txt import", () => {
  it("keeps only cookies of the video platforms and drops google.com and others", () => {
    const text = ["# Netscape HTTP Cookie File", "# comentario", line(".youtube.com", "SID"), `#HttpOnly_${line(".youtube.com", "__Secure-3PSID")}`, line(".google.com", "SID"), line("mail.example.com", "x"), line(".instagram.com", "sessionid"), line(".evil-youtube.com", "x"), line(".youtube.com", "EMPTY", "")].join("\r\n");
    const result = parseCookiesFile(text);
    if ("error" in result) throw new Error(result.error);
    expect(result.count).toBe(4);
    expect(result.domains).toEqual(["instagram.com", "youtube.com"]);
    expect(result.content.startsWith("# Netscape HTTP Cookie File\n")).toBe(true);
    expect(result.content).not.toContain("google.com");
    expect(result.content).not.toContain("example.com");
    expect(result.content).toContain("EMPTY\t\n");
  });

  it("explains unusable files", () => {
    expect(parseCookiesFile("")).toHaveProperty("error");
    expect(parseCookiesFile('[{"domain":".youtube.com"}]')).toEqual({ error: expect.stringMatching(/JSON/) });
    expect(parseCookiesFile(line(".google.com", "SID"))).toEqual({ error: expect.stringMatching(/No se encontraron/) });
  });
});

describe("yt-dlp errors and cookies", () => {
  it("reports YouTube's bot check as a network block, not a private video", () => {
    const detail = "ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies";
    expect(describeYtDlpFailure(detail)).toMatch(/bloqueando las descargas desde tu red/);
    expect(describeYtDlpFailure(detail, true)).toMatch(/cookies guardadas parecen vencidas/);
    expect(describeYtDlpFailure("ERROR: This video is age-restricted")).toMatch(/restricción de edad/);
    expect(describeYtDlpFailure("ERROR: Private video")).toMatch(/privado/);
    expect(describeYtDlpFailure("ERROR: The web client only works when logged-in")).toMatch(/exige iniciar sesión/);
    expect(describeYtDlpFailure("ERROR: unable to download webpage message")).not.toMatch(/edad/);
  });

  it("passes the cookies file only when there is one", () => {
    const base = { url: "https://youtu.be/x", maxBytes: 1, ffmpegPath: "ffmpeg", nodePath: "node" };
    expect(buildYtDlpArgs(base)).not.toContain("--cookies");
    const args = buildYtDlpArgs({ ...base, cookiesPath: "C:/tmp/cookies.txt" });
    expect(args[args.indexOf("--cookies") + 1]).toBe("C:/tmp/cookies.txt");
    expect(args.indexOf("--cookies")).toBeLessThan(args.indexOf("--"));
  });
});
