import { spawnSync } from "node:child_process";

const env = { ...process.env };

// This Next.js release derives static-page workers from CIRCLE_NODE_TOTAL and Webpack
// module parallelism from NEXT_WEBPACK_PARALLELISM. Constrain both on Windows, where
// overlapping route asset writes intermittently fail with EPERM during production builds.
if (process.platform === "win32") {
  if (!env.CIRCLE_NODE_TOTAL) env.CIRCLE_NODE_TOTAL = "2";
  if (!env.NEXT_WEBPACK_PARALLELISM) env.NEXT_WEBPACK_PARALLELISM = "1";
}

const result = spawnSync(process.execPath, ["node_modules/next/dist/bin/next", "build", "--webpack"], {
  stdio: "inherit",
  env,
  windowsHide: true,
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
