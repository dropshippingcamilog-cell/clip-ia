import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-production/**",
    "**/.next-production/**",
    ".next-audit/**",
    ".next-kick-validation/**",
    "**/.next-kick-validation/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "**/node_modules/**",
    "**/.next/**",
    "**/.next-audit/**",
    ".next-webpack/**",
    ".next-quality-final/**",
    "**/.next-quality-final/**",
    ".next-quality-singleworker/**",
    "**/.next-quality-singleworker/**",
    ".next-failed-build/**",
    ".next-prior-output/**",
    ".next-production-check/**",
    ".next-production-final/**",
    ".next-turbopack-stalled/**",
    ".codex-deps-restore/**",
    ".next-e2e/**",
    ".next-e2e-local/**",
    ".claude/**",
    "clip-ia/**",
    "var/**",
  ]),
]);

export default eslintConfig;
