const isDev = process.env.NODE_ENV === 'development'

const withPWA = require('@ducanh2912/next-pwa').default({
  dest: 'public',
  cacheStartUrl: false,
  cacheOnFrontEndNav: false,
  aggressiveFrontEndNavCaching: false,
  reloadOnOnline: true,
  extendDefaultRuntimeCaching: false,
  disable: isDev,
  workboxOptions: {
    skipWaiting: true,
    clientsClaim: true,
    cleanupOutdatedCaches: true,
    disableDevLogs: true,
    runtimeCaching: [
      {
        // Rotas administrativas, APIs, login e payloads RSC/navegação: nunca reter em cache do PWA
        urlPattern: ({ url, request }) =>
          url.pathname.startsWith('/admin') ||
          url.pathname.startsWith('/api/') ||
          url.pathname.startsWith('/login') ||
          request.mode === 'navigate' ||
          request.headers.get('RSC') === '1' ||
          request.headers.get('Next-Router-Prefetch') === '1',
        handler: 'NetworkOnly',
      },
      {
        // Assets imutáveis com hash gerados pelo Next.js
        urlPattern: ({ url }) => url.pathname.startsWith('/_next/static/'),
        handler: 'CacheFirst',
        options: {
          cacheName: 'jm-admin-next-static',
          expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 30 },
          cacheableResponse: { statuses: [0, 200] },
        },
      },
      {
        // Fotos da galeria, serviços e avatares no Supabase Storage (/storage/v1/object/public/*)
        urlPattern: /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\/.*/i,
        handler: 'CacheFirst',
        options: {
          cacheName: 'supabase-storage-images',
          expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 30 },
          cacheableResponse: { statuses: [0, 200] },
        },
      },
      {
        // Ícones e fontes locais da mesma origem
        urlPattern: ({ request, url }) =>
          url.origin === self.location.origin &&
          (request.destination === 'image' || request.destination === 'font'),
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'jm-admin-local-assets',
          expiration: { maxEntries: 64, maxAgeSeconds: 60 * 60 * 24 * 7 },
          cacheableResponse: { statuses: [0, 200] },
        },
      },
    ],
  },
})

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob: https://*.supabase.co",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://fcm.googleapis.com https://android.googleapis.com https://*.push.services.mozilla.com https://*.notify.windows.com https://web.push.apple.com https://*.push.apple.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
]

const PRIVATE_NO_STORE_HEADERS = [
  { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, private' },
  { key: 'Pragma', value: 'no-cache' },
  { key: 'Expires', value: '0' },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  images: {
    formats: ['image/avif', 'image/webp'],
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
  // Upload da galeria: a foto já chega comprimida (~300 KB), mas o padrão de 1 MB é apertado.
  experimental: {
    serverActions: { bodySizeLimit: '4mb' },
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: SECURITY_HEADERS,
      },
      {
        source: '/admin/:path*',
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: '/api/:path*',
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: '/login',
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        ],
      },
      {
        source: '/workbox-:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        ],
      },
      {
        source: '/worker-:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        ],
      },
    ]
  },
}

module.exports = withPWA(nextConfig)