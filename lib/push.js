import crypto from 'node:crypto';
import webpush from 'web-push';
import { createClient } from '@supabase/supabase-js';
import { formatAppointmentDateTimePtBR } from '@/lib/whatsapp';

/**
 * Camada única de Web Push do servidor com privilégios de Admin (Service Role).
 * 
 * IMPORTANTE: este módulo é server-only. Nunca importe em Client Component,
 * senão a VAPID_PRIVATE_KEY vazaria no bundle do navegador.
 */

let vapidConfigured = false;

/** Remove espaços e aspas envolventes eventuais de variáveis de ambiente. */
export function cleanEnvValue(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^["']|["']$/g, '').trim();
}

/**
 * Valida o segredo de webhook (`x-push-secret` ou `Authorization: Bearer ...`)
 * em tempo constante com `crypto.timingSafeEqual`, tolerando espaços/aspas nas env vars.
 * Nunca loga o valor real do segredo.
 */
export function verifyPushWebhookSecret(request) {
  const expected = cleanEnvValue(process.env.PUSH_WEBHOOK_SECRET || '');
  if (!expected) {
    return { ok: false, reason: 'missing_server_secret' };
  }

  const headerSecret = cleanEnvValue(request.headers.get('x-push-secret') || '');
  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const provided = headerSecret || (bearerMatch ? cleanEnvValue(bearerMatch[1]) : '');

  if (!provided) {
    return { ok: false, reason: 'missing_request_header' };
  }

  const bufA = Buffer.from(provided, 'utf8');
  const bufB = Buffer.from(expected, 'utf8');
  if (bufA.length !== bufB.length) {
    return { ok: false, reason: 'secret_length_mismatch' };
  }
  if (!crypto.timingSafeEqual(bufA, bufB)) {
    return { ok: false, reason: 'secret_mismatch' };
  }
  return { ok: true, reason: 'ok' };
}

function ensureVapid() {
  if (vapidConfigured) return true;

  const publicKey = cleanEnvValue(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || ''
  );
  const privateKey = cleanEnvValue(process.env.VAPID_PRIVATE_KEY || '');
  const subject = cleanEnvValue(process.env.VAPID_SUBJECT || '') || 'mailto:contato@jmbarberclub.com.br';

  if (!publicKey || !privateKey) {
    console.error(
      '[push] VAPID não configurado: defina NEXT_PUBLIC_VAPID_PUBLIC_KEY e VAPID_PRIVATE_KEY no ambiente.'
    );
    return false;
  }

  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
    return true;
  } catch (err) {
    console.error('[push] Falha ao configurar chaves VAPID:', err?.message || err);
    return false;
  }
}

// Cria um client do Supabase com Service Role para bypassar o RLS com segurança
function getServiceSupabase() {
  const supabaseUrl = cleanEnvValue(
    process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || ''
  );
  const serviceRoleKey = cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

async function deliver(subscriptions, payload) {
  if (!ensureVapid()) {
    return { sent: 0, failed: subscriptions.length, removed: 0, error: 'VAPID ausente ou inválido' };
  }

  const body = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  const staleIds = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body
        );
        sent += 1;
        console.log('[PUSH SUCESSO]', { barberId: sub.barber_id, tag: payload.tag });
      } catch (err) {
        failed += 1;
        console.error('[PUSH ERRO DETALHADO]:', {
          barberId: sub.barber_id,
          statusCode: err?.statusCode || null,
          message: err?.message || String(err),
        });
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          staleIds.push(sub.id);
        }
      }
    })
  );

  if (staleIds.length > 0) {
    const supabase = getServiceSupabase();
    if (supabase) {
      const { error } = await supabase.from('push_subscriptions').delete().in('id', staleIds);
      if (error) {
        console.error('[push] Não foi possível remover inscrições expiradas:', error.message);
      }
    }
  }

  return { sent, failed, removed: staleIds.length };
}

export async function sendPushToBarbers({ barberIds = null, title, body, url = '/admin/agenda', tag }) {
  if (Array.isArray(barberIds) && barberIds.length === 0) {
    return { sent: 0, failed: 0, removed: 0, message: 'Nenhum destinatário encontrado.' };
  }

  const supabase = getServiceSupabase();
  if (!supabase) {
    console.error('[push] SUPABASE_SERVICE_ROLE_KEY ou SUPABASE_URL ausente nas variáveis de ambiente do servidor.');
    return { sent: 0, failed: 0, removed: 0, error: 'Configuração de servidor incompleta.' };
  }

  let query = supabase.from('push_subscriptions').select('id, barber_id, endpoint, p256dh, auth');

  if (Array.isArray(barberIds) && barberIds.length > 0) {
    query = query.in('barber_id', barberIds);
  }

  const { data: subscriptions, error } = await query;

  if (error) {
    console.error('[push] Não foi possível carregar as inscrições:', error.message);
    return { sent: 0, failed: 0, removed: 0, error: error.message };
  }

  if (!subscriptions || subscriptions.length === 0) {
    console.warn('[push] Nenhuma inscrição Web Push encontrada para os barbeiros informados:', {
      barberIds: Array.isArray(barberIds) ? barberIds : 'all',
      tag,
    });
    return { sent: 0, failed: 0, removed: 0, message: 'Nenhuma inscrição encontrada.' };
  }

  return deliver(subscriptions, {
    title,
    body,
    url,
    tag,
    icon: '/icons/logo-192.png',
    badge: '/icons/logo-192.png',
  });
}

/**
 * Formata o horário do agendamento para a notificação push preservando
 * rigorosamente o horário local da barbearia (America/Fortaleza = UTC-3).
 * Evita a falha onde '2026-10-16' sem hora virava 21:00 (meia-noite UTC - 3h).
 */
export function formatAppointmentPushTime(dateVal, timeVal) {
  // 1. Prioridade máxima: appointment_time explícito (ex: "14:30:00" ou "14:30")
  if (timeVal) {
    const str = String(timeVal).trim();
    if (/^\d{1,2}:\d{2}/.test(str)) {
      const parts = str.split(':');
      const h = parts[0].padStart(2, '0');
      const m = parts[1].slice(0, 2);
      return `${h}:${m}`;
    }
  }

  // 2. Se a string de data possui T e não for meia-noite UTC (T00:00:00)
  if (dateVal && typeof dateVal === 'string' && dateVal.includes('T')) {
    if (!dateVal.includes('T00:00:00')) {
      try {
        const d = new Date(dateVal);
        if (!isNaN(d.getTime())) {
          return d.toLocaleTimeString('pt-BR', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'America/Fortaleza',
          });
        }
      } catch {
        // fallback silencioso
      }
    }
  }

  return '';
}

export function formatAppointmentPushDate(dateVal) {
  if (!dateVal) return '';
  const { dateStr } = formatAppointmentDateTimePtBR(dateVal, null);
  return dateStr || '';
}

/**
 * Formata dia da semana, data exata e horário no fuso America/Fortaleza (sem "Hoje" ambíguo).
 * Ex.: "Quinta, 17/12 às 15:00"
 */
export function formatAppointmentPushWhen(dateVal, timeVal) {
  const { weekdayStr, dateStr, timeStr } = formatAppointmentDateTimePtBR(dateVal, timeVal);
  const exactTime = formatAppointmentPushTime(dateVal, timeVal) || timeStr;
  const datePart = weekdayStr && dateStr ? `${weekdayStr}, ${dateStr}` : (dateStr || weekdayStr);
  if (datePart && exactTime) return `${datePart} às ${exactTime}`;
  if (exactTime) return `às ${exactTime}`;
  return datePart || '';
}

export async function getNotificationRecipientIds(supabase, appointmentBarberId) {
  const recipientSet = new Set();
  if (appointmentBarberId) {
    recipientSet.add(String(appointmentBarberId));
  }

  // Inclui o Chefe/admin ativo para que o proprietário acompanhe agendamentos de toda a equipe
  // (ex.: agendamentos feitos com o William). Barbeiros comuns continuam isolados ao próprio ID.
  try {
    const { data: admins, error } = await supabase
      .from('barbers')
      .select('id, role, active')
      .eq('role', 'admin');

    if (error) {
      console.warn('[push] Aviso ao buscar barbeiros admin para notificação:', error.message);
    } else if (Array.isArray(admins)) {
      for (const admin of admins) {
        if (admin?.id && admin.active !== false) {
          recipientSet.add(String(admin.id));
        }
      }
    }
  } catch (err) {
    console.warn('[push] Exceção ao buscar barbeiros admin:', err?.message || err);
  }

  return Array.from(recipientSet);
}

function isMissingNotificationColumnError(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache')
  );
}

async function persistNotifications(
  supabase,
  recipientIds,
  {
    appointmentId,
    type,
    title,
    message,
    clientName = null,
    serviceName = null,
    appointmentDate = null,
    appointmentTime = null,
  }
) {
  if (!Array.isArray(recipientIds) || recipientIds.length === 0) {
    return { saved: 0, error: null };
  }

  // Evita duplicar linhas na central em caso de retry do webhook / chamada dupla
  let pendingRecipientIds = [...recipientIds];
  if (appointmentId && type) {
    try {
      const { data: existing } = await supabase
        .from('notifications')
        .select('barber_id')
        .eq('appointment_id', appointmentId)
        .eq('type', type)
        .in('barber_id', pendingRecipientIds);

      if (Array.isArray(existing) && existing.length > 0) {
        const alreadySet = new Set(existing.map((r) => String(r.barber_id)));
        pendingRecipientIds = pendingRecipientIds.filter((id) => !alreadySet.has(String(id)));
      }
    } catch {
      // prossegue com insert
    }
  }

  if (pendingRecipientIds.length === 0) {
    return { saved: 0, deduplicated: true, error: null };
  }

  const normalizedDate = appointmentDate ? String(appointmentDate).slice(0, 10) : null;
  const fullRows = pendingRecipientIds.map((barberId) => ({
    barber_id: barberId,
    appointment_id: appointmentId || null,
    type,
    title,
    message,
    body: message,
    read: false,
    is_read: false,
    client_name: clientName,
    service_name: serviceName,
    appointment_date: normalizedDate,
    appointment_time: appointmentTime,
  }));

  let { error } = await supabase.from('notifications').insert(fullRows);

  // Fallback 1: schema com body / is_read (sem message / read)
  if (error && isMissingNotificationColumnError(error)) {
    console.warn('[push] Retentando insert em notifications com schema (body/is_read):', error.message);
    const bodyRows = pendingRecipientIds.map((barberId) => ({
      barber_id: barberId,
      appointment_id: appointmentId || null,
      type,
      title,
      body: message,
      client_name: clientName,
      service_name: serviceName,
      appointment_date: normalizedDate,
      appointment_time: appointmentTime,
      is_read: false,
    }));
    const retryBody = await supabase.from('notifications').insert(bodyRows);
    error = retryBody.error;
  }

  // Fallback 2: schema base da migration 08 (message / read)
  if (error && isMissingNotificationColumnError(error)) {
    console.warn('[push] Retentando insert em notifications com schema base (message/read):', error.message);
    const minimalRows = pendingRecipientIds.map((barberId) => ({
      barber_id: barberId,
      appointment_id: appointmentId || null,
      type,
      title,
      message,
      read: false,
    }));
    const retryMin = await supabase.from('notifications').insert(minimalRows);
    error = retryMin.error;
  }

  if (error) {
    console.error('[push] Falha ao gravar em public.notifications:', {
      code: error.code || null,
      message: error.message || String(error),
      appointmentId,
      recipientIds: pendingRecipientIds,
    });
    return { saved: 0, error: error.message || 'erro ao persistir notificação' };
  }

  return { saved: pendingRecipientIds.length, error: null };
}

export async function notifyNewAppointment(appointmentId, optionalRecord = null) {
  if (!appointmentId && !optionalRecord?.id) {
    return { sent: 0, failed: 0, removed: 0, error: 'appointmentId ausente' };
  }

  const targetId = appointmentId || optionalRecord?.id;
  const supabase = getServiceSupabase();
  if (!supabase) return { sent: 0, failed: 0, removed: 0, error: 'Configuração de servidor incompleta.' };

  // Busca agendamento completo incluindo appointment_time
  const { data: dbAppointment, error } = await supabase
    .from('appointments')
    .select(`
      id, appointment_date, appointment_time, client_name, is_walk_in, barber_id,
      services ( name, price ),
      barbers ( id, name, role )
    `)
    .eq('id', targetId)
    .single();

  const appointment = dbAppointment || optionalRecord;

  if (!appointment) {
    console.error('[push] Agendamento não encontrado para notificar:', error?.message);
    return { sent: 0, failed: 0, removed: 0, error: error?.message || 'não encontrado' };
  }

  const clientName = appointment.client_name || 'Cliente';
  const serviceName = appointment.services?.name || appointment.service || 'Serviço';

  // Extrai horário e dia/data exatos no fuso America/Fortaleza (sem "Hoje" ambíguo)
  const hour = formatAppointmentPushTime(appointment.appointment_date, appointment.appointment_time);
  const when = formatAppointmentPushWhen(appointment.appointment_date, appointment.appointment_time);
  const barberName = appointment.barbers?.name;

  const isWalkIn = Boolean(appointment.is_walk_in);
  const type = isWalkIn ? 'walk_in' : 'new_appointment';
  const title = isWalkIn ? 'Cliente sem hora!' : 'Novo agendamento!';

  const parts = [`${clientName} — ${serviceName}`];
  if (when) parts.push(`• ${when}`);
  const body = barberName ? `${parts.join(' ')} (com ${barberName})` : parts.join(' ');

  if (!appointment.barber_id) {
    return { sent: 0, failed: 0, removed: 0, error: 'barber_id ausente' };
  }

  const recipientBarberIds = await getNotificationRecipientIds(supabase, appointment.barber_id);

  const persistResult = await persistNotifications(supabase, recipientBarberIds, {
    appointmentId: appointment.id,
    type,
    title,
    message: body,
    clientName,
    serviceName,
    appointmentDate: appointment.appointment_date,
    appointmentTime: hour ? `${hour}:00` : null,
  });

  // Disparo para o barbeiro responsável + Chefe/admin (deduplicados)
  const pushResult = await sendPushToBarbers({
    barberIds: recipientBarberIds,
    title,
    body,
    url: '/admin/agenda',
    tag: `appointment-${appointment.id}`,
  });

  return {
    ...pushResult,
    recipientBarberIds,
    notificationSaved: persistResult.saved,
    notificationError: persistResult.error,
  };
}

/**
 * Dispara notificação push de cancelamento de agendamento para o barbeiro responsável + Chefe/admin.
 * Utilizado quando o status do agendamento é alterado para 'cancelado' (seja pelo painel ou via webhook/chatbot).
 */
export async function notifyCancelledAppointment(appointmentId, { reason = null } = {}) {
  if (!appointmentId) return { sent: 0, failed: 0, removed: 0, error: 'appointmentId ausente' };

  const supabase = getServiceSupabase();
  if (!supabase) return { sent: 0, failed: 0, removed: 0, error: 'Configuração de servidor incompleta.' };

  const { data: appointment, error } = await supabase
    .from('appointments')
    .select(`
      id, appointment_date, appointment_time, client_name, is_walk_in, barber_id,
      services ( name, price ),
      barbers ( id, name, role )
    `)
    .eq('id', appointmentId)
    .single();

  if (error || !appointment) {
    console.error('[push] Agendamento não encontrado para notificar cancelamento:', error?.message);
    return { sent: 0, failed: 0, removed: 0, error: error?.message || 'não encontrado' };
  }

  if (!appointment.barber_id) {
    return { sent: 0, failed: 0, removed: 0, error: 'barber_id ausente' };
  }

  const clientName = appointment.client_name || 'Cliente';
  const serviceName = appointment.services?.name || appointment.service || 'Serviço';
  const hour = formatAppointmentPushTime(appointment.appointment_date, appointment.appointment_time);
  const when = formatAppointmentPushWhen(appointment.appointment_date, appointment.appointment_time);
  const barberName = appointment.barbers?.name;

  const title = '⚠️ Agendamento cancelado!';

  const parts = [`${clientName} cancelou ${serviceName}`];
  if (when) parts.push(`• ${when}`);
  if (barberName) parts.push(`(com ${barberName})`);
  if (reason) parts.push(`— Motivo: ${reason}`);

  const body = parts.join(' ');
  const recipientBarberIds = await getNotificationRecipientIds(supabase, appointment.barber_id);

  const persistResult = await persistNotifications(supabase, recipientBarberIds, {
    appointmentId: appointment.id,
    type: 'cancelled_appointment',
    title,
    message: body,
    clientName,
    serviceName,
    appointmentDate: appointment.appointment_date,
    appointmentTime: hour ? `${hour}:00` : null,
  });

  const pushResult = await sendPushToBarbers({
    barberIds: recipientBarberIds,
    title,
    body,
    url: '/admin/agenda',
    tag: `appointment-cancelled-${appointment.id}`,
  });

  return {
    ...pushResult,
    recipientBarberIds,
    notificationSaved: persistResult.saved,
    notificationError: persistResult.error,
  };
}
