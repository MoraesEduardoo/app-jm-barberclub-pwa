// POST /api/appointments/cancel
// Endpoint HTTP dedicado para cancelamento de agendamentos solicitados pelo CLIENTE via Chatbot
// (WhatsApp bot, site público ou integração de mensageria).
//
// Executa as 3 ações imediatas obrigatórias:
// 1. Atualização do Status na tabela 'appointments' para 'cancelado'
// 2. Liberação Instantânea da Vaga no motor de horários
// 3. Disparo de Notificação ao Barbeiro e Chefe (Web Push, Realtime e WhatsApp)

import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { executeAppointmentCancellation } from '@/lib/cancellation';
import { requireBarber } from '@/lib/auth-server';
import { hasPermission, PERMISSION_KEYS } from '@/lib/auth';
import { checkIpRateLimit, getClientIp, logSecurityEvent } from '@/lib/security';

export const runtime = 'nodejs';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function timingSafeCompare(provided, expected) {
  if (!provided || !expected) return false;
  const bufA = Buffer.from(String(provided), 'utf8');
  const bufB = Buffer.from(String(expected), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hasValidWebhookSecret(request) {
  const expectedSecret = (process.env.PUSH_WEBHOOK_SECRET || '').trim();
  if (!expectedSecret) return false;

  const headerSecret = (
    request.headers.get('x-push-secret') ||
    request.headers.get('x-api-key') ||
    ''
  ).trim();
  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const provided = headerSecret || (bearerMatch ? bearerMatch[1].trim() : '');

  return timingSafeCompare(provided, expectedSecret);
}

export async function POST(request) {
  // Limitação de taxa por IP corrigida (passa request.headers e windowMinutes)
  const clientIp = getClientIp(request.headers);
  const rateLimit = checkIpRateLimit(`cancel:${clientIp}`, {
    maxAttempts: 15,
    windowMinutes: 1,
    blockMinutes: 5,
  });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'Muitas tentativas de cancelamento. Aguarde um minuto.' },
      { status: 429 }
    );
  }

  // Autenticação fail-closed: exige segredo webhook válido OU sessão autenticada de barbeiro
  const isWebhookAuthorized = hasValidWebhookSecret(request);
  let barberCtx = null;

  if (!isWebhookAuthorized) {
    barberCtx = await requireBarber();
    if (barberCtx.error) {
      await logSecurityEvent({
        action: 'API_CANCEL_UNAUTHORIZED',
        ip: clientIp,
        success: false,
        details: { reason: barberCtx.error },
      });
      return NextResponse.json(
        {
          error: 'Não autorizado. Credenciais de integração ou sessão válida são obrigatórias.',
          code: 'UNAUTHORIZED',
        },
        { status: 401 }
      );
    }
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Formato inválido. JSON esperado no corpo da requisição.' },
      { status: 400 }
    );
  }

  const appointmentId = body?.appointmentId || body?.appointment_id || body?.id;
  const rawReason = body?.reason || body?.cancellation_reason || body?.motivo || null;
  const reason = rawReason ? String(rawReason).trim().slice(0, 240) : null;
  const cancelledBy = isWebhookAuthorized
    ? String(body?.cancelledBy || 'cliente_chatbot').slice(0, 64)
    : `barbeiro:${barberCtx.barber.name || barberCtx.barber.id}`;

  if (!appointmentId || typeof appointmentId !== 'string' || !UUID_REGEX.test(appointmentId.trim())) {
    return NextResponse.json(
      {
        error: 'Identificador do agendamento ausente ou em formato inválido (UUID esperado).',
        code: 'INVALID_APPOINTMENT_ID',
      },
      { status: 400 }
    );
  }

  const cleanAppointmentId = appointmentId.trim();

  // Se for chamada de barbeiro autenticado sem permissão global, garante que o agendamento pertence a ele
  if (!isWebhookAuthorized && barberCtx?.barber) {
    const canViewAll = hasPermission(barberCtx.barber, PERMISSION_KEYS.VIEW_ALL_APPOINTMENTS);
    if (!canViewAll) {
      const { data: apptRow } = await barberCtx.supabase
        .from('appointments')
        .select('id, barber_id')
        .eq('id', cleanAppointmentId)
        .maybeSingle();

      if (apptRow && String(apptRow.barber_id) !== String(barberCtx.barber.id)) {
        await logSecurityEvent({
          action: 'API_CANCEL_FORBIDDEN_IDOR',
          barberId: barberCtx.barber.id,
          ip: clientIp,
          success: false,
          details: { appointmentId: cleanAppointmentId, targetBarberId: apptRow.barber_id },
        });
        return NextResponse.json(
          { error: 'Sem permissão para cancelar agendamento de outro profissional.', code: 'FORBIDDEN' },
          { status: 403 }
        );
      }
    }
  }

  try {
    const result = await executeAppointmentCancellation({
      appointmentId: cleanAppointmentId,
      reason,
      cancelledBy,
      clientIp,
    });

    if (result.error) {
      if (result.code === 'NOT_FOUND') {
        return NextResponse.json(
          {
            error: result.error,
            code: 'APPOINTMENT_NOT_FOUND',
          },
          { status: 404 }
        );
      }

      if (result.code === 'INVALID_ID') {
        return NextResponse.json(
          {
            error: result.error,
            code: 'INVALID_ID',
          },
          { status: 400 }
        );
      }

      return NextResponse.json(
        {
          error: 'Não foi possível concluir o cancelamento do agendamento.',
          code: result.code || 'CANCELLATION_FAILED',
        },
        { status: 500 }
      );
    }

    if (result.alreadyCancelled) {
      return NextResponse.json(
        {
          success: true,
          alreadyCancelled: true,
          message: result.message,
          data: result.appointment,
          freedSlot: true,
          notifications: result.notifications,
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: result.message,
        data: result.appointment,
        freedSlot: true,
        notifications: result.notifications,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('[api/appointments/cancel] Erro inesperado ao cancelar agendamento:', err);
    return NextResponse.json(
      {
        error: 'Ocorreu um erro interno ao processar o cancelamento.',
        code: 'INTERNAL_SERVER_ERROR',
      },
      { status: 500 }
    );
  }
}
