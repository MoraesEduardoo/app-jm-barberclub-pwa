"use client";

import { logoutBarberAction } from "@/lib/actions/barber-auth";

async function clearAdminBrowserCaches() {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.clear();
    }
  } catch {}

  try {
    if (typeof window !== "undefined" && "caches" in window) {
      const keys = await window.caches.keys();
      await Promise.all(
        keys
          .filter((name) => !name.startsWith("workbox-precache-"))
          .map((name) => window.caches.delete(name))
      );
    }
  } catch {}

  try {
    if (
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      navigator.serviceWorker.controller
    ) {
      navigator.serviceWorker.controller.postMessage({ type: "CLEAR_ADMIN_CACHES" });
    }
  } catch {}
}

/**
 * Encerra a sessão direta do painel (remove cookie jm_barber_session),
 * limpa caches do PWA/sessão para evitar retenção de telas administrativas e redireciona para /login.
 */
export async function endSession() {
  try {
    await Promise.allSettled([logoutBarberAction(), clearAdminBrowserCaches()]);
  } catch {}
  window.location.replace("/login");
}
