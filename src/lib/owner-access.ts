import "server-only";
import { eq } from "drizzle-orm";
import { getDatabase } from "@/lib/db";
import { user } from "@/lib/db/schema";

const CANONICAL_OWNER = "dropshippingcamilog@gmail.com";

/** Correo autorizado del propietario (el mismo que usa `npm run bootstrap:owner`). */
export function ownerEmail() {
  return (process.env.OWNER_EMAIL ?? CANONICAL_OWNER).trim().toLowerCase();
}

/** Estado de la cuenta propietaria: la cuenta se crea con `npm run bootstrap:owner`. */
export async function getOwnerState() {
  const db = getDatabase();
  const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.role, "owner")).limit(1);
  return { configured: Boolean(owner) };
}

export class OwnerFlowDisabledError extends Error {
  constructor() {
    super("Esta operación no está disponible. La cuenta propietaria se crea y se cambia desde el servidor (bootstrap:owner y owner:password).");
    this.name = "OwnerFlowDisabledError";
  }
}

export async function setupOwner(_input: {
  email?: string;
  password?: string;
  questions?: unknown;
  answers?: unknown;
  setupCode?: string;
}): Promise<void> {
  throw new OwnerFlowDisabledError();
}

export async function ownerRecoveryQuestions(_email?: string): Promise<string[]> {
  throw new OwnerFlowDisabledError();
}

export async function resetOwnerPassword(_input: { email?: string; answers?: unknown; password?: string }): Promise<void> {
  throw new OwnerFlowDisabledError();
}
