/**
 * Contratos canônicos do domínio JM Barberclub (alinhados com chatbot-JMBarberclub/core/domain/contracts.js).
 * Centraliza fuso horário, status cancelados, códigos de conflito de agendamento e buckets do Supabase Storage.
 */

export const SHOP_TIMEZONE = 'America/Fortaleza';
export const SHOP_UTC_OFFSET = '-03:00';

export const CANCELLED_STATUSES = Object.freeze([
  'cancelado',
  'canceled',
  'cancelled',
  'no_show',
  'faltou',
  'rejeitado',
  'rejected',
]);

export const CANCELLED_STATUSES_SET = new Set(CANCELLED_STATUSES);

export function isCancelledStatus(status) {
  return CANCELLED_STATUSES_SET.has(String(status || '').trim().toLowerCase());
}

export const CONFLICT_CODES = Object.freeze({
  SLOT_TAKEN: 'SLOT_TAKEN',
  SLOT_ALREADY_BOOKED: 'SLOT_ALREADY_BOOKED',
  SLOT_OCCUPIED: 'SLOT_OCCUPIED',
  TIME_SLOT_UNAVAILABLE: 'TIME_SLOT_UNAVAILABLE',
  CONFLICT: 'CONFLICT',
  BLOCKED: 'BLOCKED',
  IN_PAST: 'IN_PAST',
});

export const SLOT_CONFLICT_CODES_SET = new Set([
  CONFLICT_CODES.SLOT_TAKEN,
  CONFLICT_CODES.SLOT_ALREADY_BOOKED,
  CONFLICT_CODES.SLOT_OCCUPIED,
  CONFLICT_CODES.TIME_SLOT_UNAVAILABLE,
  CONFLICT_CODES.CONFLICT,
]);

export const DEFAULT_HAIRCUT_STORAGE_BUCKET = 'haircut-gallery';
export const DEFAULT_AVATAR_STORAGE_BUCKET = 'avatars';

export const STORAGE_BUCKETS = Object.freeze([
  'haircut-gallery',
  'haircut_gallery',
  'haircut-photos',
  'haircuts',
  'gallery',
  'cortes',
  'services',
  'avatars',
  'barbers',
  'products',
]);
