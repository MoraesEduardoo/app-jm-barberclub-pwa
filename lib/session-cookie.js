import { cookies } from "next/headers";
import crypto from "crypto";

export const SESSION_COOKIE_NAME = "jm_barber_session";

function getSessionSecret() {
  const configured = (process.env.SESSION_SECRET || "").trim();
  if (configured) return configured;

  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET não configurada no ambiente de produção.");
  }

  // Apenas em desenvolvimento local: gera chave efêmera por processo (zero segredo hardcoded)
  if (!globalThis.__jmDevSessionSecret) {
    globalThis.__jmDevSessionSecret = crypto.randomBytes(32).toString("hex");
    console.warn("[session-cookie] SESSION_SECRET ausente em dev; usando chave efêmera em memória.");
  }
  return globalThis.__jmDevSessionSecret;
}

function base64url(str) {
  return Buffer.from(str).toString("base64url");
}

function fromBase64url(str) {
  return Buffer.from(str, "base64url").toString("utf-8");
}

function sign(value) {
  return crypto.createHmac("sha256", getSessionSecret()).update(value).digest("base64url");
}

function safeSignatureEquals(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createSessionToken(barber) {
  const data = {
    barberId: barber.id,
    name: barber.name,
    phone: barber.phone,
    role: barber.role,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 dias
  };

  const payload = base64url(JSON.stringify(data));
  const signature = sign(payload);
  return `${payload}.${signature}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;

  try {
    const expectedSignature = sign(payload);
    if (!safeSignatureEquals(signature, expectedSignature)) {
      return null;
    }

    const data = JSON.parse(fromBase64url(payload));
    if (!data || !data.barberId) return null;
    if (!data.exp || Date.now() > data.exp) return null; // Expirado ou sem exp
    return data;
  } catch {
    return null;
  }
}

/**
 * Grava o cookie de sessão do barbeiro no cabeçalho HTTP
 */
export async function setBarberSessionCookie(barber) {
  const cookieStore = await cookies();
  const token = createSessionToken(barber);

  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 30 * 24 * 60 * 60, // 30 dias
  });

  return token;
}

/**
 * Obtém a sessão do barbeiro através do cookie
 */
export async function getBarberSessionFromCookie() {
  try {
    const cookieStore = await cookies();
    const cookie = cookieStore.get(SESSION_COOKIE_NAME);
    if (!cookie?.value) return null;
    return verifySessionToken(cookie.value);
  } catch {
    return null;
  }
}

/**
 * Remove o cookie de sessão (Logout)
 */
export async function clearBarberSessionCookie() {
  try {
    const cookieStore = await cookies();
    cookieStore.delete(SESSION_COOKIE_NAME);
  } catch {}
}
