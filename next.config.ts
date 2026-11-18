import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // Use a dedicated output directory: the default `.next` path intermittently returns
  // EPERM during route generation on Windows in this project workspace.
  // Playwright can still override this to keep its dev server isolated.
  distDir: process.env.NEXT_DIST_DIR ?? ".next-production",
  // The application and worker use these directories as live local storage. Keep user media and
  // generated cache/log files out of Next's server trace so builds never read or package videos.
  // Local inference models remain traceable for routes that load them at runtime.
  outputFileTracingExcludes: {
    "/*": [
      "./var/av1-backup/**",
      "./var/cache/**",
      "./var/logs/**",
      "./var/private-media/**",
    ],
  },
  // Every page and route here depends on the session, so they opt into dynamic rendering per route instead.
  cacheComponents: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
