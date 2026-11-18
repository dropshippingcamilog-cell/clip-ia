import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Debug aid for the simple «Seguir hablante»: when the marker file `%LOCALAPPDATA%\clip-ia\follow-trace.on` exists, each
// framing plan writes a compact JSON (faces, crop and speaker per sample) into the folder named inside that file.
// Without the marker nothing is read or written beyond one existence check.
const markerPath = () => join(process.env.LOCALAPPDATA ?? "", "clip-ia", "follow-trace.on");

export function writeFollowTrace(payload: unknown) {
  try {
    const marker = markerPath();
    if (!process.env.LOCALAPPDATA || !existsSync(marker)) return;
    const directory = readFileSync(marker, "utf8").trim();
    if (!directory) return;
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `trace-${Date.now()}.json`), JSON.stringify(payload));
  } catch {
    // A debug aid never breaks a render.
  }
}
