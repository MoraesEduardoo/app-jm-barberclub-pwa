/**
 * Chaves canônicas de permissão individual por membro da equipe.
 * - A regra de caixa individual é sempre preservada: cada profissional continua
 *   vendo a própria agenda e os próprios ganhos/comissões.
 * - Gestão de Equipe/Permissões (`/admin/equipe`), Catálogo de Camisas (`/admin/camisas`)
 *   e Troca de Serviço (Permutas) são travados como exclusivos do Chefe (`isChefe`).
 */
export const PERMISSION_KEYS = {
  VIEW_ALL_SCHEDULES: 'view_all_schedules', // Ver agenda de toda a equipe
  VIEW_GLOBAL_FINANCE: 'view_global_finance', // Ver faturamento global / visão geral (mantendo caixa próprio)
  MANAGE_SERVICES: 'manage_services', // Editar serviços, preços e catálogo
  MANAGE_SCHEDULE_BLOCKS: 'manage_schedule_blocks', // Gerenciar expediente, folgas e bloqueios
  MANAGE_CROWDED_MODE: 'manage_crowded_mode', // Ativar/desativar Modo Lotado
  ACCESS_CLIENTS: 'access_clients', // Acessar aba de clientes, histórico e WhatsApp
  ACCESS_CONVENIENCE: 'access_convenience', // Lançar/gerenciar itens de Conveniência (Bebidas & Snacks — 100% caixa)
  ACCESS_GALLERY: 'access_gallery', // Acessar e enviar fotos na Galeria de Cortes
  VIEW_CANCELLATIONS: 'view_cancellations', // Visualizar histórico de agendamentos cancelados
  MANAGE_TEAM: 'manage_team', // Exclusivo do Chefe (Matheus)

  // Aliases legados mantidos para compatibilidade retroativa com o restante do painel
  VIEW_ALL_APPOINTMENTS: 'view_all_schedules',
  MANAGE_FINANCE: 'view_global_finance',
  MANAGE_SCHEDULE_OTHERS: 'manage_schedule_blocks',
};

export const CANONICAL_PERMISSION_KEYS = [
  PERMISSION_KEYS.VIEW_ALL_SCHEDULES,
  PERMISSION_KEYS.MANAGE_SERVICES,
  PERMISSION_KEYS.ACCESS_CONVENIENCE,
  PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS,
  PERMISSION_KEYS.VIEW_GLOBAL_FINANCE,
  PERMISSION_KEYS.ACCESS_CLIENTS,
  PERMISSION_KEYS.VIEW_CANCELLATIONS,
  PERMISSION_KEYS.ACCESS_GALLERY,
  PERMISSION_KEYS.MANAGE_CROWDED_MODE,
  PERMISSION_KEYS.MANAGE_TEAM,
];

/**
 * Mapeamento de chaves legadas -> chaves canônicas.
 */
export const LEGACY_TO_CANONICAL_KEY = {
  view_all_appointments: PERMISSION_KEYS.VIEW_ALL_SCHEDULES,
  manage_finance: PERMISSION_KEYS.VIEW_GLOBAL_FINANCE,
  manage_schedule_others: PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS,
};

/**
 * Mapeamento reverso (canônica -> legada) para manter compatibilidade no JSONB salvo.
 */
export const CANONICAL_TO_LEGACY_KEY = {
  [PERMISSION_KEYS.VIEW_ALL_SCHEDULES]: 'view_all_appointments',
  [PERMISSION_KEYS.VIEW_GLOBAL_FINANCE]: 'manage_finance',
  [PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS]: 'manage_schedule_others',
};

/**
 * Permissões configuráveis pelo Chefe (Matheus) para cada barbeiro da equipe.
 * `manage_team` e `/admin/camisas` NÃO entram aqui pois são travados como exclusivos do Chefe.
 */
export const BARBER_PERMISSION_DEFINITIONS = [
  {
    key: PERMISSION_KEYS.VIEW_ALL_SCHEDULES,
    label: 'Agenda completa da equipe',
    shortLabel: 'Agenda completa',
    description: 'Ver e filtrar agendamentos de todos os barbeiros. Desligado: vê apenas os próprios horários.',
  },
  {
    key: PERMISSION_KEYS.MANAGE_SERVICES,
    label: 'Serviços & Preços',
    shortLabel: 'Serviços',
    description: 'Acessar a aba Serviços e editar catálogo, preços, durações e produtos.',
  },
  {
    key: PERMISSION_KEYS.ACCESS_CONVENIENCE,
    label: 'Conveniência (Bebidas & Snacks)',
    shortLabel: 'Conveniência',
    description: 'Lançar e remover itens de conveniência nos atendimentos (e ver a aba se gerenciar Serviços). Mantém 100% caixa.',
  },
  {
    key: PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS,
    label: 'Expediente & Bloqueios',
    shortLabel: 'Expediente',
    description: 'Acessar Expediente para ajustar horários de atendimento, folgas e bloqueios.',
  },
  {
    key: PERMISSION_KEYS.VIEW_GLOBAL_FINANCE,
    label: 'Financeiro global da barbearia',
    shortLabel: 'Financeiro global',
    description: 'Ver faturamento total, despesas e fechamento. Desligado: vê apenas os próprios ganhos/comissões.',
  },
  {
    key: PERMISSION_KEYS.ACCESS_CLIENTS,
    label: 'Clientes',
    shortLabel: 'Clientes',
    description: 'Acessar lista de clientes, histórico de atendimentos e contato rápido no WhatsApp.',
  },
  {
    key: PERMISSION_KEYS.VIEW_CANCELLATIONS,
    label: 'Histórico de Cancelados',
    shortLabel: 'Cancelados',
    description: 'Consultar horários desmarcados, motivos e reativar clientes pelo WhatsApp.',
  },
  {
    key: PERMISSION_KEYS.ACCESS_GALLERY,
    label: 'Galeria de Cortes',
    shortLabel: 'Galeria',
    description: 'Acessar a galeria de fotos de cortes e publicar novos trabalhos.',
  },
  {
    key: PERMISSION_KEYS.MANAGE_CROWDED_MODE,
    label: 'Controlar Modo Lotado',
    shortLabel: 'Modo Lotado',
    description: 'Ativar ou desativar o aviso de movimento intenso no chatbot.',
  },
];

/**
 * Áreas permanentemente travadas como exclusivas do Chefe (Matheus).
 */
export const CHIEF_ONLY_AREAS = [
  {
    key: 'camisas',
    label: 'Catálogo de Camisas (/admin/camisas)',
    description: 'Loja jm-barberclub-store — acesso exclusivo do Chefe.',
  },
  {
    key: 'equipe',
    label: 'Equipe & Permissões (/admin/equipe)',
    description: 'Gestão de barbeiros, comissões e acessos — exclusivo do Chefe.',
  },
  {
    key: 'permutas',
    label: 'Troca de Serviço (Permutas)',
    description: 'Acordos de permuta e isenções — exclusivo do Chefe.',
  },
  {
    key: 'delete_clients',
    label: 'Excluir Clientes',
    description: 'Remoção definitiva de cadastros — exclusivo do Chefe.',
  },
];

/**
 * Lista completa mantida para compatibilidade com componentes existentes.
 */
export const PERMISSION_DEFINITIONS = BARBER_PERMISSION_DEFINITIONS;

export const DEFAULT_PERMISSIONS = {
  [PERMISSION_KEYS.VIEW_ALL_SCHEDULES]: false,
  [PERMISSION_KEYS.VIEW_GLOBAL_FINANCE]: false,
  [PERMISSION_KEYS.MANAGE_SERVICES]: false,
  [PERMISSION_KEYS.ACCESS_CONVENIENCE]: true,
  [PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS]: false,
  [PERMISSION_KEYS.MANAGE_CROWDED_MODE]: false,
  [PERMISSION_KEYS.ACCESS_CLIENTS]: true,
  [PERMISSION_KEYS.VIEW_CANCELLATIONS]: true,
  [PERMISSION_KEYS.ACCESS_GALLERY]: true,
  [PERMISSION_KEYS.MANAGE_TEAM]: false,
};

/**
 * Atalhos rápidos (presets) por perfil: Barbeiro, Gerente e Chefe/Admin.
 */
export const ROLE_PERMISSION_PRESETS = {
  barber: {
    [PERMISSION_KEYS.VIEW_ALL_SCHEDULES]: false,
    [PERMISSION_KEYS.VIEW_GLOBAL_FINANCE]: false,
    [PERMISSION_KEYS.MANAGE_SERVICES]: false,
    [PERMISSION_KEYS.ACCESS_CONVENIENCE]: true,
    [PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS]: false,
    [PERMISSION_KEYS.MANAGE_CROWDED_MODE]: false,
    [PERMISSION_KEYS.ACCESS_CLIENTS]: true,
    [PERMISSION_KEYS.VIEW_CANCELLATIONS]: true,
    [PERMISSION_KEYS.ACCESS_GALLERY]: true,
    [PERMISSION_KEYS.MANAGE_TEAM]: false,
  },
  manager: {
    [PERMISSION_KEYS.VIEW_ALL_SCHEDULES]: true,
    [PERMISSION_KEYS.VIEW_GLOBAL_FINANCE]: false,
    [PERMISSION_KEYS.MANAGE_SERVICES]: true,
    [PERMISSION_KEYS.ACCESS_CONVENIENCE]: true,
    [PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS]: true,
    [PERMISSION_KEYS.MANAGE_CROWDED_MODE]: true,
    [PERMISSION_KEYS.ACCESS_CLIENTS]: true,
    [PERMISSION_KEYS.VIEW_CANCELLATIONS]: true,
    [PERMISSION_KEYS.ACCESS_GALLERY]: true,
    [PERMISSION_KEYS.MANAGE_TEAM]: false,
  },
  admin: {
    [PERMISSION_KEYS.VIEW_ALL_SCHEDULES]: true,
    [PERMISSION_KEYS.VIEW_GLOBAL_FINANCE]: true,
    [PERMISSION_KEYS.MANAGE_SERVICES]: true,
    [PERMISSION_KEYS.ACCESS_CONVENIENCE]: true,
    [PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS]: true,
    [PERMISSION_KEYS.MANAGE_CROWDED_MODE]: true,
    [PERMISSION_KEYS.ACCESS_CLIENTS]: true,
    [PERMISSION_KEYS.VIEW_CANCELLATIONS]: true,
    [PERMISSION_KEYS.ACCESS_GALLERY]: true,
    [PERMISSION_KEYS.MANAGE_TEAM]: true,
  },
};

export function resolveCanonicalPermissionKey(key) {
  if (!key) return null;
  if (CANONICAL_PERMISSION_KEYS.includes(key)) return key;
  return LEGACY_TO_CANONICAL_KEY[key] || null;
}

export function getRolePermissionPreset(role) {
  return { ...(ROLE_PERMISSION_PRESETS[role] || DEFAULT_PERMISSIONS) };
}

/**
 * Normaliza o JSONB `permissions` de um membro:
 * - Preserva metadados extras armazenados no JSONB (ex.: specialties, comissões, pix_key)
 * - Trava `manage_team` estritamente para `role === 'admin'` (Chefe)
 * - Mantém as chaves legadas sincronizadas com as canônicas.
 */
export function normalizePermissions(rawPermissions = {}, role = 'barber') {
  const source = rawPermissions && typeof rawPermissions === 'object' ? rawPermissions : {};
  const preset = getRolePermissionPreset(role);
  const resolved = { ...source };

  for (const canonicalKey of CANONICAL_PERMISSION_KEYS) {
    const legacyKey = CANONICAL_TO_LEGACY_KEY[canonicalKey];
    let val;

    if (canonicalKey === PERMISSION_KEYS.MANAGE_TEAM) {
      val = role === 'admin';
    } else if (role === 'admin') {
      val = true;
    } else if (typeof source[canonicalKey] === 'boolean') {
      val = source[canonicalKey];
    } else if (legacyKey && typeof source[legacyKey] === 'boolean') {
      val = source[legacyKey];
    } else {
      val = Boolean(preset[canonicalKey]);
    }

    resolved[canonicalKey] = val;
    if (legacyKey) {
      resolved[legacyKey] = val;
    }
  }

  return resolved;
}

/**
 * Monta o payload JSONB completo para persistência em `public.barbers.permissions`,
 * preservando metadados extras e sincronizando chaves canônicas + legadas.
 */
export function buildPermissionsPayload(existingPermissions = {}, updates = {}, role = 'barber') {
  const base = normalizePermissions(existingPermissions, role);
  const next = { ...base };

  for (const [rawKey, rawVal] of Object.entries(updates || {})) {
    const canonicalKey = resolveCanonicalPermissionKey(rawKey);
    if (canonicalKey) {
      // `manage_team` permanece travado estritamente ao cargo `admin` (Chefe)
      const boolVal =
        canonicalKey === PERMISSION_KEYS.MANAGE_TEAM
          ? role === 'admin'
          : Boolean(rawVal);
      next[canonicalKey] = boolVal;
      const legacyKey = CANONICAL_TO_LEGACY_KEY[canonicalKey];
      if (legacyKey) {
        next[legacyKey] = boolVal;
      }
      if (canonicalKey === PERMISSION_KEYS.VIEW_GLOBAL_FINANCE) {
        next.can_manage_finances = boolVal;
        next.can_view_global_finances = boolVal;
        next.can_register_expenses = boolVal;
      }
    } else {
      next[rawKey] = rawVal;
    }
  }

  return next;
}

/**
 * Verifica se as permissões configuráveis de um membro diferem do preset padrão do seu cargo.
 */
export function hasCustomPermissions(permissions, role) {
  if (role === 'admin') return false;
  const normalized = normalizePermissions(permissions, role);
  const preset = getRolePermissionPreset(role);
  return BARBER_PERMISSION_DEFINITIONS.some(
    ({ key }) => Boolean(normalized[key]) !== Boolean(preset[key])
  );
}

/**
 * Busca o registro do barbeiro pelo telefone (via RPC get_barber_by_phone).
 */
export async function getBarberByPhone(supabase, phone) {
  const cleanPhone = (phone || '').replace(/\D/g, '');
  if (!cleanPhone) return null;

  const { data, error } = await supabase.rpc('get_barber_by_phone', {
    phone_input: cleanPhone,
  });

  if (error || !data || data.length === 0) return null;

  const barber = data[0];
  return {
    ...barber,
    permissions: normalizePermissions(barber.permissions, barber.role),
  };
}

export function isChefe(barber) {
  return barber?.role === 'admin';
}

export function isManager(barber) {
  return barber?.role === 'manager';
}

export function isLeadership(barber) {
  return barber?.role === 'admin' || barber?.role === 'manager';
}

/**
 * Avalia estritamente as permissões individuais normalizadas do membro.
 * - O Chefe (`role === 'admin'`) possui acesso total.
 * - `manage_team` é estritamente exclusivo do Chefe.
 */
export function hasPermission(barber, key) {
  if (!barber) return false;
  if (isChefe(barber)) return true;

  const canonicalKey = resolveCanonicalPermissionKey(key);
  if (canonicalKey === PERMISSION_KEYS.MANAGE_TEAM) {
    return false;
  }
  if (!canonicalKey) {
    return Boolean(barber.permissions?.[key]);
  }
  const normalized = normalizePermissions(barber.permissions, barber.role);
  return Boolean(normalized[canonicalKey]);
}
