// Resolução rigorosa e segura da URL base da aplicação.
// Nunca confia em `x-forwarded-host` fornecido por clientes externos (previne Host Header Injection).

export const CHATBOT_URL = "https://chatbot-jmbarberclub.vercel.app/";
const DEFAULT_PROD_SITE_URL = "https://app-jm-barberclub-pwa.vercel.app";

function normalizeOrigin(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isLocalhostHost(host) {
  return /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(String(host || "").trim());
}

export function getSiteUrl(reqHeaders = null) {
  const fromEnv =
    normalizeOrigin(process.env.NEXT_PUBLIC_SITE_URL) ||
    normalizeOrigin(process.env.SITE_URL) ||
    normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL) ||
    normalizeOrigin(process.env.VERCEL_URL);

  if (fromEnv) {
    return fromEnv;
  }

  const isProd = process.env.NODE_ENV === "production";
  if (isProd) {
    if (typeof console !== "undefined" && console.warn) {
      console.warn(
        "[getSiteUrl] ATENÇÃO: NEXT_PUBLIC_SITE_URL não configurada em produção; usando fallback seguro."
      );
    }
    return DEFAULT_PROD_SITE_URL;
  }

  // Em desenvolvimento local, aceita apenas Host local (nunca x-forwarded-host arbitrário)
  if (reqHeaders) {
    const rawHost = String(reqHeaders.get?.("host") || "").trim();
    if (isLocalhostHost(rawHost)) {
      return `http://${rawHost}`;
    }
  }

  return "http://localhost:3000";
}
