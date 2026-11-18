import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

// Provider API keys are stored encrypted with AES-256-GCM. The key is derived from BETTER_AUTH_SECRET,
// so rotating that secret makes stored provider keys unreadable and they must be entered again.

function encryptionKey(secret = process.env.BETTER_AUTH_SECRET) {
  if (!secret || secret.length < 32) throw new Error("BETTER_AUTH_SECRET es necesario para cifrar las claves de los proveedores.");
  return Buffer.from(hkdfSync("sha256", secret, "clip-ia", "provider-api-keys:v1", 32));
}

export function encryptSecret(plain: string, secret?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string, secret?: string) {
  const [version, iv, tag, data] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw new Error("Formato de clave cifrada no válido.");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(secret), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}

/** Last characters shown in the admin UI so the owner can tell keys apart without exposing them. */
export function keyHint(key: string) {
  return key.length <= 8 ? "••••" : `••••${key.slice(-4)}`;
}
