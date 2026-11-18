import { hashPassword } from "better-auth/crypto";
import { Pool } from "pg";

const canonicalOwner = "dropshippingcamilog@gmail.com";
const email = (process.env.OWNER_EMAIL ?? canonicalOwner).trim().toLowerCase();
const password = process.env.OWNER_INITIAL_PASSWORD;
const connectionString = process.env.DATABASE_URL;

if (email !== canonicalOwner) throw new Error("OWNER_EMAIL debe coincidir con la dirección inicial autorizada.");
if (!password || password.includes("CHANGE_ME") || password.length < 16 || password.length > 128) {
  throw new Error("OWNER_INITIAL_PASSWORD debe llegar desde un secreto de despliegue y tener entre 16 y 128 caracteres.");
}
if (!connectionString || connectionString.includes("CHANGE_ME")) {
  throw new Error("DATABASE_URL no está configurada.");
}

const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000 });

try {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('clip-ia-owner-bootstrap'))");

    const existingOwner = await client.query<{ id: string }>(
      `SELECT id FROM "user" WHERE role = 'owner' LIMIT 1 FOR UPDATE`,
    );
    const existingUser = await client.query<{ id: string; role: string }>(
      `SELECT id, role FROM "user" WHERE lower(email) = $1 LIMIT 1 FOR UPDATE`,
      [email],
    );

    if (existingOwner.rowCount) {
      if (existingUser.rows[0]?.id !== existingOwner.rows[0].id) {
        throw new Error("Ya existe otro propietario global; se requiere una transferencia administrativa auditada.");
      }
      await client.query("COMMIT");
      process.stdout.write("La cuenta propietaria ya existe. No se modificaron sus credenciales.\n");
    } else if (existingUser.rowCount) {
      throw new Error("El correo del propietario ya pertenece a una cuenta distinta; no se elevaron sus permisos.");
    } else {
      const id = crypto.randomUUID();
      const now = new Date();
      const passwordHash = await hashPassword(password);
      await client.query(
        `INSERT INTO "user" (id, name, email, "emailVerified", role, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, TRUE, 'owner', $4, $4)`,
        [id, "Propietario de Clip IA", email, now],
      );
      await client.query(
        `INSERT INTO "account" (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
         VALUES ($1, $2, 'credential', $2, $3, $4, $4)`,
        [crypto.randomUUID(), id, passwordHash, now],
      );
      await client.query("COMMIT");
      process.stdout.write("Cuenta propietaria inicial creada. El secreto no fue impreso ni registrado.\n");
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "";
  const safeMessage = message.startsWith("OWNER_EMAIL") || message.startsWith("OWNER_INITIAL_PASSWORD")
    || message.startsWith("DATABASE_URL") || message.startsWith("Ya existe")
    || message.startsWith("El correo")
    ? message
    : "Falló la inicialización del propietario. Comprueba PostgreSQL y que las migraciones estén aplicadas.";
  process.stderr.write(`${safeMessage}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
