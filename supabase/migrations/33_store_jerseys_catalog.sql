-- ============================================================================
-- Migration 33: Catálogo Isolado de Camisas da Loja (jm-barberclub-store)
-- ============================================================================
-- ISOLAMENTO TOTAL:
-- Esta tabela pertence exclusivamente à loja de camisas (jm-barberclub-store).
-- NÃO possui relação com `appointments`, `commission_payouts`, `barbers`,
-- `services`, `products` ou qualquer cálculo financeiro/comissão de barbeiros.
-- ZERO uso de `unaccent`. 100% idempotente.
-- ============================================================================

-- 1. Tabela dedicada ao catálogo de camisas
CREATE TABLE IF NOT EXISTS public.store_jerseys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  club text NOT NULL DEFAULT '',
  league text NOT NULL DEFAULT '',
  line text NOT NULL DEFAULT 'premium' CHECK (line IN ('premium', 'basic')),
  price numeric(10, 2) NOT NULL CHECK (price >= 0),
  pix_discount_percent numeric(5, 2) NOT NULL DEFAULT 5.00 CHECK (pix_discount_percent >= 0 AND pix_discount_percent <= 100),
  description text,
  sizes text[] NOT NULL DEFAULT ARRAY['P', 'M', 'G', 'GG']::text[],
  stock_quantity integer CHECK (stock_quantity IS NULL OR stock_quantity >= 0),
  image_path text,
  image_url text,
  is_active boolean NOT NULL DEFAULT true,
  display_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Índices para consumo rápido pela loja (camisas ativas ordenadas) e filtros do painel
CREATE INDEX IF NOT EXISTS idx_store_jerseys_active_order
  ON public.store_jerseys (is_active, display_order ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_store_jerseys_line_order
  ON public.store_jerseys (line, display_order ASC, created_at DESC);

-- 3. Trigger de atualização automática de updated_at
CREATE OR REPLACE FUNCTION public.touch_store_jerseys_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_store_jerseys_updated_at ON public.store_jerseys;
CREATE TRIGGER trg_store_jerseys_updated_at
  BEFORE UPDATE ON public.store_jerseys
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_store_jerseys_updated_at();

-- 4. Row Level Security (RLS): leitura pública SOMENTE de camisas ativas; escrita SOMENTE via service_role
ALTER TABLE public.store_jerseys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_jerseys_public_read ON public.store_jerseys;
CREATE POLICY store_jerseys_public_read
  ON public.store_jerseys
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS store_jerseys_service_all ON public.store_jerseys;
CREATE POLICY store_jerseys_service_all
  ON public.store_jerseys
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

GRANT SELECT ON public.store_jerseys TO anon, authenticated;
GRANT ALL ON public.store_jerseys TO service_role;

-- 5. Bucket público dedicado no Supabase Storage para fotos das camisas
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'store-jerseys',
  'store-jerseys',
  true,
  3145728,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS store_jerseys_storage_public_read ON storage.objects;
CREATE POLICY store_jerseys_storage_public_read
  ON storage.objects
  FOR SELECT
  TO anon, authenticated
  USING (bucket_id = 'store-jerseys');

-- 6. Publicação Realtime para sincronização em tempo real com jm-barberclub-store (idempotente)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'store_jerseys'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.store_jerseys;
    END IF;
  END IF;
END;
$$;
