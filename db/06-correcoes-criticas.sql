-- Correções críticas (2026-12-19) para bases já criadas.
-- Bases novas já trazem estas colunas no 01-schema.sql; correr isto outra
-- vez não faz mal (IF NOT EXISTS).

-- Limite de fiado por cliente (0 = sem fiado autorizado).
ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS credit_limit numeric(14,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customers_credit_limit_check'
  ) THEN
    ALTER TABLE customers
      ADD CONSTRAINT customers_credit_limit_check CHECK (credit_limit >= 0);
  END IF;
END $$;

-- Motivo do desconto registado na venda.
ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS discount_reason text;
