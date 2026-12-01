-- =============================================================================
-- 30_atomic_save_barber_schedule_batch.sql
-- Etapa D: RPC Transacional Atômica para Salvamento Semanal de Expediente
--
-- Garantias:
-- 1. 100% idempotente e segura para `supabase db push`.
-- 2. 100% livre de `unaccent`.
-- 3. Salva os 7 dias da semana dentro de uma única transação PostgreSQL:
--    se qualquer dia falhar, toda a operação sofre rollback automático,
--    impedindo perda parcial de expediente.
-- 4. Preserva integralmente a normalização de abertura às 09:00 aos sábados
--    e dias úteis (evita resíduo 09:15) e limpa duplicatas numéricas/textuais.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.save_barber_schedule_batch(
  p_barber_id UUID,
  p_days JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_raw_day TEXT;
  v_day_num INTEGER;
  v_day_str TEXT;
  v_is_working BOOLEAN;
  v_has_lunch BOOLEAN;
  v_start_text TEXT;
  v_end_text TEXT;
  v_lunch_start_text TEXT;
  v_lunch_end_text TEXT;
  v_start_time TIME;
  v_end_time TIME;
  v_lunch_start TIME;
  v_lunch_end TIME;
  v_saved_count INTEGER := 0;
BEGIN
  IF p_barber_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'ID do barbeiro não fornecido.'
    );
  END IF;

  IF p_days IS NULL OR jsonb_typeof(p_days) <> 'array' OR jsonb_array_length(p_days) = 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'saved_count', 0
    );
  END IF;

  -- Lock transacional por barbeiro para evitar corrida entre dois salvamentos simultâneos
  PERFORM pg_advisory_xact_lock(hashtext('barber_schedules:' || p_barber_id::text));

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_days)
  LOOP
    v_raw_day := lower(trim(COALESCE(v_item->>'day_of_week', '')));

    v_day_num := CASE v_raw_day
      WHEN '0' THEN 0
      WHEN 'domingo' THEN 0
      WHEN '1' THEN 1
      WHEN 'segunda' THEN 1
      WHEN '2' THEN 2
      WHEN 'terca' THEN 2
      WHEN 'terça' THEN 2
      WHEN '3' THEN 3
      WHEN 'quarta' THEN 3
      WHEN '4' THEN 4
      WHEN 'quinta' THEN 4
      WHEN '5' THEN 5
      WHEN 'sexta' THEN 5
      WHEN '6' THEN 6
      WHEN 'sabado' THEN 6
      WHEN 'sábado' THEN 6
      ELSE NULL
    END;

    IF v_day_num IS NULL THEN
      RAISE EXCEPTION 'Dia da semana inválido no lote de expediente: %', v_raw_day;
    END IF;

    v_day_str := CASE v_day_num
      WHEN 0 THEN 'domingo'
      WHEN 1 THEN 'segunda'
      WHEN 2 THEN 'terca'
      WHEN 3 THEN 'quarta'
      WHEN 4 THEN 'quinta'
      WHEN 5 THEN 'sexta'
      WHEN 6 THEN 'sabado'
    END;

    v_is_working := COALESCE(
      (v_item->>'active')::boolean,
      (v_item->>'is_working_day')::boolean,
      (v_item->>'is_working')::boolean,
      true
    );

    v_has_lunch := COALESCE((v_item->>'has_lunch_break')::boolean, false);

    v_start_text := left(COALESCE(NULLIF(trim(v_item->>'start_time'), ''), '09:00'), 5);
    v_end_text := left(COALESCE(NULLIF(trim(v_item->>'end_time'), ''), '20:30'), 5);

    -- Normalização obrigatória: abertura às 09:00 aos sábados e dias úteis (elimina 09:15 legado)
    IF v_day_num <> 1 AND v_start_text = '09:15' THEN
      v_start_text := '09:00';
    END IF;

    v_start_time := (v_start_text || ':00')::time;
    v_end_time := (v_end_text || ':00')::time;

    IF v_has_lunch THEN
      v_lunch_start_text := left(COALESCE(
        NULLIF(trim(v_item->>'lunch_start'), ''),
        NULLIF(trim(v_item->>'break_start'), ''),
        '12:00'
      ), 5);
      v_lunch_end_text := left(COALESCE(
        NULLIF(trim(v_item->>'lunch_end'), ''),
        NULLIF(trim(v_item->>'break_end'), ''),
        '13:00'
      ), 5);
      v_lunch_start := (v_lunch_start_text || ':00')::time;
      v_lunch_end := (v_lunch_end_text || ':00')::time;
    ELSE
      v_lunch_start := NULL;
      v_lunch_end := NULL;
    END IF;

    -- 1. Limpa registros numéricos ou textuais anteriores daquele dia dentro da mesma transação
    DELETE FROM public.barber_schedules
    WHERE barber_id = p_barber_id
      AND (
        day_of_week::text = v_day_num::text
        OR lower(day_of_week::text) = v_day_str
      );

    -- 2. Insere o registro normalizado mantendo todas as colunas de compatibilidade sincronizadas
    INSERT INTO public.barber_schedules (
      barber_id,
      day_of_week,
      start_time,
      end_time,
      has_lunch_break,
      break_start,
      break_end,
      break_start_time,
      break_end_time,
      lunch_start,
      lunch_end,
      is_working,
      is_working_day,
      updated_at
    ) VALUES (
      p_barber_id,
      v_day_num,
      v_start_time,
      v_end_time,
      v_has_lunch,
      v_lunch_start,
      v_lunch_end,
      v_lunch_start,
      v_lunch_end,
      v_lunch_start,
      v_lunch_end,
      v_is_working,
      v_is_working,
      now()
    );

    v_saved_count := v_saved_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'saved_count', v_saved_count
  );
EXCEPTION WHEN OTHERS THEN
  -- Qualquer erro reverte automaticamente toda a transação (atomicidade total)
  RAISE;
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_barber_schedule_batch(UUID, JSONB) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
