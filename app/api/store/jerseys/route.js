import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { buildCorsHeaders } from '@/lib/cors';
import {
  DEFAULT_PIX_DISCOUNT_PERCENT,
  JERSEY_LINE_KEYS,
  STORE_JERSEYS_TABLE,
  calculatePixPrice,
  jerseyPublicUrl,
  normalizeJerseySizes,
} from '@/lib/constants/jerseys';

/**
 * GET /api/store/jerseys
 * Endpoint público read-only para consumo em tempo real pela loja `jm-barberclub-store`.
 * Retorna exclusivamente camisas ATIVAS (`is_active = true`), ordenadas por `display_order ASC`.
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
    let query = admin
      .from(STORE_JERSEYS_TABLE)
      .select(
        'id, name, club, league, line, price, pix_discount_percent, description, sizes, stock_quantity, image_path, image_url, display_order, updated_at'
      )
      .eq('is_active', true)
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: false })
      .limit(200);

    if (lineFilter === JERSEY_LINE_KEYS.PREMIUM || lineFilter === JERSEY_LINE_KEYS.BASIC) {
      query = query.eq('line', lineFilter);
    }

    const { data, error } = await query;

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
      return {
        id: row.id,
        name: row.name,
        club: row.club || '',
        league: row.league || '',
        line: row.line === JERSEY_LINE_KEYS.BASIC ? JERSEY_LINE_KEYS.BASIC : JERSEY_LINE_KEYS.PREMIUM,
        price,
        pix_discount_percent: pixDiscountPercent,
        pix_price: calculatePixPrice(price, pixDiscountPercent),
        description: row.description || '',
        sizes: normalizeJerseySizes(row.sizes),
        stock_quantity:
          row.stock_quantity !== null && row.stock_quantity !== undefined
            ? Number(row.stock_quantity)
            : null,
        image_url: rawImage ? jerseyPublicUrl(rawImage) : null,
        display_order: Number(row.display_order || 0),
        updated_at: row.updated_at || null,
      };
    });

    return NextResponse.json({ data: items, total: items.length }, { status: 200, headers });
  } catch (err) {
    console.error('[api/store/jerseys] Erro inesperado:', err);
    return NextResponse.json(
      { error: 'Erro interno ao consultar o catálogo da loja.' },
      { status: 500, headers }
    );
  }
}
