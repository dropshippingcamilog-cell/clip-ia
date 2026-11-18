import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // Tests run outside React Server Components, where this guard would throw on import.
      "server-only": fileURLToPath(new URL("./node_modules/server-only/empty.js", import.meta.url)),
    },
  },
  test: { environment: "node", exclude: ["**/node_modules/**", "**/*.integration.test.ts", "e2e/**", ".claude/**", "clip-ia/**", ".next-e2e/**", "test-results/**"] },
});
