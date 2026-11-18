// "npm run owner:password": sets a new password for the owner account from this PC and signs out every session.
// The password is typed twice without being shown, or read from OWNER_NEW_PASSWORD. It is never printed.
import { createInterface } from "node:readline";
import { hashPassword } from "better-auth/crypto";
import { Pool } from "pg";

const MIN_LENGTH = 12;
const MAX_LENGTH = 128;

/** Reads one line from the terminal without echoing what is typed. */
function askHidden(question: string) {
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (text: string) => void };
    let prompted = false;
    output._writeToOutput = (text: string) => {
      if (!prompted) { process.stdout.write(text); prompted = true; }
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

async function readPassword() {
  const fromEnvironment = process.env.OWNER_NEW_PASSWORD;
  if (fromEnvironment) return fromEnvironment;
  if (!process.stdin.isTTY) throw new Error(`Escribe la contraseña en una terminal o define OWNER_NEW_PASSWORD.`);
  const first = await askHidden("Nueva contraseña: ");
  const second = await askHidden("Repítela: ");
  if (first !== second) throw new Error("Las contraseñas no coinciden. No se cambió nada.");
  return first;
}

const connectionString = process.env.DATABASE_URL;
const pool = connectionString && !connectionString.includes("CHANGE_ME") ? new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 }) : null;

try {
  if (!pool) throw new Error("DATABASE_URL no está configurada.");
  const password = await readPassword();
  if (password.length < MIN_LENGTH || password.length > MAX_LENGTH) {
    throw new Error(`La contraseña debe tener entre ${MIN_LENGTH} y ${MAX_LENGTH} caracteres. No se cambió nada.`);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const owner = await client.query<{ id: string }>(`SELECT id FROM "user" WHERE role = 'owner' LIMIT 1 FOR UPDATE`);
    if (!owner.rowCount) throw new Error("No existe la cuenta propietaria. Créala primero con npm run bootstrap:owner.");
    const ownerId = owner.rows[0].id;
    const updated = await client.query(
      `UPDATE "account" SET password = $1, "updatedAt" = now() WHERE "userId" = $2 AND "providerId" = 'credential'`,
      [await hashPassword(password), ownerId],
    );
    if (!updated.rowCount) throw new Error("La cuenta propietaria no tiene acceso con contraseña. Revisa la base de datos.");
    // Anyone signed in with the old password is signed out.
    await client.query(`DELETE FROM "session" WHERE "userId" = $1`, [ownerId]);
    await client.query("COMMIT");
    process.stdout.write("Contraseña de la cuenta propietaria actualizada. Las sesiones abiertas se cerraron.\n");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "";
  // Database errors can include connection details; only our own messages are shown as they are.
  const ownMessage = /^(DATABASE_URL|Escribe|Las contraseñas|La contraseña|No existe|La cuenta)/.test(message);
  process.stderr.write(`${ownMessage ? message : "No se pudo cambiar la contraseña. Comprueba que PostgreSQL esté funcionando."}\n`);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
