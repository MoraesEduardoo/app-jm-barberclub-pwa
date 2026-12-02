import crypto from 'node:crypto';
import webpush from 'web-push';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireBarber } from '@/lib/auth-server';
import { hasPermission, isLeadership, PERMISSION_KEYS } from '@/lib/auth';

export const runtime = 'nodejs';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let vapidConfigured = false;

function hasValidWebhookSecret(request) {
  const expected = (process.env.PUSH_WEBHOOK_SECRET || '').trim();
  if (!expected) return false;

  const headerSecret = (request.headers.get('x-push-secret') || '').trim();
  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const provided = headerSecret || (bearerMatch ? bearerMatch[1].trim() : '');

  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function ensureVapid() {
  if (vapidConfigured) return true;
  const subject = process.env.VAPID_SUBJECT || 'mailto:contato@jmbarberclub.com.br';
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;

  if (!publicKey || !privateKey) {
    return false;
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
    return true;
  } catch (err) {
    console.error('Erro ao configurar VAPID:', err);
    return false;
  }
}

export async function POST(request) {
  try {
    // Autenticação obrigatória: segredo webhook válido OU sessão de barbeiro autenticada
    const isInternalWebhook = hasValidWebhookSecret(request);
    let ctx = null;
    if (!isInternalWebhook) {
      ctx = await requireBarber();
      if (ctx.error) {
        return Response.json(
          { success: false, error: 'Não autorizado.' },
          { status: 401 }
        );
      }
    }

    if (!ensureVapid()) {
      return Response.json(
        { success: false, error: 'Serviço de notificações indisponível.' },
        { status: 503 }
      );
    }

    const payloadBody = await request.json().catch(() => ({}));
    const rawTitle = payloadBody?.title || 'JM Barberclub — Teste';
    const rawBody =
      payloadBody?.body || 'Notificações push estão ativas e funcionando no seu dispositivo!';
    const title = String(rawTitle).trim().slice(0, 120) || 'JM Barberclub — Teste';
    const body = String(rawBody).trim().slice(0, 300);
    const requestedTargetId = payloadBody?.barberId || payloadBody?.userId || null;

    let targetId = requestedTargetId ? String(requestedTargetId).trim() : null;
    if (targetId && !UUID_REGEX.test(targetId)) {
      return Response.json(
        { success: false, error: 'Identificador do destinatário inválido.' },
        { status: 400 }
      );
    }

    // Sem webhook interno, barbeiros comuns só podem enviar teste para si mesmos;
    // broadcast global ou envio para outros exige liderança/MANAGE_TEAM.
    if (!isInternalWebhook && ctx?.barber) {
      const canBroadcast =
        isLeadership(ctx.barber) || hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_TEAM);
      if (!canBroadcast) {
        if (targetId && String(targetId) !== String(ctx.barber.id)) {
          return Response.json(
            { success: false, error: 'Sem permissão para enviar notificações para outros profissionais.' },
            { status: 403 }
          );
        }
        targetId = String(ctx.barber.id);
      }
    }

    const supabase = ctx?.supabase || createAdminClient();

    let query = supabase.from('push_subscriptions').select('*');
    if (targetId) {
      query = query.eq('barber_id', targetId);
    }

    const { data: subscriptions, error } = await query;

    if (error || !subscriptions || subscriptions.length === 0) {
      return Response.json(
        { success: false, message: 'Nenhuma subscrição push ativa encontrada para este barbeiro.' },
        { status: 200 }
      );
    }

    const payload = JSON.stringify({
      title,
      body,
      icon: '/icons/logo-192.png',
      badge: '/icons/logo-192.png',
      url: '/admin/agenda',
    });

    const notifications = subscriptions.map(async (sub) => {
      const pushSubscription = {
        endpoint: sub.endpoint,
        keys: { p256dh: sub.p256dh, auth: sub.auth },
      };

      try {
        await webpush.sendNotification(pushSubscription, payload);
      } catch (err) {
        if (err.statusCode === 410 || err.statusCode === 404) {
          await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
        } else {
          console.error('Erro ao enviar push notification:', err);
        }
      }
    });

    await Promise.all(notifications);
    return Response.json({ success: true, sentCount: subscriptions.length });
  } catch (err) {
    console.error('[api/push/send] Erro inesperado:', err);
    return Response.json({ success: false, error: 'Erro interno ao enviar notificação.' }, { status: 500 });
  }
}