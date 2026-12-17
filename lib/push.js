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

  const title = appointment.is_walk_in ? 'Cliente sem hora!' : 'Novo agendamento!';

  const parts = [`${clientName} — ${serviceName}`];
  if (when) parts.push(`• ${when}`);
  const body = barberName ? `${parts.join(' ')} (com ${barberName})` : parts.join(' ');

  if (!appointment.barber_id) {
    return { sent: 0, failed: 0, removed: 0, error: 'barber_id ausente' };
  }

  // Persiste na tabela public.notifications associada exclusivamente ao barber_id (v2.8.2)
  try {
    await supabase.from('notifications').insert({
      barber_id: appointment.barber_id,
      appointment_id: appointment.id,
      type: 'new_appointment',
      title,
      body,
      client_name: clientName,
      service_name: serviceName,
      appointment_date: appointment.appointment_date
        ? String(appointment.appointment_date).slice(0, 10)
        : null,
      appointment_time: hour ? `${hour}:00` : null,
      is_read: false,
    });
  } catch {
    // Continua o envio do Web Push normalmente
  }

  // Disparo isolado exclusivamente para o barbeiro responsável pelo agendamento (v2.8.2)
  return sendPushToBarbers({
    barberIds: [appointment.barber_id],
    title,
    body,
    url: '/admin/agenda',
    tag: `appointment-${appointment.id}`,
  });
}

/**
 * Dispara notificação push de cancelamento de agendamento exclusivamente para o barbeiro responsável (v2.8.2).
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

  // Persiste na tabela public.notifications associada exclusivamente ao barber_id (v2.8.2)
  try {
    await supabase.from('notifications').insert({
      barber_id: appointment.barber_id,
      appointment_id: appointment.id,
      type: 'cancelled_appointment',
      title,
      body,
      client_name: clientName,
      service_name: serviceName,
      appointment_date: appointment.appointment_date
        ? String(appointment.appointment_date).slice(0, 10)
        : null,
      appointment_time: hour ? `${hour}:00` : null,
      is_read: false,
    });
  } catch {
    // Continua o envio do Web Push normalmente
  }

  // Disparo isolado exclusivamente para o barbeiro responsável pelo agendamento (v2.8.2)
  return sendPushToBarbers({
    barberIds: [appointment.barber_id],
    title,
    body,
    url: '/admin/agenda',
    tag: `appointment-cancelled-${appointment.id}`,
  });
}
