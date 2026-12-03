"use server";

import { revalidatePath } from "next/cache";
import { requireBarber } from "@/lib/auth-server";
import { hasPermission, isChefe, PERMISSION_KEYS } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { logSecurityEvent } from "@/lib/security";

function authError(ctx) {
  return new Error(ctx.error === "FORBIDDEN" ? "Sem permissão." : "AUTH_EXPIRED");
}

function canManageBarter(barber) {
  return isChefe(barber) || hasPermission(barber, PERMISSION_KEYS.VIEW_GLOBAL_FINANCE);
}

/**
 * Lista todos os clientes com permuta ativa.
 */
export async function listActiveBarterClients() {
  const ctx = await requireBarber();
  if (ctx.error) throw authError(ctx);

  const { data, error } = await ctx.supabase
    .from("clients")
    .select("id, name, phone, clean_phone, notes, is_barter, barter_category, barter_notes, barter_includes_william, barter_updated_at, created_at")
    .eq("is_barter", true)
    .order("name", { ascending: true });

  if (error) {
    console.error("[listActiveBarterClients] Erro:", error);
    throw new Error("Erro ao listar parceiros de permuta.");
  }

  return data || [];
}

/**
 * Busca clientes existentes por nome ou telefone (para auto-complete na busca de parceiro).
 */
export async function searchClientsForBarter(searchTerm = "") {
  const ctx = await requireBarber();
  if (ctx.error) throw authError(ctx);
  if (!canManageBarter(ctx.barber)) {
    throw new Error("Sem permissão para gerenciar parceiros de permuta.");
  }

  const term = String(searchTerm || "").trim();
  if (!term || term.length < 2) return [];

  const cleanDigits = term.replace(/\D/g, "");
  const sanitizedName = term.replace(/[%_,()]/g, " ").trim();
  if (!sanitizedName && cleanDigits.length < 3) return [];

  let query = ctx.supabase
    .from("clients")
    .select("id, name, phone, clean_phone, is_barter, barter_category, barter_notes, barter_includes_william")
    .limit(10);

  if (cleanDigits.length >= 3 && sanitizedName) {
    query = query.or(`name.ilike.%${sanitizedName}%,phone.ilike.%${cleanDigits}%,clean_phone.ilike.%${cleanDigits}%`);
  } else if (cleanDigits.length >= 3) {
    query = query.or(`phone.ilike.%${cleanDigits}%,clean_phone.ilike.%${cleanDigits}%`);
  } else {
    query = query.ilike("name", `%${sanitizedName}%`);
  }

  const { data, error } = await query;
  if (error) {
    console.error("[searchClientsForBarter] Erro:", error);
    throw new Error("Erro na busca de clientes.");
  }

  return data || [];
}

/**
 * Ativa a permuta para um cliente existente (ou cria caso seja novo).
 * Restrito ao Chefe/Admin ou permissão de finanças globais (VIEW_GLOBAL_FINANCE).
 */
export async function setClientBarterStatus({
  clientId = null,
  name = "",
  phone = "",
  barterCategory = null,
  barterNotes = "",
  barterIncludesWilliam = false,
  includesWilliam = false,
  isBarter = true,
}) {
  const ctx = await requireBarber();
  if (ctx.error) throw authError(ctx);
  if (!canManageBarter(ctx.barber)) {
    await logSecurityEvent({
      action: "BARTER_MUTATION_FORBIDDEN",
      barberId: ctx.barber.id,
      success: false,
      details: { clientId, isBarter: Boolean(isBarter) },
    });
    throw new Error("Sem permissão para ativar ou revogar permutas.");
  }

  const admin = createAdminClient();
  const cleanPhone = String(phone || "").replace(/\D/g, "");
  const trimmedCategory = barterCategory && String(barterCategory).trim() ? String(barterCategory).trim() : null;
  const trimmedNotes = String(barterNotes || "").trim();
  const effectiveIncludesWilliam = Boolean(barterIncludesWilliam || includesWilliam);

  let targetClientId = clientId;

  // 1. Se não foi passado clientId mas temos phone, procura cliente existente
  if (!targetClientId && cleanPhone.length >= 8) {
    const { data: existing } = await admin
      .from("clients")
      .select("id")
      .or(`phone.eq.${cleanPhone},clean_phone.eq.${cleanPhone}`)
      .maybeSingle();

    if (existing?.id) {
      targetClientId = existing.id;
    }
  }

  // 2. Se ainda não temos cliente e temos dados para criar, cria cliente
  if (!targetClientId) {
    const effectiveName = String(name || "").trim() || "Parceiro de Permuta";
    if (cleanPhone.length < 8) {
      throw new Error("Telefone/WhatsApp válido é obrigatório para cadastrar parceiro.");
    }

    const { data: created, error: createErr } = await admin
      .from("clients")
      .insert({
        name: effectiveName,
        phone: cleanPhone,
        clean_phone: cleanPhone,
        is_barter: Boolean(isBarter),
        barter_category: isBarter ? (trimmedCategory || null) : null,
        barter_notes: trimmedNotes || null,
        barter_includes_william: isBarter ? effectiveIncludesWilliam : false,
        barter_updated_at: new Date().toISOString(),
      })
      .select("id, name, phone, is_barter, barter_category, barter_notes, barter_includes_william")
      .single();

    if (createErr || !created) {
      console.error("[setClientBarterStatus] Erro ao cadastrar parceiro:", createErr);
      throw new Error("Não foi possível cadastrar o parceiro de permuta.");
    }

    await logSecurityEvent({
      action: isBarter ? "BARTER_STATUS_ENABLED" : "BARTER_STATUS_REVOKED",
      barberId: ctx.barber.id,
      success: true,
      details: {
        clientId: created.id,
        createdNewClient: true,
        isBarter: Boolean(isBarter),
        barterIncludesWilliam: Boolean(isBarter && effectiveIncludesWilliam),
      },
    });

    revalidatePath("/admin/clientes");
    revalidatePath("/admin/agenda");
    return { success: true, client: created };
  }

  // 3. Atualiza o cliente existente
  const updatePayload = {
    is_barter: Boolean(isBarter),
    barter_category: isBarter ? (trimmedCategory || null) : null,
    barter_notes: isBarter ? (trimmedNotes || null) : null,
    barter_includes_william: isBarter ? effectiveIncludesWilliam : false,
    barter_updated_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (name && String(name).trim()) {
    updatePayload.name = String(name).trim();
  }

  const { data: updated, error: updErr } = await admin
    .from("clients")
    .update(updatePayload)
    .eq("id", targetClientId)
    .select("id, name, phone, is_barter, barter_category, barter_notes, barter_includes_william")
    .single();

  if (updErr || !updated) {
    console.error("[setClientBarterStatus] Erro ao atualizar permuta:", updErr);
    throw new Error("Não foi possível atualizar o status de permuta.");
  }

  // 4. Se a permuta foi ativada, atualiza também os agendamentos futuros pendentes
  // Busca barbeiros Matheus e William
  const { data: targetBarbers } = await admin
    .from("barbers")
    .select("id, role, name");

  const matheusId = targetBarbers?.find(
    (b) => b.role === "admin" || (b.name && b.name.toLowerCase().includes("matheus"))
  )?.id;

  const williamId = targetBarbers?.find(
    (b) => b.name && b.name.toLowerCase().includes("william")
  )?.id;

  if (isBarter) {
    // 4.1 Matheus sempre participa quando a permuta está ativa
    if (matheusId) {
      await admin
        .from("appointments")
        .update({
          is_barter: true,
          barter_category: trimmedCategory || null,
          barter_notes: trimmedNotes || null,
          barter_includes_william: effectiveIncludesWilliam,
          payment_status: "permuta",
          barber_commission_amount: 0.00,
          tip_amount: 0.00,
        })
        .eq("client_id", targetClientId)
        .eq("barber_id", matheusId)
        .in("status", ["agendado", "pendente", "confirmado"]);
    }

    // 4.2 William participa apenas se effectiveIncludesWilliam for true
    if (williamId) {
      if (effectiveIncludesWilliam) {
        await admin
          .from("appointments")
          .update({
            is_barter: true,
            barter_category: trimmedCategory || null,
            barter_notes: trimmedNotes || null,
            barter_includes_william: true,
            payment_status: "permuta",
            barber_commission_amount: 0.00,
            tip_amount: 0.00,
          })
          .eq("client_id", targetClientId)
          .eq("barber_id", williamId)
          .in("status", ["agendado", "pendente", "confirmado"]);
      } else {
        // Se a permuta NÃO inclui o William, assegura que agendamentos pendentes com o William sejam normais
        await admin
          .from("appointments")
          .update({
            is_barter: false,
            barter_category: null,
            barter_notes: null,
            barter_includes_william: false,
            payment_status: "pendente",
          })
          .eq("client_id", targetClientId)
          .eq("barber_id", williamId)
          .in("status", ["agendado", "pendente", "confirmado"]);
      }
    }
  } else {
    // 4.3 Se a permuta foi revogada, remove a permuta dos agendamentos futuros pendentes (de Matheus e William)
    const barberIds = [matheusId, williamId].filter(Boolean);
    if (barberIds.length > 0) {
      await admin
        .from("appointments")
        .update({
          is_barter: false,
          barter_category: null,
          barter_notes: null,
          barter_includes_william: false,
          payment_status: "pendente",
        })
        .eq("client_id", targetClientId)
        .in("barber_id", barberIds)
        .in("status", ["agendado", "pendente", "confirmado"]);
    }
  }

  await logSecurityEvent({
    action: isBarter ? "BARTER_STATUS_ENABLED" : "BARTER_STATUS_REVOKED",
    barberId: ctx.barber.id,
    success: true,
    details: {
      clientId: targetClientId,
      isBarter: Boolean(isBarter),
      barterIncludesWilliam: Boolean(isBarter && effectiveIncludesWilliam),
    },
  });

  revalidatePath("/admin/clientes");
  revalidatePath("/admin/agenda");
  return { success: true, client: updated };
}

export async function getWilliamBarberInfo() {
  const ctx = await requireBarber();
  if (ctx.error) throw authError(ctx);

  const { data, error } = await ctx.supabase
    .from("barbers")
    .select("id, name, avatar_url")
    .ilike("name", "%william%")
    .limit(1)
    .maybeSingle();

  if (error) {
    console.warn("Erro ao buscar dados do William:", error.message);
    return null;
  }

  return data || null;
}

/**
 * Encerra/desativa a permuta de um cliente (revogação).
 * Preserva histórico passado e faz futuros agendamentos voltarem a ser normais.
 */
export async function revokeClientBarter(clientId) {
  if (!clientId) throw new Error("ID do cliente não informado.");
  return setClientBarterStatus({
    clientId,
    isBarter: false,
    barterNotes: "",
  });
}
