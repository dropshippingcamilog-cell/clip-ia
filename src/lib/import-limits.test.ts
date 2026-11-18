import { afterEach, describe, expect, it } from "vitest";
import { getUploadLimit } from "@/lib/storage";
import { buildYtDlpArgs, describeYtDlpFailure } from "@/lib/video/ytdlp";

const base = { url: "https://www.twitch.tv/videos/1", ffmpegPath: "ffmpeg", nodePath: "node" };

describe("upload and import limit", () => {
  const original = process.env.MAX_UPLOAD_BYTES;
  afterEach(() => { if (original === undefined) delete process.env.MAX_UPLOAD_BYTES; else process.env.MAX_UPLOAD_BYTES = original; });

  it("keeps the configured limit and the 2 GiB default", () => {
    delete process.env.MAX_UPLOAD_BYTES;
    expect(getUploadLimit()).toBe(2_147_483_648);
    process.env.MAX_UPLOAD_BYTES = "5000000000";
    expect(getUploadLimit()).toBe(5_000_000_000);
  });

  it("has no limit when it is set to 0", () => {
    process.env.MAX_UPLOAD_BYTES = "0";
    expect(getUploadLimit()).toBe(Number.POSITIVE_INFINITY);
    process.env.MAX_UPLOAD_BYTES = " 0 ";
    expect(getUploadLimit()).toBe(Number.POSITIVE_INFINITY);
  });

  it("still rejects values that make no sense", () => {
    for (const bad of ["", "-5", "abc", "99999999999999"]) {
      process.env.MAX_UPLOAD_BYTES = bad;
      expect(() => getUploadLimit()).toThrow(/MAX_UPLOAD_BYTES/);
    }
  });
});

describe("yt-dlp limits", () => {
  it("passes the size limit when there is one", () => {
    const args = buildYtDlpArgs({ ...base, maxBytes: 5_000_000_000 });
    expect(args[args.indexOf("--max-filesize") + 1]).toBe("5000000000");
  });

  it("passes no size limit when there is none, and never a duration limit", () => {
    for (const maxBytes of [Number.POSITIVE_INFINITY, 5_000_000_000]) {
      const args = buildYtDlpArgs({ ...base, maxBytes });
      expect(args[args.indexOf("--match-filters") + 1]).toBe("!is_live");
    }
    expect(buildYtDlpArgs({ ...base, maxBytes: Number.POSITIVE_INFINITY })).not.toContain("--max-filesize");
  });

  it("explains a full disk", () => {
    expect(describeYtDlpFailure("ERROR: unable to write data: [Errno 28] No space left on device")).toMatch(/espacio en el disco/);
  });
});
