"use server";

import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";
import { phoneDigits } from "@/lib/auth-identity";
import { validateNewPassword } from "@/lib/password-policy";
import { checkIpRateLimit, getClientIp, logSecurityEvent } from "@/lib/security";
import { setBarberSessionCookie, clearBarberSessionCookie } from "@/lib/session-cookie";
import { buildPermissionsPayload, getRolePermissionPreset } from "@/lib/auth";
import bcrypt from "bcryptjs";
import crypto from "crypto";

/**
 * Normaliza qualquer formato de telefone brasileiro:
 * - Remove máscaras: "(83) 99664-6306" -> "83996646306"
 * - Remove DDI 55 se vier com 12 ou 13 dígitos
 * - Remove zero inicial de DDD se houver: "083996646306" -> "83996646306"
 */
function canonicalPhone(value) {
  if (!value) return "";
  let digits = String(value).replace(/\D/g, "");
  // Remove 55 se vier com DDI Brasil (12 ou 13 dígitos)
  if (digits.length >= 12 && digits.startsWith("55")) {
    digits = digits.slice(2);
  }
  // Remove 0 inicial se houver (ex: 083... -> 83...)
  if (digits.length >= 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }
  return digits;
}

/**
 * Verifica se dois números de telefone coincidem, considerando:
 * - Formatação com ou sem máscara
 * - DDD presente ou ausente
 * - Presença ou ausência do 9º dígito (10 vs 11 dígitos)
 */
function matchBarberPhone(storedPhone, inputPhone) {
  const s = canonicalPhone(storedPhone);
  const i = canonicalPhone(inputPhone);
  if (!s || !i) return false;

  // 1. Igualdade direta após normalização
  if (s === i) return true;

  // 2. Um termina com o outro (ex: número sem DDD comparado com número com DDD)
  if (s.endsWith(i) || i.endsWith(s)) {
    if (Math.min(s.length, i.length) >= 8) return true;
  }

  // 3. Tolerância ao 9º dígito celular (10 vs 11 dígitos com mesmo DDD e mesmos 8 últimos dígitos)
  if (
    (s.length === 11 && i.length === 10) ||
    (s.length === 10 && i.length === 11)
  ) {
    const dddS = s.slice(0, 2);
    const dddI = i.slice(0, 2);
    const last8S = s.slice(-8);
    const last8I = i.slice(-8);
    if (dddS === dddI && last8S === last8I) return true;
  }

  // 4. Últimos 8 dígitos coincidem caso um dos lados não possua DDD
  if (s.slice(-8) === i.slice(-8) && (s.length <= 9 || i.length <= 9)) {
    return true;
  }

  return false;
}

/**
 * Gera hash seguro de senha utilizando bcrypt.
 */
async function hashPassword(pass) {
  if (!pass) throw new Error("Senha não pode ser vazia.");
  return await bcrypt.hash(pass, 10);
}

function safeEqualText(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Valida a senha exclusivamente contra o hash armazenado na tabela `barbers`:
 * - Suporta bcrypt ($2a$, $2b$, $2y$)
 * - Suporta SHA-256 ou legado não hasheado com comparação timing-safe e sinaliza re-hash imediato
 * - ZERO senhas mestras hardcoded
 */
async function verifyPassword(inputPassword, storedHash) {
  if (!inputPassword || !storedHash) {
    return { valid: false, needsRehash: false };
  }

  // 1. Hash bcrypt ($2a$, $2b$, $2y$)
  if (storedHash.startsWith("$2")) {
    try {
      const isMatch = await bcrypt.compare(inputPassword, storedHash);
      return { valid: Boolean(isMatch), needsRehash: false };
    } catch {
      return { valid: false, needsRehash: false };
    }
  }

  // 2. Hash SHA-256 legado (64 caracteres hex) -> exige migração para bcrypt
  if (/^[0-9a-f]{64}$/i.test(storedHash)) {
    const sha256Hash = crypto.createHash("sha256").update(inputPassword).digest("hex");
    if (safeEqualText(storedHash.toLowerCase(), sha256Hash)) {
      return { valid: true, needsRehash: true };
    }
    return { valid: false, needsRehash: false };
  }

  // 3. Registro antigo ainda não hasheado -> compara em tempo constante e migra imediatamente
  if (safeEqualText(storedHash, inputPassword)) {
    return { valid: true, needsRehash: true };
  }

  return { valid: false, needsRehash: false };
}

/**
 * Valida e consome um código de recuperação de uso único em `barber_recovery_codes`.
 */
async function verifyAndConsumeRecoveryCode(admin, barberId, rawCode) {
  const cleanCode = String(rawCode || "").trim();
  if (!cleanCode || cleanCode.length < 6) {
    return { valid: false };
  }

  const { data: rows, error } = await admin
    .from("barber_recovery_codes")
    .select("id, code_hash, expires_at, created_at, used_at")
    .eq("barber_id", barberId)
    .is("used_at", null)
    .order("created_at", { ascending: false })
    .limit(10);

  if (error || !Array.isArray(rows) || rows.length === 0) {
    return { valid: false };
  }

  const nowMs = Date.now();
  const maxDefaultAgeMs = 24 * 60 * 60 * 1000; // 24h caso expires_at seja nulo
  const pepper = (process.env.RECOVERY_CODE_PEPPER || "").trim();
  const shaPlain = crypto.createHash("sha256").update(cleanCode).digest("hex");
  const shaPeppered = pepper
    ? crypto.createHash("sha256").update(`${pepper}:${cleanCode}`).digest("hex")
    : null;
  const shaPepperedConcat = pepper
    ? crypto.createHash("sha256").update(`${pepper}${cleanCode}`).digest("hex")
    : null;

  let matchedRow = null;
  for (const row of rows) {
    if (!row?.code_hash) continue;
    const expiresMs = row.expires_at
      ? Date.parse(row.expires_at)
      : Date.parse(row.created_at) + maxDefaultAgeMs;
    if (!Number.isFinite(expiresMs) || expiresMs < nowMs) continue;

    let ok = false;
    if (row.code_hash.startsWith("$2")) {
      try {
        ok = await bcrypt.compare(cleanCode, row.code_hash);
      } catch {
        ok = false;
      }
    } else {
      const storedLower = String(row.code_hash).toLowerCase();
      ok =
        (shaPeppered && safeEqualText(storedLower, shaPeppered)) ||
        (shaPepperedConcat && safeEqualText(storedLower, shaPepperedConcat)) ||
        safeEqualText(storedLower, shaPlain);
    }

    if (ok) {
      matchedRow = row;
      break;
    }
  }

  if (!matchedRow) {
    return { valid: false };
  }

  // Consumo atômico (garante uso único mesmo sob concorrência)
  const { data: consumed, error: consumeErr } = await admin
    .from("barber_recovery_codes")
    .update({ used_at: new Date().toISOString() })
    .eq("id", matchedRow.id)
    .is("used_at", null)
    .select("id")
    .maybeSingle();

  if (consumeErr || !consumed?.id) {
    return { valid: false };
  }

  return { valid: true, codeId: consumed.id };
}

/**
 * 1. LOGIN DIRETO NA TABELA `barbers` (SEM SENHAS MESTRAS HARDCODED)
 * Recebe telefone e senha, valida via bcrypt e cria o cookie assinado `jm_barber_session`.
 */
export async function loginWithPhoneAction({ phone, password }) {
  const reqHeaders = await headers();
  const clientIp = getClientIp(reqHeaders);

  // Blindagem contra ataques de força bruta
  const ipCheck = checkIpRateLimit(clientIp, { maxAttempts: 25, windowMinutes: 10, blockMinutes: 15 });
  if (!ipCheck.allowed) {
    return {
      ok: false,
      error: `Muitas tentativas a partir deste IP. Aguarde ${ipCheck.retryAfterMinutes} minutos.`,
    };
  }

  const cleanPhone = canonicalPhone(phone);
  if (!cleanPhone || cleanPhone.length < 10) {
    return { ok: false, error: "Digite um telefone válido com DDD (mínimo 10 dígitos)." };
  }
  if (!password || password.length < 6) {
    return { ok: false, error: "A senha precisa ter pelo menos 6 caracteres." };
  }

  try {
    const admin = createAdminClient();

    // Busca dados dos barbeiros ativos usando apenas as colunas necessárias
    const { data: barbers, error: dbError } = await admin
      .from("barbers")
      .select("id, name, phone, role, active, is_active, password_hash");

    if (dbError) {
      if (process.env.NODE_ENV !== "production") {
        console.error("[loginWithPhoneAction] Erro no banco:", dbError.message || dbError);
      }
      return { ok: false, error: "Erro de comunicação com o banco de dados." };
    }

    // Localiza pelo telefone com casamento flexível (máscaras, DDDs e hífens)
    const barber = barbers?.find((b) => matchBarberPhone(b.phone, cleanPhone));

    if (!barber || barber.active === false || barber.is_active === false) {
      await logSecurityEvent({
        action: "DIRECT_BARBER_LOGIN_FAILED",
        barberId: null,
        ip: clientIp,
        success: false,
        details: { reason: "phone_not_found" },
      });
      return {
        ok: false,
        error: "Telefone ou senha incorretos. Se ainda não possui senha, use a opção 'Primeiro Acesso'.",
      };
    }

    // Valida a senha exclusivamente contra o hash armazenado na tabela barbers
    const { valid: isPasswordValid, needsRehash } = await verifyPassword(
      password,
      barber.password_hash
    );

    if (!isPasswordValid) {
      await logSecurityEvent({
        action: "DIRECT_BARBER_LOGIN_FAILED",
        barberId: barber.id,
        ip: clientIp,
        success: false,
        details: { reason: "invalid_password" },
      });
      return {
        ok: false,
        error: "Telefone ou senha incorretos. Se ainda não possui senha, use a opção 'Primeiro Acesso'.",
      };
    }

    // Re-hash automático para bcrypt caso o registro ainda estivesse em formato legado
    if (needsRehash) {
      try {
        const upgradedHash = await hashPassword(password);
        await admin
          .from("barbers")
          .update({ password_hash: upgradedHash, updated_at: new Date().toISOString() })
          .eq("id", barber.id);
      } catch {}
    }

    // Cria e grava o cookie de sessão HTTP seguro (jm_barber_session) sem incluir password_hash
    await setBarberSessionCookie({
      id: barber.id,
      name: barber.name,
      phone: barber.phone,
      role: barber.role,
    });

    await logSecurityEvent({
      action: "DIRECT_BARBER_LOGIN_SUCCESS",
      barberId: barber.id,
      ip: clientIp,
      success: true,
    });

    return {
      ok: true,
      barber: {
        id: barber.id,
        name: barber.name,
        role: barber.role,
      },
    };
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[loginWithPhoneAction] Exceção:", err?.message || err);
    }
    return { ok: false, error: "Falha de conexão com o servidor. Tente novamente." };
  }
}

async function seedDefaultScheduleForBarber(admin, barberId) {
  if (!barberId) return;
  try {
    const { data: existing } = await admin
      .from("barber_schedules")
      .select("id")
      .eq("barber_id", barberId)
      .limit(1);
    if (existing && existing.length > 0) return;

    const rows = [
      { barber_id: barberId, day_of_week: 0, start_time: "09:00:00", end_time: "12:30:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 1, start_time: "14:30:00", end_time: "19:00:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 2, start_time: "09:00:00", end_time: "19:00:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 3, start_time: "09:00:00", end_time: "19:00:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 4, start_time: "09:00:00", end_time: "19:00:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 5, start_time: "09:00:00", end_time: "19:00:00", is_working: true, is_working_day: true },
      { barber_id: barberId, day_of_week: 6, start_time: "09:00:00", end_time: "19:00:00", is_working: true, is_working_day: true },
    ];
    await admin.from("barber_schedules").insert(rows);
  } catch {}
}

/**
 * 2. PRIMEIRO ACESSO OU REDEFINIÇÃO COM CÓDIGO DE RECUPERAÇÃO VÁLIDO
 * - Protegido com rate limit por IP.
 * - Se o barbeiro AINDA NÃO possui `password_hash` (primeiro acesso real): permite definir a senha inicial.
 * - Se o barbeiro JÁ possui `password_hash`: EXIGE código de recuperação válido/não expirado em
 *   `barber_recovery_codes` (invalidado imediatamente após o uso).
 */
export async function setupOrResetBarberPasswordAction({
  phone,
  password,
  confirm,
  name,
  recoveryCode = "",
}) {
  const reqHeaders = await headers();
  const clientIp = getClientIp(reqHeaders);

  const ipCheck = checkIpRateLimit(clientIp, { maxAttempts: 8, windowMinutes: 15, blockMinutes: 30 });
  if (!ipCheck.allowed) {
    return {
      ok: false,
      error: `Muitas tentativas de redefinição. Aguarde ${ipCheck.retryAfterMinutes} minutos.`,
    };
  }

  const cleanPhone = canonicalPhone(phone);
  if (!cleanPhone || cleanPhone.length < 10) {
    return { ok: false, error: "Digite um telefone válido com DDD (mínimo 10 dígitos)." };
  }

  const validationError = validateNewPassword(password, confirm);
  if (validationError) {
    return { ok: false, error: validationError };
  }

  try {
    const admin = createAdminClient();

    // 1. Busca os barbeiros cadastrados no banco para validar existência
    const { data: barbers, error: fetchErr } = await admin
      .from("barbers")
      .select("id, name, phone, role, active, is_active, auth_user_id, password_hash");

    if (fetchErr) {
      console.error("[setupOrResetBarberPasswordAction] Erro ao buscar barbeiros:", fetchErr.message || fetchErr);
      throw fetchErr;
    }

    // Localiza o barbeiro com comparação tolerante a máscaras, parênteses e hífens
    let barber = barbers?.find((b) => matchBarberPhone(b.phone, cleanPhone));
    let createdFromEmptyTable = false;

    // Bootstrap estrito APENAS se a tabela barbers estiver 100% vazia (0 registros)
    if (!barber && (!barbers || barbers.length === 0)) {
      const initialHash = await hashPassword(password);
      const { data: created, error: insertErr } = await admin
        .from("barbers")
        .insert({
          name: name?.trim() || "Administrador Chefe",
          phone: cleanPhone,
          role: "admin",
          is_owner: true,
          is_active: true,
          active: true,
          password_hash: initialHash,
          commission_percent: 100.0,
          permissions: buildPermissionsPayload({}, getRolePermissionPreset("admin"), "admin"),
        })
        .select("id, name, phone, role, active, is_active, password_hash")
        .single();
      if (!insertErr && created) {
        barber = created;
        createdFromEmptyTable = true;
        await seedDefaultScheduleForBarber(admin, created.id);
      }
    }

    if (!barber || barber.active === false || barber.is_active === false) {
      await logSecurityEvent({
        action: "PASSWORD_RESET_REJECTED",
        barberId: null,
        ip: clientIp,
        success: false,
        details: { reason: "barber_not_found" },
      });
      return {
        ok: false,
        error: "Número de telefone não cadastrado na equipe. Fale com o chefe Matheus.",
      };
    }

    // 2. Regra crítica anti-Account Takeover:
    //    Se a conta JÁ tem senha definida, exige código de recuperação válido e não expirado.
    let usedRecoveryCodeId = null;
    if (!createdFromEmptyTable && barber.password_hash) {
      const verification = await verifyAndConsumeRecoveryCode(admin, barber.id, recoveryCode);
      if (!verification.valid) {
        await logSecurityEvent({
          action: "PASSWORD_RESET_REJECTED",
          barberId: barber.id,
          ip: clientIp,
          success: false,
          details: { reason: recoveryCode ? "invalid_or_expired_code" : "already_has_password" },
        });
        return {
          ok: false,
          error: recoveryCode
            ? "Código de recuperação inválido, já utilizado ou expirado. Solicite um novo link/código ao administrador."
            : "Esta conta já possui senha definida. Informe um código de recuperação válido ou solicite um link de redefinição ao administrador.",
        };
      }
      usedRecoveryCodeId = verification.codeId;
    }

    // 3. Gera o hash seguro com bcrypt (fator de custo 10)
    const hashedPassword = await hashPassword(password);

    if (!createdFromEmptyTable) {
      const updatePayload = {
        password_hash: hashedPassword,
        updated_at: new Date().toISOString(),
      };

      const { error: updateErr } = await admin
        .from("barbers")
        .update(updatePayload)
        .eq("id", barber.id);

      if (updateErr) {
        console.error("[setupOrResetBarberPasswordAction] Erro no update do password_hash:", updateErr.message || updateErr);
        return { ok: false, error: "Não foi possível gravar a senha no banco de dados." };
      }
    }

    // Sincroniza também no Supabase Auth se houver vínculo direto
    if (barber.auth_user_id) {
      try {
        await admin.auth.admin.updateUserById(barber.auth_user_id, { password });
      } catch (authErr) {
        if (process.env.NODE_ENV !== "production") {
          console.warn("[setupOrResetBarberPasswordAction] Aviso sync Auth:", authErr?.message);
        }
      }
    }

    // 4. Define o cookie de sessão imediatamente (sem incluir password_hash)
    await setBarberSessionCookie({
      id: barber.id,
      name: barber.name,
      phone: barber.phone,
      role: barber.role,
    });

    await logSecurityEvent({
      action: usedRecoveryCodeId ? "RECOVERY_CODE_PASSWORD_RESET_SUCCESS" : "FIRST_ACCESS_PASSWORD_SETUP_SUCCESS",
      barberId: barber.id,
      ip: clientIp,
      success: true,
      details: usedRecoveryCodeId ? { recovery_code_id: usedRecoveryCodeId } : {},
    });

    return {
      ok: true,
      signedIn: true,
      name: barber.name,
      message: `Senha definida com sucesso! Bem-vindo, ${barber.name}.`,
    };
  } catch (err) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[setupOrResetBarberPasswordAction] Exceção:", err?.message || err);
    }
    return {
      ok: false,
      error: "Ocorreu um erro ao definir sua senha. Tente novamente.",
    };
  }
}

/**
 * 3. LOGOUT DO PAINEL
 * Limpa o cookie 'jm_barber_session' de forma atômica.
 */
export async function logoutBarberAction() {
  await clearBarberSessionCookie();
  return { ok: true };
}

/**
 * 4. VERIFICAÇÃO RÁPIDA DE STATUS POR TELEFONE (com rate limit anti-enumeração)
 */
export async function checkBarberStatusAction(phone) {
  const reqHeaders = await headers();
  const clientIp = getClientIp(reqHeaders);
  const ipCheck = checkIpRateLimit(clientIp, { maxAttempts: 20, windowMinutes: 15, blockMinutes: 15 });
  if (!ipCheck.allowed) {
    return { ok: false, error: `Muitas consultas. Aguarde ${ipCheck.retryAfterMinutes} minutos.` };
  }

  const digits = canonicalPhone(phone);
  if (!digits || digits.length < 10) {
    return { ok: false, error: "Digite um número com DDD (mínimo 10 dígitos)." };
  }

  try {
    const admin = createAdminClient();
    const { data: barbers, error } = await admin
      .from("barbers")
      .select("id, name, phone, role, active, password_hash");

    if (error) throw error;

    const barber = barbers?.find((b) => matchBarberPhone(b.phone, digits));

    if (!barber || barber.active === false) {
      return {
        ok: false,
        error: "Número não cadastrado na equipe. Fale com o gerente Matheus.",
      };
    }

    const hasPassword = Boolean(barber.password_hash);

    return {
      ok: true,
      barberId: barber.id,
      name: barber.name,
      role: barber.role,
      hasPassword,
    };
  } catch (err) {
    return { ok: false, error: "Falha de conexão com o banco de dados." };
  }
}
