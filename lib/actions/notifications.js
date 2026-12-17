'use server';

import { requireBarber } from '@/lib/auth-server';
import { isChefe } from '@/lib/auth';
import { formatAppointmentDateTimePtBR } from '@/lib/whatsapp';

const CANCELLED_STATUSES = new Set([
  'cancelado',
  'canceled',
  'cancelled',
  'no_show',
  'faltou',
  'rejeitado',
  'rejected',
  'bloqueado',
  'blocked',
  'folga',
]);

function isMissingColumnError(error) {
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

function normalizeNotificationType(rawType) {
  const t = String(rawType || '').trim().toLowerCase();
  if (t === 'cancelled_appointment' || t === 'canceled_appointment' || t === 'status_change') {
    return 'status_change';
  }
  if (t === 'walk_in' || t === 'encaixe') {
    return 'walk_in';
  }
  return 'new_appointment';
}

function formatWhenLabel(appointmentDate, appointmentTime) {
  const { weekdayStr, dateStr, timeStr } = formatAppointmentDateTimePtBR(
    appointmentDate,
    appointmentTime
  );
  const datePart = weekdayStr && dateStr ? `${weekdayStr}, ${dateStr}` : (dateStr || weekdayStr);
  if (datePart && timeStr) return `${datePart} às ${timeStr}`;
  if (timeStr) return `às ${timeStr}`;
  return datePart || '';
}

function buildFallbackMessageFromAppointment(apt) {
  const client = apt.client_name || 'Cliente';
  const service = apt.services?.name || apt.service || 'Serviço';
  const barberName = apt.barbers?.name || '';
  const when = formatWhenLabel(apt.appointment_date, apt.appointment_time);
  const status = String(apt.status || '').trim().toLowerCase();
  const isCancelled = status === 'cancelado' || status === 'canceled' || status === 'cancelled';

  const parts = isCancelled
    ? [`${client} cancelou ${service}`]
    : apt.is_walk_in
    ? [`Encaixe: ${client} — ${service}`]
    : [`${client} — ${service}`];

  if (when) parts.push(`• ${when}`);
  if (barberName) parts.push(`(com ${barberName})`);
  return parts.join(' ');
}

function mapNotificationRow(row) {
  const rawMessage = row.message || row.body || '';
  const type = normalizeNotificationType(row.type);
  const when = formatWhenLabel(row.appointment_date, row.appointment_time);
  const fallbackMsg = [
    row.client_name || 'Cliente',
    row.service_name ? `— ${row.service_name}` : '',
    when ? `• ${when}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    id: String(row.id),
    appointment_id: row.appointment_id ? String(row.appointment_id) : null,
    barber_id: row.barber_id ? String(row.barber_id) : null,
    type,
    title: row.title || (type === 'status_change' ? 'Agendamento cancelado' : 'Novo agendamento'),
    client_name: row.client_name || 'Cliente',
    service_name: row.service_name || 'Atendimento',
    appointment_date: row.appointment_date || null,
    appointment_time: row.appointment_time || null,
    message: rawMessage || fallbackMsg,
    created_at: row.created_at,
    createdAt: row.created_at,
    read: Boolean(row.read ?? row.is_read ?? false),
    source: 'db',
  };
}

/**
 * Lista as notificações do barbeiro autenticado usando `service_role` via `requireBarber()`
 * (evita bloqueio de RLS no navegador, já que o login do painel usa cookie HMAC próprio).
 *
 * Também faz merge com agendamentos recentes (últimas 48h) sem linha correspondente em
 * `public.notifications`, garantindo que a central nunca fique vazia mesmo se o webhook
 * HTTP do chatbot falhar temporariamente.
 *
 * Isolamento:
 * - Barbeiro comum vê apenas notificações/agendamentos do próprio `barber.id`.
 * - Chefe (`isChefe` / `role === 'admin'`) vê as próprias e os agendamentos de toda a equipe.
 */
export async function listBarberNotificationsAction({ limit = 25 } = {}) {
  const ctx = await requireBarber();
  if (ctx.error || !ctx.barber) {
    return { ok: false, error: 'Sessão inválida ou expirada.', notifications: [] };
  }

  const supabase = ctx.supabase;
  const barberId = String(ctx.barber.id);
  const chief = isChefe(ctx.barber);
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 50);

  const items = [];
  const seenAppointmentTypes = new Set();

  // 1. Leitura da tabela public.notifications para o barbeiro logado
  try {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .eq('barber_id', barberId)
      .order('created_at', { ascending: false })
      .limit(safeLimit);

    if (error) {
      console.warn('[notifications:list] Erro ao ler public.notifications:', error.message);
    } else if (Array.isArray(data)) {
      for (const row of data) {
        const mapped = mapNotificationRow(row);
        items.push(mapped);
        if (mapped.appointment_id) {
          seenAppointmentTypes.add(`${mapped.appointment_id}:${mapped.type}`);
        }
      }
    }
  } catch (err) {
    console.warn('[notifications:list] Exceção ao ler public.notifications:', err?.message || err);
  }

  // 2. Merge de contingência com agendamentos criados nas últimas 48h
  try {
    const sinceIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    let apptQuery = supabase
      .from('appointments')
      .select(`
        id, barber_id, client_name, service, service_id, appointment_date, appointment_time,
        status, is_walk_in, created_at,
        services ( name ),
        barbers ( id, name )
      `)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(safeLimit);

    if (!chief) {
      apptQuery = apptQuery.eq('barber_id', barberId);
    }

    const { data: recentAppts, error: apptErr } = await apptQuery;
    if (apptErr) {
      console.warn('[notifications:list] Aviso ao consultar agendamentos recentes:', apptErr.message);
    } else if (Array.isArray(recentAppts)) {
      for (const apt of recentAppts) {
        if (!apt?.id) continue;
        const status = String(apt.status || '').trim().toLowerCase();
        if (CANCELLED_STATUSES.has(status)) continue;

        const type = apt.is_walk_in ? 'walk_in' : 'new_appointment';
        const dedupeKey = `${apt.id}:${type}`;
        if (seenAppointmentTypes.has(dedupeKey)) continue;
        seenAppointmentTypes.add(dedupeKey);

        items.push({
          id: `apt-${apt.id}`,
          appointment_id: String(apt.id),
          barber_id: apt.barber_id ? String(apt.barber_id) : null,
          type,
          title: apt.is_walk_in ? 'Cliente sem hora!' : 'Novo agendamento!',
          client_name: apt.client_name || 'Cliente',
          service_name: apt.services?.name || apt.service || 'Atendimento',
          appointment_date: apt.appointment_date || null,
          appointment_time: apt.appointment_time || null,
          message: buildFallbackMessageFromAppointment(apt),
          created_at: apt.created_at,
          createdAt: apt.created_at,
          read: false,
          source: 'appointments_fallback',
        });
      }
    }
  } catch (err) {
    console.warn('[notifications:list] Exceção no merge de agendamentos recentes:', err?.message || err);
  }

  // Ordena do mais recente para o mais antigo e limita
  items.sort((a, b) => {
    const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return tB - tA;
  });

  // 3. Conta inscrições Web Push ativas do barbeiro logado (diagnóstico)
  let pushSubscriptionCount = 0;
  try {
    const { count } = await supabase
      .from('push_subscriptions')
      .select('id', { count: 'exact', head: true })
      .eq('barber_id', barberId);
    pushSubscriptionCount = Number(count || 0);
  } catch {
    // opcional
  }

  return {
    ok: true,
    isChefe: chief,
    pushSubscriptionCount,
    notifications: items.slice(0, safeLimit),
  };
}

/**
 * Marca todas as notificações persistidas do barbeiro logado como lidas.
 */
export async function markAllNotificationsReadAction() {
  const ctx = await requireBarber();
  if (ctx.error || !ctx.barber) {
    return { ok: false, error: 'Sessão inválida ou expirada.' };
  }

  const supabase = ctx.supabase;
  const barberId = String(ctx.barber.id);

  let { error } = await supabase
    .from('notifications')
    .update({ read: true, is_read: true })
    .eq('barber_id', barberId);

  if (error && isMissingColumnError(error)) {
    const retryIsRead = await supabase
      .from('notifications')
      .update({ is_read: true })
      .eq('barber_id', barberId);
    error = retryIsRead.error;
  }

  if (error && isMissingColumnError(error)) {
    const retryRead = await supabase
      .from('notifications')
      .update({ read: true })
      .eq('barber_id', barberId);
    error = retryRead.error;
  }

  if (error) {
    console.warn('[notifications:markAllRead] Erro:', error.message);
    return { ok: false, error: 'Não foi possível marcar as notificações como lidas.' };
  }

  return { ok: true };
}

/**
 * Remove todas as notificações persistidas do barbeiro logado.
 */
export async function clearAllNotificationsAction() {
  const ctx = await requireBarber();
  if (ctx.error || !ctx.barber) {
    return { ok: false, error: 'Sessão inválida ou expirada.' };
  }

  const { error } = await ctx.supabase
    .from('notifications')
    .delete()
    .eq('barber_id', String(ctx.barber.id));

  if (error) {
    console.warn('[notifications:clearAll] Erro:', error.message);
    return { ok: false, error: 'Não foi possível limpar as notificações.' };
  }

  return { ok: true };
}
