import "server-only";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** CSRF guard for state-changing routes: the browser must send an Origin matching the configured app URL. */
export function hasSameOrigin(request: Request) {
  // Chromium can omit Origin on same-origin requests in local development.
  // The page Referer is an equivalent origin signal for these requests and is
  // still checked against APP_URL below. Cross-site requests keep failing.
  const originHeader = request.headers.get("origin");
  const origin = originHeader ?? (() => {
    const referer = request.headers.get("referer");
    if (!referer) return null;
    try { return new URL(referer).origin; } catch { return null; }
  })();
  const expected = process.env.APP_URL ?? process.env.BETTER_AUTH_URL;
  if (!origin || !expected) return false;
  try {
    const actual = new URL(origin);
    const wanted = new URL(expected);
    if (actual.origin === wanted.origin) return true;
    // localhost and 127.0.0.1 are the same machine; accept either when both point at the same port.
    return LOOPBACK.has(actual.hostname) && LOOPBACK.has(wanted.hostname) && actual.port === wanted.port && actual.protocol === wanted.protocol;
  } catch { return false; }
}

export const noStore = { "Cache-Control": "no-store" } as const;
