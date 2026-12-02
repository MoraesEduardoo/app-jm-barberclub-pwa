import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { notifyNewAppointment } from '@/lib/push';
import { todayInShop } from '@/lib/dates';
import { listAppointmentsByDate } from '@/lib/actions/appointments';
import { checkIpRateLimit, getClientIp } from '@/lib/security';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SERVICES_PER_APPOINTMENT = 5;
const MAX_ACTIVE_APPOINTMENTS_PER_PHONE = 3;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Cache-Control': 'no-store, max-age=0',
};

function isValidDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 2024 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidTime(value) {
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

function normalizeBrazilianPhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  return digits;
}

function sanitizePublicNotes(rawNotes) {
  const cleaned = String(rawNotes || '')
    .replace(/\[(?:PRODUTO|CONVENIENCIA|CONVENIÊNCIA|GORJETA|DESCONTO|COMISSAO|COMISSÃO|PERMUTA|CUSTO)[^\]]*\]/gi, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
  return cleaned || 'Agendamento via WhatsApp Chatbot';
}

function addMinutesToTimeStr(timeStr, minutesToAdd) {
  const parts = String(timeStr || '09:00:00').split(':').map(Number);
  const totalMin = (parts[0] || 0) * 60 + (parts[1] || 0) + (Number(minutesToAdd) || 30);
  const h = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}

/**
 * Identifica se um erro do PostgreSQL/Supabase ou resposta da RPC representa
 * colisão de horário / violação de unicidade (`SQLSTATE 23505` / `idx_appointments_unique_active_slot`).
 */
function isSlotConflict(payloadOrErr) {
  if (!payloadOrErr) return false;
  const code = String(payloadOrErr.code || payloadOrErr.sqlstate || '').toUpperCase();
  const msg = String(
    payloadOrErr.error || payloadOrErr.message || payloadOrErr.details || ''
  ).toUpperCase();

  return (
    code === 'SLOT_ALREADY_BOOKED' ||
    code === 'SLOT_OCCUPIED' ||
    code === '23505' ||
    code === '23P01' ||
    msg.includes('CONFLITO_HORARIO') ||
    msg.includes('IDX_APPOINTMENTS_UNIQUE_ACTIVE_SLOT') ||
    msg.includes('DUPLICATE KEY') ||
    msg.includes('OCUPADO') ||
    msg.includes('PREENCHIDO')
  );
}

/**
 * GET /api/appointments?date=YYYY-MM-DD&barber_id=<uuid>
 * Também suporta `?action=available_slots&barber_id=<uuid>&date=YYYY-MM-DD&service_id=<uuid>`
 * para consulta rápida em milissegundos pelo Chatbot.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action') || searchParams.get('mode') || null;
    const rawDate = searchParams.get('date') || todayInShop();
    const date = String(rawDate).slice(0, 10);
    const rawBarberId = searchParams.get('barber_id') || searchParams.get('barberId') || null;
    const serviceId = searchParams.get('service_id') || searchParams.get('serviceId') || null;

    if (!isValidDateKey(date)) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_DATE', error: 'Data inválida (esperado YYYY-MM-DD).', data: [], slots: [] },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Modo dedicado de consulta de slots disponíveis em milissegundos (Chatbot / Público)
    if (action === 'available_slots' && rawBarberId) {
      const clientIp = getClientIp(request.headers);
      const rl = checkIpRateLimit(`slots:${clientIp}`, {
        maxAttempts: 60,
        windowMinutes: 1,
        blockMinutes: 2,
      });
      if (!rl.allowed) {
        return NextResponse.json(
          { ok: false, code: 'RATE_LIMITED', error: 'Muitas consultas. Aguarde um instante.', slots: [] },
          { status: 429, headers: CORS_HEADERS }
        );
      }

      if (!UUID_REGEX.test(String(rawBarberId).trim()) || (serviceId && !UUID_REGEX.test(String(serviceId).trim()))) {
        return NextResponse.json(
          { ok: false, code: 'INVALID_PARAMETERS', error: 'Identificador de profissional ou serviço inválido.', slots: [] },
          { status: 400, headers: CORS_HEADERS }
        );
      }

      const admin = createAdminClient();
      const { data: slotsData, error: slotsErr } = await admin.rpc(
        'chatbot_get_available_slots',
        {
          p_barber_id: String(rawBarberId).trim(),
          p_date: date,
          p_service_id: serviceId ? String(serviceId).trim() : null,
        }
      );

      if (slotsErr) {
        console.error('[api/appointments GET available_slots] Erro:', slotsErr);
        return NextResponse.json(
          {
            ok: false,
            code: 'SLOTS_QUERY_ERROR',
            error: 'Não foi possível consultar os horários disponíveis.',
            slots: [],
          },
          { status: 500, headers: CORS_HEADERS }
        );
      }

      const slots = (slotsData || []).map((row) =>
        typeof row === 'string' ? row : row.slot_time
      );

      return NextResponse.json(
        {
          ok: true,
          success: true,
          barber_id: String(rawBarberId).trim(),
          date,
          service_id: serviceId ? String(serviceId).trim() : null,
          slots,
        },
        { status: 200, headers: CORS_HEADERS }
      );
    }

    const scopeBarberId =
      rawBarberId && rawBarberId !== 'all' && rawBarberId !== 'null' ? rawBarberId : null;

    const res = await listAppointmentsByDate(date, scopeBarberId);
    if (res?.error) {
      return NextResponse.json(
        { ok: false, error: res.error, data: [] },
        { status: res.error === 'AUTH_EXPIRED' ? 401 : 400, headers: CORS_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: true, date, data: Array.isArray(res?.data) ? res.data : [] },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    console.error('[api/appointments GET] Erro inesperado:', err);
    return NextResponse.json(
      { ok: false, error: 'Erro ao buscar agendamentos.', data: [] },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

/**
 * POST /api/appointments
 * Endpoint transacional de alta concorrência para o Chatbot e Homepage criarem agendamentos
 * respeitando `custom_duration` e `custom_price` da tabela `public.barber_services`,
 * com bloqueios pessimistas (`SELECT ... FOR UPDATE` + `pg_advisory_xact_lock`) e captura
 * limpa de `SQLSTATE 23505` retornando `code: 'SLOT_ALREADY_BOOKED'` (HTTP 409).
 */
/**
 * Calcula o nível de lotação do dia (occupancy_status, occupancy_percent, remaining_slots_today, occupancy_reminder)
 * logo após a conclusão de um agendamento no Chatbot.
 */
async function buildDailyOccupancyReminder(admin, barberId, dateStr) {
  try {
    const cleanDate = String(dateStr || todayInShop()).slice(0, 10);
    const [apptsRes, slotsRes, shopStatusRes] = await Promise.all([
      admin
        .from('appointments')
        .select('id, duration_minutes, status')
        .eq('barber_id', barberId)
        .eq('appointment_date', cleanDate)
        .neq('status', 'cancelado')
        .neq('status', 'cancelled'),
      admin.rpc('chatbot_get_available_slots', {
        p_barber_id: barberId,
        p_date: cleanDate,
        p_service_id: null,
      }),
      admin
        .from('barbershop_status')
        .select('is_crowded')
        .eq('id', 1)
        .maybeSingle()
        .then(
          (res) => res,
          () => ({ data: null })
        ),
    ]);

    const isCrowdedMode = Boolean(shopStatusRes?.data?.is_crowded);
    const activeAppts = apptsRes?.data || [];
    const occupiedMinutes = activeAppts.reduce(
      (acc, r) => acc + (Number(r.duration_minutes) || 30),
      0
    );

    const parts = cleanDate.split('-').map(Number);
    const dt =
      parts.length === 3 ? new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0) : new Date();
    const dow = dt.getDay();
    // Capacidade total estimada de minutos úteis do dia (Dom: 210m, Seg: 360m, Ter-Sáb: 690m)
    const totalShiftMinutes = dow === 0 ? 210 : dow === 1 ? 360 : 690;

    const occupancyPercent = Math.min(
      100,
      Math.max(5, Math.round((occupiedMinutes / totalShiftMinutes) * 100))
    );
    const remainingSlots = Array.isArray(slotsRes?.data) ? slotsRes.data.length : 0;

    let level = 'tranquila';
    let reminderText = `📅 Lotação do dia: ${occupancyPercent}% preenchida (${activeAppts.length} atendimentos confirmados). Lembrete: chegue com 5 minutos de antecedência para aproveitar o seu horário!`;

    if (isCrowdedMode) {
      level = 'alta';
      reminderText = `🔥 Movimento intenso na barbearia hoje! Chegue alguns minutos antes do seu horário para garantir o atendimento sem atrasos.`;
    } else if (occupancyPercent >= 80 || remainingSlots <= 3) {
      level = 'alta';
      reminderText = `🔥 Lotação do dia: Agenda com alta procura (${occupancyPercent}% preenchida • restam poucas vagas). Lembrete importante: chegue no horário exato para garantir o seu atendimento sem atrasos!`;
    } else if (occupancyPercent >= 50) {
      level = 'moderada';
      reminderText = `⚡ Lotação do dia: Movimentação moderada (${occupancyPercent}% preenchida). Lembrete: recomendamos chegar com 5 minutos de antecedência!`;
    }

    return {
      is_crowded: isCrowdedMode,
      occupancy_level: level,
      occupancy_percent: occupancyPercent,
      appointments_today: activeAppts.length,
      remaining_slots_today: remainingSlots,
      occupancy_reminder: reminderText,
    };
  } catch {
    return {
      is_crowded: false,
      occupancy_level: 'normal',
      occupancy_percent: 50,
      appointments_today: 1,
      remaining_slots_today: null,
      occupancy_reminder:
        '📅 Lembrete: A agenda do dia está movimentada. Recomendamos chegar com 5 minutos de antecedência!',
    };
  }
}

export async function POST(request) {
  try {
    const clientIp = getClientIp(request.headers);
    const ipLimit = checkIpRateLimit(`appt_post:${clientIp}`, {
      maxAttempts: 10,
      windowMinutes: 10,
      blockMinutes: 15,
    });
    if (!ipLimit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'RATE_LIMITED',
          error: 'Muitas tentativas de agendamento. Aguarde alguns minutos.',
          message: 'Muitas tentativas de agendamento. Aguarde alguns minutos.',
        },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'INVALID_JSON',
          error: 'Corpo da requisição inválido.',
          message: 'Corpo da requisição inválido.',
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const barberId = String(body?.barber_id || body?.barberId || '').trim();
    const serviceId = body?.service_id || body?.serviceId || null;
    const serviceIdsRaw = body?.service_ids || body?.serviceIds || (serviceId ? [serviceId] : []);
    const serviceIds = Array.isArray(serviceIdsRaw)
      ? [...new Set(serviceIdsRaw.map((id) => String(id || '').trim()).filter(Boolean))]
      : [];
    const clientName = String(body?.client_name || body?.clientName || '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 80);
    const clientPhoneRaw = normalizeBrazilianPhone(body?.client_phone || body?.clientPhone || '');
    const date = String(body?.date || body?.appointment_date || '').slice(0, 10);
    const timeRaw = String(body?.time || body?.appointment_time || '').slice(0, 5);
    const notes = sanitizePublicNotes(body?.notes);

    if (!UUID_REGEX.test(barberId) || serviceIds.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'MISSING_PARAMETERS',
          error: 'Profissional (barber_id) e serviço (service_id) válidos são obrigatórios.',
          message: 'Profissional (barber_id) e serviço (service_id) válidos são obrigatórios.',
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    if (serviceIds.length > MAX_SERVICES_PER_APPOINTMENT || serviceIds.some((id) => !UUID_REGEX.test(id))) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'INVALID_SERVICES',
          error: `Selecione entre 1 e ${MAX_SERVICES_PER_APPOINTMENT} serviços válidos.`,
          message: `Selecione entre 1 e ${MAX_SERVICES_PER_APPOINTMENT} serviços válidos.`,
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    if (!isValidDateKey(date) || !isValidTime(timeRaw)) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'INVALID_DATETIME',
          error: 'Data ou horário informado em formato inválido.',
          message: 'Data ou horário informado em formato inválido.',
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    if (date < todayInShop()) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'PAST_DATE',
          error: 'Não é possível agendar em datas passadas.',
          message: 'Não é possível agendar em datas passadas.',
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    if (!clientPhoneRaw) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'INVALID_PHONE',
          error: 'Informe um WhatsApp válido com DDD (10 ou 11 dígitos).',
          message: 'Informe um WhatsApp válido com DDD (10 ou 11 dígitos).',
        },
        { status: 400, headers: CORS_HEADERS }
      );
    }

    const phoneLimit = checkIpRateLimit(`appt_phone:${clientPhoneRaw}`, {
      maxAttempts: 5,
      windowMinutes: 30,
      blockMinutes: 30,
    });
    if (!phoneLimit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'RATE_LIMITED_PHONE',
          error: 'Muitas tentativas para este telefone. Tente novamente em alguns minutos.',
          message: 'Muitas tentativas para este telefone. Tente novamente em alguns minutos.',
        },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    const safeClientName = clientName.length >= 2 ? clientName : 'Cliente';
    const formattedTime = `${timeRaw}:00`;
    const admin = createAdminClient();

    // Limite de agendamentos futuros ativos por telefone (anti-spam/DoS de agenda)
    const { count: activeCount } = await admin
      .from('appointments')
      .select('id', { count: 'exact', head: true })
      .or(`clean_phone.eq.${clientPhoneRaw},client_phone.eq.${clientPhoneRaw}`)
      .gte('appointment_date', todayInShop())
      .not('status', 'in', '("cancelado","cancelled","concluido","concluído","completed")');

    if ((activeCount || 0) >= MAX_ACTIVE_APPOINTMENTS_PER_PHONE) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'MAX_ACTIVE_APPOINTMENTS',
          error: `Você já possui ${MAX_ACTIVE_APPOINTMENTS_PER_PHONE} agendamentos ativos. Cancele um horário antes de agendar outro.`,
          message: `Você já possui ${MAX_ACTIVE_APPOINTMENTS_PER_PHONE} agendamentos ativos.`,
        },
        { status: 429, headers: CORS_HEADERS }
      );
    }

    // Garante cadastro do cliente em public.clients SEM sobrescrever nome de cliente já existente
    try {
      const { data: existingClient } = await admin
        .from('clients')
        .select('id')
        .or(`clean_phone.eq.${clientPhoneRaw},phone.eq.${clientPhoneRaw}`)
        .limit(1)
        .maybeSingle();

      if (!existingClient?.id) {
        await admin.from('clients').insert({
          name: safeClientName,
          phone: clientPhoneRaw,
          clean_phone: clientPhoneRaw,
          updated_at: new Date().toISOString(),
        });
      }
    } catch {}

    // 1. Consulta paralela de barber, services e barber_services
    const [barberRes, svcRes, bsRes] = await Promise.all([
      admin
        .from('barbers')
        .select('id, active')
        .eq('id', barberId)
        .maybeSingle(),
      admin
        .from('services')
        .select('id, name, price, duration_minutes, default_duration_minutes, active, is_active')
        .in('id', serviceIds),
      admin
        .from('barber_services')
        .select('*')
        .eq('barber_id', barberId)
        .in('service_id', serviceIds),
    ]);

    if (!barberRes.data || barberRes.data.active === false) {
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'BARBER_UNAVAILABLE',
          error: 'Profissional indisponível para agendamento.',
          message: 'Profissional indisponível para agendamento.',
        },
        { status: 422, headers: CORS_HEADERS }
      );
    }

    const svcById = new Map((svcRes.data || []).map((s) => [String(s.id), s]));
    const bsByServiceId = new Map((bsRes.data || []).map((b) => [String(b.service_id), b]));

    let totalDuration = 0;
    let totalPrice = 0;

    for (const sid of serviceIds) {
      const svc = svcById.get(String(sid));
      if (!svc || svc.active === false || svc.is_active === false) {
        return NextResponse.json(
          {
            ok: false,
            success: false,
            code: 'SERVICE_UNAVAILABLE',
            error: 'Um ou mais serviços selecionados não estão disponíveis.',
            message: 'Um ou mais serviços selecionados não estão disponíveis.',
          },
          { status: 422, headers: CORS_HEADERS }
        );
      }

      const bs = bsByServiceId.get(String(sid));
      if (bs && bs.is_active === false) {
        return NextResponse.json(
          {
            ok: false,
            success: false,
            code: 'SERVICE_NOT_OFFERED_BY_BARBER',
            error: 'Este profissional não realiza um dos serviços selecionados.',
            message: 'Este profissional não realiza um dos serviços selecionados.',
          },
          { status: 422, headers: CORS_HEADERS }
        );
      }

      const defaultDur = Number(svc.duration_minutes ?? svc.default_duration_minutes ?? 30);
      const rawPrice = Number(svc.price || 0);
      const defaultPrice = rawPrice >= 1000 ? rawPrice / 100 : rawPrice;

      const rawCustomDur = bs ? bs.custom_duration ?? bs.custom_duration_minutes ?? null : null;
      const customDur =
        rawCustomDur !== null && rawCustomDur !== undefined && Number(rawCustomDur) > 0
          ? Number(rawCustomDur)
          : null;

      const rawCustomPrice = bs ? bs.custom_price : null;
      const customPrice =
        rawCustomPrice !== null && rawCustomPrice !== undefined && Number(rawCustomPrice) >= 0
          ? Number(Number(rawCustomPrice).toFixed(2))
          : null;

      const effectiveDuration = customDur ?? defaultDur;
      const effectivePrice = customPrice ?? defaultPrice;

      totalDuration += effectiveDuration;
      totalPrice = Number((totalPrice + effectivePrice).toFixed(2));
    }

    // 2. Executa exclusivamente a RPC transacional atômica `chatbot_create_appointment`
    // (sem fallback de insert direto que burlaria bloqueios, expediente e locks de concorrência)
    const { data: rpcRes, error: rpcErr } = await admin.rpc('chatbot_create_appointment', {
      p_client_name: safeClientName,
      p_client_phone: clientPhoneRaw,
      p_barber_id: barberId,
      p_service_id: serviceIds[0],
      p_service_ids: serviceIds,
      p_date: date,
      p_time: formattedTime,
      p_duration_minutes: totalDuration,
      p_buffer_minutes: 0,
      p_notes: notes,
    });

    if (isSlotConflict(rpcErr) || (rpcRes && rpcRes.success === false && isSlotConflict(rpcRes))) {
      const conflictMsg =
        rpcRes?.message ||
        rpcRes?.error ||
        'Este horário acabou de ser reservado por outro cliente. Por favor, escolha outro horário disponível.';
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'SLOT_ALREADY_BOOKED',
          sqlstate: '23505',
          error: conflictMsg,
          message: conflictMsg,
        },
        { status: 409, headers: CORS_HEADERS }
      );
    }

    if (rpcRes && rpcRes.success === false) {
      const businessCode = rpcRes.code || 'BOOKING_REJECTED';
      const businessMsg =
        rpcRes.message || rpcRes.error || 'Não foi possível confirmar este horário.';
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: businessCode,
          error: businessMsg,
          message: businessMsg,
        },
        { status: 422, headers: CORS_HEADERS }
      );
    }

    if (rpcErr || !rpcRes?.success) {
      console.error('[api/appointments POST] Falha na RPC chatbot_create_appointment:', rpcErr);
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'BOOKING_UNAVAILABLE',
          error: 'Não foi possível confirmar o agendamento agora. Tente novamente em instantes.',
          message: 'Não foi possível confirmar o agendamento agora. Tente novamente em instantes.',
        },
        { status: 503, headers: CORS_HEADERS }
      );
    }

    const createdIds = Array.isArray(rpcRes.appointment_ids)
      ? rpcRes.appointment_ids
      : rpcRes.appointment_id
      ? [rpcRes.appointment_id]
      : [];

    const [occupancyInfo] = await Promise.all([
      buildDailyOccupancyReminder(admin, barberId, date),
      createdIds[0] ? notifyNewAppointment(createdIds[0]).catch(() => {}) : Promise.resolve(),
    ]);

    return NextResponse.json(
      {
        ok: true,
        success: true,
        code: 'APPOINTMENT_CREATED',
        appointment_id: createdIds[0],
        appointment_ids: createdIds,
        barber_id: barberId,
        date,
        start_time: timeRaw,
        end_time:
          rpcRes.end_time || addMinutesToTimeStr(formattedTime, totalDuration).slice(0, 5),
        total_duration: rpcRes.total_duration || totalDuration,
        total_price: rpcRes.total_price ?? totalPrice,
        ...occupancyInfo,
        message: `Agendamento confirmado com sucesso!\n\n${occupancyInfo.occupancy_reminder}`,
      },
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    if (isSlotConflict(err)) {
      const conflictMsg =
        'Este horário acabou de ser reservado simultaneamente por outro cliente. Por favor, escolha outro horário disponível.';
      return NextResponse.json(
        {
          ok: false,
          success: false,
          code: 'SLOT_ALREADY_BOOKED',
          sqlstate: '23505',
          error: conflictMsg,
          message: conflictMsg,
        },
        { status: 409, headers: CORS_HEADERS }
      );
    }

    console.error('[api/appointments POST] Erro inesperado:', err);
    return NextResponse.json(
      {
        ok: false,
        success: false,
        code: 'INTERNAL_ERROR',
        error: 'Erro interno ao criar agendamento.',
        message: 'Erro interno ao criar agendamento.',
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}
