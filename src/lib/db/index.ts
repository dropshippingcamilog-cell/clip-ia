import "server-only";

import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { schema } from "./schema";

type Database = NodePgDatabase<typeof schema>;
type DbGlobal = typeof globalThis & { clipIaPool?: Pool; clipIaDb?: Database };
const globalDb = globalThis as DbGlobal;

export function getDatabase(): Database {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.includes("CHANGE_ME")) {
    throw new Error("DATABASE_URL no está configurada. Copia .env.example a .env.local y configura PostgreSQL.");
  }

  if (!globalDb.clipIaPool) {
    // While the worker analyses video a new login can take 15 s or more: keep idle connections for reuse and
    // give a login 30 s before failing.
    globalDb.clipIaPool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 5 * 60_000, connectionTimeoutMillis: 30_000 });
  }
  if (!globalDb.clipIaDb) globalDb.clipIaDb = drizzle(globalDb.clipIaPool, { schema });
  return globalDb.clipIaDb;
}

export async function closeDatabase(): Promise<void> {
  await globalDb.clipIaPool?.end();
  delete globalDb.clipIaPool;
  delete globalDb.clipIaDb;
}
