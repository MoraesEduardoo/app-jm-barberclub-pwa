-- =============================================================================
-- 31_harden_blocked_dates_and_overrides.sql
-- Blindagem completa de Bloqueios, Folgas e Feriados entre Painel e Chatbot
--
-- Garantias:
-- 1. 100% idempotente e segura para `supabase db push`.
-- 2. 100% livre de `unaccent`.
-- 3. Garante leitura pública (RLS SELECT + GRANT SELECT) nas tabelas de bloqueio
--    (`blocked_dates`, `barber_leaves`, `barber_exceptions`, `barber_schedule_overrides`).
-- 4. Inclui `barber_schedule_overrides` (`is_day_off`, `is_working`, `closed`)
--    nas RPCs `chatbot_get_available_slots` e `chatbot_create_appointment`.
-- 5. Permite bloqueios globais (`barber_id IS NULL`) em `barber_exceptions`.
-- 6. Preserva 100% das regras de permuta, abertura às 09:00 aos sábados e SLOT_TAKEN.
-- =============================================================================

-- 1. Permite bloqueios globais (feriados para toda a barbearia) em barber_exceptions
ALTER TABLE public.barber_exceptions
  ALTER COLUMN barber_id DROP NOT NULL;

-- 2. Garante existência idempotente de public.barber_schedule_overrides e colunas usadas
CREATE TABLE IF NOT EXISTS public.barber_schedule_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barber_id UUID REFERENCES public.barbers(id) ON DELETE CASCADE,
  override_date DATE NOT NULL,
  is_day_off BOOLEAN NOT NULL DEFAULT true,
  is_working BOOLEAN DEFAULT false,
  closed BOOLEAN DEFAULT true,
  start_time TIME,
  end_time TIME,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.barber_schedule_overrides
  ADD COLUMN IF NOT EXISTS is_day_off BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_working BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS closed BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS start_time TIME,
  ADD COLUMN IF NOT EXISTS end_time TIME,
  ADD COLUMN IF NOT EXISTS reason TEXT;

CREATE INDEX IF NOT EXISTS idx_barber_schedule_overrides_date_barber
  ON public.barber_schedule_overrides (override_date, barber_id);

-- 3. Políticas RLS de leitura pública e GRANT SELECT para o Chatbot (anon/authenticated/service_role)
ALTER TABLE public.blocked_dates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barber_leaves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barber_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barber_schedule_overrides ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "Allow public read blocked_dates"
    ON public.blocked_dates FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Allow public read barber_leaves"
    ON public.barber_leaves FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Allow public read barber_exceptions"
    ON public.barber_exceptions FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "Allow public read barber_schedule_overrides"
    ON public.barber_schedule_overrides FOR SELECT USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

GRANT SELECT ON public.blocked_dates TO anon, authenticated, service_role;
GRANT SELECT ON public.barber_leaves TO anon, authenticated, service_role;
GRANT SELECT ON public.barber_exceptions TO anon, authenticated, service_role;
GRANT SELECT ON public.barber_schedule_overrides TO anon, authenticated, service_role;

-- 4. Atualização de chatbot_get_available_slots incluindo barber_schedule_overrides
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

    IF p_date IS NULL OR p_date < v_today_fortaleza THEN
        RETURN;
    END IF;

    -- 1. Verifica bloqueios de dia inteiro (blocked_dates, barber_leaves, barber_exceptions e barber_schedule_overrides)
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
    ) OR EXISTS (
        SELECT 1 FROM public.barber_schedule_overrides o
        WHERE (o.barber_id = p_barber_id OR o.barber_id IS NULL)
          AND o.override_date = p_date
          AND o.start_time IS NULL
          AND o.end_time IS NULL
          AND (
              COALESCE(o.is_day_off, false) = true
              OR o.is_working = false
              OR COALESCE(o.closed, false) = true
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

    IF NOT FOUND OR v_has_schedule IS NOT TRUE THEN
        IF v_dow = 0 THEN
            v_start_time := '09:00'::time;
            v_end_time := '12:30'::time;
            v_is_working := true;
        ELSIF v_dow = 1 THEN
            RETURN;
        ELSE
            v_start_time := '09:00'::time;
            v_end_time := '20:30'::time;
            v_is_working := true;
        END IF;
    END IF;

    IF v_dow <> 1 AND v_start_time = '09:15:00'::time THEN
        v_start_time := '09:00'::time;
    END IF;

    IF v_is_working = false OR v_start_time IS NULL OR v_end_time IS NULL OR v_start_time >= v_end_time THEN
        RETURN;
    END IF;

    -- 3. Duração do serviço solicitado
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

    -- 4. Geração set-based da grade de 10 em 10 minutos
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
        SELECT e.start_time, e.end_time
        FROM public.barber_exceptions e
        WHERE (e.barber_id = p_barber_id OR e.barber_id IS NULL)
          AND e.exception_date = p_date
          AND e.is_available IS DISTINCT FROM true
          AND (
              COALESCE(e.is_blocked, false) = true
              OR e.is_available = false
              OR (e.is_blocked IS NULL AND e.is_available IS NULL)
          )
        UNION ALL
        SELECT o.start_time, o.end_time
        FROM public.barber_schedule_overrides o
        WHERE (o.barber_id = p_barber_id OR o.barber_id IS NULL)
          AND o.override_date = p_date
          AND (
              COALESCE(o.is_day_off, false) = true
              OR o.is_working = false
              OR COALESCE(o.closed, false) = true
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

-- 5. Atualização de chatbot_create_appointment incluindo barber_schedule_overrides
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

    PERFORM pg_advisory_xact_lock(hashtext(p_barber_id::text || ':' || p_date::text));

    v_now_fortaleza := timezone('America/Fortaleza', now());
    IF p_date < v_now_fortaleza::date OR (p_date = v_now_fortaleza::date AND p_time <= v_now_fortaleza::time) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário já passou.',
            'code', 'IN_PAST'
        );
    END IF;

    -- Verifica bloqueios e folgas de dia inteiro (todas as tabelas de bloqueio)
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
    ) OR EXISTS (
        SELECT 1 FROM public.barber_schedule_overrides o
        WHERE (o.barber_id = p_barber_id OR o.barber_id IS NULL)
          AND o.override_date = p_date
          AND o.start_time IS NULL
          AND o.end_time IS NULL
          AND (
              COALESCE(o.is_day_off, false) = true
              OR o.is_working = false
              OR COALESCE(o.closed, false) = true
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Não haverá expediente nesta data.',
            'code', 'BLOCKED'
        );
    END IF;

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

    -- Exceções parciais de horário (barber_exceptions + barber_schedule_overrides)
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
    ) OR EXISTS (
        SELECT 1 FROM public.barber_schedule_overrides o
        WHERE (o.barber_id = p_barber_id OR o.barber_id IS NULL)
          AND o.override_date = p_date
          AND (
              COALESCE(o.is_day_off, false) = true
              OR o.is_working = false
              OR COALESCE(o.closed, false) = true
          )
          AND (
              (o.start_time IS NULL AND o.end_time IS NULL)
              OR (p_time < o.end_time AND v_estimated_end > o.start_time)
          )
    ) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Esse horário acabou de ser bloqueado na agenda do profissional.',
            'code', 'SLOT_TAKEN'
        );
    END IF;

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
