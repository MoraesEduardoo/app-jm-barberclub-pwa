-- =============================================================================
-- Migration 37: Alinhamento do schema de public.notifications
-- Objetivo: Garantir que TODAS as colunas esperadas existam em public.notifications
--           independentemente de a tabela ter sido criada com (message, read)
--           ou com (body, is_read), sincronizar os valores existentes e criar
--           o indice de deduplicacao por (appointment_id, barber_id, type).
-- Idempotente.
-- =============================================================================

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS appointment_id UUID REFERENCES public.appointments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'new_appointment',
  ADD COLUMN IF NOT EXISTS title TEXT DEFAULT 'Novo agendamento',
  ADD COLUMN IF NOT EXISTS message TEXT,
  ADD COLUMN IF NOT EXISTS body TEXT,
  ADD COLUMN IF NOT EXISTS read BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS client_name TEXT,
  ADD COLUMN IF NOT EXISTS service_name TEXT,
  ADD COLUMN IF NOT EXISTS appointment_date DATE,
  ADD COLUMN IF NOT EXISTS appointment_time TIME,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

-- Backfill seguro de colunas espelhadas (agora ambas garantidamente existem)
UPDATE public.notifications
SET body = message
WHERE (body IS NULL OR body = '') AND message IS NOT NULL AND message <> '';

UPDATE public.notifications
SET message = body
WHERE (message IS NULL OR message = '') AND body IS NOT NULL AND body <> '';

UPDATE public.notifications
SET is_read = COALESCE(is_read, read, false)
WHERE is_read IS NULL;

UPDATE public.notifications
SET read = COALESCE(read, is_read, false)
WHERE read IS NULL;

-- Mantem valores alinhados caso apenas uma das flags tenha sido marcada como lida
UPDATE public.notifications
SET read = true, is_read = true
WHERE (read = true AND is_read = false) OR (is_read = true AND read = false);

ALTER TABLE public.notifications
  ALTER COLUMN read SET DEFAULT false,
  ALTER COLUMN is_read SET DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_notifications_barber_created
  ON public.notifications (barber_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_dedupe
  ON public.notifications (appointment_id, barber_id, type);
