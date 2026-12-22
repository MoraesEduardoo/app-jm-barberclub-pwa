import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { buildCorsHeaders } from '@/lib/cors';
import {
  DEFAULT_PIX_DISCOUNT_PERCENT,
  DEFAULT_STORE_PIX_KEY,
  JERSEY_LINE_KEYS,
  STORE_JERSEYS_TABLE,
  STORE_SETTINGS_TABLE,
  calculatePixPrice,
  computeTotalStockFromSizeStock,
  jerseyPublicUrl,
  mergeAllConfiguredSizes,
  normalizeSizeStock,
  resolveAvailableSizes,
} from '@/lib/constants/jerseys';

/**
 * GET /api/store/jerseys
 * Endpoint público read-only para consumo em tempo real pela loja `jm-barberclub-store`.
 * Retorna exclusivamente camisas ATIVAS (`is_active = true`), ordenadas por `display_order ASC`.
 * Compatível com `sizes` (compráveis), `all_sizes` e `size_stock` (estoque por tamanho / esgotado).
 * 100% isolado de barbeiros, agendamentos, comissões e caixa.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function OPTIONS(request) {
  return new NextResponse(null, {
    status: 204,
    headers: buildCorsHeaders(request, { methods: 'GET, OPTIONS' }),
  });
}

export async function GET(request) {
  const headers = buildCorsHeaders(request, { methods: 'GET, OPTIONS' });

  try {
    const { searchParams } = new URL(request.url);
    const lineFilter = (searchParams.get('line') || '').trim().toLowerCase();

    const admin = createAdminClient();
    const runQuery = (selectCols) => {
      let query = admin
        .from(STORE_JERSEYS_TABLE)
        .select(selectCols)
        .eq('is_active', true)
        .order('display_order', { ascending: true })
        .order('created_at', { ascending: false })
        .limit(200);

      if (lineFilter === JERSEY_LINE_KEYS.PREMIUM || lineFilter === JERSEY_LINE_KEYS.BASIC) {
        query = query.eq('line', lineFilter);
      }
      return query;
    };

    const fullCols =
      'id, name, club, league, line, price, pix_discount_percent, description, sizes, size_stock, stock_quantity, image_path, image_url, display_order, updated_at';
    const legacyCols =
      'id, name, club, league, line, price, pix_discount_percent, description, sizes, stock_quantity, image_path, image_url, display_order, updated_at';

    let { data, error } = await runQuery(fullCols);
    if (error && String(error.message || '').toLowerCase().includes('size_stock')) {
      const retry = await runQuery(legacyCols);
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      console.error('[api/store/jerseys] Erro ao consultar catálogo:', error.message);
      return NextResponse.json(
        { error: 'Não foi possível carregar o catálogo da loja.' },
        { status: 500, headers }
      );
    }

    const items = (data || []).map((row) => {
      const price = Number(row.price || 0);
      const pixDiscountPercent = Number(
        row.pix_discount_percent ?? DEFAULT_PIX_DISCOUNT_PERCENT
      );
      const rawImage = row.image_url || row.image_path || '';
      const sizeStock = normalizeSizeStock(row.size_stock);
      const allSizes = mergeAllConfiguredSizes(row.sizes, sizeStock);
      const availableSizes = resolveAvailableSizes(allSizes, sizeStock);
      const totalFromSizes = computeTotalStockFromSizeStock(sizeStock);

      return {
        id: row.id,
        name: row.name,
        club: row.club || '',
        league: row.league || '',
        line:
          row.line === JERSEY_LINE_KEYS.BASIC
            ? JERSEY_LINE_KEYS.BASIC
            : JERSEY_LINE_KEYS.PREMIUM,
        price,
        pix_discount_percent: pixDiscountPercent,
        pix_price: calculatePixPrice(price, pixDiscountPercent),
        description: row.description || '',
        sizes: availableSizes,
        all_sizes: allSizes,
        size_stock: sizeStock,
        stock_quantity:
          row.stock_quantity !== null && row.stock_quantity !== undefined
            ? Number(row.stock_quantity)
            : totalFromSizes,
        image_url: rawImage ? jerseyPublicUrl(rawImage) : null,
        display_order: Number(row.display_order || 0),
        updated_at: row.updated_at || null,
      };
    });

    // Busca a chave PIX configurada da loja (fallback seguro para 83996646306)
    let storePixKey = DEFAULT_STORE_PIX_KEY;
    try {
      const { data: settingsRow } = await admin
        .from(STORE_SETTINGS_TABLE)
        .select('pix_key')
        .eq('id', 1)
        .maybeSingle();
      if (settingsRow?.pix_key && String(settingsRow.pix_key).trim()) {
        storePixKey = String(settingsRow.pix_key).trim();
      }
    } catch {
      // tabela store_settings ainda não migrada — mantém DEFAULT_STORE_PIX_KEY
    }

    return NextResponse.json(
      { data: items, total: items.length, pix_key: storePixKey },
      { status: 200, headers }
    );
  } catch (err) {
    console.error('[api/store/jerseys] Erro inesperado:', err);
    return NextResponse.json(
      { error: 'Erro interno ao consultar o catálogo da loja.' },
      { status: 500, headers }
    );
  }
}
