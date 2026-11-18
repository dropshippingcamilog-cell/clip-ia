import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoProcessingError } from "@/lib/video/ffmpeg";

vi.mock("@/lib/video/ffmpeg", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/video/ffmpeg")>()), run: vi.fn() }));

const { run } = await import("@/lib/video/ffmpeg");
const { describeYtDlpFailure, downloadFromUrl, isNameResolutionFailure } = await import("./ytdlp");

const DNS_DETAIL = "[download] Got error: HTTPSConnection(host='rr1---sn-p5qlsn6z.googlevideo.com', port=443): Failed to resolve 'rr1---sn-p5qlsn6z.googlevideo.com' ([Errno 11004] getaddrinfo failed). Giving up after 10 retries";
const failure = (detail: string) => new VideoProcessingError("yt-dlp failed", "yt-dlp_process_failed", false, detail);

describe("a network whose DNS fails the lookup of a video server", () => {
  it("is recognised in the way Windows, Linux and macOS report it", () => {
    expect(isNameResolutionFailure(DNS_DETAIL)).toBe(true);
    expect(isNameResolutionFailure("Temporary failure in name resolution")).toBe(true);
    expect(isNameResolutionFailure("socket.gaierror: [Errno -2] Name or service not known")).toBe(true);
    expect(isNameResolutionFailure("nodename nor servname provided, or not known")).toBe(true);
  });

  it("is not confused with other failures", () => {
    for (const detail of ["ERROR: Private video", "HTTP Error 429: Too Many Requests", "Sign in to confirm you're not a bot", "[Errno 28] No space left on device", ""]) expect(isNameResolutionFailure(detail)).toBe(false);
  });

  it("says what happened instead of the generic message", () => {
    expect(describeYtDlpFailure(DNS_DETAIL)).toMatch(/falla del DNS/);
    expect(describeYtDlpFailure("ERROR: something strange")).toBe("No se pudo descargar el video desde el enlace.");
    expect(describeYtDlpFailure("Private video")).toMatch(/privado/);
  });
});

describe("downloadFromUrl with a DNS failure", () => {
  let dir = "";
  const original = process.env.YTDLP_FORCE_IPV4;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ytdlp-dns-"));
    await writeFile(join(dir, "source.mp4"), "x");
    vi.mocked(run).mockReset();
    delete process.env.YTDLP_FORCE_IPV4;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
    if (original === undefined) delete process.env.YTDLP_FORCE_IPV4; else process.env.YTDLP_FORCE_IPV4 = original;
  });
  const download = () => downloadFromUrl({ url: "https://youtu.be/abc", workDirectory: dir, maxBytes: Number.POSITIVE_INFINITY, ffmpegPath: "ffmpeg" });
  const argsOf = (call: number) => vi.mocked(run).mock.calls[call][1] as string[];

  it("tries again without forcing IPv4, and keeps what it downloaded", async () => {
    vi.mocked(run).mockRejectedValueOnce(failure(DNS_DETAIL)).mockResolvedValueOnce(undefined as never);
    const result = await download();
    expect(run).toHaveBeenCalledTimes(2);
    expect(argsOf(0)).toContain("--force-ipv4");
    expect(argsOf(1)).not.toContain("--force-ipv4");
    expect(result.path).toBe(join(dir, "source.mp4"));
  });

  it("fails with the DNS message, still retryable, when the second try fails too", async () => {
    vi.mocked(run).mockRejectedValue(failure(DNS_DETAIL));
    await expect(download()).rejects.toMatchObject({ code: "import_failed", retryable: true, message: expect.stringMatching(/falla del DNS/) });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not try twice for other failures", async () => {
    vi.mocked(run).mockRejectedValue(failure("ERROR: Private video"));
    await expect(download()).rejects.toMatchObject({ code: "import_failed", message: expect.stringMatching(/privado/) });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not try twice when IPv4 was not forced to begin with", async () => {
    process.env.YTDLP_FORCE_IPV4 = "false";
    vi.mocked(run).mockRejectedValue(failure(DNS_DETAIL));
    await expect(download()).rejects.toMatchObject({ code: "import_failed" });
    expect(run).toHaveBeenCalledTimes(1);
    expect(argsOf(0)).not.toContain("--force-ipv4");
  });

  it("a download that works the first time is not repeated", async () => {
    vi.mocked(run).mockResolvedValue(undefined as never);
    await download();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
