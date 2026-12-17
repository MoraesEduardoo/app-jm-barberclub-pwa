// Utilitário de notificações e mensagens via WhatsApp para a JM Barberclub
// Formato limpo e universal (SEM EMOJIS) para garantir 100% de compatibilidade sem caracteres corrompidos.

export const CHATBOT_BOOKING_URL = 'https://chatbot-jmbarberclub.vercel.app/';

/**
 * Formata telefone brasileiro para exibição legível (DD) 9XXXX-XXXX
 */
export function formatPhoneBR(phone) {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 13 && digits.startsWith('55')) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`;
  }
  return phone;
}

/**
 * Formata número de telefone brasileiro para o formato internacional padrão WhatsApp (DDI 55 + DDD + Número)
 */
export function formatWhatsAppPhone(phone) {
  if (!phone) return null;
  const cleaned = String(phone).replace(/\D/g, '');
  if (!cleaned) return null;
  return cleaned.startsWith('55') ? cleaned : `55${cleaned}`;
}

const SHOP_TIMEZONE = 'America/Fortaleza';
const WEEKDAYS_PT_BR = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
];

function getWeekdayNameFromYmd(year, month, day) {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (isNaN(utcDate.getTime())) return '';
  return WEEKDAYS_PT_BR[utcDate.getUTCDay()] || '';
}

function extractShopDateParts(dateObj) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(dateObj).map((p) => [p.type, p.value])
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    dateStr: parts.day && parts.month ? `${parts.day}/${parts.month}` : '',
    weekdayStr: getWeekdayNameFromYmd(year, month, day),
  };
}

/**
 * Formata data, dia da semana e horário preservando o fuso local da barbearia (America/Fortaleza = UTC-3)
 * Suporta data ('YYYY-MM-DD') e hora ('HH:MM:SS' ou 'HH:MM') separadas ou timestamps ISO.
 */
export function formatAppointmentDateTimePtBR(appointmentDate, appointmentTime) {
  let dateStr = '';
  let timeStr = '';
  let weekdayStr = '';

  // 1. Se appointmentTime foi informado diretamente pelo banco
  if (appointmentTime) {
    timeStr = String(appointmentTime).slice(0, 5);
  }

  // 2. Se appointmentDate for no padrão 'YYYY-MM-DD' (puro ou ISO)
  if (appointmentDate && /^\d{4}-\d{2}-\d{2}/.test(String(appointmentDate))) {
    const raw = String(appointmentDate).trim();
    const hasExplicitNonMidnightIsoTime =
      raw.includes('T') && !/T00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(raw);

    if (hasExplicitNonMidnightIsoTime) {
      try {
        const dateObj = new Date(raw);
        if (!isNaN(dateObj.getTime())) {
          const shopParts = extractShopDateParts(dateObj);
          dateStr = shopParts.dateStr;
          weekdayStr = shopParts.weekdayStr;
          if (!timeStr) {
            timeStr = dateObj.toLocaleTimeString('pt-BR', {
              hour: '2-digit',
              minute: '2-digit',
              timeZone: SHOP_TIMEZONE,
            });
          }
        }
      } catch {
        // fallback abaixo
      }
    }

    if (!dateStr) {
      const [yStr, mStr, dStr] = raw.slice(0, 10).split('-');
      dateStr = `${dStr}/${mStr}`;
      weekdayStr = getWeekdayNameFromYmd(Number(yStr), Number(mStr), Number(dStr));
    }
  } else if (appointmentDate) {
    try {
      const dateObj = new Date(appointmentDate);
      if (!isNaN(dateObj.getTime())) {
        const shopParts = extractShopDateParts(dateObj);
        dateStr = shopParts.dateStr;
        weekdayStr = shopParts.weekdayStr;
        if (!timeStr) {
          timeStr = dateObj.toLocaleTimeString('pt-BR', {
            hour: '2-digit',
            minute: '2-digit',
            timeZone: SHOP_TIMEZONE,
          });
        }
      }
    } catch {
      // fallback silencioso
    }
  }

  return {
    dateStr,
    timeStr,
    weekdayStr,
    fullStr: dateStr && timeStr ? `${dateStr} as ${timeStr}` : (timeStr || dateStr),
  };
}

/**
 * 1. LEMBRETE DE AGENDAMENTO ESPECÍFICO (Para o botão de Lembrete no card da Agenda)
 */
export function buildAppointmentReminderWhatsAppMessage({
  clientName,
  serviceName,
  appointmentDate,
  appointmentTime,
  barberName,
  shopName = null,
}) {
  const nomeCliente = clientName ? clientName.trim().split(' ')[0] : 'Amigo';
  const { dateStr, timeStr, weekdayStr } = formatAppointmentDateTimePtBR(
    appointmentDate,
    appointmentTime
  );

  const horario = timeStr || 'horário marcado';
  const dataHorario =
    weekdayStr && dateStr
      ? `${weekdayStr}, ${dateStr} às ${horario}`
      : dateStr
        ? `${dateStr} às ${horario}`
        : horario;
  const servico = serviceName || 'Corte';
  const nomeBarbeiro = barberName || 'Barbeiro';
  const nomeBarbearia =
    (typeof shopName === 'string' && shopName.trim()) ||
    process.env.NEXT_PUBLIC_SHOP_NAME ||
    'JM Barberclub';
  const linkGerenciamento = process.env.NEXT_PUBLIC_CHATBOT_URL || CHATBOT_BOOKING_URL;

  const lines = [
    `Fala, ${nomeCliente}! Passando para lembrar do teu horário na ${nomeBarbearia}:`,
    '',
    `📅 *${dataHorario}*`,
    `✂️ *Serviço:* ${servico} com *${nomeBarbeiro}*`,
    '',
    `Gerenciar: ${linkGerenciamento}`,
    '',
    `Até logo! 💈`,
  ];

  return lines.join('\n');
}

/**
 * 2. LEMBRETE DE RETORNO / FIDELIDADE (Para reativação na aba de Ciclos de Retorno)
 * Aponta exclusivamente para o Chatbot oficial de agendamento.
 */
export function buildReturnCycleReminderWhatsAppMessage({
  clientName,
  daysSinceLast,
}) {
  const firstName = clientName ? clientName.trim().split(' ')[0] : 'Amigo';
  const daysText = daysSinceLast ? `cerca de ${daysSinceLast} dias` : 'algumas semanas';
  const chatbotUrl = process.env.NEXT_PUBLIC_CHATBOT_URL || CHATBOT_BOOKING_URL;

  const lines = [
    `Fala, ${firstName}! Tudo certo por ai?`,
    '',
    `Passando para lembrar de manter a regua e o corte alinhados!`,
    `Ja faz ${daysText} desde o seu ultimo atendimento aqui na JM Barberclub.`,
    '',
    `Bora renovar o visual?`,
    '',
    `Escolha seu melhor horario: ${chatbotUrl}`,
    '',
    `Qualquer duvida, e so responder por aqui. Abraco!`,
  ];

  return lines.join('\n');
}

/**
 * 3. AVISO DE CANCELAMENTO
 */
export function buildCancellationWhatsAppMessage({
  clientName,
  serviceName,
  appointmentDate,
  appointmentTime,
  barberName,
  reason = null,
}) {
  const { weekdayStr, dateStr, timeStr } = formatAppointmentDateTimePtBR(appointmentDate, appointmentTime);
  const datePart = weekdayStr && dateStr ? `${weekdayStr}, ${dateStr}` : (dateStr || weekdayStr);
  const formattedWhen =
    datePart && timeStr
      ? `${datePart} às ${timeStr}`
      : timeStr || datePart || 'Horário agendado';

  const lines = [
    'AVISO DE CANCELAMENTO - JM BARBERCLUB',
    '',
    `Cliente: ${clientName || 'Cliente'}`,
    `Servico: ${serviceName || 'Corte/Barba'}`,
    `Horario: ${formattedWhen}`,
    barberName ? `Profissional: ${barberName}` : null,
    reason ? `Motivo: ${reason}` : null,
    '',
    'Vaga liberada: Esse horario ja voltou a ficar disponivel imediatamente no sistema para novos agendamentos!',
  ].filter((line) => line !== null);

  return lines.join('\n');
}

/**
 * 4. COMPROVANTE OFICIAL DE ACERTO DE COMISSÃO
 * Gera mensagem limpa e profissional para envio no WhatsApp do Colaborador.
 * 100% livre de emojis e caracteres corrompidos.
 */
export function buildSettlementReceiptWhatsAppMessage(payout) {
  const barberFirst = payout.barber_name ? payout.barber_name.trim().split(' ')[0] : 'Colaborador';
  const formatMoney = (v) => `R$ ${Number(v || 0).toFixed(2).replace('.', ',')}`;

  const dateObj = new Date(payout.paid_at || new Date());
  const dateFormatted = dateObj.toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' });
  const timeFormatted = dateObj.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Fortaleza' });

  const srvComm =
    payout.service_commission_amount !== undefined
      ? formatMoney(payout.service_commission_amount)
      : null;
  const prodComm =
    payout.product_commission_amount !== undefined
      ? formatMoney(payout.product_commission_amount)
      : null;
  const tipsAmount =
    Number(payout.total_tips || 0) > 0
      ? formatMoney(payout.total_tips)
      : null;

  const lines = [
    `*COMPROVANTE DE ACERTO DE COMISSAO - JM BARBERCLUB*`,
    `Codigo do Recibo: ${payout.receipt_code}`,
    ``,
    `Ola, ${barberFirst}! O seu fechamento de comissoes foi realizado com sucesso.`,
    ``,
    `*DETALHES DO FECHAMENTO:*`,
    `Periodo: ${payout.period_label || `${payout.period_start} a ${payout.period_end}`}`,
    `Cortes pagos: ${payout.appointments_count}`,
    `Base comissionavel (Servicos + Produtos): ${formatMoney(payout.total_revenue)}`,
    srvComm ? `Comissao de Servicos: ${srvComm}` : null,
    prodComm ? `Comissao de Produtos: ${prodComm}` : null,
    tipsAmount ? `Gorjetas (100% repasse integral): ${tipsAmount}` : null,
    `Taxa aplicada: ${Number(payout.commission_percent) === 100 ? '100% (Proprietario)' : `${payout.commission_percent || 50}% servicos + ${payout.product_commission_percent ?? 10}% produtos (0% conveniencia)`}`,
    `*VALOR LIQUIDO PAGO: ${formatMoney(payout.commission_amount)}*`,
    ``,
    `Forma de pagamento: ${(payout.payment_method || 'PIX').toUpperCase()}`,
    `Data do pagamento: ${dateFormatted} as ${timeFormatted}`,
    `Fechamento por: ${payout.admin_name || 'Matheus (Chefe)'}`,
    payout.notes ? `Observacoes: ${payout.notes}` : null,
    ``,
    `Agradecemos pela dedicacao e pelo excelente trabalho na barbearia!`,
    `Painel de gestao: https://chatbot-jmbarberclub.vercel.app/`,
  ].filter(Boolean);

  return lines.join('\n');
}

/**
 * Gera URL oficial de envio de WhatsApp usando api.whatsapp.com/send
 */
export function getWhatsAppClickToChatUrl(phone, message) {
  const formattedPhone = formatWhatsAppPhone(phone);
  if (!formattedPhone) return null;
  return `https://api.whatsapp.com/send?phone=${formattedPhone}&text=${encodeURIComponent(message)}`;
}

/**
 * Disparo automatizado de mensagem de WhatsApp via Webhook configurado.
 */
export async function sendWhatsAppNotification({ phone, message, metadata = {} }) {
  const webhookUrl = process.env.WHATSAPP_WEBHOOK_URL;
  const formattedPhone = formatWhatsAppPhone(phone);

  if (!formattedPhone) {
    return { ok: false, error: 'Telefone inválido ou ausente.' };
  }

  if (webhookUrl) {
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.WHATSAPP_API_TOKEN ? { Authorization: `Bearer ${process.env.WHATSAPP_API_TOKEN}` } : {}),
        },
        body: JSON.stringify({
          phone: formattedPhone,
          message,
          ...metadata,
        }),
      });

      if (!response.ok) {
        const text = await response.text();
        console.error('[whatsapp] Erro na resposta do gateway de WhatsApp:', response.status, text);
        return { ok: false, error: `Gateway retornou status ${response.status}` };
      }

      return { ok: true, sent: true };
    } catch (err) {
      console.error('[whatsapp] Falha ao enviar requisição para gateway:', err?.message || err);
      return { ok: false, error: err?.message };
    }
  }

  const clickToChatUrl = getWhatsAppClickToChatUrl(formattedPhone, message);
  return {
    ok: true,
    sent: false,
    directUrl: clickToChatUrl,
    note: 'Webhook não configurado no ambiente. URL direta gerada.',
  };
}
