import { NextResponse } from 'next/server';
import { requireBarber } from '@/lib/auth-server';

export const runtime = 'nodejs';

function isValidPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string') return false;
  const trimmed = endpoint.trim();
  return trimmed.startsWith('https://') && trimmed.length >= 20 && trimmed.length <= 2048;
}

export async function POST(request) {
  const ctx = await requireBarber();
  if (ctx.error) {
    return NextResponse.json({ error: 'Sessão inválida ou expirada.' }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Corpo da requisição inválido (JSON esperado).' },
      { status: 400 }
    );
  }

  const { subscription } = payload || {};

  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return NextResponse.json(
      { error: 'Objeto "subscription" inválido ou incompleto (endpoint, p256dh e auth são obrigatórios).' },
      { status: 400 }
    );
  }

  if (!isValidPushEndpoint(subscription.endpoint)) {
    return NextResponse.json(
      { error: 'Endpoint de inscrição push inválido.' },
      { status: 400 }
    );
  }

  // Vincula estritamente ao barbeiro da sessão autenticada (ignora barberId arbitrário do corpo)
  const barberId = ctx.barber.id;
  const supabase = ctx.supabase;
  const userAgent = (request.headers.get('user-agent') || '').slice(0, 300) || null;

  const fullRow = {
    barber_id: barberId,
    subscription: {
      endpoint: subscription.endpoint.trim(),
      keys: {
        p256dh: String(subscription.keys.p256dh),
        auth: String(subscription.keys.auth),
      },
    },
    endpoint: subscription.endpoint.trim(),
    p256dh: String(subscription.keys.p256dh),
    auth: String(subscription.keys.auth),
    user_agent: userAgent,
  };

  let { data, error } = await supabase
    .from('push_subscriptions')
    .upsert(fullRow, { onConflict: 'endpoint' })
    .select('id, barber_id')
    .single();

  if (error && error.message && (error.message.includes('column') || error.message.includes('does not exist'))) {
    console.warn('[PUSH SUBSCRIBE] Retentando com colunas padrão do schema:', error.message);
    const minimalRow = {
      barber_id: barberId,
      endpoint: subscription.endpoint.trim(),
      p256dh: String(subscription.keys.p256dh),
      auth: String(subscription.keys.auth),
    };

    const retryResult = await supabase
      .from('push_subscriptions')
      .upsert(minimalRow, { onConflict: 'endpoint' })
      .select('id, barber_id')
      .single();

    data = retryResult.data;
    error = retryResult.error;
  }

  if (error) {
    console.error('[PUSH SUBSCRIBE ERROR]:', error);
    return NextResponse.json(
      { error: 'Não foi possível salvar a inscrição de notificações.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, subscriptionId: data?.id, barberId: data?.barber_id || barberId });
}

export async function DELETE(request) {
  const ctx = await requireBarber();
  if (ctx.error) {
    return NextResponse.json({ error: 'Sessão inválida ou expirada.' }, { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Corpo da requisição inválido (JSON esperado).' },
      { status: 400 }
    );
  }

  const { endpoint } = payload || {};

  if (!isValidPushEndpoint(endpoint)) {
    return NextResponse.json(
      { error: 'O campo "endpoint" é obrigatório e deve ser uma URL HTTPS válida.' },
      { status: 400 }
    );
  }

  // Remove estritamente inscrições pertencentes ao barbeiro autenticado
  const barberId = ctx.barber.id;
  const { error } = await ctx.supabase
    .from('push_subscriptions')
    .delete()
    .eq('endpoint', endpoint.trim())
    .eq('barber_id', barberId);

  if (error) {
    console.error('[PUSH UNSUBSCRIBE ERROR]:', error);
    return NextResponse.json(
      { error: 'Não foi possível remover a inscrição de notificações.' },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true });
}