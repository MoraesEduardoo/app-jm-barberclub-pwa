// Constantes e utilitários puros do catálogo isolado de Camisas (jm-barberclub-store).
// Este módulo NÃO possui qualquer relação com comissões, caixa ou financeiro dos barbeiros.

export const STORE_JERSEYS_TABLE = 'store_jerseys';
export const STORE_SETTINGS_TABLE = 'store_settings';
export const STORE_JERSEYS_BUCKET = 'store-jerseys';
export const STORE_PUBLIC_URL =
  process.env.NEXT_PUBLIC_STORE_URL || 'https://jm-barberclub-store.vercel.app';
export const DEFAULT_STORE_PIX_KEY =
  (process.env.NEXT_PUBLIC_STORE_PIX_KEY || '83996646306').trim();
export const DEFAULT_BASIC_COST_PRICE = 25;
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
    defaultCostPrice: '25,00',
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

/**
 * Calcula margem e lucro bruto unitário da camisa (`venda - compra` e `venda PIX - compra`).
 * 100% isolado das comissões de serviços da barbearia.
 */
export function calculateJerseyProfit(
  price,
  costPrice,
  discountPercent = DEFAULT_PIX_DISCOUNT_PERCENT
) {
  const sale = Number(price);
  const safeSale = Number.isFinite(sale) && sale >= 0 ? sale : 0;
  const pixPrice = calculatePixPrice(safeSale, discountPercent);

  if (costPrice === null || costPrice === undefined || String(costPrice).trim() === '') {
    return {
      hasCost: false,
      costPrice: null,
      grossProfit: null,
      pixPrice,
      pixProfit: null,
      marginPercent: null,
    };
  }

  const cost = Number(costPrice);
  if (!Number.isFinite(cost) || cost < 0) {
    return {
      hasCost: false,
      costPrice: null,
      grossProfit: null,
      pixPrice,
      pixProfit: null,
      marginPercent: null,
    };
  }

  const saleCents = Math.round(safeSale * 100);
  const pixCents = Math.round(pixPrice * 100);
  const costCents = Math.round(cost * 100);
  const grossProfit = Number(((saleCents - costCents) / 100).toFixed(2));
  const pixProfit = Number(((pixCents - costCents) / 100).toFixed(2));
  const marginPercent =
    safeSale > 0 ? Number((((safeSale - cost) / safeSale) * 100).toFixed(1)) : 0;

  return {
    hasCost: true,
    costPrice: Number((costCents / 100).toFixed(2)),
    grossProfit,
    pixPrice,
    pixProfit,
    marginPercent,
  };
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
 * Normaliza o mapa opcional de estoque por tamanho (`{ P: 2, M: 0, G: 5 }`),
 * mantendo apenas tamanhos válidos em `JERSEY_SIZES` com inteiros >= 0 (0 = esgotado).
 */
export function normalizeSizeStock(rawSizeStock, allowedSizes = null) {
  if (!rawSizeStock || typeof rawSizeStock !== 'object' || Array.isArray(rawSizeStock)) {
    return {};
  }
  const validSet = new Set(
    Array.isArray(allowedSizes) && allowedSizes.length > 0
      ? normalizeJerseySizes(allowedSizes)
      : JERSEY_SIZES
  );
  const clean = {};
  for (const size of JERSEY_SIZES) {
    if (!validSet.has(size)) continue;
    const rawVal = rawSizeStock[size] ?? rawSizeStock[size.toLowerCase()];
    if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') continue;
    const parsed = Number.parseInt(String(rawVal).trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100000) {
      clean[size] = parsed;
    }
  }
  return clean;
}

/**
 * Retorna os tamanhos efetivamente compráveis na loja (exclui tamanhos marcados com estoque 0 / esgotado).
 */
export function resolveAvailableSizes(configuredSizes, sizeStock = {}) {
  const normalized = normalizeJerseySizes(configuredSizes);
  const cleanStock = normalizeSizeStock(sizeStock);
  return normalized.filter((size) => cleanStock[size] !== 0);
}

/**
 * Reconstrói a lista completa de tamanhos configurados (ativos + esgotados registrados em size_stock).
 */
export function mergeAllConfiguredSizes(sizes, sizeStock = {}) {
  const combined = new Set(normalizeJerseySizes(sizes));
  if (sizeStock && typeof sizeStock === 'object' && !Array.isArray(sizeStock)) {
    for (const key of Object.keys(sizeStock)) {
      const upper = String(key || '').trim().toUpperCase();
      if (JERSEY_SIZES.includes(upper)) combined.add(upper);
    }
  }
  return JERSEY_SIZES.filter((s) => combined.has(s));
}

/**
 * Soma o estoque total quando houver controle unitário em `size_stock`.
 */
export function computeTotalStockFromSizeStock(sizeStock) {
  const clean = normalizeSizeStock(sizeStock);
  const values = Object.values(clean);
  if (values.length === 0) return null;
  return values.reduce((acc, n) => acc + n, 0);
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
