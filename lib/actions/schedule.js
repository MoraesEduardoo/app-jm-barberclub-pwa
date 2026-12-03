'use server';

import { requireBarber } from '@/lib/auth-server';
import { PERMISSION_KEYS } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { revalidatePath } from 'next/cache';
import { todayInShop } from '@/lib/dates';
import { WEEKDAYS } from '@/lib/constants/schedule';
import { logSecurityEvent } from '@/lib/security';

const DAY_MAP_NUM_TO_STR = {
  0: 'domingo',
  1: 'segunda',
  2: 'terca',
  3: 'quarta',
  4: 'quinta',
  5: 'sexta',
  6: 'sabado',
};

const DAY_MAP_STR_TO_NUM = {
  domingo: 0,
  segunda: 1,
  terca: 2,
  quarta: 3,
  quinta: 4,
  sexta: 5,
  sabado: 6,
};

async function getScheduleClient() {
  return createAdminClient();
}

/**
 * Dispara de forma não bloqueante a invalidação imediata do cache de catálogo/bloqueios
 * no chatbot sempre que o painel salva expediente ou cria/remove bloqueios.
 */
function triggerChatbotCatalogRevalidate(source = 'schedule') {
  try {
    const baseUrl = String(
      process.env.CHATBOT_URL || 'https://chatbot-jmbarberclub.vercel.app'
    ).replace(/\/+$/, '');
    const secret = (process.env.REVALIDATE_SECRET || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (secret) {
      headers['x-revalidate-token'] = secret;
      headers.Authorization = `Bearer ${secret}`;
    }
    const signal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(2500)
        : undefined;

    void fetch(`${baseUrl}/api/revalidate-catalog`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ source, timestamp: Date.now() }),
      cache: 'no-store',
      ...(signal ? { signal } : {}),
    }).catch(() => {});
  } catch {
    // Silencioso: nunca bloqueia nem interrompe a operação no painel
  }
}

/**
 * Carrega o expediente semanal do barbeiro.
 * Normaliza os dias da semana (número ou string) e garante retorno completo dos 7 dias.
 */
export async function listSchedule(barberId) {
  const defaults = getDefaultSchedule(barberId || null);
  if (!barberId) {
    return defaults;
  }

  try {
    const supabase = await getScheduleClient();
    const { data, error } = await supabase
      .from('barber_schedules')
      .select('*')
      .eq('barber_id', barberId)
      .order('updated_at', { ascending: true });

    if (error) {
      console.warn('[listSchedule] Erro na consulta de barber_schedules:', error.message);
      return defaults;
    }

    if (!data || data.length === 0) {
      return defaults;
    }

    const mappedByDay = new Map();
    for (const row of data) {
      let dayStr = String(row.day_of_week ?? '').toLowerCase().trim();
      if (DAY_MAP_NUM_TO_STR[dayStr] !== undefined) {
        dayStr = DAY_MAP_NUM_TO_STR[dayStr];
      }

      const isWorking = row.is_working_day !== undefined
        ? Boolean(row.is_working_day)
        : (row.is_working !== undefined ? Boolean(row.is_working) : Boolean(row.active ?? true));

      const hasLunch =
        row.has_lunch_break !== undefined && row.has_lunch_break !== null
          ? Boolean(row.has_lunch_break)
          : false;

      const lunchStart = (row.break_start_time || row.lunch_start || row.break_start || '12:00').slice(0, 5);
      const lunchEnd = (row.break_end_time || row.lunch_end || row.break_end || '13:00').slice(0, 5);
      const startTime = (row.start_time || '09:00').slice(0, 5);
      const endTime = (row.end_time || '20:30').slice(0, 5);

      mappedByDay.set(dayStr, {
        id: row.id,
        barber_id: row.barber_id,
        day_of_week: dayStr,
        active: isWorking,
        is_working: isWorking,
        start_time: startTime,
        end_time: endTime,
        has_lunch_break: hasLunch,
        lunch_start: lunchStart,
        lunch_end: lunchEnd,
        break_start: lunchStart,
        break_end: lunchEnd,
      });
    }

    return defaults.map((defDay) => mappedByDay.get(defDay.day_of_week) || defDay);
  } catch (err) {
    console.error('[listSchedule] Exceção capturada:', err);
    return defaults;
  }
}

function getDefaultSchedule(barberId) {
  return WEEKDAYS.map((w) => ({
    barber_id: barberId,
    day_of_week: w.value,
    active: true,
    is_working: true,
    start_time: w.value === 'segunda' ? '14:30' : '09:00',
    end_time: w.value === 'domingo' ? '12:30' : '20:30',
    has_lunch_break: false,
    lunch_start: '12:00',
    lunch_end: '13:00',
  }));
}

/**
 * Salva a semana inteira de expediente de forma atômica e em lote,
 * evitando múltiplos revalidatePath concorrentes e contornando triggers de UPDATE legados.
 */
export async function saveScheduleBatch(barberId, days) {
  const ctx = await requireBarber(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  if (ctx.error) {
    return {
      error:
        ctx.error === 'FORBIDDEN'
          ? 'Sem permissão para editar expediente e bloqueios.'
          : 'AUTH_EXPIRED',
    };
  }

  if (!barberId) {
    return { error: 'ID do barbeiro não fornecido.' };
  }

  if (!Array.isArray(days) || days.length === 0) {
    return { success: true };
  }

  try {
    const supabase = await getScheduleClient();
    const nowIso = new Date().toISOString();

    const normalizedDays = days.map((day) => {
      const dayNum = typeof day.day_of_week === 'number'
        ? day.day_of_week
        : (DAY_MAP_STR_TO_NUM[String(day.day_of_week).toLowerCase()] ?? 0);
      const dayStr = DAY_MAP_NUM_TO_STR[dayNum] || 'sabado';
      const isWorking = Boolean(day.active ?? day.is_working_day ?? day.is_working ?? true);
      const hasLunch = Boolean(day.has_lunch_break);
      let sTime = (day.start_time || '09:00').slice(0, 5) + ':00';
      if (sTime.slice(0, 5) === '09:15' && dayNum !== 1) {
        sTime = '09:00:00';
      }
      const eTime = (day.end_time || '20:30').slice(0, 5) + ':00';
      const lStart = hasLunch ? ((day.lunch_start || day.break_start || '12:00').slice(0, 5) + ':00') : null;
      const lEnd = hasLunch ? ((day.lunch_end || day.break_end || '13:00').slice(0, 5) + ':00') : null;

      return {
        dayNum,
        dayStr,
        rpcItem: {
          day_of_week: dayNum,
          active: isWorking,
          is_working: isWorking,
          is_working_day: isWorking,
          start_time: sTime.slice(0, 5),
          end_time: eTime.slice(0, 5),
          has_lunch_break: hasLunch,
          lunch_start: lStart ? lStart.slice(0, 5) : null,
          lunch_end: lEnd ? lEnd.slice(0, 5) : null,
        },
        insertPayload: {
          barber_id: barberId,
          day_of_week: dayNum,
          start_time: sTime,
          end_time: eTime,
          has_lunch_break: hasLunch,
          break_start_time: lStart,
          break_end_time: lEnd,
          lunch_start: lStart,
          lunch_end: lEnd,
          is_working: isWorking,
          is_working_day: isWorking,
          updated_at: nowIso,
        },
      };
    });

    // 1. Caminho prioritário: RPC transacional atômica (1 único round-trip com rollback automático no Postgres)
    const { data: rpcData, error: rpcErr } = await supabase.rpc('save_barber_schedule_batch', {
      p_barber_id: barberId,
      p_days: normalizedDays.map((d) => d.rpcItem),
    });

    if (!rpcErr && rpcData?.success) {
      await logSecurityEvent({
        action: 'SCHEDULE_BATCH_UPDATED',
        barberId: ctx.barber.id,
        success: true,
        details: { targetBarberId: barberId, daysCount: normalizedDays.length },
      });
      revalidatePath('/admin/expediente');
      revalidatePath('/admin/agenda');
      triggerChatbotCatalogRevalidate('saveScheduleBatch');
      return { success: true, savedCount: rpcData.saved_count ?? normalizedDays.length };
    }

    const isRpcMissing =
      rpcErr &&
      (rpcErr.code === 'PGRST202' ||
        String(rpcErr.message || '').includes('Could not find the function'));

    if (!isRpcMissing) {
      const errMsg = rpcErr?.message || rpcData?.error || 'Falha desconhecida';
      console.error('[saveScheduleBatch] Falha na RPC atômica:', errMsg);
      return { error: 'Não foi possível salvar o expediente semanal.' };
    }

    // 2. Fallback seguro caso a migration 30 ainda não tenha sido aplicada:
    //    tira snapshot prévio e tenta rollback em caso de falha, nunca retornando sucesso silencioso
    const { data: previousSnapshot } = await supabase
      .from('barber_schedules')
      .select('*')
      .eq('barber_id', barberId);

    const failedDays = [];

    for (const entry of normalizedDays) {
      const { error: delErr } = await supabase
        .from('barber_schedules')
        .delete()
        .eq('barber_id', barberId)
        .in('day_of_week', [entry.dayNum, String(entry.dayNum), entry.dayStr]);

      if (delErr) {
        failedDays.push(`${entry.dayStr}: ${delErr.message}`);
        break;
      }

      const { error: insErr } = await supabase
        .from('barber_schedules')
        .insert(entry.insertPayload);

      if (insErr) {
        failedDays.push(`${entry.dayStr}: ${insErr.message}`);
        break;
      }
    }

    if (failedDays.length > 0) {
      console.error('[saveScheduleBatch] Falha no fallback sequencial, revertendo snapshot:', failedDays);
      if (Array.isArray(previousSnapshot) && previousSnapshot.length > 0) {
        try {
          await supabase.from('barber_schedules').delete().eq('barber_id', barberId);
          const restoreRows = previousSnapshot.map(({ id: _ignoredId, ...rest }) => rest);
          await supabase.from('barber_schedules').insert(restoreRows);
        } catch (rollbackErr) {
          console.error('[saveScheduleBatch] Aviso ao restaurar snapshot:', rollbackErr?.message);
        }
      }
      return { error: 'Não foi possível salvar o expediente completo. Tente novamente.' };
    }

    await logSecurityEvent({
      action: 'SCHEDULE_BATCH_UPDATED',
      barberId: ctx.barber.id,
      success: true,
      details: { targetBarberId: barberId, daysCount: normalizedDays.length, mode: 'fallback' },
    });
    revalidatePath('/admin/expediente');
    revalidatePath('/admin/agenda');
    triggerChatbotCatalogRevalidate('saveScheduleBatch');
    return { success: true };
  } catch (err) {
    console.error('[saveScheduleBatch] Erro inesperado:', err);
    return { error: 'Erro ao salvar expediente.' };
  }
}

/**
 * Salva ou atualiza o expediente de um dia específico com proteção contra erros de schema.
 */
export async function upsertScheduleDay(
  barberId,
  dayOfWeek,
  { start_time, end_time, active, has_lunch_break = false, lunch_start = null, lunch_end = null }
) {
  const ctx = await requireBarber(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  if (ctx.error) {
    return {
      error:
        ctx.error === 'FORBIDDEN'
          ? 'Sem permissão para editar expediente e bloqueios.'
          : 'AUTH_EXPIRED',
    };
  }

  if (!barberId) {
    return { error: 'ID do barbeiro não fornecido.' };
  }

  try {
    const supabase = await getScheduleClient();
    const dayNum = typeof dayOfWeek === 'number'
      ? dayOfWeek
      : (DAY_MAP_STR_TO_NUM[String(dayOfWeek).toLowerCase()] ?? 0);
    const dayStr = DAY_MAP_NUM_TO_STR[dayNum] || 'sabado';

    const isWorking = Boolean(active);
    const lunchActive = Boolean(has_lunch_break);
    const lStart = lunchActive ? ((lunch_start || '12:00').slice(0, 5) + ':00') : null;
    const lEnd = lunchActive ? ((lunch_end || '13:00').slice(0, 5) + ':00') : null;
    let sTime = (start_time || '09:00').slice(0, 5) + ':00';
    if (sTime.slice(0, 5) === '09:15' && dayNum !== 1) {
      sTime = '09:00:00';
    }
    const eTime = (end_time || '20:30').slice(0, 5) + ':00';

    await supabase
      .from('barber_schedules')
      .delete()
      .eq('barber_id', barberId)
      .in('day_of_week', [dayNum, String(dayNum), dayStr]);

    const { error: insErr } = await supabase.from('barber_schedules').insert({
      barber_id: barberId,
      day_of_week: dayNum,
      start_time: sTime,
      end_time: eTime,
      has_lunch_break: lunchActive,
      break_start_time: lStart,
      break_end_time: lEnd,
      lunch_start: lStart,
      lunch_end: lEnd,
      is_working: isWorking,
      is_working_day: isWorking,
      updated_at: new Date().toISOString(),
    });

    if (insErr) {
      console.warn('[upsertScheduleDay] Erro ao inserir:', insErr.message);
      return { error: 'Não foi possível salvar o dia de expediente.' };
    }

    await logSecurityEvent({
      action: 'SCHEDULE_DAY_UPDATED',
      barberId: ctx.barber.id,
      success: true,
      details: { targetBarberId: barberId, dayOfWeek: dayStr, active: isWorking },
    });
    revalidatePath('/admin/expediente');
    revalidatePath('/admin/agenda');
    triggerChatbotCatalogRevalidate('upsertScheduleDay');
    return { success: true };
  } catch (err) {
    console.error('[upsertScheduleDay] Exceção:', err);
    return { error: 'Erro ao salvar dia de expediente.' };
  }
}

/**
 * Lista folgas e bloqueios pontuais (do profissional e bloqueios globais da barbearia).
 * Compatível com barber_exceptions, barber_schedule_overrides e blocked_dates.
 */
export async function listExceptions(barberId) {
  try {
    const supabase = await getScheduleClient();
    const today = todayInShop();

    const barberFilter = barberId ? `barber_id.eq.${barberId},barber_id.is.null` : null;

    let excQ = supabase
      .from('barber_exceptions')
      .select('id, barber_id, exception_date, start_time, end_time, reason')
      .gte('exception_date', today)
      .order('exception_date', { ascending: true });
    let overQ = supabase
      .from('barber_schedule_overrides')
      .select('id, barber_id, override_date, start_time, end_time, reason')
      .gte('override_date', today)
      .order('override_date', { ascending: true });

    if (barberFilter) {
      excQ = excQ.or(barberFilter);
      overQ = overQ.or(barberFilter);
    }

    const [excRes, overRes] = await Promise.allSettled([excQ, overQ]);
    const items = [];
    const seen = new Set();

    const excData = excRes.status === 'fulfilled' && !excRes.value?.error ? excRes.value.data : [];
    for (const row of excData || []) {
      const dateStr = String(row.exception_date || '').slice(0, 10);
      const key = `${dateStr}:${row.barber_id || 'global'}`;
      if (!dateStr || seen.has(key)) continue;
      seen.add(key);
      items.push({ ...row, exception_date: dateStr });
    }

    const overData = overRes.status === 'fulfilled' && !overRes.value?.error ? overRes.value.data : [];
    for (const row of overData || []) {
      const dateStr = String(row.override_date || '').slice(0, 10);
      const key = `${dateStr}:${row.barber_id || 'global'}`;
      if (!dateStr || seen.has(key)) continue;
      seen.add(key);
      items.push({ ...row, exception_date: dateStr });
    }

    items.sort((a, b) => String(a.exception_date).localeCompare(String(b.exception_date)));
    return items;
  } catch (err) {
    console.warn('[listExceptions] Exceção ao listar bloqueios:', err);
    return [];
  }
}

async function insertExceptionRowSafe(supabase, { barberId, dateStr, reasonClean }) {
  // 1. Tenta gravar com ambas as flags (is_blocked e is_available) para compatibilidade imediata
  const fullPayload = {
    barber_id: barberId,
    exception_date: dateStr,
    start_time: null,
    end_time: null,
    is_blocked: true,
    is_available: false,
    reason: reasonClean,
  };

  let { error } = await supabase.from('barber_exceptions').insert(fullPayload);

  // Ignora duplicidade já existente para a mesma data/barbeiro
  if (error && error.code === '23505') {
    await supabase
      .from('barber_exceptions')
      .update({ is_blocked: true, is_available: false, reason: reasonClean })
      .eq('barber_id', barberId)
      .eq('exception_date', dateStr);
    return { ok: true };
  }

  // Fallback se alguma das colunas (is_available ou is_blocked) ainda não existir no banco
  if (error && (error.code === '42703' || error.code === 'PGRST204')) {
    const minimalPayload = {
      barber_id: barberId,
      exception_date: dateStr,
      start_time: null,
      end_time: null,
      reason: reasonClean,
    };
    const retryRes = await supabase.from('barber_exceptions').insert(minimalPayload);
    if (!retryRes.error || retryRes.error.code === '23505') {
      return { ok: true };
    }
    error = retryRes.error;
  }

  if (!error) return { ok: true };

  // Fallback para barber_schedule_overrides
  const overridePayload = {
    barber_id: barberId,
    override_date: dateStr,
    is_day_off: true,
    is_working: false,
    closed: true,
    start_time: null,
    end_time: null,
    reason: reasonClean,
  };
  let overRes = await supabase.from('barber_schedule_overrides').insert(overridePayload);
  if (overRes.error && (overRes.error.code === '42703' || overRes.error.code === 'PGRST204')) {
    overRes = await supabase.from('barber_schedule_overrides').insert({
      barber_id: barberId,
      override_date: dateStr,
      is_day_off: true,
      start_time: null,
      end_time: null,
      reason: reasonClean,
    });
  }
  if (!overRes.error || overRes.error.code === '23505') {
    return { ok: true };
  }

  return { ok: false, error: overRes.error || error };
}

/**
 * Cria bloqueio de data pontual (para um profissional ou para toda a barbearia).
 */
export async function createException(barberId, { date, reason, applyToAll = false }) {
  const ctx = await requireBarber(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  if (ctx.error) {
    throw new Error(
      ctx.error === 'FORBIDDEN'
        ? 'Sem permissão para criar folgas e bloqueios de agenda.'
        : 'AUTH_EXPIRED'
    );
  }
  const supabase = await getScheduleClient();
  const dateStr = String(date || '').slice(0, 10).trim();
  const reasonClean = reason?.trim() || null;

  if (!dateStr) {
    throw new Error('Escolha uma data válida para bloquear.');
  }

  if (applyToAll) {
    // Grava bloqueio global em blocked_dates (best-effort) + exceção para todos os barbeiros ativos
    try {
      await supabase.from('blocked_dates').insert({
        barber_id: null,
        date: dateStr,
        reason: reasonClean || 'Feriado / Barbearia fechada',
      });
    } catch {}

    const { data: activeBarbers } = await supabase
      .from('barbers')
      .select('id, active, is_active');
    const targetIds = (activeBarbers || [])
      .filter((b) => b.active !== false && b.is_active !== false)
      .map((b) => b.id);

    if (targetIds.length === 0 && barberId) {
      targetIds.push(barberId);
    }

    let anySuccess = false;
    let lastError = null;
    for (const targetId of targetIds) {
      const res = await insertExceptionRowSafe(supabase, {
        barberId: targetId,
        dateStr,
        reasonClean,
      });
      if (res.ok) anySuccess = true;
      else lastError = res.error;
    }

    if (!anySuccess && lastError) {
      console.error('[createException] Erro ao bloquear data global:', lastError);
      throw new Error('Não foi possível bloquear essa data.');
    }
  } else {
    const res = await insertExceptionRowSafe(supabase, {
      barberId,
      dateStr,
      reasonClean,
    });
    if (!res.ok) {
      console.error('[createException] Erro ao bloquear data:', res.error);
      throw new Error('Não foi possível bloquear essa data.');
    }
  }

  await logSecurityEvent({
    action: 'SCHEDULE_BLOCK_CREATED',
    barberId: ctx.barber.id,
    success: true,
    details: {
      targetBarberId: applyToAll ? null : barberId,
      date: dateStr,
      applyToAll: Boolean(applyToAll),
      reason: reasonClean,
    },
  });

  revalidatePath('/admin/expediente');
  revalidatePath('/admin/agenda');
  triggerChatbotCatalogRevalidate('createException');
  return { success: true };
}

/**
 * Remove bloqueio de data.
 */
export async function deleteException(id) {
  const ctx = await requireBarber(PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS);
  if (ctx.error) {
    throw new Error(
      ctx.error === 'FORBIDDEN'
        ? 'Sem permissão para remover bloqueios de agenda.'
        : 'AUTH_EXPIRED'
    );
  }
  const supabase = await getScheduleClient();

  const { data: existingExc } = await supabase
    .from('barber_exceptions')
    .select('id, barber_id, exception_date')
    .eq('id', id)
    .maybeSingle();

  const { error } = await supabase.from('barber_exceptions').delete().eq('id', id);
  if (error) {
    const { error: overErr } = await supabase.from('barber_schedule_overrides').delete().eq('id', id);
    if (overErr) {
      console.error('[deleteException] Erro ao remover bloqueio:', overErr);
      throw new Error('Não foi possível remover o bloqueio.');
    }
  }

  // Se era bloqueio global (barber_id == null) ou último bloqueio daquela data, limpa eventual registro espelho em blocked_dates
  if (existingExc?.exception_date) {
    try {
      const { data: remaining } = await supabase
        .from('barber_exceptions')
        .select('id')
        .eq('exception_date', existingExc.exception_date)
        .limit(1);
      if (!remaining || remaining.length === 0) {
        await supabase
          .from('blocked_dates')
          .delete()
          .eq('date', existingExc.exception_date)
          .is('barber_id', null);
      }
    } catch {}
  }

  await logSecurityEvent({
    action: 'SCHEDULE_BLOCK_DELETED',
    barberId: ctx.barber.id,
    success: true,
    details: {
      exceptionId: id,
      exceptionDate: existingExc?.exception_date || null,
      targetBarberId: existingExc?.barber_id || null,
    },
  });

  revalidatePath('/admin/expediente');
  revalidatePath('/admin/agenda');
  triggerChatbotCatalogRevalidate('deleteException');
  return { success: true };
}

/**
 * Retorna o status de funcionamento (aberto vs. fechado) de cada dia de um intervalo
 * (ex: segunda a domingo da Agenda), cruzando `barber_schedules` com `barber_exceptions`
 * e `blocked_dates`.
 */
export async function getWeekScheduleStatus({ fromDate, toDate, barberId = null }) {
  if (!fromDate || !toDate) return {};

  try {
    const supabase = createAdminClient();

    // 1. Gera todas as datas do intervalo [fromDate, toDate]
    const dates = [];
    const cur = new Date(`${fromDate}T12:00:00Z`);
    const end = new Date(`${toDate}T12:00:00Z`);
    while (cur <= end && dates.length <= 14) {
      dates.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    // 2. Busca lista de barbeiros ativos (caso barberId seja null / "Toda a equipe")
    let targetBarberIds = barberId ? [barberId] : [];
    if (!barberId) {
      const { data: activeBarbers } = await supabase
        .from('barbers')
        .select('id, is_active')
        .neq('is_active', false);

      targetBarberIds = (activeBarbers || []).map((b) => b.id);
    }

    // 3. Busca escalas semanais em `barber_schedules`
    let schedQuery = supabase.from('barber_schedules').select('*');
    if (barberId) {
      schedQuery = schedQuery.eq('barber_id', barberId);
    }
    const { data: rawSchedules } = await schedQuery;

    // 4. Busca exceções/folgas pontuais em `barber_exceptions` no intervalo
    let excQuery = supabase
      .from('barber_exceptions')
      .select('barber_id, exception_date, start_time, end_time, is_available, reason')
      .gte('exception_date', fromDate)
      .lte('exception_date', toDate);
    if (barberId) {
      excQuery = excQuery.eq('barber_id', barberId);
    }
    const { data: rawExceptions, error: excError } = await excQuery;

    let exceptionsList = rawExceptions || [];
    if (excError) {
      let overQuery = supabase
        .from('barber_schedule_overrides')
        .select('barber_id, override_date, start_time, end_time, is_day_off, reason')
        .gte('override_date', fromDate)
        .lte('override_date', toDate);
      if (barberId) {
        overQuery = overQuery.eq('barber_id', barberId);
      }
      const { data: overData } = await overQuery;
      exceptionsList = (overData || []).map((o) => ({
        barber_id: o.barber_id,
        exception_date: o.override_date,
        start_time: o.start_time,
        end_time: o.end_time,
        is_available: o.is_day_off === false,
        reason: o.reason,
      }));
    }

    // 5. Também verifica `blocked_dates` caso haja bloqueios gerais ou por barbeiro
    const { data: blockedRows } = await supabase
      .from('blocked_dates')
      .select('barber_id, date, reason')
      .gte('date', fromDate)
      .lte('date', toDate);

    // Agrupa horários de expediente por barber_id -> day_of_week normalizado ('domingo'..'sabado')
    const schedulesByBarber = new Map();
    for (const row of rawSchedules || []) {
      const bId = row.barber_id;
      if (!bId) continue;
      if (!schedulesByBarber.has(bId)) {
        schedulesByBarber.set(bId, new Map());
      }
      let dayStr = String(row.day_of_week ?? '').toLowerCase().trim();
      if (DAY_MAP_NUM_TO_STR[dayStr] !== undefined) {
        dayStr = DAY_MAP_NUM_TO_STR[dayStr];
      }
      const isWorking =
        row.is_working_day !== undefined
          ? Boolean(row.is_working_day)
          : row.is_working !== undefined
          ? Boolean(row.is_working)
          : Boolean(row.active ?? true);

      schedulesByBarber.get(bId).set(dayStr, isWorking);
    }

    if (targetBarberIds.length === 0 && schedulesByBarber.size > 0) {
      targetBarberIds = Array.from(schedulesByBarber.keys());
    }

    function isBarberOpenOnDay(bId, dateStr, dayStr) {
      // Verifica bloqueio em blocked_dates (geral ou do barbeiro)
      const hasBlockedDate = (blockedRows || []).some(
        (b) => b.date === dateStr && (!b.barber_id || b.barber_id === bId)
      );
      if (hasBlockedDate) return false;

      // Verifica exceção de dia inteiro em barber_exceptions
      const fullDayExc = exceptionsList.find(
        (e) =>
          e.exception_date === dateStr &&
          (!e.barber_id || e.barber_id === bId) &&
          !e.start_time &&
          !e.end_time
      );
      if (fullDayExc) {
        return Boolean(fullDayExc.is_available === true);
      }

      // Verifica escala semanal em barber_schedules
      const barberMap = schedulesByBarber.get(bId);
      if (!barberMap || barberMap.size === 0) {
        // Sem escala cadastrada: padrão aberto
        return true;
      }
      if (barberMap.has(dayStr)) {
        return Boolean(barberMap.get(dayStr));
      }
      return true;
    }

    const result = {};
    for (const dateStr of dates) {
      const dow = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
      const dayStr = DAY_MAP_NUM_TO_STR[dow] || 'segunda';

      let isOpen = true;
      if (targetBarberIds.length > 0) {
        isOpen = targetBarberIds.some((bId) => isBarberOpenOnDay(bId, dateStr, dayStr));
      }

      result[dateStr] = { isOpen };
    }

    return result;
  } catch (err) {
    console.warn('[getWeekScheduleStatus] Erro ao consultar status da semana:', err?.message);
    return {};
  }
}