// Constantes e utilitários puros do catálogo isolado de Camisas (jm-barberclub-store).
// Este módulo NÃO possui qualquer relação com comissões, caixa ou financeiro dos barbeiros.

export const STORE_JERSEYS_TABLE = 'store_jerseys';
export const STORE_JERSEYS_BUCKET = 'store-jerseys';
export const MAX_JERSEY_UPLOAD_BYTES = 3 * 1024 * 1024; // 3 MB
export const DEFAULT_PIX_DISCOUNT_PERCENT = 5;

export const JERSEY_SIZES = ['P', 'M', 'G', 'GG', 'XGG'];

export const JERSEY_LINE_KEYS = {
  PREMIUM: 'premium',
  BASIC: 'basic',
};

export const JERSEY_LINES = [
  {
    key: JERSEY_LINE_KEYS.PREMIUM,
    label: 'Linha Premium 1:1',
    shortLabel: 'Premium 1:1',
    subtitle: 'Padrão Tailandês 1:1',
    suggestedPrice: '349,90',
  },
  {
    key: JERSEY_LINE_KEYS.BASIC,
    label: 'Linha Básica',
    shortLabel: 'Linha Básica',
    subtitle: 'Modelo Torcedor / Essencial',
    suggestedPrice: '149,90',
  },
];

export const JERSEY_LEAGUE_SUGGESTIONS = [
  'Brasileirão • 26/27',
  'LaLiga • 25/26',
  'Premier League • 26/27',
  'Champions League • 25/26',
  'Seleções • 2026',
];

export function getJerseyLineMeta(lineKey) {
  return (
    JERSEY_LINES.find((l) => l.key === lineKey) || JERSEY_LINES[0]
  );
}

/**
 * Calcula o preço com desconto no PIX (padrão 5% OFF), arredondado em 2 casas decimais.
 */
export function calculatePixPrice(price, discountPercent = DEFAULT_PIX_DISCOUNT_PERCENT) {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const pct = Number.isFinite(Number(discountPercent))
    ? Math.min(100, Math.max(0, Number(discountPercent)))
    : DEFAULT_PIX_DISCOUNT_PERCENT;
  const cents = Math.round(num * 100);
  const discountedCents = Math.round((cents * (100 - pct)) / 100);
  return Number((discountedCents / 100).toFixed(2));
}

export function formatBRL(value) {
  const num = Number(value || 0);
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function normalizeJerseySizes(rawSizes) {
  if (!Array.isArray(rawSizes)) return [];
  const validSet = new Set(JERSEY_SIZES);
  const selected = new Set(
    rawSizes
      .map((s) => String(s || '').trim().toUpperCase())
      .filter((s) => validSet.has(s))
  );
  return JERSEY_SIZES.filter((size) => selected.has(size));
}

/**
 * Resolve a URL pública da foto no bucket `store-jerseys` (aceita caminho relativo ou URL completa).
 */
export function jerseyPublicUrl(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  if (!base) return trimmed;
  const cleanPath = trimmed.replace(/^\/+/, '');
  const safePath = cleanPath.split('/').map(encodeURIComponent).join('/');
  return `${base}/storage/v1/object/public/${STORE_JERSEYS_BUCKET}/${safePath}`;
}
