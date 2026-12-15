-- ============================================================================
-- Migration 34: Estoque por tamanho (size_stock) no Catálogo de Camisas
-- ============================================================================
-- ISOLAMENTO TOTAL:
-- Altera exclusivamente `public.store_jerseys` (loja jm-barberclub-store).
-- ZERO relação com comissões, caixa, repasses ou relatórios de barbeiros.
-- ZERO uso de `unaccent`. 100% idempotente.
-- ============================================================================

ALTER TABLE public.store_jerseys
  ADD COLUMN IF NOT EXISTS size_stock jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'store_jerseys_size_stock_is_object'
      AND conrelid = 'public.store_jerseys'::regclass
  ) THEN
    ALTER TABLE public.store_jerseys
      ADD CONSTRAINT store_jerseys_size_stock_is_object
      CHECK (jsonb_typeof(size_stock) = 'object');
  END IF;
END;
$$;

COMMENT ON COLUMN public.store_jerseys.size_stock IS
  'Mapa opcional de estoque por tamanho (ex.: {"P": 2, "M": 0, "G": 4}), onde 0 indica tamanho esgotado na loja jm-barberclub-store.';
