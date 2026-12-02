import { NextResponse } from "next/server";

const SESSION_COOKIE_NAME = "jm_barber_session";
const encoder = new TextEncoder();

function base64UrlToBytes(input) {
  const normalized = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Valida assinatura HMAC-SHA256 e expiração do cookie `jm_barber_session`
 * no Edge Runtime (Web Crypto API, comparação em tempo constante).
 * Falha fechado se `SESSION_SECRET` não estiver configurada.
 */
async function hasValidSessionToken(token) {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!payload || !signature) return false;

  const secret = (process.env.SESSION_SECRET || "").trim();
  if (!secret) {
    return false;
  }

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const sigBytes = base64UrlToBytes(signature);
    const isValidSig = await crypto.subtle.verify(
      "HMAC",
      key,
      sigBytes,
      encoder.encode(payload)
    );
    if (!isValidSig) return false;

    const payloadJson = new TextDecoder().decode(base64UrlToBytes(payload));
    const data = JSON.parse(payloadJson);
    if (!data || !data.barberId) return false;
    if (!data.exp || Date.now() > Number(data.exp)) return false;

    return true;
  } catch {
    return false;
  }
}

export async function middleware(request) {
  const { pathname } = request.nextUrl;
  const isServerAction = request.headers.has("next-action");

  const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const hasSession = await hasValidSessionToken(rawCookie);

  function redirectTo(path, clearCookie = false) {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = "";
    const res = NextResponse.redirect(url);
    if (clearCookie) {
      res.cookies.delete(SESSION_COOKIE_NAME);
    }
    return res;
  }

  // Raiz (/) ou /admin exato -> direciona para /admin/agenda (se sessão válida) ou /login
  if (!isServerAction && (pathname === "/" || pathname === "/admin")) {
    return redirectTo(hasSession ? "/admin/agenda" : "/login", Boolean(rawCookie && !hasSession));
  }

  // Sem sessão válida tentando abrir o painel administrativo -> redireciona para /login
  if (!hasSession && pathname.startsWith("/admin") && !isServerAction) {
    return redirectTo("/login", Boolean(rawCookie));
  }

  // Sessão válida tentando abrir /login -> redireciona direto para a agenda
  if (hasSession && pathname === "/login" && !isServerAction) {
    return redirectTo("/admin/agenda");
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json|workbox-.*|worker-.*|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
