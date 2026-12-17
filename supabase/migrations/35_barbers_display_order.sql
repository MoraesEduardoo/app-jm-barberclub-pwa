-- =============================================================================
-- 35_barbers_display_order.sql
-- Ordem de exibição configurável dos profissionais (exibição no Chatbot e Painel)
-- Idempotente e compatível com PostgreSQL/Supabase padrão.
-- =============================================================================

ALTER TABLE public.barbers
  ADD COLUMN IF NOT EXISTS display_order INTEGER;

-- Preenche ordem inicial apenas para registros sem display_order definido
-- (Chefe/Admin primeiro, depois por data de criação e nome)
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      ORDER BY
        CASE WHEN role = 'admin' THEN 0 ELSE 1 END ASC,
        created_at ASC NULLS LAST,
        name ASC
    ) AS rn
  FROM public.barbers
  WHERE display_order IS NULL
),
base_offset AS (
  SELECT COALESCE(MAX(display_order), 0) AS max_ord
  FROM public.barbers
  WHERE display_order IS NOT NULL
)
UPDATE public.barbers b
SET display_order = r.rn + bo.max_ord
FROM ranked r
CROSS JOIN base_offset bo
WHERE b.id = r.id
  AND b.display_order IS NULL;

ALTER TABLE public.barbers
  ALTER COLUMN display_order SET DEFAULT 999;

CREATE INDEX IF NOT EXISTS idx_barbers_display_order
  ON public.barbers (display_order ASC NULLS LAST, name ASC);

-- Atualiza a view pública segura (caso exista) para incluir display_order sem expor dados sensíveis
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.views
    WHERE table_schema = 'public'
      AND table_name = 'public_barbers'
  ) THEN
    EXECUTE '
      CREATE OR REPLACE VIEW public.public_barbers AS
      SELECT
        id,
        name,
        avatar_url,
        active,
        display_order
      FROM public.barbers
      WHERE active = true
    ';
    EXECUTE 'REVOKE ALL ON public.public_barbers FROM PUBLIC';
    EXECUTE 'GRANT SELECT ON public.public_barbers TO anon, authenticated, service_role';
  END IF;
END $$;
