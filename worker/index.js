// worker/index.js
//
// O @ducanh2912/next-pwa procura automaticamente por este arquivo
// (worker/index.js na raiz do projeto) e injeta o conteúdo dele via
// importScripts() dentro do public/sw.js gerado a cada build de
// produção. É aqui — e não no public/sw.js, que é sobrescrito a cada
// build — que ficam os listeners de Web Push.
//
// Sem este arquivo, a API /api/push/send até envia a notificação com
// sucesso, mas nenhum aviso aparece no aparelho do barbeiro: é o
// service worker quem precisa escutar o evento "push" e chamar
// showNotification.

function sanitizeTargetUrl(rawUrl, fallbackPath = '/admin') {
  if (typeof rawUrl !== 'string') return fallbackPath;
  const trimmed = rawUrl.trim();
  if (!trimmed) return fallbackPath;

  // Caminho relativo seguro (bloqueia protocol-relative "//evil.com" e backslashes)
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('\\')) return fallbackPath;
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}` || fallbackPath;
    }
  } catch {
    return fallbackPath;
  }

  return fallbackPath;
}

self.addEventListener('message', (event) => {
  const type = event?.data?.type;
  if (type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (type === 'CLEAR_ADMIN_CACHES' || type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => type === 'CLEAR_ALL_CACHES' || !k.startsWith('workbox-precache-'))
              .map((k) => caches.delete(k))
          )
        )
        .catch(() => {})
    );
  }
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'JM Barberclub', body: event.data ? event.data.text() : '' };
  }

  const safeUrl = sanitizeTargetUrl(data.url, '/admin');
  const rawTitle = typeof data.title === 'string' ? data.title.trim() : '';
  // Remove eventual "from" literal enviado por chamadores externos (ex.: "Novo agendamento! from JM Barberclub")
  const title = rawTitle
    ? rawTitle.replace(/\s+\bfrom\s+JM\s+Barberclub\b/gi, ' • JM Barberclub').trim()
    : 'JM Barberclub';
  const options = {
    body: data.body || '',
    icon: data.icon || '/icons/logo-192.png',
    badge: data.badge || '/icons/logo-192.png',
    data: { url: safeUrl },
    // "tag" agrupa avisos do mesmo agendamento: se o disparo acontecer
    // duas vezes (painel + webhook), o aparelho substitui em vez de
    // empilhar duas notificações iguais.
    tag: data.tag || undefined,
    // A tag já substitui um aviso anterior do mesmo agendamento. Não tocar
    // de novo em uma repetição evita barulho caso a ponte faça retry.
    renotify: false,
    vibrate: [120, 60, 120],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = sanitizeTargetUrl(event.notification.data?.url, '/admin');
  const fullTargetUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if (
          client.url.startsWith(self.location.origin) &&
          client.url.includes(targetUrl) &&
          'focus' in client
        ) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullTargetUrl);
      }
    })
  );
});
