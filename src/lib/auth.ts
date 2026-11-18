import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { schema, user } from "@/lib/db/schema";

export type AppSession = { user: { id: string; name: string; email: string; role: string } };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Single-user local mode (LOCAL_MODE=true): the owner is signed in automatically, without a login screen.
 * Only for development servers, and only for requests addressed to this machine; the dev server is also
 * bound to 127.0.0.1 so other devices on the network cannot reach it.
 */
export function isLocalMode() {
  return process.env.LOCAL_MODE === "true" && process.env.NODE_ENV !== "production";
}

export async function getSession(requestHeaders: Headers): Promise<AppSession | null> {
  if (isLocalMode()) {
    const host = (requestHeaders.get("host") ?? "").toLowerCase().replace(/:\d+$/, "");
    if (LOCAL_HOSTS.has(host)) {
      const [owner] = await getDatabase().select({ id: user.id, name: user.name, email: user.email, role: user.role }).from(user).where(eq(user.role, "owner")).limit(1);
      if (owner) return { user: owner };
    }
  }
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) return null;
  return { user: { id: session.user.id, name: session.user.name, email: session.user.email, role: session.user.role ?? "member" } };
}

function required(name: string, minimumLength = 1) {
  const value = process.env[name]?.trim();
  if (!value || value.includes("CHANGE_ME") || value.length < minimumLength) {
    throw new Error(`${name} no está configurada o no cumple la longitud mínima.`);
  }
  return value;
}

function createAuth() {
  const baseURL = required("BETTER_AUTH_URL");
  const secret = required("BETTER_AUTH_SECRET", 32);
  const db = getDatabase();

  return betterAuth({
    appName: "Clip IA",
    baseURL,
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    trustedOrigins: [baseURL],
    // One owner account, created with `npm run bootstrap:owner`; nobody can sign up from the web.
    // A forgotten password is changed with `npm run owner:password`.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "member", input: false },
      },
    },
    rateLimit: { enabled: true, window: 60, max: 10 },
    advanced: {
      useSecureCookies: process.env.NODE_ENV === "production",
      // The Better Auth tables use text ids without a database default, so ids are generated here.
      database: { generateId: () => crypto.randomUUID() },
    },
  });
}

type AuthInstance = ReturnType<typeof createAuth>;
let authInstance: AuthInstance | undefined;

export function getAuth(): AuthInstance {
  if (authInstance) return authInstance;
  const created = createAuth();
  authInstance = created;
  return created;
}

type AuthApi = ReturnType<typeof getAuth>["api"];
export type AuthSession = NonNullable<Awaited<ReturnType<AuthApi["getSession"]>>>;
