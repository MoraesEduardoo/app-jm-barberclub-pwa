-- =============================================================================
-- 29_fix_barter_trigger_and_slot_rpcs.sql
-- Etapa A: Blindagem da Trigger de Permuta, Compatibilidade em barber_exceptions
--          e Otimização/Alinhamento das RPCs de Slots e Agendamento
--
-- Garantias:
-- 1. 100% idempotente (segura para `supabase db push` e reexecução).
-- 2. 100% livre de `unaccent`.
-- 3. Preserva integralmente regras de permuta (Matheus + William com
--    barter_includes_william), comissões, gorjetas e abertura às 09:00 aos sábados.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. GARANTIA IDEMPOTENTE DE TABELAS E COLUNAS DE SUPORTE (SCHEMA COMPAT)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.blocked_dates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  reason TEXT DEFAULT 'Bloqueio administrativo',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.barber_leaves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  date DATE,
  start_date DATE,
  end_date DATE,
  reason TEXT DEFAULT 'Folga / Férias',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Compatibilidade de colunas em barber_schedules (PWA + Chatbot)
ALTER TABLE public.barber_schedules
  ADD COLUMN IF NOT EXISTS break_start TIME,
  ADD COLUMN IF NOT EXISTS break_end TIME,
  ADD COLUMN IF NOT EXISTS break_start_time TIME,
  ADD COLUMN IF NOT EXISTS break_end_time TIME,
  ADD COLUMN IF NOT EXISTS lunch_start TIME,
  ADD COLUMN IF NOT EXISTS lunch_end TIME,
  ADD COLUMN IF NOT EXISTS has_lunch_break BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_working BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_working_day BOOLEAN,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Compatibilidade de colunas em barber_services e services
ALTER TABLE public.barber_services
  ADD COLUMN IF NOT EXISTS custom_duration INTEGER,
  ADD COLUMN IF NOT EXISTS custom_duration_minutes INTEGER,
  ADD COLUMN IF NOT EXISTS custom_price NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS duration_minutes INTEGER DEFAULT 30,
  ADD COLUMN IF NOT EXISTS default_duration_minutes INTEGER DEFAULT 30;

-- Compatibilidade de colunas em appointments e clients
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS clean_phone TEXT,
  ADD COLUMN IF NOT EXISTS is_barter BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barter_includes_william BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barter_notes TEXT,
  ADD COLUMN IF NOT EXISTS barter_category TEXT;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS clean_phone TEXT,
  ADD COLUMN IF NOT EXISTS buffer_minutes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS service TEXT,
  ADD COLUMN IF NOT EXISTS total_price NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS start_time TIME,
  ADD COLUMN IF NOT EXISTS end_time TIME,
  ADD COLUMN IF NOT EXISTS is_barter BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barter_includes_william BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barter_notes TEXT,
  ADD COLUMN IF NOT EXISTS barter_category TEXT,
  ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(10,2) NOT NULL DEFAULT 0.00;

-- -----------------------------------------------------------------------------
-- 2. COMPATIBILIDADE E SINCRONIZAÇÃO EM public.barber_exceptions
--    Garante que bloqueios gravados pelo PWA (`is_blocked = true`) e leituras
--    que consultam `is_available = false` permaneçam sempre alinhados.
-- -----------------------------------------------------------------------------
ALTER TABLE public.barber_exceptions
  ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_available BOOLEAN;

-- Backfill idempotente para registros já existentes
UPDATE public.barber_exceptions
SET is_available = false
WHERE is_blocked IS TRUE
  AND is_available IS NULL;

UPDATE public.barber_exceptions
SET is_blocked = true
WHERE is_available IS FALSE
  AND is_blocked IS DISTINCT FROM true;

UPDATE public.barber_exceptions
SET is_blocked = false
WHERE is_available IS TRUE
  AND is_blocked IS DISTINCT FROM false;

UPDATE public.barber_exceptions
SET is_blocked = true,
    is_available = false
WHERE is_blocked IS NULL
  AND is_available IS NULL;

CREATE INDEX IF NOT EXISTS idx_barber_exceptions_date_barber
  ON public.barber_exceptions (exception_date, barber_id);

CREATE INDEX IF NOT EXISTS idx_blocked_dates_date_barber
  ON public.blocked_dates (date, barber_id);

CREATE INDEX IF NOT EXISTS idx_barber_leaves_barber_dates
  ON public.barber_leaves (barber_id, date, start_date, end_date);

CREATE OR REPLACE FUNCTION public.trg_fn_sync_barber_exceptions_flags()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_available IS NULL AND NEW.is_blocked IS NULL THEN
      NEW.is_blocked := true;
      NEW.is_available := false;
    ELSIF NEW.is_available IS NULL THEN
      NEW.is_available := NOT NEW.is_blocked;
    ELSIF NEW.is_blocked IS NULL THEN
      NEW.is_blocked := NOT NEW.is_available;
    ELSIF NEW.is_available IS TRUE THEN
      NEW.is_blocked := false;
    ELSIF NEW.is_available IS FALSE THEN
      NEW.is_blocked := true;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.is_blocked IS DISTINCT FROM OLD.is_blocked
       AND NEW.is_available IS NOT DISTINCT FROM OLD.is_available THEN
      NEW.is_available := NOT COALESCE(NEW.is_blocked, true);
    ELSIF NEW.is_available IS DISTINCT FROM OLD.is_available
          AND NEW.is_blocked IS NOT DISTINCT FROM OLD.is_blocked THEN
      NEW.is_blocked := NOT COALESCE(NEW.is_available, false);
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_barber_exceptions_sync_flags ON public.barber_exceptions;
CREATE TRIGGER trg_barber_exceptions_sync_flags
  BEFORE INSERT OR UPDATE OF is_blocked, is_available
  ON public.barber_exceptions
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_sync_barber_exceptions_flags();

-- -----------------------------------------------------------------------------
-- 3. OTIMIZAÇÃO DA TRIGGER DE PERMUTA (public.trg_fn_check_appointment_barter)
--    Usa `v_client_found` para encerrar a busca assim que o cliente é encontrado
--    via índice (`client_id`, `clean_phone` ou `phone`), evitando Full Table Scan
--    por regex em `public.clients` para clientes comuns (is_barter = false).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fn_check_appointment_barter()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_matheus BOOLEAN := false;
  v_is_william BOOLEAN := false;
  v_client_found BOOLEAN := false;
  v_client_is_barter BOOLEAN := false;
  v_client_includes_william BOOLEAN := false;
  v_client_barter_notes TEXT := NULL;
  v_client_barter_category TEXT := NULL;
  v_clean_phone TEXT;
  v_applies_barter BOOLEAN := false;
BEGIN
  -- Se o atendimento já estiver concluído ou cancelado em UPDATE, preserva o estado
  IF TG_OP = 'UPDATE'
     AND lower(COALESCE(OLD.status, '')) IN ('concluido', 'concluído', 'completed', 'cancelado', 'cancelled', 'canceled') THEN
    RETURN NEW;
  END IF;

  -- Mantém clean_phone do agendamento sincronizado automaticamente
  IF (NEW.clean_phone IS NULL OR NEW.clean_phone = '') AND NEW.client_phone IS NOT NULL THEN
    NEW.clean_phone := regexp_replace(NEW.client_phone, '\D', '', 'g');
  END IF;

  -- 1. Identifica o barbeiro do agendamento (Matheus ou William)
  IF NEW.barber_id IS NOT NULL THEN
    SELECT
      (role = 'admin' OR lower(coalesce(name, '')) LIKE '%matheus%'),
      (lower(coalesce(name, '')) LIKE '%william%')
    INTO v_is_matheus, v_is_william
    FROM public.barbers
    WHERE id = NEW.barber_id;
  END IF;

  -- 2. Localiza os dados de permuta do cliente via buscas indexadas com curto-circuito (v_client_found)
  IF NEW.client_id IS NOT NULL THEN
    SELECT is_barter, barter_includes_william, barter_notes, barter_category
    INTO v_client_is_barter, v_client_includes_william, v_client_barter_notes, v_client_barter_category
    FROM public.clients
    WHERE id = NEW.client_id;

    v_client_found := FOUND;
  END IF;

  -- Se ainda não encontrou o cliente por client_id, tenta por telefone normalizado
  IF NOT v_client_found AND (NEW.clean_phone IS NOT NULL OR NEW.client_phone IS NOT NULL) THEN
    v_clean_phone := COALESCE(
      NULLIF(NEW.clean_phone, ''),
      regexp_replace(COALESCE(NEW.client_phone, ''), '\D', '', 'g')
    );

    IF length(v_clean_phone) >= 8 THEN
      -- 2a. Index Scan direto em clients(clean_phone)
      SELECT is_barter, barter_includes_william, barter_notes, barter_category
      INTO v_client_is_barter, v_client_includes_william, v_client_barter_notes, v_client_barter_category
      FROM public.clients
      WHERE clean_phone = v_clean_phone
      LIMIT 1;

      v_client_found := FOUND;

      -- 2b. Index Scan direto na chave UNIQUE clients(phone)
      IF NOT v_client_found THEN
        SELECT is_barter, barter_includes_william, barter_notes, barter_category
        INTO v_client_is_barter, v_client_includes_william, v_client_barter_notes, v_client_barter_category
        FROM public.clients
        WHERE phone = v_clean_phone
        LIMIT 1;

        v_client_found := FOUND;
      END IF;

      -- 2c. Fallback resiliente com regex APENAS se o cliente realmente não foi localizado
      IF NOT v_client_found THEN
        SELECT is_barter, barter_includes_william, barter_notes, barter_category
        INTO v_client_is_barter, v_client_includes_william, v_client_barter_notes, v_client_barter_category
        FROM public.clients
        WHERE regexp_replace(COALESCE(clean_phone, phone, ''), '\D', '', 'g') = v_clean_phone
        LIMIT 1;

        v_client_found := FOUND;
      END IF;
    END IF;
  END IF;

  -- 3. Avalia se a permuta se aplica a este agendamento específico:
  --    - Matheus: sempre aplica quando o cliente tem is_barter = true
  --    - William: aplica quando o cliente tem is_barter = true E barter_includes_william = true
  IF v_client_is_barter IS TRUE THEN
    IF v_is_matheus IS TRUE THEN
      v_applies_barter := true;
    ELSIF v_is_william IS TRUE AND (v_client_includes_william IS TRUE OR NEW.barter_includes_william IS TRUE) THEN
      v_applies_barter := true;
    END IF;
  END IF;

  -- 4. Aplica ou limpa a marcação de permuta preservando todas as regras financeiras
  IF v_applies_barter IS TRUE THEN
    NEW.is_barter := true;
    NEW.barter_includes_william := COALESCE(v_client_includes_william, false);

    IF (NEW.barter_category IS NULL OR trim(NEW.barter_category) = '') THEN
      NEW.barter_category := v_client_barter_category;
    END IF;

    IF (NEW.barter_notes IS NULL OR trim(NEW.barter_notes) = '') THEN
      NEW.barter_notes := v_client_barter_notes;
    END IF;

    NEW.payment_status := 'permuta';
    NEW.barber_commission_amount := 0.00;
    NEW.tip_amount := 0.00;
  ELSE
    NEW.is_barter := false;
    NEW.barter_includes_william := false;
    IF NEW.payment_status = 'permuta' THEN
      NEW.payment_status := 'pendente';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_appointments_barter_check ON public.appointments;
CREATE TRIGGER trg_appointments_barter_check
  BEFORE INSERT OR UPDATE OF barber_id, client_id, client_phone, clean_phone, barter_includes_william
  ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_check_appointment_barter();

-- -----------------------------------------------------------------------------
-- 4. OTIMIZAÇÃO SET-BASED DA RPC public.chatbot_get_available_slots
--    Elimina o loop WHILE (~138 subqueries EXISTS por chamada), respeita
--    custom_duration / custom_duration_minutes, almoço/pausa, exceções com
--    is_blocked/is_available e abertura exata às 09:00 aos sábados.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chatbot_get_available_slots(
    p_barber_id uuid,
    p_date date,
    p_service_id uuid DEFAULT NULL
)
RETURNS TABLE (slot_time text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_dow integer;
    v_start_time time;
    v_end_time time;
    v_lunch_start time;
    v_lunch_end time;
    v_is_working boolean := true;
    v_has_schedule boolean := false;
    v_service_duration integer := 30;
    v_start_min integer;
    v_end_min integer;
    v_last_start_min integer;
    v_now_fortaleza timestamp;
    v_today_fortaleza date;
    v_time_now_fortaleza time;
BEGIN
    v_now_fortaleza := timezone('America/Fortaleza', now());
    v_today_fortaleza := v_now_fortaleza::date;
    v_time_now_fortaleza := v_now_fortaleza::time;

    -- Bloqueia datas passadas
    IF p_date IS NULL OR p_date < v_today_fortaleza THEN
        RETURN;
    END IF;

    -- 1. Verifica bloqueios de dia inteiro (blocked_dates, barber_leaves e barber_exceptions)
    IF EXISTS (
        SELECT 1 FROM public.blocked_dates
        WHERE (barber_id = p_barber_id OR barber_id IS NULL)
          AND date = p_date
    ) OR EXISTS (
        SELECT 1 FROM public.barber_leaves
        WHERE (barber_id = p_barber_id OR barber_id IS NULL)
          AND (date = p_date OR (start_date <= p_date AND end_date >= p_date))
    ) OR EXISTS (
        SELECT 1 FROM public.barber_exceptions e
        WHERE (e.barber_id = p_barber_id OR e.barber_id IS NULL)
          AND e.exception_date = p_date
          AND e.start_time IS NULL
          AND e.end_time IS NULL
          AND e.is_available IS DISTINCT FROM true
          AND (
              COALESCE(e.is_blocked, false) = true
              OR e.is_available = false
              OR (e.is_blocked IS NULL AND e.is_available IS NULL)
          )
    ) THEN
        RETURN;
    END IF;

    -- 2. Dia da semana (0=Domingo, 1=Segunda, ..., 6=Sábado)
    v_dow := EXTRACT(DOW FROM p_date)::integer;

    SELECT
        bs.start_time,
        bs.end_time,
        CASE WHEN bs.has_lunch_break IS FALSE THEN NULL ELSE COALESCE(bs.break_start_time, bs.lunch_start, bs.break_start) END,
        CASE WHEN bs.has_lunch_break IS FALSE THEN NULL ELSE COALESCE(bs.break_end_time, bs.lunch_end, bs.break_end) END,
        COALESCE(bs.is_working_day, bs.is_working, true),
        true
    INTO
        v_start_time,
        v_end_time,
        v_lunch_start,
        v_lunch_end,
        v_is_working,
        v_has_schedule
    FROM public.barber_schedules bs
    WHERE bs.barber_id = p_barber_id
      AND (
        bs.day_of_week::text = v_dow::text
        OR lower(bs.day_of_week::text) = CASE v_dow
            WHEN 0 THEN 'domingo'
            WHEN 1 THEN 'segunda'
            WHEN 2 THEN 'terca'
            WHEN 3 THEN 'quarta'
            WHEN 4 THEN 'quinta'
            WHEN 5 THEN 'sexta'
            WHEN 6 THEN 'sabado'
        END
      )
    ORDER BY bs.updated_at DESC NULLS LAST
    LIMIT 1;

    -- Padrão oficial JM Barberclub caso não haja escala individual cadastrada
    IF NOT FOUND OR v_has_schedule IS NOT TRUE THEN
        IF v_dow = 0 THEN -- Domingo: 09:00 - 12:30
            v_start_time := '09:00'::time;
            v_end_time := '12:30'::time;
            v_is_working := true;
        ELSIF v_dow = 1 THEN -- Segunda-feira: Fechado
            RETURN;
        ELSE -- Terça a Sábado: 09:00 - 20:30
            v_start_time := '09:00'::time;
            v_end_time := '20:30'::time;
            v_is_working := true;
        END IF;
    END IF;

    -- Normaliza horário de abertura: sábado e dias úteis iniciam às 09:00 caso tenha vindo 09:15
    IF v_dow <> 1 AND v_start_time = '09:15:00'::time THEN
        v_start_time := '09:00'::time;
    END IF;

    IF v_is_working = false OR v_start_time IS NULL OR v_end_time IS NULL OR v_start_time >= v_end_time THEN
        RETURN;
    END IF;

    -- 3. Duração do serviço solicitado (prioriza custom_duration / custom_duration_minutes)
    IF p_service_id IS NOT NULL THEN
        SELECT COALESCE(bs.custom_duration, bs.custom_duration_minutes, s.default_duration_minutes, s.duration_minutes, 30)
        INTO v_service_duration
        FROM public.services s
        LEFT JOIN public.barber_services bs
          ON bs.service_id = s.id
         AND bs.barber_id = p_barber_id
         AND bs.is_active IS NOT FALSE
        WHERE s.id = p_service_id;
    END IF;

    IF v_service_duration IS NULL OR v_service_duration < 10 THEN
        v_service_duration := 30;
    END IF;

    v_start_min := (EXTRACT(EPOCH FROM v_start_time) / 60)::integer;
    v_end_min := (EXTRACT(EPOCH FROM v_end_time) / 60)::integer;
    v_last_start_min := v_end_min - v_service_duration;

    IF v_last_start_min < v_start_min THEN
        RETURN;
    END IF;

    -- 4. Geração set-based da grade de 10 em 10 minutos (sem loop de EXISTS)
    RETURN QUERY
    WITH candidate_slots AS (
        SELECT
            gs.slot_min AS slot_start_min,
            (gs.slot_min + v_service_duration) AS slot_end_min,
            (TIME '00:00' + make_interval(mins => gs.slot_min)) AS slot_start_time,
            (TIME '00:00' + make_interval(mins => gs.slot_min + v_service_duration)) AS slot_end_time
        FROM generate_series(v_start_min, v_last_start_min, 10) AS gs(slot_min)
        WHERE (gs.slot_min + v_service_duration) <= 1439
          AND (
              p_date > v_today_fortaleza
              OR (TIME '00:00' + make_interval(mins => gs.slot_min)) > v_time_now_fortaleza
          )
          AND (
              v_lunch_start IS NULL
              OR v_lunch_end IS NULL
              OR NOT (
                  (TIME '00:00' + make_interval(mins => gs.slot_min)) < v_lunch_end
                  AND (TIME '00:00' + make_interval(mins => gs.slot_min + v_service_duration)) > v_lunch_start
              )
          )
    ),
    day_exceptions AS (
        SELECT
            e.start_time,
            e.end_time
        FROM public.barber_exceptions e
        WHERE (e.barber_id = p_barber_id OR e.barber_id IS NULL)
          AND e.exception_date = p_date
          AND e.is_available IS DISTINCT FROM true
          AND (
              COALESCE(e.is_blocked, false) = true
              OR e.is_available = false
              OR (e.is_blocked IS NULL AND e.is_available IS NULL)
          )
    ),
    day_appointments AS (
        SELECT
            (EXTRACT(EPOCH FROM a.appointment_time) / 60)::integer AS busy_start_min,
            GREATEST(
                COALESCE((EXTRACT(EPOCH FROM a.end_time) / 60)::integer, 0),
                (EXTRACT(EPOCH FROM a.appointment_time) / 60)::integer
                  + COALESCE(a.duration_minutes, 30)
                  + COALESCE(a.buffer_minutes, 0)
            ) AS busy_end_min
        FROM public.appointments a
        WHERE a.barber_id = p_barber_id
          AND a.appointment_date = p_date
          AND a.appointment_time IS NOT NULL
          AND lower(COALESCE(a.status, '')) NOT IN (
              'cancelado', 'canceled', 'cancelled', 'no_show', 'faltou', 'rejeitado', 'rejected'
          )
    )
    SELECT to_char(cs.slot_start_time, 'HH24:MI')::text AS slot_time
    FROM candidate_slots cs
    WHERE NOT EXISTS (
        SELECT 1
        FROM day_exceptions ex
        WHERE (ex.start_time IS NULL AND ex.end_time IS NULL)
           OR (cs.slot_start_time < ex.end_time AND cs.slot_end_time > ex.start_time)
    )
    AND NOT EXISTS (
        SELECT 1
        FROM day_appointments da
        WHERE da.busy_start_min < cs.slot_end_min
          AND da.busy_end_min > cs.slot_start_min
    )
    ORDER BY cs.slot_start_min;

    RETURN;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. ALINHAMENTO ATÔMICO DA RPC public.chatbot_create_appointment
--    Alinha day_of_week::text, abertura às 09:00 aos sábados, custom_duration,
--    barber_exceptions (is_blocked/is_available), clean_phone e SLOT_TAKEN.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.chatbot_create_appointment(
    p_client_name text,
    p_client_phone text,
    p_barber_id uuid,
    p_service_id uuid DEFAULT NULL,
    p_service_ids uuid[] DEFAULT NULL,
    p_date date DEFAULT NULL,
    p_time time DEFAULT NULL,
    p_duration_minutes integer DEFAULT 30,
    p_buffer_minutes integer DEFAULT 10,
    p_notes text DEFAULT 'Agendamento via Chatbot'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_phone text;
    v_client_id uuid;
    v_target_service_ids uuid[] := '{}';
    v_service_elem uuid;
    v_created_ids uuid[] := '{}';
    v_new_id uuid;
    v_total_duration integer := 0;
    v_item_duration integer;
    v_item_price numeric(10,2);
    v_item_name text;
    v_total_price numeric(10,2) := 0.00;
    v_current_start time;
    v_item_end time;
    v_estimated_end time;
    v_req_start_min integer;
    v_req_end_min integer;
    v_has_conflict boolean;
    v_dow integer;
    v_start_time time;
    v_end_time time;
    v_lunch_start time;
    v_lunch_end time;
    v_is_working boolean := true;
    v_has_schedule boolean := false;
    v_now_fortaleza timestamp;
BEGIN
    v_clean_phone := regexp_replace(COALESCE(p_client_phone, ''), '\D', '', 'g');
    IF length(v_clean_phone) < 8 THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Número de telefone inválido.',
            'code', 'INVALID_PHONE'
        );
    END IF;

    IF p_barber_id IS NULL OR p_date IS NULL OR p_time IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Dados obrigatórios de data, horário ou profissional ausentes.',
            'code', 'INVALID_DATA'
        );
    END IF;

    IF p_service_ids IS NOT NULL AND array_length(p_service_ids, 1) > 0 THEN
        v_target_service_ids := p_service_ids;
    ELSIF p_service_id IS NOT NULL THEN
        v_target_service_ids := ARRAY[p_service_id];
    ELSE
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Nenhum serviço foi informado para o agendamento.',
            'code', 'MISSING_SERVICE'
        );
    END IF;

    -- Lock transacional atômico por barbeiro + data (previne corrida entre clientes simultâneos)
    PERFORM pg_advisory_xact_lock(hashtext(p_barber_id::text || ':' || p_date::text));

    v_now_fortaleza := timezone('America/Fortaleza', now());
    IF p_date < v_now_fortaleza::date OR (p_date = v_now_fortaleza::date AND p_time <= v_now_fortaleza::time) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário já passou.',
            'code', 'IN_PAST'
        );
    END IF;

    -- Verifica bloqueios e folgas de dia inteiro
    IF EXISTS (
        SELECT 1 FROM public.blocked_dates
        WHERE (barber_id = p_barber_id OR barber_id IS NULL) AND date = p_date
    ) OR EXISTS (
        SELECT 1 FROM public.barber_leaves
        WHERE (barber_id = p_barber_id OR barber_id IS NULL)
          AND (date = p_date OR (start_date <= p_date AND end_date >= p_date))
    ) OR EXISTS (
        SELECT 1 FROM public.barber_exceptions e
        WHERE (e.barber_id = p_barber_id OR e.barber_id IS NULL)
          AND e.exception_date = p_date
          AND e.start_time IS NULL
          AND e.end_time IS NULL
          AND e.is_available IS DISTINCT FROM true
          AND (
              COALESCE(e.is_blocked, false) = true
              OR e.is_available = false
              OR (e.is_blocked IS NULL AND e.is_available IS NULL)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Não haverá expediente nesta data.',
            'code', 'BLOCKED'
        );
    END IF;

    -- Calcula duração total e preço total dos serviços
    FOREACH v_service_elem IN ARRAY v_target_service_ids LOOP
        SELECT
            COALESCE(bs.custom_duration, bs.custom_duration_minutes, s.default_duration_minutes, s.duration_minutes, 30),
            COALESCE(bs.custom_price, s.price, 0.00)
        INTO
            v_item_duration,
            v_item_price
        FROM public.services s
        LEFT JOIN public.barber_services bs
          ON bs.service_id = s.id
         AND bs.barber_id = p_barber_id
         AND bs.is_active IS NOT FALSE
        WHERE s.id = v_service_elem;

        v_total_duration := v_total_duration + COALESCE(v_item_duration, 30);
        v_total_price := v_total_price + COALESCE(v_item_price, 0.00);
    END LOOP;

    IF v_total_duration <= 0 THEN
        v_total_duration := GREATEST(COALESCE(p_duration_minutes, 30), 10);
    END IF;

    -- Verifica expediente do dia (compatível com day_of_week numérico ou textual)
    v_dow := EXTRACT(DOW FROM p_date)::integer;
    SELECT
        bs.start_time,
        bs.end_time,
        CASE WHEN bs.has_lunch_break IS FALSE THEN NULL ELSE COALESCE(bs.break_start_time, bs.lunch_start, bs.break_start) END,
        CASE WHEN bs.has_lunch_break IS FALSE THEN NULL ELSE COALESCE(bs.break_end_time, bs.lunch_end, bs.break_end) END,
        COALESCE(bs.is_working_day, bs.is_working, true),
        true
    INTO
        v_start_time,
        v_end_time,
        v_lunch_start,
        v_lunch_end,
        v_is_working,
        v_has_schedule
    FROM public.barber_schedules bs
    WHERE bs.barber_id = p_barber_id
      AND (
        bs.day_of_week::text = v_dow::text
        OR lower(bs.day_of_week::text) = CASE v_dow
            WHEN 0 THEN 'domingo'
            WHEN 1 THEN 'segunda'
            WHEN 2 THEN 'terca'
            WHEN 3 THEN 'quarta'
            WHEN 4 THEN 'quinta'
            WHEN 5 THEN 'sexta'
            WHEN 6 THEN 'sabado'
        END
      )
    ORDER BY bs.updated_at DESC NULLS LAST
    LIMIT 1;

    IF NOT FOUND OR v_has_schedule IS NOT TRUE THEN
        IF v_dow = 0 THEN
            v_start_time := '09:00'::time;
            v_end_time := '12:30'::time;
            v_is_working := true;
        ELSIF v_dow = 1 THEN
            v_is_working := false;
        ELSE
            v_start_time := '09:00'::time;
            v_end_time := '20:30'::time;
            v_is_working := true;
        END IF;
    END IF;

    -- Normalização de abertura às 09:00 aos sábados e dias úteis (consistente com chatbot_get_available_slots)
    IF v_dow <> 1 AND v_start_time = '09:15:00'::time THEN
        v_start_time := '09:00'::time;
    END IF;

    IF v_is_working = false OR v_start_time IS NULL OR v_end_time IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Não haverá expediente nesta data.',
            'code', 'BLOCKED'
        );
    END IF;

    v_req_start_min := (EXTRACT(EPOCH FROM p_time) / 60)::integer;
    v_req_end_min := v_req_start_min + v_total_duration;

    IF p_time < v_start_time
       OR v_req_end_min > (EXTRACT(EPOCH FROM v_end_time) / 60)::integer
    THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário não comporta a duração total dos serviços antes do fechamento.',
            'code', 'SLOT_TAKEN'
        );
    END IF;

    v_estimated_end := (TIME '00:00' + make_interval(mins => LEAST(v_req_end_min, 1439)));

    IF v_lunch_start IS NOT NULL AND v_lunch_end IS NOT NULL
       AND p_time < v_lunch_end AND v_estimated_end > v_lunch_start THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário coincide com a pausa do profissional.',
            'code', 'SLOT_TAKEN'
        );
    END IF;

    -- Exceções parciais de horário (compatível com is_blocked e is_available)
    IF EXISTS (
        SELECT 1 FROM public.barber_exceptions e
        WHERE (e.barber_id = p_barber_id OR e.barber_id IS NULL)
          AND e.exception_date = p_date
          AND e.is_available IS DISTINCT FROM true
          AND (
              COALESCE(e.is_blocked, false) = true
              OR e.is_available = false
              OR (e.is_blocked IS NULL AND e.is_available IS NULL)
          )
          AND (
              (e.start_time IS NULL AND e.end_time IS NULL)
              OR (p_time < e.end_time AND v_estimated_end > e.start_time)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário acabou de ser bloqueado na agenda do profissional.',
            'code', 'SLOT_TAKEN'
        );
    END IF;

    -- Verifica colisão atômica com agendamentos ativos/pendentes/pré-agendados (em minutos inteiros)
    SELECT EXISTS (
        SELECT 1 FROM public.appointments a
        WHERE a.barber_id = p_barber_id
          AND a.appointment_date = p_date
          AND a.appointment_time IS NOT NULL
          AND lower(COALESCE(a.status, '')) NOT IN (
              'cancelado', 'canceled', 'cancelled', 'no_show', 'faltou', 'rejeitado', 'rejected'
          )
          AND (
              (EXTRACT(EPOCH FROM a.appointment_time) / 60)::integer < v_req_end_min
              AND GREATEST(
                  COALESCE((EXTRACT(EPOCH FROM a.end_time) / 60)::integer, 0),
                  (EXTRACT(EPOCH FROM a.appointment_time) / 60)::integer
                    + COALESCE(a.duration_minutes, 30)
                    + COALESCE(a.buffer_minutes, 0)
              ) > v_req_start_min
          )
    ) INTO v_has_conflict;

    IF v_has_conflict THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário acabou de ser preenchido.',
            'code', 'SLOT_TAKEN'
        );
    END IF;

    -- Upsert do cliente mantendo clean_phone sincronizado para o índice
    INSERT INTO public.clients (name, phone, clean_phone, updated_at)
    VALUES (trim(p_client_name), v_clean_phone, v_clean_phone, now())
    ON CONFLICT (phone) DO UPDATE
    SET name = EXCLUDED.name,
        clean_phone = COALESCE(NULLIF(EXCLUDED.clean_phone, ''), public.clients.clean_phone),
        updated_at = now()
    RETURNING id INTO v_client_id;

    v_current_start := p_time;

    FOREACH v_service_elem IN ARRAY v_target_service_ids LOOP
        SELECT
            COALESCE(bs.custom_duration, bs.custom_duration_minutes, s.default_duration_minutes, s.duration_minutes, 30),
            COALESCE(bs.custom_price, s.price, 0.00),
            COALESCE(s.name, 'Serviço')
        INTO
            v_item_duration,
            v_item_price,
            v_item_name
        FROM public.services s
        LEFT JOIN public.barber_services bs
          ON bs.service_id = s.id
         AND bs.barber_id = p_barber_id
         AND bs.is_active IS NOT FALSE
        WHERE s.id = v_service_elem;

        v_item_duration := COALESCE(v_item_duration, 30);
        v_item_price := COALESCE(v_item_price, 0.00);
        v_item_name := COALESCE(v_item_name, 'Serviço');
        v_item_end := (TIME '00:00' + make_interval(mins => LEAST(((EXTRACT(EPOCH FROM v_current_start) / 60)::integer + v_item_duration), 1439)));

        INSERT INTO public.appointments (
            barber_id,
            service_id,
            service,
            client_id,
            client_name,
            client_phone,
            clean_phone,
            appointment_date,
            appointment_time,
            start_time,
            end_time,
            duration_minutes,
            buffer_minutes,
            status,
            payment_status,
            price,
            total_price,
            notes,
            source,
            created_at,
            updated_at
        ) VALUES (
            p_barber_id,
            v_service_elem,
            v_item_name,
            v_client_id,
            trim(p_client_name),
            v_clean_phone,
            v_clean_phone,
            p_date,
            v_current_start,
            v_current_start,
            v_item_end,
            v_item_duration,
            COALESCE(p_buffer_minutes, 0),
            'confirmado',
            'pendente',
            v_item_price,
            v_item_price,
            COALESCE(p_notes, 'Agendamento via Chatbot'),
            'chatbot',
            now(),
            now()
        ) RETURNING id INTO v_new_id;

        v_created_ids := array_append(v_created_ids, v_new_id);
        v_current_start := v_item_end;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'appointment_id', v_created_ids[1],
        'appointment_ids', v_created_ids,
        'client_id', v_client_id,
        'date', p_date,
        'start_time', to_char(p_time, 'HH24:MI'),
        'end_time', to_char(v_estimated_end, 'HH24:MI'),
        'total_duration', v_total_duration,
        'total_price', v_total_price
    );
EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
        'success', false,
        'error', 'Esse horário acabou de ser preenchido.',
        'code', 'SLOT_TAKEN'
    );
WHEN OTHERS THEN
    RETURN jsonb_build_object(
        'success', false,
        'error', SQLERRM,
        'code', SQLSTATE
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.chatbot_get_available_slots(uuid, date, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.chatbot_create_appointment(text, text, uuid, uuid, uuid[], date, time, integer, integer, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
