import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Integration tests run the real API routes and worker tasks against a separate PostgreSQL database
// (clipia_test on the same server as DATABASE_URL, or TEST_DATABASE_URL). AI providers and FFmpeg are replaced
// by test doubles, so no API key, network or video tool is needed. Run with: npm run test:integration
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    globalSetup: ["src/test/integration/global-setup.ts"],
    setupFiles: ["src/test/integration/setup.ts"],
    // One shared database: files run one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
