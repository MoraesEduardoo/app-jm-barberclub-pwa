-- =============================================================================
-- 32_security_rls_and_rpc_hardening.sql
-- Pacote S1 de Segurança (AppSec):
--   1. Habilita RLS e políticas restritivas nas 6 tabelas ainda descobertas
--      (commission_payouts, barber_recovery_codes, security_audit_logs,
--       appointment_convenience_items, haircut_gallery, client_feedbacks).
--   2. Revoga acesso amplo de `anon` em chat_sessions e chat_messages.
--   3. Protege colunas sensíveis de `public.barbers` (password_hash, pix_key,
--      phone, commission_percent, permissions) via privilégio por coluna + view
--      pública `public.public_barbers` e garante coluna `is_owner`.
--   4. Revoga EXECUTE de PUBLIC/anon/authenticated nas RPCs administrativas
--      (`get_barber_by_phone`, `register_payment_atomic`,
--       `save_barber_schedule_batch`), restringindo-as a `service_role`.
--   5. Fecha escrita permissiva em `public.barbershop_status` (somente leitura
--      pública; escrita exclusivamente via Server Action com `service_role`).
--   6. Alinha schema de `public.security_audit_logs` com `logSecurityEvent()`
--      e adiciona `expires_at` em `public.barber_recovery_codes`.
--
-- Regras preservadas: 100% idempotente, ZERO `unaccent`, sem alterar permuta,
-- sábado às 09:00, comissões ou bloqueios.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Alinhamento de schema: `security_audit_logs` e `barber_recovery_codes`
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.security_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.security_audit_logs
      ADD COLUMN IF NOT EXISTS action TEXT;
    ALTER TABLE public.security_audit_logs
      ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE public.security_audit_logs
      ALTER COLUMN event_type SET DEFAULT 'SECURITY_EVENT';
    ALTER TABLE public.security_audit_logs
      ALTER COLUMN event_type DROP NOT NULL;
  END IF;

  IF to_regclass('public.barber_recovery_codes') IS NOT NULL THEN
    ALTER TABLE public.barber_recovery_codes
      ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. RLS restritivo nas 6 tabelas descobertas (service_role only nas sensíveis)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_private_tables TEXT[] := ARRAY[
    'commission_payouts',
    'barber_recovery_codes',
    'security_audit_logs',
    'appointment_convenience_items',
    'client_feedbacks'
  ];
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY v_private_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', v_tbl);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', v_tbl);
    END IF;
  END LOOP;
END $$;

-- Vitrine pública `haircut_gallery`: leitura pública apenas de itens ativos; escrita somente service_role
DO $$
BEGIN
  IF to_regclass('public.haircut_gallery') IS NOT NULL THEN
    ALTER TABLE public.haircut_gallery ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.haircut_gallery FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.haircut_gallery TO anon, authenticated;
    GRANT ALL ON TABLE public.haircut_gallery TO service_role;

    DROP POLICY IF EXISTS "Allow public read haircut_gallery" ON public.haircut_gallery;
    DROP POLICY IF EXISTS "Allow public read active haircut_gallery" ON public.haircut_gallery;

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'haircut_gallery'
        AND column_name = 'is_active'
    ) THEN
      CREATE POLICY "Allow public read active haircut_gallery"
        ON public.haircut_gallery
        FOR SELECT
        TO anon, authenticated
        USING (COALESCE(is_active, true) = true);
    ELSE
      CREATE POLICY "Allow public read active haircut_gallery"
        ON public.haircut_gallery
        FOR SELECT
        TO anon, authenticated
        USING (true);
    END IF;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Revogar acesso amplo de `anon` em `chat_sessions` e `chat_messages`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_chat_tables TEXT[] := ARRAY['chat_sessions', 'chat_messages'];
  v_tbl TEXT;
  v_pol RECORD;
BEGIN
  FOREACH v_tbl IN ARRAY v_chat_tables LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);

      FOR v_pol IN
        SELECT policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = v_tbl
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_pol.policyname, v_tbl);
      END LOOP;

      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', v_tbl);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', v_tbl);
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Proteger colunas sensíveis de `public.barbers` e adicionar `is_owner`
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_safe_cols TEXT;
BEGIN
  IF to_regclass('public.barbers') IS NOT NULL THEN
    ALTER TABLE public.barbers ENABLE ROW LEVEL SECURITY;

    ALTER TABLE public.barbers
      ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT false;

    -- Marca administradores atuais como proprietários protegidos
    UPDATE public.barbers
    SET is_owner = true
    WHERE role = 'admin'
      AND is_owner = false;

    -- Revoga acesso amplo de tabela para anon e libera SELECT apenas nas colunas públicas seguras
    REVOKE ALL ON TABLE public.barbers FROM PUBLIC, anon;
    GRANT ALL ON TABLE public.barbers TO service_role;

    SELECT string_agg(quote_ident(column_name), ', ')
    INTO v_safe_cols
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'barbers'
      AND column_name IN (
        'id',
        'name',
        'avatar_url',
        'photo_url',
        'image_url',
        'active',
        'is_active',
        'display_order',
        'role'
      );

    IF v_safe_cols IS NOT NULL THEN
      EXECUTE format('GRANT SELECT (%s) ON TABLE public.barbers TO anon', v_safe_cols);
    END IF;
  END IF;
END $$;

-- View pública limpa para catálogo (nunca inclui password_hash, pix_key, phone ou commission_percent)
CREATE OR REPLACE VIEW public.public_barbers AS
SELECT
  id,
  name,
  avatar_url,
  active
FROM public.barbers
WHERE active = true;

REVOKE ALL ON public.public_barbers FROM PUBLIC;
GRANT SELECT ON public.public_barbers TO anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Revogar EXECUTE de PUBLIC/anon/authenticated nas RPCs administrativas
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn RECORD;
BEGIN
  FOR v_fn IN
    SELECT
      p.proname,
      pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'get_barber_by_phone',
        'register_payment_atomic',
        'save_barber_schedule_batch'
      )
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated',
      v_fn.proname,
      v_fn.args
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION public.%I(%s) TO service_role',
      v_fn.proname,
      v_fn.args
    );
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Endurecer escrita em `public.barbershop_status`
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.barbershop_status') IS NOT NULL THEN
    ALTER TABLE public.barbershop_status ENABLE ROW LEVEL SECURITY;

    DROP POLICY IF EXISTS "barbershop_status_authenticated_write" ON public.barbershop_status;
    DROP POLICY IF EXISTS "barbershop_status_public_read" ON public.barbershop_status;

    CREATE POLICY "barbershop_status_public_read"
      ON public.barbershop_status
      FOR SELECT
      TO anon, authenticated
      USING (true);

    REVOKE INSERT, UPDATE, DELETE ON TABLE public.barbershop_status FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.barbershop_status TO anon, authenticated;
    GRANT ALL ON TABLE public.barbershop_status TO service_role;
  END IF;
END $$;
