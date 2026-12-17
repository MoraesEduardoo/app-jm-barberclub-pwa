"use server"

import { revalidatePath } from "next/cache";
import { requireBarber, requireChefe, requireTeamManager } from "@/lib/auth-server";
import { createAdminClient, findAuthUserByBarberId } from "@/lib/supabase/admin";
import { phoneToAuthEmail, phoneDigits } from "@/lib/auth-identity";
import {
  DEFAULT_PERMISSIONS,
  PERMISSION_KEYS,
  buildPermissionsPayload,
  getRolePermissionPreset,
  hasPermission,
  isChefe,
  normalizePermissions,
  resolveCanonicalPermissionKey,
} from "@/lib/auth";
import {
  calculateAppointmentFinance,
  getBarberCommissionRates,
} from "@/lib/commission";
import { validateImageUpload } from "@/lib/image-validation";
import { logSecurityEvent } from "@/lib/security";
import bcrypt from "bcryptjs";

function fail(ctx) {
  throw new Error(ctx.error === "FORBIDDEN" ? "Sem permissão para esta ação." : "AUTH_EXPIRED");
}

function isProtectedAdminAccount(barberRow) {
  if (!barberRow) return false;
  return barberRow.role === "admin" || getBarberCommissionRates(barberRow).isOwner;
}

function assertHierarchyPrivilege(ctx, targetRow, { nextRole = null } = {}) {
  const actorIsAdmin = isChefe(ctx.barber);
  if (actorIsAdmin) return;

  if (nextRole === "admin") {
    throw new Error("Apenas o Chefe/Admin pode atribuir o cargo de Administrador.");
  }

  if (targetRow && isProtectedAdminAccount(targetRow)) {
    throw new Error("Apenas o Chefe/Admin pode alterar contas de Administrador.");
  }
}

export async function listTeam() {
  const ctx = await requireBarber();
  if (ctx.error) fail(ctx);

  const canViewAll =
    hasPermission(ctx.barber, PERMISSION_KEYS.VIEW_ALL_SCHEDULES) ||
    hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_TEAM) ||
    hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_SCHEDULE_BLOCKS) ||
    hasPermission(ctx.barber, PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);

  let query = ctx.supabase
    .from("barbers")
    .select("*")
    .order("role", { ascending: true })
    .order("name", { ascending: true });

  if (!canViewAll) {
    query = query.eq("id", ctx.barber.id);
  }

  const { data, error } = await query;

  if (error) {
    console.error("[listTeam] Erro ao carregar equipe:", error);
    throw new Error("Não foi possível carregar a equipe.");
  }

  // Consulta analítica de performance da vista view_barber_performance (best-effort)
  const perfMap = new Map();
  try {
    const { data: perfData } = await ctx.supabase
      .from("view_barber_performance")
      .select("barber_id, total_concluidos, faturamento_bruto, total_comissao, ticket_medio");
    if (perfData && Array.isArray(perfData)) {
      perfData.forEach((p) => perfMap.set(p.barber_id, p));
    }
  } catch {}

  const mapped = (data || []).map((b, idx) => {
    const rates = getBarberCommissionRates(b);
    const perms = b.permissions || {};
    const specialties = Array.isArray(perms.specialties) ? perms.specialties : null;
    const perf = perfMap.get(b.id) || {};
    const faturamentoBruto = Number(perf.faturamento_bruto || 0);
    const rawOrder = b.display_order ?? perms.display_order ?? null;
    const parsedOrder =
      rawOrder !== null && Number.isFinite(Number(rawOrder)) ? Number(rawOrder) : null;

    return {
      id: b.id,
      name: b.name,
      phone: b.phone,
      pix_key: b.pix_key || perms.pix_key || b.phone || null,
      pix_key_type: b.pix_key_type || perms.pix_key_type || "cpf_cnpj",
      role: b.role,
      active: b.active !== false && b.is_active !== false,
      avatar_url: b.avatar_url || null,
      is_owner: rates.isOwner,
      display_order: parsedOrder ?? 900 + idx,
      _hasExplicitOrder: parsedOrder !== null,
      commission_percent: rates.servicePercent,
      commission_rate: rates.servicePercent,
      product_commission_percent: rates.productPercent,
      commission_rule_label: rates.ruleLabel,
      specialties,
      permissions: {
        ...normalizePermissions(perms, b.role),
        service_commission_percent: rates.servicePercent,
        product_commission_percent: rates.productPercent,
      },
      performance: {
        total_concluidos: perf.total_concluidos || 0,
        faturamento_bruto: faturamentoBruto,
        total_comissao: rates.isOwner
          ? faturamentoBruto
          : Number(perf.total_comissao || 0),
        ticket_medio: Number(perf.ticket_medio || 0),
      },
    };
  });

  mapped.sort((a, b) => {
    if (a._hasExplicitOrder !== b._hasExplicitOrder) return a._hasExplicitOrder ? -1 : 1;
    if (a.display_order !== b.display_order) return a.display_order - b.display_order;
    if (a.role === "admin" && b.role !== "admin") return -1;
    if (b.role === "admin" && a.role !== "admin") return 1;
    return String(a.name || "").localeCompare(String(b.name || ""), "pt-BR");
  });

  return mapped.map(({ _hasExplicitOrder, ...rest }, idx) => ({
    ...rest,
    display_order: _hasExplicitOrder ? rest.display_order : idx + 1,
  }));
}

/**
 * Atualiza a comissão sobre serviços em número inteiro (0 a 100).
 * Exclusivo para utilizadores com cargo Chefe / Admin.
 */
export async function updateTeamMemberCommission(id, commissionPercent) {
  const ctx = await requireTeamManager();
  if (ctx.error) {
    throw new Error("Sem permissão para alterar percentagens de comissão.");
  }

  if (!id) throw new Error("Identificador do colaborador inválido.");

  const parsed = Number(commissionPercent);
  const value = Math.min(100, Math.max(0, Math.round(Number.isFinite(parsed) ? parsed : 50)));

  const { data: current, error: fetchErr } = await ctx.supabase
    .from("barbers")
    .select("*")
    .eq("id", id)
    .single();

  if (fetchErr || !current) {
    throw new Error(`Colaborador não encontrado: ${fetchErr?.message || "ID inválido"}`);
  }

  assertHierarchyPrivilege(ctx, current);

  const updatedPermissions = buildPermissionsPayload(
    current.permissions,
    { service_commission_percent: value },
    current.role
  );

  const payload = {
    commission_percent: value,
    permissions: updatedPermissions,
    updated_at: new Date().toISOString(),
  };

  if ("commission_rate" in current) {
    payload.commission_rate = value;
  }

  const { error } = await ctx.supabase
    .from("barbers")
    .update(payload)
    .eq("id", id);

  if (error) {
    console.error("[updateTeamMemberCommission] Erro ao atualizar comissão:", error);
    throw new Error("Não foi possível atualizar a comissão.");
  }

  await logSecurityEvent({
    action: "TEAM_COMMISSION_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, servicePercent: value },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/financeiro");
  revalidatePath("/admin/agenda");
  return value;
}

/**
 * Atualiza regras avançadas de comissão: serviços e produtos separadamente.
 * Valida rigorosamente se a sessão ativa pertence ao Chefe / Admin.
 */
export async function updateTeamMemberAdvancedCommissions(id, { servicesPercent, productsPercent }) {
  const ctx = await requireTeamManager();
  if (ctx.error) {
    throw new Error("Sem permissão para alterar percentagens de comissão.");
  }

  if (!id) {
    throw new Error("Identificador do colaborador não fornecido.");
  }

  const parsedServices = Number(servicesPercent);
  const parsedProducts = Number(productsPercent);

  const cleanServices = Math.min(
    100,
    Math.max(0, Math.round(Number.isFinite(parsedServices) ? parsedServices : 50))
  );
  const cleanProducts = Math.min(
    100,
    Math.max(0, Math.round(Number.isFinite(parsedProducts) ? parsedProducts : 10))
  );

  const { data: current, error: fetchErr } = await ctx.supabase
    .from("barbers")
    .select("*")
    .eq("id", id)
    .single();

  if (fetchErr || !current) {
    throw new Error(`Barbeiro não encontrado: ${fetchErr?.message || "ID inválido"}`);
  }

  assertHierarchyPrivilege(ctx, current);

  const updatedPermissions = buildPermissionsPayload(
    current.permissions,
    {
      service_commission_percent: cleanServices,
      product_commission_percent: cleanProducts,
    },
    current.role
  );

  const updatePayload = {
    commission_percent: cleanServices,
    permissions: updatedPermissions,
    updated_at: new Date().toISOString(),
  };

  if ("commission_rate" in current) {
    updatePayload.commission_rate = cleanServices;
  }
  if ("product_commission_percent" in current) {
    updatePayload.product_commission_percent = cleanProducts;
  }
  if ("product_commission_rate" in current) {
    updatePayload.product_commission_rate = cleanProducts;
  }

  const { error } = await ctx.supabase
    .from("barbers")
    .update(updatePayload)
    .eq("id", id);

  if (error) {
    console.error("[updateTeamMemberAdvancedCommissions] Erro ao atualizar comissões:", error);
    throw new Error("Não foi possível atualizar as comissões.");
  }

  await logSecurityEvent({
    action: "TEAM_COMMISSION_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, servicePercent: cleanServices, productPercent: cleanProducts },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/financeiro");
  revalidatePath("/admin/agenda");

  return {
    success: true,
    commission_percent: cleanServices,
    product_commission_percent: cleanProducts,
  };
}

/**
 * Busca especialidades / serviços habilitados e configurações personalizadas (custom_duration, custom_price)
 * do colaborador diretamente na tabela `barber_services`.
 */
export async function getBarberServicesConfig(barberId) {
  const ctx = await requireBarber();
  if (ctx.error) fail(ctx);

  const admin = createAdminClient();
  const queryOrderedServices = async () => {
    const primary = await admin
      .from("services")
      .select("*")
      .order("ordem", { ascending: true, nullsFirst: false })
      .order("name", { ascending: true });
    if (!primary.error) return primary;

    const secondary = await admin
      .from("services")
      .select("*")
      .order("display_order", { ascending: true, nullsFirst: false })
      .order("name", { ascending: true });
    if (!secondary.error) return secondary;

    return admin.from("services").select("*");
  };

  const [servicesRes, bsRes] = await Promise.all([
    queryOrderedServices(),
    admin.from("barber_services").select("*").eq("barber_id", barberId),
  ]);

  const resolveOrder = (s) => {
    for (const val of [s?.ordem, s?.position, s?.display_order]) {
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const num = Number(val);
        if (Number.isFinite(num) && num > 0) return Math.round(num);
      }
    }
    for (const val of [s?.ordem, s?.position, s?.display_order]) {
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        const num = Number(val);
        if (Number.isFinite(num)) return Math.round(num);
      }
    }
    return 9999;
  };

  const allServices = [...(servicesRes.data || [])]
    .filter((s) => s.active !== false && s.is_active !== false)
    .sort((a, b) => {
      const orderA = resolveOrder(a);
      const orderB = resolveOrder(b);
      if (orderA !== orderB) return orderA - orderB;
      return String(a?.name || "").localeCompare(String(b?.name || ""), "pt-BR");
    });
  const bsRows = bsRes.data || [];
  const bsByServiceId = new Map(bsRows.map((row) => [String(row.service_id), row]));

  return allServices.map((s) => {
    const row = bsByServiceId.get(String(s.id));
    const defaultDuration = Number(s.default_duration_minutes ?? s.duration_minutes ?? 30);
    const rawPrice = Number(s.price || 0);
    const defaultPrice = rawPrice >= 1000 ? rawPrice / 100 : rawPrice;

    const rawCustomDur = row ? row.custom_duration ?? row.custom_duration_minutes ?? null : null;
    const customDuration =
      rawCustomDur !== null && rawCustomDur !== undefined && Number(rawCustomDur) > 0
        ? Number(rawCustomDur)
        : null;

    const rawCustomPrice = row ? row.custom_price : null;
    const customPrice =
      rawCustomPrice !== null && rawCustomPrice !== undefined && Number(rawCustomPrice) >= 0
        ? Number(Number(rawCustomPrice).toFixed(2))
        : null;

    const isActive = row ? row.is_active !== false : true;

    return {
      service_id: s.id,
      name: s.name,
      category: s.category || "cabelo",
      default_duration_minutes: defaultDuration,
      default_price: Number(defaultPrice.toFixed(2)),
      is_active: isActive,
      custom_duration: customDuration,
      custom_duration_minutes: customDuration,
      custom_price: customPrice,
      effective_duration: customDuration ?? defaultDuration,
      effective_price: customPrice ?? Number(defaultPrice.toFixed(2)),
    };
  });
}

/**
 * Busca especialidades / serviços habilitados para o colaborador.
 */
export async function getBarberSpecialties(barberId) {
  const ctx = await requireBarber();
  if (ctx.error) fail(ctx);

  const admin = createAdminClient();
  try {
    const { data: tableData, error: tableErr } = await admin
      .from("barber_services")
      .select("*")
      .eq("barber_id", barberId);

    if (!tableErr && tableData && tableData.length > 0) {
      return tableData
        .filter((row) => row.is_active !== false)
        .map((row) => row.service_id);
    }
  } catch {
    // fallback
  }

  const { data: barberData } = await ctx.supabase
    .from("barbers")
    .select("permissions")
    .eq("id", barberId)
    .single();

  if (barberData?.permissions?.specialties) {
    return barberData.permissions.specialties;
  }

  const { data: allServices } = await ctx.supabase
    .from("services")
    .select("id")
    .eq("active", true);

  return (allServices || []).map((s) => s.id);
}

/**
 * Salva os serviços habilitados e os tempos/preços personalizados (custom_duration / custom_price)
 * do colaborador diretamente na tabela `barber_services`.
 * Se `custom_duration` ficar vazio (null), o sistema herda automaticamente o tempo padrão da tabela `services`.
 */
export async function updateBarberSpecialties(barberId, serviceIdsOrConfigs, customConfigsMap = null) {
  const ctx = await requireBarber();
  if (ctx.error) fail(ctx);
  if (
    !hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_SERVICES) &&
    !hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_TEAM)
  ) {
    throw new Error("Sem permissão para editar especialidades e serviços.");
  }

  const admin = createAdminClient();

  let enabledServiceIds = [];
  const configByServiceId = new Map();

  if (Array.isArray(serviceIdsOrConfigs)) {
    for (const item of serviceIdsOrConfigs) {
      if (item && typeof item === "object" && item.service_id) {
        const sid = String(item.service_id);
        const isActive = item.is_active !== false;
        if (isActive) enabledServiceIds.push(sid);
        configByServiceId.set(sid, {
          is_active: isActive,
          custom_duration: item.custom_duration,
          custom_price: item.custom_price,
        });
      } else if (item) {
        const sid = String(item);
        enabledServiceIds.push(sid);
      }
    }
  }

  if (customConfigsMap && typeof customConfigsMap === "object") {
    for (const [sid, cfg] of Object.entries(customConfigsMap)) {
      const existing = configByServiceId.get(String(sid)) || {};
      configByServiceId.set(String(sid), {
        ...existing,
        ...(typeof cfg === "object" ? cfg : { custom_duration: cfg }),
      });
    }
  }

  // Atualiza JSONB permissions.specialties no barbeiro para compatibilidade
  const { data: current } = await admin
    .from("barbers")
    .select("permissions")
    .eq("id", barberId)
    .single();

  const nextPermissions = {
    ...(current?.permissions || {}),
    specialties: enabledServiceIds,
  };

  const { error: barberErr } = await admin
    .from("barbers")
    .update({ permissions: nextPermissions })
    .eq("id", barberId);

  if (barberErr) throw new Error(`Erro ao salvar especialidades: ${barberErr.message}`);

  // Sincroniza todas as linhas na tabela barber_services preservando ou atualizando custom_duration e custom_price
  const { data: allServices } = await admin.from("services").select("id");
  const serviceIdsList = (allServices || []).map((s) => String(s.id));

  for (const sid of serviceIdsList) {
    const isEnabled = enabledServiceIds.includes(sid);
    const cfg = configByServiceId.get(sid);

    let cleanDur = undefined;
    if (cfg && cfg.custom_duration !== undefined) {
      if (cfg.custom_duration === null || String(cfg.custom_duration).trim() === "") {
        cleanDur = null;
      } else {
        const parsed = Math.round(Number(cfg.custom_duration));
        cleanDur = Number.isFinite(parsed) && parsed > 0 ? Math.max(5, parsed) : null;
      }
    }

    let cleanPrice = undefined;
    if (cfg && cfg.custom_price !== undefined) {
      if (cfg.custom_price === null || String(cfg.custom_price).trim() === "") {
        cleanPrice = null;
      } else {
        const parsed = Number(String(cfg.custom_price).replace(",", "."));
        cleanPrice = Number.isFinite(parsed) && parsed >= 0 ? Number(parsed.toFixed(2)) : null;
      }
    }

    const baseRow = {
      barber_id: barberId,
      service_id: sid,
      is_active: isEnabled,
    };

    if (cleanPrice !== undefined) baseRow.custom_price = cleanPrice;

    if (cleanDur !== undefined) {
      const { error: errBoth } = await admin
        .from("barber_services")
        .upsert(
          {
            ...baseRow,
            custom_duration: cleanDur,
            custom_duration_minutes: cleanDur,
          },
          { onConflict: "barber_id,service_id" }
        );

      if (errBoth) {
        await admin
          .from("barber_services")
          .upsert(
            {
              ...baseRow,
              custom_duration_minutes: cleanDur,
            },
            { onConflict: "barber_id,service_id" }
          );
      }
    } else {
      await admin
        .from("barber_services")
        .upsert(baseRow, { onConflict: "barber_id,service_id" });
    }
  }

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/servicos");
  revalidatePath("/admin/agenda");
  return enabledServiceIds;
}

/**
 * Histórico de Caixa e Faturamento individual do colaborador (hoje ou no mês).
 */
export async function getBarberCashHistory(barberId, period = "today") {
  const ctx = await requireBarber();
  if (ctx.error) fail(ctx);

  const canViewGlobalFinance = hasPermission(ctx.barber, PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);
  const isSelf = String(barberId) === String(ctx.barber.id);
  if (!canViewGlobalFinance && !isSelf) {
    throw new Error("Sem permissão para visualizar o caixa de outro profissional.");
  }

  // Obtém intervalo de datas correto
  const { todayInShop, shopRange, financeRange } = await import("@/lib/dates");
  const range = period === "month" ? financeRange("mes") : { from: todayInShop(), to: todayInShop() };
  const { start, end } = shopRange(range.from, range.to);

  // Busca dados do barbeiro para determinar a regra de comissão (Matheus = 100%; Colaboradores = 50% serv. + 10% prod.)
  const { data: barberData } = await ctx.supabase
    .from("barbers")
    .select("id, name, phone, role, commission_percent, commission_rate, permissions")
    .eq("id", barberId)
    .single();

  const rates = getBarberCommissionRates(barberData || { id: barberId });

  // Busca agendamentos do período (incluindo notes e total_price para separar serviços e produtos)
  const { data: appointments, error } = await ctx.supabase
    .from("appointments")
    .select(`
      id, appointment_date, appointment_time, status, payment_method, payment_status, is_walk_in, is_barter, price, total_price, tip_amount, barber_commission_amount,
      client_name, client_phone, notes,
      services ( id, name, price, default_duration_minutes )
    `)
    .eq("barber_id", barberId)
    .gte("appointment_date", start)
    .lt("appointment_date", end)
    .or("status.is.null,status.neq.cancelado")
    .order("appointment_date", { ascending: false });

  if (error) throw new Error(`Erro ao buscar histórico de caixa: ${error.message}`);

  const formatted = (appointments || []).map((a) => {
    const fin = calculateAppointmentFinance(a, barberData || { id: barberId });
    return {
      ...a,
      amount: fin.totalAmount,
      service_amount: fin.serviceAmount,
      products_amount: fin.productsAmount,
      tip_amount: fin.tipAmount,
      commission_value: fin.commissionAmount,
      total_payout_with_tip: fin.barberTotalPayout,
      service_commission: fin.serviceCommission,
      product_commission: fin.productCommission,
      is_owner_barber: fin.isOwner,
      commission_rule_label: fin.ruleLabel,
    };
  });

  const pagos = formatted.filter((a) => a.payment_status === "pago" && !a.is_barter);
  const pendentes = formatted.filter((a) => a.payment_status !== "pago" && a.payment_status !== "permuta" && !a.is_barter);
  const permutas = formatted.filter((a) => a.is_barter || a.payment_status === "permuta");

  const totalFaturado = Number(pagos.reduce((sum, a) => sum + a.amount, 0).toFixed(2));
  const totalPendente = Number(pendentes.reduce((sum, a) => sum + a.amount, 0).toFixed(2));
  const totalCortes = pagos.length;
  const totalGorjetas = Number(pagos.reduce((sum, a) => sum + (a.tip_amount || 0), 0).toFixed(2));
  const comissaoAcumulada = Number(
    pagos.reduce((sum, a) => sum + a.commission_value, 0).toFixed(2)
  );
  const totalLiquidoAReceber = Number((comissaoAcumulada + totalGorjetas).toFixed(2));
  const comissaoPendente = Number(
    pendentes.reduce((sum, a) => sum + a.commission_value, 0).toFixed(2)
  );

  return {
    barberName: barberData?.name || "Colaborador",
    isOwner: rates.isOwner,
    commissionPercent: rates.servicePercent,
    productCommissionPercent: rates.productPercent,
    ruleLabel: rates.ruleLabel,
    shortLabel: rates.shortLabel,
    period,
    periodLabel: period === "month" ? "Mês atual" : "Hoje",
    totalFaturado,
    totalPendente,
    totalCortes,
    totalGorjetas,
    comissaoAcumulada,
    totalLiquidoAReceber,
    comissaoPendente,
    comissaoTotalPrevista: Number((totalLiquidoAReceber + comissaoPendente).toFixed(2)),
    appointments: formatted,
  };
}

// Cada barbeiro edita só o próprio perfil (o chefe pode editar qualquer um).
export async function updateOwnProfile(id, { name, avatar_url } = {}) {
  try {
    const ctx = await requireBarber();
    if (ctx?.error) {
      return {
        success: false,
        error: ctx.error === "FORBIDDEN" ? "Sem permissão para esta ação." : "Sessão expirada. Faça login novamente.",
      };
    }

    // Valida o ID do barbeiro a ser atualizado
    const targetId = id ? String(id).trim() : String(ctx.barber?.id || "").trim();
    if (!targetId) {
      return { success: false, error: "Identificador do barbeiro não fornecido." };
    }

    if (!hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_TEAM) && targetId !== String(ctx.barber?.id)) {
      return { success: false, error: "Sem permissão para editar este perfil." };
    }

    if (targetId !== String(ctx.barber?.id) && !isChefe(ctx.barber)) {
      const { data: targetRow } = await ctx.supabase
        .from("barbers")
        .select("id, name, role, phone, permissions")
        .eq("id", targetId)
        .maybeSingle();
      if (isProtectedAdminAccount(targetRow)) {
        return { success: false, error: "Apenas o Chefe/Admin pode editar o perfil de um Administrador." };
      }
    }

    // Filtra estritamente as colunas válidas da tabela `barbers`
    const payload = {};
    if (name !== undefined) {
      const cleanName = String(name || "").trim();
      if (!cleanName) {
        return { success: false, error: "O nome não pode estar em branco." };
      }
      payload.name = cleanName;
    }

    if (avatar_url !== undefined) {
      const cleanUrl = avatar_url ? String(avatar_url).trim() : null;
      if (cleanUrl && !/^https:\/\/|^\/[^/]/i.test(cleanUrl)) {
        return { success: false, error: "URL de avatar inválida. Use um endereço HTTPS válido." };
      }
      payload.avatar_url = cleanUrl;
    }

    if (Object.keys(payload).length === 0) {
      return { success: true, updated: ctx.barber };
    }

    // 1. Tenta atualizar via cliente com sessão autenticada (respeitando RLS)
    let { data: updated, error } = await ctx.supabase
      .from("barbers")
      .update(payload)
      .eq("id", targetId)
      .select("id, name, phone, role, active, permissions, commission_percent, avatar_url")
      .maybeSingle();

    // 2. Se falhar por bloqueio de RLS ou política restritiva de update, tenta via admin client (Service Role)
    if (error) {
      console.warn("[updateOwnProfile] Erro ao atualizar via cliente de sessão, tentando admin client:", error.message);
      try {
        const admin = createAdminClient();
        const { data: adminData, error: adminError } = await admin
          .from("barbers")
          .update(payload)
          .eq("id", targetId)
          .select("id, name, phone, role, active, permissions, commission_percent, avatar_url")
          .maybeSingle();

        if (adminError) throw adminError;
        updated = adminData;
        error = null;
      } catch (adminErr) {
        console.error("[updateOwnProfile] Erro com admin client:", adminErr);
        return {
          success: false,
          error: `Não foi possível salvar as alterações: ${error?.message || adminErr.message}`,
        };
      }
    }

    try {
      revalidatePath("/admin", "layout");
      revalidatePath("/admin/agenda");
    } catch {}

    return {
      success: true,
      updated: updated || { ...ctx.barber, ...payload },
    };
  } catch (err) {
    console.error("[updateOwnProfile] Exceção capturada na Server Action:", err);
    return {
      success: false,
      error: err?.message || "Erro inesperado ao salvar alterações do perfil.",
    };
  }
}

export async function uploadBarberAvatar(barberId, formData) {
  try {
    const ctx = await requireBarber();
    if (ctx?.error) {
      return {
        success: false,
        error: ctx.error === "FORBIDDEN" ? "Sem permissão para esta ação." : "Sessão expirada. Faça login novamente.",
      };
    }

    const targetId = barberId ? String(barberId).trim() : String(ctx.barber?.id || "").trim();
    if (!targetId) {
      return { success: false, error: "Identificador do barbeiro não fornecido." };
    }

    if (!hasPermission(ctx.barber, PERMISSION_KEYS.MANAGE_TEAM) && targetId !== String(ctx.barber?.id)) {
      return { success: false, error: "Sem permissão para alterar esta foto." };
    }

    if (targetId !== String(ctx.barber?.id) && !isChefe(ctx.barber)) {
      const { data: targetRow } = await ctx.supabase
        .from("barbers")
        .select("id, name, role, phone, permissions")
        .eq("id", targetId)
        .maybeSingle();
      if (isProtectedAdminAccount(targetRow)) {
        return { success: false, error: "Apenas o Chefe/Admin pode alterar a foto de um Administrador." };
      }
    }

    const file = formData.get("file");
    const validated = await validateImageUpload(file);
    if (!validated.ok) {
      return { success: false, error: validated.error };
    }

    const path = `${targetId}-${Date.now()}.${validated.ext}`;
    const contentType = validated.mime;
    const buffer = validated.buffer;

    // 1. Tenta upload via cliente de sessão
    let uploadError = null;
    const { error: sessionUploadErr } = await ctx.supabase.storage
      .from("avatars")
      .upload(path, buffer, { upsert: true, contentType });

    if (sessionUploadErr) {
      uploadError = sessionUploadErr;
      // 2. Se falhar no cliente de sessão (ex: RLS no Storage), tenta com admin client
      try {
        const admin = createAdminClient();
        const { error: adminUploadErr } = await admin.storage
          .from("avatars")
          .upload(path, buffer, { upsert: true, contentType });

        if (!adminUploadErr) {
          uploadError = null;
        } else {
          uploadError = adminUploadErr;
        }
      } catch (adminStorageErr) {
        console.error("[uploadBarberAvatar] Erro no fallback com admin storage:", adminStorageErr);
      }
    }

    if (uploadError) {
      return {
        success: false,
        error: `Não foi possível enviar a foto para o armazenamento: ${uploadError.message}`,
      };
    }

    const { data } = ctx.supabase.storage.from("avatars").getPublicUrl(path);
    const publicUrl = data?.publicUrl;

    if (!publicUrl) {
      return { success: false, error: "Não foi possível obter a URL pública da foto." };
    }

    // Atualiza a coluna avatar_url na tabela barbers
    const updateResult = await updateOwnProfile(targetId, { avatar_url: publicUrl });
    if (!updateResult.success) {
      return updateResult;
    }

    return { success: true, avatarUrl: publicUrl };
  } catch (err) {
    console.error("[uploadBarberAvatar] Exceção capturada no upload:", err);
    return {
      success: false,
      error: err?.message || "Erro inesperado ao realizar upload da foto de perfil.",
    };
  }
}

/** Só o chefe. Cria a linha em barbers E o utilizador de login (telefone + senha). */
export async function addTeamMember({ name, phone, password, role = "barber", commissionPercent = 50, commission_percent }) {
  try {
    const ctx = await requireTeamManager();
    if (ctx.error) fail(ctx);

    if (!name || !name.trim()) {
      return { success: false, error: "O nome do profissional é obrigatório." };
    }

    const cleanPhone = phoneDigits(phone);
    if (!cleanPhone || cleanPhone.length < 10) {
      return { success: false, error: "Informe um telefone válido com DDD (mínimo 10 dígitos)." };
    }

    if (!password || password.length < 6) {
      return { success: false, error: "A senha precisa ter no mínimo 6 caracteres." };
    }

    const assignedRole = ["admin", "manager", "barber"].includes(role) ? role : "barber";
    if (assignedRole === "admin" && !isChefe(ctx.barber)) {
      return { success: false, error: "Apenas o Chefe/Admin pode cadastrar outro Administrador." };
    }
    const isOwnerRole = assignedRole === "admin" || name.trim().toLowerCase() === "matheus";
    const rawCommInput = commissionPercent ?? commission_percent ?? 50;
    const parsedCommInput = Number(rawCommInput);
    const commissionToInsert = isOwnerRole
      ? 100
      : Math.min(100, Math.max(0, Math.round(Number.isFinite(parsedCommInput) ? parsedCommInput : 50)));

    const assignedPermissions = buildPermissionsPayload(
      {},
      {
        ...getRolePermissionPreset(assignedRole),
        service_commission_percent: commissionToInsert,
        product_commission_percent: isOwnerRole ? 100 : 10,
      },
      assignedRole
    );

    const hashedPassword = password ? await bcrypt.hash(password, 10) : await bcrypt.hash("Barber123!", 10);

    const memberPayload = {
      name: name.trim(),
      phone: cleanPhone,
      role: assignedRole,
      active: true,
      commission_percent: commissionToInsert,
      commission_rate: commissionToInsert,
      permissions: assignedPermissions,
      avatar_url: null,
      password_hash: hashedPassword,
    };

    const { data: created, error: insertError } = await ctx.supabase
      .from("barbers")
      .insert(memberPayload)
      .select("id, name, phone, role, commission_percent, active")
      .single();

    if (insertError) {
      console.error("[addTeamMember] Erro ao inserir barbeiro no Supabase:", insertError);
      return {
        success: false,
        error: "Não foi possível cadastrar o colaborador. Verifique se o telefone já está em uso.",
      };
    }

    await logSecurityEvent({
      action: "TEAM_MEMBER_ADDED",
      barberId: ctx.barber.id,
      success: true,
      details: { targetBarberId: created.id, role: assignedRole, commissionPercent: commissionToInsert },
    });

    // Cria também o expediente semanal padrão (Seg-Sáb 09:00-19:00, pausa 12:00-13:00) para não ficar sem horários
    try {
      const defaultDays = [1, 2, 3, 4, 5, 6].map((dayNum) => ({
        barber_id: created.id,
        day_of_week: dayNum,
        start_time: "09:00:00",
        end_time: "19:00:00",
        break_start_time: "12:00:00",
        break_end_time: "13:00:00",
        is_working_day: true,
      }));
      defaultDays.push({
        barber_id: created.id,
        day_of_week: 0,
        start_time: "09:00:00",
        end_time: "19:00:00",
        break_start_time: null,
        break_end_time: null,
        is_working_day: false,
      });
      await ctx.supabase.from("barber_schedules").insert(defaultDays);
    } catch {}

    revalidatePath("/admin/equipe");
    return { success: true, member: created };
  } catch (err) {
    console.error("[addTeamMember] Exceção capturada na Server Action:", err);
    return {
      success: false,
      error: err.message || "Ocorreu um erro inesperado ao cadastrar o membro da equipe.",
    };
  }
}

/** Só o chefe (ou gestor com MANAGE_TEAM sobre contas não-admin). Define uma nova senha para um barbeiro diretamente na tabela barbers. */
export async function resetTeamMemberPassword(id, newPassword) {
  const ctx = await requireTeamManager();
  if (ctx.error) fail(ctx);
  if (!newPassword || newPassword.length < 6) throw new Error("A senha precisa ter no mínimo 6 caracteres.");

  const { data: targetRow } = await ctx.supabase
    .from("barbers")
    .select("id, name, role, phone, permissions")
    .eq("id", id)
    .maybeSingle();

  if (!targetRow) throw new Error("Colaborador não encontrado.");
  assertHierarchyPrivilege(ctx, targetRow);

  const hashedPassword = await bcrypt.hash(newPassword, 10);

  const { error } = await ctx.supabase
    .from("barbers")
    .update({
      password_hash: hashedPassword,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) {
    console.error("[resetTeamMemberPassword] Erro ao redefinir senha:", error);
    throw new Error("Não foi possível redefinir a senha.");
  }

  await logSecurityEvent({
    action: "TEAM_PASSWORD_RESET",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id },
  });
}

export async function toggleTeamMemberActive(id, active) {
  const ctx = await requireTeamManager();
  if (ctx.error) fail(ctx);
  if (String(id) === String(ctx.barber.id) && !active) throw new Error("Você não pode desativar a si mesmo.");

  const { data: targetRow } = await ctx.supabase
    .from("barbers")
    .select("id, name, role, phone, permissions")
    .eq("id", id)
    .maybeSingle();

  if (!targetRow) throw new Error("Colaborador não encontrado.");
  assertHierarchyPrivilege(ctx, targetRow);

  const { error } = await ctx.supabase.from("barbers").update({ active: Boolean(active) }).eq("id", id);
  if (error) {
    console.error("[toggleTeamMemberActive] Erro ao atualizar status:", error);
    throw new Error("Não foi possível atualizar o status do barbeiro.");
  }

  await logSecurityEvent({
    action: "TEAM_ACTIVE_TOGGLED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, active: Boolean(active) },
  });
}

export async function updateTeamMemberRole(id, role) {
  const ctx = await requireTeamManager();
  if (ctx.error) {
    throw new Error("Sem permissão para alterar cargos da equipe.");
  }
  if (!["admin", "manager", "barber"].includes(role)) {
    throw new Error('Cargo inválido. Escolha "admin" (Chefe), "manager" (Gerente) ou "barber" (Barbeiro).');
  }
  const isSelf = String(id) === String(ctx.barber.id);
  if (isSelf && role !== "admin" && isChefe(ctx.barber)) {
    throw new Error("Você não pode revogar seu próprio acesso de Chefe ou a permissão de gerenciar equipe.");
  }

  const { data: current } = await ctx.supabase
    .from("barbers")
    .select("id, name, phone, permissions, role")
    .eq("id", id)
    .maybeSingle();

  if (!current) {
    throw new Error("Colaborador não encontrado.");
  }

  assertHierarchyPrivilege(ctx, current, { nextRole: role });

  const existingPerms = current.permissions || {};
  const rolePreset = getRolePermissionPreset(role);
  if (isSelf) {
    rolePreset[PERMISSION_KEYS.MANAGE_TEAM] = true;
  }

  const permissions = buildPermissionsPayload(existingPerms, rolePreset, role);

  const { error } = await ctx.supabase
    .from("barbers")
    .update({
      role,
      permissions,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) {
    console.error("[updateTeamMemberRole] Erro ao atualizar cargo:", error);
    throw new Error("Não foi possível atualizar o cargo.");
  }

  await logSecurityEvent({
    action: "TEAM_ROLE_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, previousRole: current.role, nextRole: role },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/agenda");
  revalidatePath("/admin/financeiro");
  revalidatePath("/admin/servicos");
  revalidatePath("/admin/expediente");
  return { success: true, role, permissions };
}

export async function updateTeamMemberPermission(id, key, value) {
  const ctx = await requireChefe();
  if (ctx.error) fail(ctx);

  const canonicalKey = resolveCanonicalPermissionKey(key);
  if (!canonicalKey) {
    throw new Error("Permissão inválida.");
  }

  const boolVal = Boolean(value);
  if (canonicalKey === PERMISSION_KEYS.MANAGE_TEAM) {
    throw new Error("A gestão de equipe e permissões é travada como exclusiva do Chefe.");
  }

  const { data: current, error: fetchError } = await ctx.supabase
    .from("barbers")
    .select("id, name, phone, permissions, role")
    .eq("id", id)
    .single();
  if (fetchError || !current) {
    throw new Error(`Barbeiro não encontrado: ${fetchError?.message || "ID inválido"}`);
  }

  if (current.role === "admin") {
    throw new Error("O perfil Chefe possui acesso total e não pode ter permissões reduzidas.");
  }

  const nextPermissions = buildPermissionsPayload(
    current.permissions,
    { [canonicalKey]: boolVal },
    current.role
  );

  const { error } = await ctx.supabase
    .from("barbers")
    .update({
      permissions: nextPermissions,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) {
    console.error("[updateTeamMemberPermission] Erro ao atualizar permissões:", error);
    throw new Error("Não foi possível atualizar as permissões.");
  }

  await logSecurityEvent({
    action: "TEAM_PERMISSION_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, targetName: current.name, key: canonicalKey, value: boolVal },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/agenda");
  revalidatePath("/admin/financeiro");
  revalidatePath("/admin/servicos");
  revalidatePath("/admin/expediente");
  revalidatePath("/admin/clientes");
  revalidatePath("/admin/cancelados");
  revalidatePath("/admin/galeria");

  return {
    success: true,
    key: canonicalKey,
    value: boolVal,
    permissions: nextPermissions,
  };
}

/**
 * Salva em lote todas as permissões configuráveis de um barbeiro (ex.: via modal de permissões).
 * Exclusivo do Chefe (`requireChefe`). Mantém `manage_team` e `/admin/camisas` travados.
 */
export async function updateTeamMemberPermissionsBatch(id, updates = {}, { role = null } = {}) {
  const ctx = await requireChefe();
  if (ctx.error) fail(ctx);

  if (!id) throw new Error("Identificador do colaborador inválido.");

  const { data: current, error: fetchError } = await ctx.supabase
    .from("barbers")
    .select("id, name, phone, permissions, role")
    .eq("id", id)
    .single();

  if (fetchError || !current) {
    throw new Error(`Barbeiro não encontrado: ${fetchError?.message || "ID inválido"}`);
  }

  if (current.role === "admin") {
    throw new Error("O perfil Chefe possui acesso total fixo.");
  }

  const nextRole = role && ["barber", "manager"].includes(role) ? role : current.role;

  // Filtra estritamente as chaves configuráveis (bloqueando manage_team para não-admins)
  const safeUpdates = {};
  for (const [rawKey, rawVal] of Object.entries(updates || {})) {
    const canonical = resolveCanonicalPermissionKey(rawKey);
    if (!canonical || canonical === PERMISSION_KEYS.MANAGE_TEAM) continue;
    safeUpdates[canonical] = Boolean(rawVal);
  }

  const nextPermissions = buildPermissionsPayload(
    current.permissions,
    safeUpdates,
    nextRole
  );

  const { error } = await ctx.supabase
    .from("barbers")
    .update({
      role: nextRole,
      permissions: nextPermissions,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) {
    console.error("[updateTeamMemberPermissionsBatch] Erro ao salvar permissões:", error);
    throw new Error("Não foi possível salvar as permissões do barbeiro.");
  }

  await logSecurityEvent({
    action: "TEAM_PERMISSIONS_BATCH_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: {
      targetBarberId: id,
      targetName: current.name,
      role: nextRole,
      permissions: safeUpdates,
    },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/agenda");
  revalidatePath("/admin/financeiro");
  revalidatePath("/admin/servicos");
  revalidatePath("/admin/expediente");
  revalidatePath("/admin/clientes");
  revalidatePath("/admin/cancelados");
  revalidatePath("/admin/galeria");

  return {
    success: true,
    role: nextRole,
    permissions: nextPermissions,
  };
}

export async function removeTeamMember(id) {
  const ctx = await requireTeamManager();
  if (ctx.error) fail(ctx);
  if (String(id) === String(ctx.barber.id)) throw new Error("Você não pode remover a si mesmo.");

  const { data: targetRow } = await ctx.supabase
    .from("barbers")
    .select("id, name, phone, role, permissions")
    .eq("id", id)
    .maybeSingle();

  if (!targetRow) throw new Error("Colaborador não encontrado.");
  assertHierarchyPrivilege(ctx, targetRow);

  const admin = createAdminClient();
  const authUser = await findAuthUserByBarberId(admin, id);

  const { error } = await ctx.supabase.from("barbers").delete().eq("id", id);
  if (error) {
    console.error("[removeTeamMember] Erro ao remover barbeiro:", error);
    throw new Error("Não foi possível remover o barbeiro.");
  }

  if (authUser) await admin.auth.admin.deleteUser(authUser.id);

  await logSecurityEvent({
    action: "TEAM_MEMBER_REMOVED",
    barberId: ctx.barber.id,
    success: true,
    details: { targetBarberId: id, targetRole: targetRow.role },
  });

  // Limpeza best-effort dos códigos de recuperação do barbeiro removido.
  try {
    await admin.from("barber_recovery_codes").delete().eq("barber_id", String(id));
    await admin.from("barber_recovery_state").delete().eq("barber_id", String(id));
  } catch {}
}

function triggerChatbotCatalogRevalidate(source = "team") {
  try {
    const baseUrl = String(
      process.env.CHATBOT_URL || "https://chatbot-jmbarberclub.vercel.app"
    ).replace(/\/+$/, "");
    const secret = (process.env.REVALIDATE_SECRET || "").trim();
    const headers = { "Content-Type": "application/json" };
    if (secret) {
      headers["x-revalidate-token"] = secret;
      headers.Authorization = `Bearer ${secret}`;
    }
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(2500)
        : undefined;

    void fetch(`${baseUrl}/api/revalidate-catalog`, {
      method: "POST",
      headers,
      body: JSON.stringify({ source, timestamp: Date.now() }),
      cache: "no-store",
      ...(signal ? { signal } : {}),
    }).catch(() => {});
  } catch {
    // Silencioso: nunca bloqueia a operação no painel
  }
}

/**
 * Reordena a ordem de exibição dos profissionais no Chatbot e no Painel (1º, 2º, 3º...).
 * Exclusivo do Chefe (`requireChefe`). Possui fallback seguro em `permissions.display_order`
 * caso a coluna `barbers.display_order` (migration 35) ainda não tenha sido aplicada.
 */
export async function reorderTeamMembers(orderedIds) {
  const ctx = await requireChefe();
  if (ctx.error) fail(ctx);

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new Error("Lista de profissionais inválida para reordenação.");
  }

  const cleanIds = Array.from(
    new Set(orderedIds.map((id) => String(id || "").trim()).filter(Boolean))
  );
  if (cleanIds.length === 0) {
    throw new Error("Nenhum profissional válido informado.");
  }

  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  let usedFallback = false;

  for (let idx = 0; idx < cleanIds.length; idx += 1) {
    const id = cleanIds[idx];
    const nextOrder = idx + 1;

    if (!usedFallback) {
      const { error } = await admin
        .from("barbers")
        .update({ display_order: nextOrder, updated_at: nowIso })
        .eq("id", id);

      if (error) {
        const msg = String(error.message || "").toLowerCase();
        if (msg.includes("display_order") || error.code === "42703" || error.code === "PGRST204") {
          usedFallback = true;
        } else {
          console.error("[reorderTeamMembers] Erro ao atualizar display_order:", error);
          throw new Error("Não foi possível salvar a ordem dos profissionais.");
        }
      }
    }

    if (usedFallback) {
      const { data: row } = await admin
        .from("barbers")
        .select("permissions")
        .eq("id", id)
        .maybeSingle();
      const nextPerms = {
        ...(row?.permissions && typeof row.permissions === "object" ? row.permissions : {}),
        display_order: nextOrder,
      };
      const { error: fbErr } = await admin
        .from("barbers")
        .update({ permissions: nextPerms, updated_at: nowIso })
        .eq("id", id);
      if (fbErr) {
        console.error("[reorderTeamMembers] Erro no fallback permissions.display_order:", fbErr);
        throw new Error("Não foi possível salvar a ordem dos profissionais.");
      }
    }
  }

  await logSecurityEvent({
    action: "TEAM_DISPLAY_ORDER_UPDATED",
    barberId: ctx.barber.id,
    success: true,
    details: { orderedIds: cleanIds, usedFallback },
  });

  revalidatePath("/admin/equipe");
  revalidatePath("/admin/agenda");
  revalidatePath("/admin/expediente");
  revalidatePath("/admin/financeiro");
  triggerChatbotCatalogRevalidate("team-reorder");

  return {
    ok: true,
    usedFallback,
    warning: usedFallback
      ? "Ordem salva em modo de compatibilidade. Aplique a migration 35_barbers_display_order.sql no Supabase para ativar a coluna dedicada."
      : null,
  };
}
