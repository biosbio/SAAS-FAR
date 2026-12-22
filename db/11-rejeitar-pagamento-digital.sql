-- =============================================================================
-- SAAS-FAR — 11. Rejeitar pagamento digital «por validar» (2026-12-19)
-- Decisão do dono: rejeitar só por outro utilizador com payments.validate,
-- motivo obrigatório; dívida mantém-se; venda com cliente vira fiado;
-- venda sem cliente fica valor por cobrar/perda sinalizado.
-- Para bases já criadas; bases novas já trazem isto no 01-schema.sql.
-- Idempotente: correr outra vez não faz mal.
-- =============================================================================

-- 1) Quem rejeitou, quando e porquê — nas duas tabelas de pagamentos.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS rejected_by uuid,
  ADD COLUMN IF NOT EXISTS rejected_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS rejected_by uuid,
  ADD COLUMN IF NOT EXISTS rejected_at timestamptz,
  ADD COLUMN IF NOT EXISTS rejection_reason text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'payments_rejected_by_fk') THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_rejected_by_fk
      FOREIGN KEY (tenant_id, rejected_by) REFERENCES users (tenant_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'customer_payments_rejected_by_fk') THEN
    ALTER TABLE customer_payments
      ADD CONSTRAINT customer_payments_rejected_by_fk
      FOREIGN KEY (tenant_id, rejected_by) REFERENCES users (tenant_id, id);
  END IF;

  -- Estado coerente: rejeitado exige autor/data/motivo e nunca tem
  -- confirmação; confirmado/pendente nunca tem rejeição.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'payments_rejection_chk') THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_rejection_chk CHECK (
        (status = 'rejected'
          AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
          AND rejection_reason IS NOT NULL
          AND length(btrim(rejection_reason)) >= 5
          AND confirmed_by IS NULL AND confirmed_at IS NULL)
        OR (status <> 'rejected'
          AND rejected_by IS NULL AND rejected_at IS NULL
          AND rejection_reason IS NULL)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'customer_payments_rejection_chk') THEN
    ALTER TABLE customer_payments
      ADD CONSTRAINT customer_payments_rejection_chk CHECK (
        (status = 'rejected'
          AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
          AND rejection_reason IS NOT NULL
          AND length(btrim(rejection_reason)) >= 5
          AND confirmed_by IS NULL AND confirmed_at IS NULL)
        OR (status <> 'rejected'
          AND rejected_by IS NULL AND rejected_at IS NULL
          AND rejection_reason IS NULL)
      );
  END IF;
END $$;

-- 2) Pagamentos de venda: imutáveis exceto pending -> confirmed/rejected
--    com autor/data (e motivo na rejeição). Valor/método/referência nunca
--    mudam — a referência rejeitada continua queimada.
CREATE OR REPLACE FUNCTION app.payments_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pagamentos não podem ser apagados.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'pending'
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
     AND NEW.sale_id IS NOT DISTINCT FROM OLD.sale_id
     AND NEW.method IS NOT DISTINCT FROM OLD.method
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.reference IS NOT DISTINCT FROM OLD.reference
     AND NEW.approval_code IS NOT DISTINCT FROM OLD.approval_code
     AND NEW.card_type IS NOT DISTINCT FROM OLD.card_type
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND ((NEW.status = 'confirmed'
           AND NEW.confirmed_by IS NOT NULL AND NEW.confirmed_at IS NOT NULL
           AND NEW.rejected_by IS NULL AND NEW.rejected_at IS NULL
           AND NEW.rejection_reason IS NULL)
          OR (NEW.status = 'rejected'
           AND NEW.rejected_by IS NOT NULL AND NEW.rejected_at IS NOT NULL
           AND NEW.rejection_reason IS NOT NULL
           AND length(btrim(NEW.rejection_reason)) >= 5
           AND NEW.confirmed_by IS NULL AND NEW.confirmed_at IS NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Pagamentos são imutáveis (só a validação/rejeição pending pode mudar).'
    USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS payments_immutable ON payments;
CREATE TRIGGER payments_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION app.payments_guard();

-- 3) Pagamentos de dívida: mesma imutabilidade (antes só a app travava).
CREATE OR REPLACE FUNCTION app.customer_payments_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pagamentos de dívida não podem ser apagados.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'pending'
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
     AND NEW.customer_id IS NOT DISTINCT FROM OLD.customer_id
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.method IS NOT DISTINCT FROM OLD.method
     AND NEW.reference IS NOT DISTINCT FROM OLD.reference
     AND NEW.received_by IS NOT DISTINCT FROM OLD.received_by
     AND NEW.cash_session_id IS NOT DISTINCT FROM OLD.cash_session_id
     AND NEW.notes IS NOT DISTINCT FROM OLD.notes
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND ((NEW.status = 'confirmed'
           AND NEW.confirmed_by IS NOT NULL AND NEW.confirmed_at IS NOT NULL
           AND NEW.rejected_by IS NULL AND NEW.rejected_at IS NULL
           AND NEW.rejection_reason IS NULL)
          OR (NEW.status = 'rejected'
           AND NEW.rejected_by IS NOT NULL AND NEW.rejected_at IS NOT NULL
           AND NEW.rejection_reason IS NOT NULL
           AND length(btrim(NEW.rejection_reason)) >= 5
           AND NEW.confirmed_by IS NULL AND NEW.confirmed_at IS NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Pagamentos de dívida são imutáveis (só a validação/rejeição pending pode mudar).'
    USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS customer_payments_immutable ON customer_payments;
CREATE TRIGGER customer_payments_immutable
  BEFORE UPDATE OR DELETE ON customer_payments
  FOR EACH ROW EXECUTE FUNCTION app.customer_payments_guard();

-- 4) Valores por cobrar/perda (rejeitados de venda sem cliente) são
--    derivados de payments+sales; índice parcial para a lista do admin.
CREATE INDEX IF NOT EXISTS payments_rejected
  ON payments (tenant_id, rejected_at) WHERE status = 'rejected';
