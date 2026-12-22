-- ============================================================================
-- Migration 38: Custo de Compra, Beneficiario de Lucro e Chave PIX da Loja
-- ============================================================================
-- ISOLAMENTO TOTAL:
-- - Opera exclusivamente nas tabelas isoladas da loja de camisas
--   (`public.store_jerseys` e `public.store_settings`).
-- - ZERO vinculo com comissoes de servicos, repasses ou caixa de cortes/barba.
-- - Por padrao (`profit_beneficiary_barber_id IS NULL`), o lucro pertence
--   exclusivamente ao Chefe (Matheus), podendo ser atribuido opcionalmente a
--   outro barbeiro cadastrado em `public.barbers`.
-- - 100% idempotente.
-- ============================================================================

-- 1. Novas colunas em public.store_jerseys
ALTER TABLE public.store_jerseys
  ADD COLUMN IF NOT EXISTS cost_price numeric(10, 2),
  ADD COLUMN IF NOT EXISTS profit_beneficiary_barber_id uuid REFERENCES public.barbers(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'store_jerseys_cost_price_non_negative'
      AND conrelid = 'public.store_jerseys'::regclass
  ) THEN
    ALTER TABLE public.store_jerseys
      ADD CONSTRAINT store_jerseys_cost_price_non_negative
      CHECK (cost_price IS NULL OR cost_price >= 0);
  END IF;
END;
$$;

-- Backfill do custo padrao (R$ 25,00) para camisas da Linha Basica ainda sem custo
UPDATE public.store_jerseys
SET cost_price = 25.00
WHERE line = 'basic'
  AND cost_price IS NULL;

CREATE INDEX IF NOT EXISTS idx_store_jerseys_beneficiary
  ON public.store_jerseys (profit_beneficiary_barber_id)
  WHERE profit_beneficiary_barber_id IS NOT NULL;

COMMENT ON COLUMN public.store_jerseys.cost_price IS
  'Valor de compra/custo unitario da camisa em reais (padrao R$ 25,00 para Linha Basica; editavel pelo Chefe).';

COMMENT ON COLUMN public.store_jerseys.profit_beneficiary_barber_id IS
  'Beneficiario opcional do lucro desta camisa (NULL = Chefe por padrao; 100% isolado das comissoes de servicos da barbearia).';

-- 2. Configuracao singleton da loja de camisas (chave PIX editavel pelo Chefe)
CREATE TABLE IF NOT EXISTS public.store_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  pix_key text NOT NULL DEFAULT '83996646306',
  pix_merchant_name text NOT NULL DEFAULT 'JM BARBERCLUB',
  pix_merchant_city text NOT NULL DEFAULT 'CAMPINA GRANDE',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.store_settings (id, pix_key, pix_merchant_name, pix_merchant_city)
VALUES (1, '83996646306', 'JM BARBERCLUB', 'CAMPINA GRANDE')
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.touch_store_settings_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_store_settings_updated_at ON public.store_settings;
CREATE TRIGGER trg_store_settings_updated_at
  BEFORE UPDATE ON public.store_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_store_settings_updated_at();

-- 3. RLS em public.store_settings: leitura publica da chave PIX da loja; escrita apenas via service_role
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_settings_public_read ON public.store_settings;
CREATE POLICY store_settings_public_read
  ON public.store_settings
  FOR SELECT
  TO anon, authenticated
  USING (id = 1);

DROP POLICY IF EXISTS store_settings_service_all ON public.store_settings;
CREATE POLICY store_settings_service_all
  ON public.store_settings
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

GRANT SELECT ON public.store_settings TO anon, authenticated;
GRANT ALL ON public.store_settings TO service_role;

-- 4. Publicacao Realtime para sincronizar atualizacoes de chave PIX com a loja em tempo real
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'store_settings'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.store_settings;
    END IF;
  END IF;
END;
$$;
