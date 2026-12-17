-- ============================================================================
-- Migration 36: Alinhamento da RPC public.chatbot_get_available_slots
-- Objetivo: Garantir que a RPC de disponibilidade (caso alguma migration antiga
--           de 20261127 tenha sobrescrito a migration 31) respeite:
--           1) has_lunch_break IS FALSE (nunca bloquear pausa desativada)
--           2) Ordem correta de duracao: custom_duration -> custom_duration_minutes
--              -> default_duration_minutes -> duration_minutes -> 30
--           3) Normalizacao de abertura 09:15 -> 09:00 (inclusive sabados)
--           4) Bloqueios de barber_schedule_overrides, barber_exceptions,
--              barber_leaves e blocked_dates
--           5) Calculo sem dupla contagem de buffer sobre end_time
--           6) Fuso America/Fortaleza (timestamp sem deslocamento UTC)
-- Idempotente. Preserva a assinatura (uuid, date, uuid DEFAULT NULL).
-- ============================================================================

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

    -- 1. Bloqueios de dia inteiro (blocked_dates, barber_leaves, barber_exceptions e barber_schedule_overrides)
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

    -- 2. Dia da semana (0=Domingo, 1=Segunda, ..., 6=Sabado)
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
        OR lower(bs.day_of_week::text) IN (
            CASE v_dow
                WHEN 0 THEN 'domingo'
                WHEN 1 THEN 'segunda'
                WHEN 2 THEN 'terca'
                WHEN 3 THEN 'quarta'
                WHEN 4 THEN 'quinta'
                WHEN 5 THEN 'sexta'
                WHEN 6 THEN 'sabado'
            END,
            CASE v_dow
                WHEN 2 THEN 'terça'
                WHEN 6 THEN 'sábado'
                ELSE ''
            END
        )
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

    -- Normalizacao oficial de abertura (09:00 inclusive aos sabados)
    IF v_dow <> 1 AND v_start_time = '09:15:00'::time THEN
        v_start_time := '09:00'::time;
    END IF;

    IF v_is_working = false OR v_start_time IS NULL OR v_end_time IS NULL OR v_start_time >= v_end_time THEN
        RETURN;
    END IF;

    -- 3. Duracao do servico solicitado (prioriza custom_duration e default_duration_minutes)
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

    -- 4. Geracao set-based da grade de 10 em 10 minutos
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
        WHERE a.appointment_date = p_date
          AND a.appointment_time IS NOT NULL
          AND (
              a.barber_id = p_barber_id
              OR (
                  a.barber_id IS NULL
                  AND lower(COALESCE(a.status, '')) IN ('bloqueado', 'blocked', 'folga')
              )
          )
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

GRANT EXECUTE ON FUNCTION public.chatbot_get_available_slots(uuid, date, uuid) TO anon, authenticated, service_role;
