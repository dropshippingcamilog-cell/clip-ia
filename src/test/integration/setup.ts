import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { testDatabaseUrl } from "./database-url";

// Every integration test file gets the test database, local mode for the owner, and its own media folder.
const mediaDirectory = mkdtempSync(join(tmpdir(), "clipia-test-media-"));
Object.assign(process.env, {
  DATABASE_URL: testDatabaseUrl(),
  LOCAL_MODE: "true",
  APP_URL: "http://localhost:3100",
  BETTER_AUTH_URL: "http://localhost:3100",
  BETTER_AUTH_SECRET: "integration-test-secret-with-at-least-32-chars",
  LOCAL_STORAGE_DIRECTORY: mediaDirectory,
  CLIPS_AUTO: "true",
});
// Provider keys and fallbacks come only from what each test sets.
for (const name of ["ANTHROPIC_API_KEY", "DEEPGRAM_API_KEY", "AI_CLIPS_FALLBACKS", "AI_TRANSCRIPTION_FALLBACKS", "CLIP_MODEL", "TRANSCRIPTION_MODEL"]) delete process.env[name];

afterAll(async () => {
  const { stopJobQueue } = await import("@/lib/queue");
  const { closeDatabase } = await import("@/lib/db");
  await stopJobQueue();
  await closeDatabase();
  rmSync(mediaDirectory, { recursive: true, force: true });
});
