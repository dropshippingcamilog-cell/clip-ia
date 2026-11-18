import "server-only";

import { fileTypeFromBuffer } from "file-type";
import { channelFieldsSchema, isAllowedAvatarUrl, LOGO_TYPES, MAX_LOGO_BYTES } from "@/lib/channels";

export type ChannelForm = {
  name: string;
  color: string;
  sourceUrl: string | null;
  defaults: Record<string, unknown>;
  /** New logo to store, already checked to be a real PNG, JPEG or WebP image. */
  logo: { bytes: Uint8Array; extension: "png" | "jpg" | "webp" } | null;
  removeLogo: boolean;
};

/** Reads the create/edit channel form (multipart): text fields, an uploaded logo or a platform picture address. */
export async function readChannelForm(request: Request): Promise<{ form: ChannelForm } | { error: string }> {
  const data = await request.formData().catch(() => null);
  if (!data) return { error: "No se pudo leer el formulario." };
  let defaults: unknown = {};
  try { defaults = JSON.parse(String(data.get("defaults") ?? "{}")); } catch { return { error: "Los ajustes del canal no son válidos." }; }
  const parsed = channelFieldsSchema.safeParse({
    name: String(data.get("name") ?? ""),
    color: String(data.get("color") ?? ""),
    sourceUrl: String(data.get("sourceUrl") ?? ""),
    defaults,
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { error: field === "name" ? "El nombre del canal debe tener entre 1 y 60 caracteres." : field === "sourceUrl" ? "El enlace del canal no es válido." : "Revisa los datos del canal." };
  }

  let bytes: Uint8Array | null = null;
  const file = data.get("logo");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_LOGO_BYTES) return { error: "El logo debe pesar menos de 3 MB." };
    bytes = new Uint8Array(await file.arrayBuffer());
  } else {
    const avatarUrl = String(data.get("avatarUrl") ?? "");
    if (avatarUrl) {
      if (!isAllowedAvatarUrl(avatarUrl)) return { error: "No se pudo usar la foto de ese canal." };
      const response = await fetch(avatarUrl, { redirect: "error", signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!response?.ok) return { error: "No se pudo descargar la foto del canal. Súbela a mano." };
      const buffer = new Uint8Array(await response.arrayBuffer());
      if (buffer.byteLength > MAX_LOGO_BYTES) return { error: "La foto del canal es demasiado grande." };
      bytes = buffer;
    }
  }

  let logo: ChannelForm["logo"] = null;
  if (bytes) {
    // Trust the bytes, not the file name: only real PNG, JPEG or WebP images are kept.
    const type = await fileTypeFromBuffer(bytes);
    const extension = type ? LOGO_TYPES[type.mime] : undefined;
    if (!extension) return { error: "El logo debe ser una imagen PNG, JPG o WebP." };
    logo = { bytes, extension };
  }

  return {
    form: {
      name: parsed.data.name,
      color: parsed.data.color.toLowerCase(),
      sourceUrl: parsed.data.sourceUrl ? parsed.data.sourceUrl : null,
      defaults: parsed.data.defaults,
      logo,
      removeLogo: data.get("removeLogo") === "true",
    },
  };
}
