'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { requireBarber } from '@/lib/auth-server';
import { isChefe } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { validateImageUpload } from '@/lib/image-validation';
import { logSecurityEvent } from '@/lib/security';
import {
  DEFAULT_BASIC_COST_PRICE,
  DEFAULT_PIX_DISCOUNT_PERCENT,
  DEFAULT_STORE_PIX_KEY,
  JERSEY_LINE_KEYS,
  MAX_JERSEY_UPLOAD_BYTES,
  STORE_JERSEYS_BUCKET,
  STORE_JERSEYS_TABLE,
  STORE_SETTINGS_TABLE,
  calculateJerseyProfit,
  calculatePixPrice,
  computeTotalStockFromSizeStock,
  jerseyPublicUrl,
  mergeAllConfiguredSizes,
  normalizeJerseySizes,
  normalizeSizeStock,
  resolveAvailableSizes,
} from '@/lib/constants/jerseys';

/**
 * Server Actions do módulo isolado "Camisas" (Catálogo da Loja jm-barberclub-store).
 * REGRA DE ISOLAMENTO E ACESSO:
 * - Acesso e visibilidade estritamente restritos à liderança/chefe (`isChefe` / `isLeadership`).
 * - Opera exclusivamente sobre `public.store_jerseys` e bucket `store-jerseys`.
 * - ZERO vínculo com comissões, caixa, repasses ou relatórios financeiros dos barbeiros.
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_LINES = new Set([JERSEY_LINE_KEYS.PREMIUM, JERSEY_LINE_KEYS.BASIC]);

function canAccessStoreJerseys(barber) {
  if (!barber) return false;
  return isChefe(barber);
}

async function assertStoreLeadershipAccess() {
  const ctx = await requireBarber();
  if (ctx.error) {
    return { error: 'Sessão expirada. Faça login novamente.', code: 'AUTH_EXPIRED' };
  }
  if (!canAccessStoreJerseys(ctx.barber)) {
    return {
      error: 'Acesso restrito. Apenas o Chefe (Admin) pode acessar o catálogo de camisas da loja.',
      code: 'FORBIDDEN',
    };
  }
  return { ctx };
}

function getStoreDb(ctx) {
  try {
    return createAdminClient();
  } catch {
    return ctx?.supabase || null;
  }
}

function parsePrice(raw) {
  if (raw === null || raw === undefined || raw === '') return NaN;
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0 || num > 100000) return NaN;
  return Number(num.toFixed(2));
}

function parsePixDiscountPercent(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return DEFAULT_PIX_DISCOUNT_PERCENT;
  }
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0 || num > 90) return NaN;
  return Number(num.toFixed(2));
}

function parseOptionalStock(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) return NaN;
  return parsed;
}

function parseOptionalCostPrice(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0 || num > 100000) return NaN;
  return Number(num.toFixed(2));
}

function parseOptionalBeneficiaryId(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.toLowerCase() === 'chief') return null;
  if (!UUID_REGEX.test(trimmed)) return undefined;
  return trimmed;
}

function decorateJersey(row) {
  if (!row) return null;
  const price = Number(row.price || 0);
  const pixDiscountPercent = Number(
    row.pix_discount_percent ?? DEFAULT_PIX_DISCOUNT_PERCENT
  );
  const rawImage = row.image_url || row.image_path || '';
  const sizeStock = normalizeSizeStock(row.size_stock);
  const allSizes = mergeAllConfiguredSizes(row.sizes, sizeStock);
  const availableSizes = resolveAvailableSizes(allSizes, sizeStock);
  const computedTotalFromSizes = computeTotalStockFromSizeStock(sizeStock);
  const costPrice =
    row.cost_price !== null && row.cost_price !== undefined && row.cost_price !== ''
      ? Number(row.cost_price)
      : null;
  const profitInfo = calculateJerseyProfit(price, costPrice, pixDiscountPercent);

  return {
    id: row.id,
    name: row.name || '',
    club: row.club || '',
    league: row.league || '',
    line: VALID_LINES.has(row.line) ? row.line : JERSEY_LINE_KEYS.PREMIUM,
    price,
    cost_price: profitInfo.costPrice,
    gross_profit: profitInfo.grossProfit,
    pix_profit: profitInfo.pixProfit,
    margin_percent: profitInfo.marginPercent,
    profit_beneficiary_barber_id: row.profit_beneficiary_barber_id || null,
    pix_discount_percent: pixDiscountPercent,
    pix_price: calculatePixPrice(price, pixDiscountPercent),
    description: row.description || '',
    sizes: availableSizes,
    all_sizes: allSizes,
    size_stock: sizeStock,
    stock_quantity:
      row.stock_quantity !== null && row.stock_quantity !== undefined
        ? Number(row.stock_quantity)
        : computedTotalFromSizes,
    image_path: row.image_path || null,
    image_url: rawImage ? jerseyPublicUrl(rawImage) : null,
    is_active: row.is_active !== false,
    display_order: Number(row.display_order || 0),
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

function validateJerseyInput(input = {}) {
  const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  if (!name) return { error: 'Informe o nome da camisa (ex.: Camisa Flamengo I 26/27).' };

  const club = String(input.club || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const league = String(input.league || '').replace(/\s+/g, ' ').trim().slice(0, 80);

  const line = String(input.line || JERSEY_LINE_KEYS.PREMIUM).trim().toLowerCase();
  if (!VALID_LINES.has(line)) {
    return { error: 'Selecione uma linha válida (Linha Premium 1:1 ou Linha Básica).' };
  }

  const price = parsePrice(input.price);
  if (!Number.isFinite(price)) {
    return { error: 'Informe um preço válido em reais (ex.: 349,90).' };
  }

  const rawCost =
    input.cost_price === undefined && line === JERSEY_LINE_KEYS.BASIC
      ? DEFAULT_BASIC_COST_PRICE
      : input.cost_price;
  const costPrice = parseOptionalCostPrice(rawCost);
  if (Number.isNaN(costPrice)) {
    return { error: 'Informe um valor de compra (custo) válido em reais (ex.: 25,00).' };
  }

  const beneficiaryBarberId = parseOptionalBeneficiaryId(input.profit_beneficiary_barber_id);
  if (beneficiaryBarberId === undefined) {
    return { error: 'Responsável/beneficiário do lucro inválido.' };
  }

  const pixDiscountPercent = parsePixDiscountPercent(input.pix_discount_percent);
  if (!Number.isFinite(pixDiscountPercent)) {
    return { error: 'O desconto PIX deve ficar entre 0% e 90%.' };
  }

  const configuredSizes = normalizeJerseySizes(input.sizes);
  if (configuredSizes.length === 0) {
    return { error: 'Selecione pelo menos um tamanho disponível (P, M, G, GG ou XGG).' };
  }

  const sizeStock = normalizeSizeStock(input.size_stock, configuredSizes);
  // `sizes` salvo no banco contém apenas tamanhos compráveis (exclui marcados como 0/esgotado),
  // mantendo compatibilidade automática com mappers que leem `sizes` diretamente na loja.
  const availableSizes = resolveAvailableSizes(configuredSizes, sizeStock);

  const manualStock = parseOptionalStock(input.stock_quantity);
  if (Number.isNaN(manualStock)) {
    return { error: 'A quantidade em estoque deve ser um número inteiro maior ou igual a zero.' };
  }
  const computedFromSizes = computeTotalStockFromSizeStock(sizeStock);
  const stockQuantity = computedFromSizes !== null ? computedFromSizes : manualStock;

  const description = String(input.description || '').trim().slice(0, 500) || null;
  const isActive = input.is_active !== undefined ? Boolean(input.is_active) : true;

  return {
    data: {
      name,
      club,
      league,
      line,
      price,
      cost_price: costPrice,
      profit_beneficiary_barber_id: beneficiaryBarberId,
      pix_discount_percent: pixDiscountPercent,
      description,
      sizes: availableSizes,
      size_stock: sizeStock,
      stock_quantity: stockQuantity,
      is_active: isActive,
    },
  };
}

function revalidateStorePaths() {
  try {
    revalidatePath('/admin/camisas');
    revalidatePath('/api/store/jerseys');
  } catch {
    // noop fora do contexto de requisição Next.js
  }
}

async function auditStoreMutation(barberId, action, details) {
  try {
    await logSecurityEvent({
      action,
      barberId,
      ip: 'server-action',
      success: true,
      details,
    });
  } catch {
    // auditoria best-effort
  }
}

function isMissingTableError(error) {
  const msg = String(error?.message || '').toLowerCase();
  return (
    error?.code === '42P01' ||
    error?.code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}

const OPTIONAL_MIGRATION_COLUMNS = [
  'size_stock',
  'cost_price',
  'profit_beneficiary_barber_id',
];

function extractMissingOptionalColumn(error, payload) {
  const msg = String(error?.message || '').toLowerCase();
  if (!msg.includes('column') && !msg.includes('schema cache')) return null;
  for (const col of OPTIONAL_MIGRATION_COLUMNS) {
    if (col in payload && msg.includes(col)) {
      return col;
    }
  }
  return null;
}

async function verifyBeneficiaryBarberExists(db, barberId) {
  if (!barberId) return { ok: true };
  const { data, error } = await db
    .from('barbers')
    .select('id')
    .eq('id', barberId)
    .maybeSingle();
  if (error || !data) {
    return { error: 'O barbeiro selecionado como beneficiário não foi encontrado.' };
  }
  return { ok: true };
}

async function executeWriteWithOptionalColumnFallback(writeFn, initialPayload) {
  let payload = { ...initialPayload };
  let strippedColumns = [];
  let res = await writeFn(payload);

  for (let attempt = 0; attempt < OPTIONAL_MIGRATION_COLUMNS.length && res.error; attempt++) {
    const missingCol = extractMissingOptionalColumn(res.error, payload);
    if (!missingCol) break;
    const { [missingCol]: _ignored, ...rest } = payload;
    payload = rest;
    strippedColumns.push(missingCol);
    res = await writeFn(payload);
  }

  return { ...res, strippedColumns };
}

/**
 * Lista todas as camisas cadastradas no catálogo da loja (ativas e ocultas) ordenadas por display_order.
 */
export async function listStoreJerseys() {
  const { ctx, error: authErr, code } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr, code, items: [] };

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.', items: [] };

  try {
    const { data, error } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('*')
      .order('display_order', { ascending: true })
      .order('created_at', { ascending: false })
      .limit(300);

    if (error) {
      if (isMissingTableError(error)) {
        return {
          items: [],
          tableMissing: true,
          error:
            'A tabela store_jerseys ainda não foi criada no Supabase. Execute a migration 33_store_jerseys_catalog.sql.',
        };
      }
      console.error('[listStoreJerseys] Erro ao consultar store_jerseys:', error.message);
      return { items: [], error: 'Não foi possível carregar o catálogo de camisas.' };
    }

    return { items: (data || []).map(decorateJersey).filter(Boolean) };
  } catch (err) {
    console.error('[listStoreJerseys] Exceção:', err);
    return { items: [], error: 'Erro de comunicação ao carregar o catálogo de camisas.' };
  }
}

/**
 * Cadastra uma nova camisa no catálogo da loja.
 */
export async function createStoreJersey(payload) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  const validated = validateJerseyInput(payload);
  if (validated.error) return { error: validated.error };

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const checkBeneficiary = await verifyBeneficiaryBarberExists(
      db,
      validated.data.profit_beneficiary_barber_id
    );
    if (checkBeneficiary.error) return { error: checkBeneficiary.error };

    const { data: lastRow } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('display_order')
      .order('display_order', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextOrder = Number.isFinite(Number(lastRow?.display_order))
      ? Number(lastRow.display_order) + 1
      : 0;

    const insertPayload = {
      ...validated.data,
      display_order: nextOrder,
    };

    const { data, error, strippedColumns } = await executeWriteWithOptionalColumnFallback(
      (payloadToInsert) =>
        db.from(STORE_JERSEYS_TABLE).insert(payloadToInsert).select('*').single(),
      insertPayload
    );

    if (error) {
      if (isMissingTableError(error)) {
        return {
          error:
            'Execute a migration 33_store_jerseys_catalog.sql no Supabase antes de cadastrar camisas.',
        };
      }
      console.error('[createStoreJersey] Erro ao inserir:', error.message);
      return { error: 'Não foi possível salvar a camisa.' };
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_JERSEY_CREATED', {
      jerseyId: data.id,
      name: data.name,
      line: data.line,
      price: data.price,
      costPrice: data.cost_price ?? null,
      profitBeneficiaryBarberId: data.profit_beneficiary_barber_id ?? null,
      pixDiscountPercent: data.pix_discount_percent,
    });

    return {
      item: decorateJersey(data),
      migrationPending: strippedColumns.length > 0 ? strippedColumns : null,
    };
  } catch (err) {
    console.error('[createStoreJersey] Exceção:', err);
    return { error: 'Erro inesperado ao criar camisa.' };
  }
}

/**
 * Atualiza os dados de uma camisa existente.
 */
export async function updateStoreJersey(id, payload) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!id || !UUID_REGEX.test(String(id))) {
    return { error: 'Identificador de camisa inválido.' };
  }

  const validated = validateJerseyInput(payload);
  if (validated.error) return { error: validated.error };

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const checkBeneficiary = await verifyBeneficiaryBarberExists(
      db,
      validated.data.profit_beneficiary_barber_id
    );
    if (checkBeneficiary.error) return { error: checkBeneficiary.error };

    const updatePayload = {
      ...validated.data,
      updated_at: new Date().toISOString(),
    };

    const { data, error, strippedColumns } = await executeWriteWithOptionalColumnFallback(
      (payloadToUpdate) =>
        db.from(STORE_JERSEYS_TABLE).update(payloadToUpdate).eq('id', id).select('*').single(),
      updatePayload
    );

    if (error) {
      console.error('[updateStoreJersey] Erro ao atualizar:', error.message);
      return { error: 'Não foi possível atualizar os dados da camisa.' };
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_JERSEY_UPDATED', {
      jerseyId: data.id,
      name: data.name,
      line: data.line,
      price: data.price,
      costPrice: data.cost_price ?? null,
      profitBeneficiaryBarberId: data.profit_beneficiary_barber_id ?? null,
      pixDiscountPercent: data.pix_discount_percent,
      isActive: data.is_active,
    });

    return {
      item: decorateJersey(data),
      migrationPending: strippedColumns.length > 0 ? strippedColumns : null,
    };
  } catch (err) {
    console.error('[updateStoreJersey] Exceção:', err);
    return { error: 'Erro inesperado ao atualizar camisa.' };
  }
}

/**
 * Duplica uma camisa existente como rascunho oculto para agilizar cadastros similares.
 */
export async function duplicateStoreJersey(id) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!id || !UUID_REGEX.test(String(id))) {
    return { error: 'Identificador de camisa inválido.' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const { data: source, error: fetchErr } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !source) {
      return { error: 'Camisa original não encontrada.' };
    }

    const { data: lastRow } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('display_order')
      .order('display_order', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextOrder = Number.isFinite(Number(lastRow?.display_order))
      ? Number(lastRow.display_order) + 1
      : 0;

    const copyName = `${String(source.name || 'Camisa').slice(0, 128)} (Cópia)`;
    const clonePayload = {
      name: copyName,
      club: source.club || '',
      league: source.league || '',
      line: VALID_LINES.has(source.line) ? source.line : JERSEY_LINE_KEYS.PREMIUM,
      price: Number(source.price || 0),
      cost_price:
        source.cost_price !== null && source.cost_price !== undefined
          ? Number(source.cost_price)
          : source.line === JERSEY_LINE_KEYS.BASIC
            ? DEFAULT_BASIC_COST_PRICE
            : null,
      profit_beneficiary_barber_id: source.profit_beneficiary_barber_id || null,
      pix_discount_percent: Number(
        source.pix_discount_percent ?? DEFAULT_PIX_DISCOUNT_PERCENT
      ),
      description: source.description || null,
      sizes: Array.isArray(source.sizes) ? source.sizes : ['P', 'M', 'G', 'GG'],
      size_stock: normalizeSizeStock(source.size_stock),
      stock_quantity:
        source.stock_quantity !== null && source.stock_quantity !== undefined
          ? Number(source.stock_quantity)
          : null,
      image_path: null,
      image_url: null,
      is_active: false,
      display_order: nextOrder,
    };

    const { data, error } = await executeWriteWithOptionalColumnFallback(
      (payloadToInsert) =>
        db.from(STORE_JERSEYS_TABLE).insert(payloadToInsert).select('*').single(),
      clonePayload
    );

    if (error) {
      console.error('[duplicateStoreJersey] Erro:', error.message);
      return { error: 'Não foi possível duplicar a camisa.' };
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_JERSEY_DUPLICATED', {
      sourceId: id,
      jerseyId: data.id,
      name: data.name,
    });

    return { item: decorateJersey(data) };
  } catch (err) {
    console.error('[duplicateStoreJersey] Exceção:', err);
    return { error: 'Erro inesperado ao duplicar camisa.' };
  }
}

/**
 * Alterna rapidamente entre "Ativa na Loja" e "Oculta (Esgotada)".
 */
export async function toggleStoreJerseyActive(id, isActive) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!id || !UUID_REGEX.test(String(id))) {
    return { error: 'Identificador de camisa inválido.' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const { data, error } = await db
      .from(STORE_JERSEYS_TABLE)
      .update({
        is_active: Boolean(isActive),
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      console.error('[toggleStoreJerseyActive] Erro:', error.message);
      return { error: 'Não foi possível atualizar o status da camisa.' };
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_JERSEY_TOGGLED', {
      jerseyId: data.id,
      isActive: data.is_active,
    });

    return { item: decorateJersey(data) };
  } catch (err) {
    console.error('[toggleStoreJerseyActive] Exceção:', err);
    return { error: 'Erro inesperado ao atualizar status.' };
  }
}

/**
 * Reordena a exibição das camisas na loja (display_order).
 */
export async function reorderStoreJerseys(orderedIds) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    return { ok: true };
  }

  const validIds = orderedIds.filter((id) => UUID_REGEX.test(String(id || '')));
  if (validIds.length === 0) {
    return { error: 'Lista de ordenação inválida.' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const nowIso = new Date().toISOString();
    const results = await Promise.all(
      validIds.map((id, index) =>
        db
          .from(STORE_JERSEYS_TABLE)
          .update({ display_order: index, updated_at: nowIso })
          .eq('id', id)
      )
    );

    const failed = results.find((r) => r.error);
    if (failed?.error) {
      console.error('[reorderStoreJerseys] Erro ao reordenar:', failed.error.message);
      return { error: 'Não foi possível salvar a nova ordem das camisas.' };
    }

    revalidateStorePaths();
    return { ok: true };
  } catch (err) {
    console.error('[reorderStoreJerseys] Exceção:', err);
    return { error: 'Erro inesperado ao reordenar o catálogo.' };
  }
}

/**
 * Exclui uma camisa e remove sua imagem do Supabase Storage (se houver).
 */
export async function deleteStoreJersey(id) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!id || !UUID_REGEX.test(String(id))) {
    return { error: 'Identificador de camisa inválido.' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const { data: existing } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('id, name, image_path')
      .eq('id', id)
      .maybeSingle();

    const { error } = await db.from(STORE_JERSEYS_TABLE).delete().eq('id', id);
    if (error) {
      console.error('[deleteStoreJersey] Erro ao excluir:', error.message);
      return { error: 'Não foi possível excluir a camisa.' };
    }

    if (existing?.image_path && !String(existing.image_path).startsWith('http')) {
      try {
        await db.storage.from(STORE_JERSEYS_BUCKET).remove([existing.image_path]);
      } catch {
        // limpeza de storage best-effort
      }
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_JERSEY_DELETED', {
      jerseyId: id,
      name: existing?.name || null,
    });

    return { ok: true };
  } catch (err) {
    console.error('[deleteStoreJersey] Exceção:', err);
    return { error: 'Erro inesperado ao excluir camisa.' };
  }
}

/**
 * Faz upload de foto da camisa para o bucket dedicado `store-jerseys` (JPG/PNG/WebP até 3 MB)
 * e atualiza `image_path` / `image_url` no registro da camisa.
 */
export async function uploadStoreJerseyPhoto(formData) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  const jerseyId = String(formData.get('jerseyId') || '').trim();
  if (!UUID_REGEX.test(jerseyId)) {
    return { error: 'Identificador de camisa inválido para upload da foto.' };
  }

  const file = formData.get('file');
  const validated = await validateImageUpload(file, { maxBytes: MAX_JERSEY_UPLOAD_BYTES });
  if (!validated.ok) {
    return { error: validated.error };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  let storedPath = null;
  try {
    const { data: existing, error: fetchErr } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('id, image_path')
      .eq('id', jerseyId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return { error: 'Camisa não encontrada para vincular a imagem.' };
    }

    const filePath = `jerseys/${jerseyId}-${randomUUID()}.${validated.ext}`;
    let uploadRes = await db.storage.from(STORE_JERSEYS_BUCKET).upload(filePath, validated.buffer, {
      contentType: validated.mime,
      cacheControl: '31536000',
      upsert: true,
    });

    // Auto-provisiona o bucket se ainda não existir
    if (
      uploadRes.error &&
      (uploadRes.error.message?.toLowerCase().includes('not found') ||
        uploadRes.error.statusCode === 404 ||
        uploadRes.error.statusCode === '404')
    ) {
      try {
        await db.storage.createBucket(STORE_JERSEYS_BUCKET, {
          public: true,
          fileSizeLimit: MAX_JERSEY_UPLOAD_BYTES,
          allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
        });
        uploadRes = await db.storage.from(STORE_JERSEYS_BUCKET).upload(filePath, validated.buffer, {
          contentType: validated.mime,
          cacheControl: '31536000',
          upsert: true,
        });
      } catch {
        // tratado abaixo
      }
    }

    if (uploadRes.error) {
      console.error('[uploadStoreJerseyPhoto] Erro no Storage:', uploadRes.error.message);
      return {
        error: 'Não foi possível enviar a foto para o Storage. Verifique o bucket store-jerseys.',
      };
    }

    storedPath = filePath;
    const publicUrl = jerseyPublicUrl(storedPath);

    const { data: updated, error: updateErr } = await db
      .from(STORE_JERSEYS_TABLE)
      .update({
        image_path: storedPath,
        image_url: publicUrl,
        updated_at: new Date().toISOString(),
      })
      .eq('id', jerseyId)
      .select('*')
      .single();

    if (updateErr) {
      try {
        await db.storage.from(STORE_JERSEYS_BUCKET).remove([storedPath]);
      } catch {}
      console.error('[uploadStoreJerseyPhoto] Erro ao atualizar registro:', updateErr.message);
      return { error: 'A foto foi enviada, mas não foi possível vincular à camisa.' };
    }

    if (
      existing.image_path &&
      existing.image_path !== storedPath &&
      !String(existing.image_path).startsWith('http')
    ) {
      try {
        await db.storage.from(STORE_JERSEYS_BUCKET).remove([existing.image_path]);
      } catch {}
    }

    revalidateStorePaths();
    return { item: decorateJersey(updated) };
  } catch (err) {
    console.error('[uploadStoreJerseyPhoto] Exceção:', err);
    if (storedPath) {
      try {
        await db.storage.from(STORE_JERSEYS_BUCKET).remove([storedPath]);
      } catch {}
    }
    return { error: 'Não foi possível enviar a foto da camisa.' };
  }
}

/**
 * Remove a foto vinculada à camisa no banco e no bucket `store-jerseys`.
 */
export async function removeStoreJerseyPhoto(id) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  if (!id || !UUID_REGEX.test(String(id))) {
    return { error: 'Identificador de camisa inválido.' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const { data: existing } = await db
      .from(STORE_JERSEYS_TABLE)
      .select('id, image_path')
      .eq('id', id)
      .maybeSingle();

    const { data: updated, error } = await db
      .from(STORE_JERSEYS_TABLE)
      .update({
        image_path: null,
        image_url: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      return { error: 'Não foi possível remover a foto da camisa.' };
    }

    if (existing?.image_path && !String(existing.image_path).startsWith('http')) {
      try {
        await db.storage.from(STORE_JERSEYS_BUCKET).remove([existing.image_path]);
      } catch {}
    }

    revalidateStorePaths();
    return { item: decorateJersey(updated) };
  } catch (err) {
    console.error('[removeStoreJerseyPhoto] Exceção:', err);
    return { error: 'Erro inesperado ao remover a foto.' };
  }
}

/**
 * Lê a chave PIX configurada da loja de camisas (`public.store_settings`, padrão `83996646306`).
 * Exclusivo do Chefe (`isChefe`).
 */
export async function getStorePixSettings() {
  const { ctx, error: authErr, code } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr, code, pixKey: DEFAULT_STORE_PIX_KEY };

  const db = getStoreDb(ctx);
  if (!db) return { pixKey: DEFAULT_STORE_PIX_KEY, tableMissing: false };

  try {
    const { data, error } = await db
      .from(STORE_SETTINGS_TABLE)
      .select('pix_key, updated_at')
      .eq('id', 1)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        return {
          pixKey: DEFAULT_STORE_PIX_KEY,
          tableMissing: true,
        };
      }
      console.error('[getStorePixSettings] Erro:', error.message);
      return { pixKey: DEFAULT_STORE_PIX_KEY };
    }

    const key = String(data?.pix_key || '').trim() || DEFAULT_STORE_PIX_KEY;
    return {
      pixKey: key,
      updatedAt: data?.updated_at || null,
      tableMissing: false,
    };
  } catch (err) {
    console.error('[getStorePixSettings] Exceção:', err);
    return { pixKey: DEFAULT_STORE_PIX_KEY };
  }
}

/**
 * Atualiza a chave PIX da loja de camisas (`public.store_settings`, id = 1).
 * Exclusivo do Chefe (`isChefe`), 100% isolado do financeiro da barbearia.
 */
export async function updateStorePixKey(rawPixKey) {
  const { ctx, error: authErr } = await assertStoreLeadershipAccess();
  if (authErr) return { error: authErr };

  const cleanKey = String(rawPixKey || '')
    .replace(/[\r\n\t]/g, '')
    .trim();

  if (cleanKey.length < 3 || cleanKey.length > 140) {
    return { error: 'Informe uma chave PIX válida (telefone, CPF/CNPJ, e-mail ou chave aleatória).' };
  }

  const db = getStoreDb(ctx);
  if (!db) return { error: 'Banco de dados indisponível.' };

  try {
    const { data, error } = await db
      .from(STORE_SETTINGS_TABLE)
      .upsert(
        {
          id: 1,
          pix_key: cleanKey,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' }
      )
      .select('pix_key, updated_at')
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        return {
          error:
            'Execute a migration 38_store_jerseys_cost_beneficiary_and_pix.sql no Supabase para salvar a chave PIX personalizada.',
        };
      }
      console.error('[updateStorePixKey] Erro:', error.message);
      return { error: 'Não foi possível salvar a chave PIX da loja.' };
    }

    revalidateStorePaths();
    await auditStoreMutation(ctx.barber.id, 'STORE_PIX_KEY_UPDATED', {
      pixKeySuffix: cleanKey.slice(-4),
    });

    return {
      pixKey: data?.pix_key || cleanKey,
      updatedAt: data?.updated_at || null,
    };
  } catch (err) {
    console.error('[updateStorePixKey] Exceção:', err);
    return { error: 'Erro inesperado ao salvar a chave PIX da loja.' };
  }
}
