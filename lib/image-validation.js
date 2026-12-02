// Validação compartilhada de uploads de imagem por assinatura binária (magic bytes) e tamanho máximo.

export const MAX_IMAGE_UPLOAD_BYTES = 3 * 1024 * 1024; // 3 MB

/**
 * Inspeciona os magic bytes do buffer e retorna extensão e MIME seguros
 * apenas para JPEG, PNG ou WebP. Retorna null para qualquer outro formato.
 */
export function sniffImageBuffer(buf) {
  if (!buf || buf.length < 12) return null;

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }

  // WebP: RIFF....WEBP
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }

  return null;
}

/**
 * Valida um objeto File/Blob recebido via FormData:
 * - Limite máximo de 3 MB
 * - Magic bytes estritos (JPEG, PNG ou WebP)
 * Retorna `{ ok: true, buffer, ext, mime }` ou `{ ok: false, error }`.
 */
export async function validateImageUpload(file, { maxBytes = MAX_IMAGE_UPLOAD_BYTES } = {}) {
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    return { ok: false, error: "Nenhum arquivo de imagem válido enviado." };
  }

  const size = Number(file.size || 0);
  if (size <= 0) {
    return { ok: false, error: "O arquivo de imagem está vazio." };
  }
  if (size > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `A imagem precisa ter no máximo ${maxMb} MB.` };
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (buffer.length <= 0 || buffer.length > maxBytes) {
    const maxMb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `A imagem precisa ter no máximo ${maxMb} MB.` };
  }

  const detected = sniffImageBuffer(buffer);
  if (!detected) {
    return {
      ok: false,
      error: "Formato de imagem não suportado. Envie apenas JPG, PNG ou WebP válidos.",
    };
  }

  return {
    ok: true,
    buffer,
    ext: detected.ext,
    mime: detected.mime,
  };
}
