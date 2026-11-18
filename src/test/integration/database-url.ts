import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Only DATABASE_URL is read from .env: real provider keys there must never reach the tests. */
function databaseUrlFromEnvFile() {
  try {
    const text = readFileSync(resolve(process.cwd(), ".env"), "utf8");
    const line = text.split(/\r?\n/).find((entry) => entry.startsWith("DATABASE_URL="));
    return line?.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
  } catch {
    return undefined;
  }
}

/** The test database: TEST_DATABASE_URL, or the app's database server with the database name clipia_test. */
export function testDatabaseUrl() {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = databaseUrlFromEnvFile();
  if (!base || base.includes("CHANGE_ME")) throw new Error("Define TEST_DATABASE_URL o DATABASE_URL en .env para las pruebas de integración.");
  const url = new URL(base);
  url.pathname = "/clipia_test";
  return url.toString();
}
