-- =============================================================================
-- SAAS-FAR — 09. Segunda ronda de correções de segurança (2026-12-19)
-- Área: produtos/vendas/caixa/fiado/pagamentos/clientes/exports.
-- Para bases já criadas; bases novas já trazem isto no 01-schema.sql.
-- Idempotente: correr outra vez não faz mal.
-- =============================================================================

-- 1) Pagamento digital de dívida por validar (só 'confirmed' baixa dívida).
ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS status app.payment_status NOT NULL DEFAULT 'confirmed';
ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS confirmed_by uuid;
ALTER TABLE customer_payments
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'customer_payments_pending_chk') THEN
    ALTER TABLE customer_payments
      ADD CONSTRAINT customer_payments_pending_chk CHECK (
        status <> 'pending'
        OR (confirmed_by IS NULL AND confirmed_at IS NULL)
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'customer_payments_confirmed_by_fk') THEN
    ALTER TABLE customer_payments
      ADD CONSTRAINT customer_payments_confirmed_by_fk
      FOREIGN KEY (tenant_id, confirmed_by) REFERENCES users (tenant_id, id);
  END IF;
END $$;

-- 2) Lançamentos compensatórios do saldo de fiado: anular fiado já pago
--    repõe o saldo a >= 0, nunca negativo reutilizável acima do limite.
CREATE TABLE IF NOT EXISTS customer_balance_adjustments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id     uuid NOT NULL,
  sale_id         uuid,
  kind            text NOT NULL
                  CHECK (kind IN ('void_credit_excess_refund',
                                  'legacy_negative_balance')),
  amount          numeric(14,2) NOT NULL CHECK (amount > 0),
  cash_session_id uuid,
  refund_method   app.payment_method,
  refund_reference text,
  reason          text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX IF NOT EXISTS customer_adjustments_customer
  ON customer_balance_adjustments (tenant_id, customer_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS customer_adjustments_sale_kind
  ON customer_balance_adjustments (tenant_id, sale_id, kind)
  WHERE sale_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_adjustments_legacy_once
  ON customer_balance_adjustments (tenant_id, customer_id, kind)
  WHERE kind = 'legacy_negative_balance';

-- 3) Caixa: por validar no fecho + contador de tentativas de fecho
--    gravado na mesma transação da recusa (sem oráculo em paralelo).
ALTER TABLE cash_sessions
  ADD COLUMN IF NOT EXISTS pending_validation jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS cash_close_attempts (
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  cash_session_id uuid NOT NULL,
  user_id         uuid NOT NULL,
  failures        integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  last_failed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, cash_session_id, user_id),
  FOREIGN KEY (tenant_id, cash_session_id)
    REFERENCES cash_sessions (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
);

-- 4) RLS das tabelas novas (03-rls.sql não as lista) + privilégios.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_balance_adjustments',
                           'cash_close_attempts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                    WHERE tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I FOR ALL
           USING (tenant_id = app.current_tenant())
           WITH CHECK (tenant_id = app.current_tenant())', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
      EXECUTE format(
        'GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_service', t);
    END IF;
  END LOOP;
END $$;

-- 5) Pagamentos de venda: imutáveis exceto a transição de validação
--    pending -> confirmed/rejected (valor/método/referência nunca mudam).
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
     AND NEW.status IN ('confirmed', 'rejected')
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
     AND (NEW.status <> 'confirmed'
          OR (NEW.confirmed_by IS NOT NULL AND NEW.confirmed_at IS NOT NULL)) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Pagamentos são imutáveis (só a validação pending pode mudar).'
    USING ERRCODE = 'restrict_violation';
END $$;

DROP TRIGGER IF EXISTS payments_immutable ON payments;
CREATE TRIGGER payments_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION app.payments_guard();

-- 6) Saldos negativos legados (fiado anulado já pago antes desta ronda):
--    lançamento compensatório uma única vez por cliente, para o saldo
--    deixar de ser reutilizável. O reembolso correspondente ficou
--    registado na anulação (sales.refund_*); conferir na auditoria.
INSERT INTO customer_balance_adjustments
  (tenant_id, customer_id, kind, amount, reason)
SELECT c.tenant_id, c.id, 'legacy_negative_balance', -bal.balance,
       'Saldo negativo legado compensado na migração 09 (fiado anulado já pago).'
  FROM customers c
  JOIN LATERAL (
    SELECT (
      coalesce((
        SELECT sum(p.amount)
          FROM payments p
          JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
         WHERE p.tenant_id = c.tenant_id AND s.customer_id = c.id
           AND p.method = 'credit' AND s.status = 'completed'
      ), 0)
      - coalesce((
        SELECT sum(cp.amount)
          FROM customer_payments cp
         WHERE cp.tenant_id = c.tenant_id AND cp.customer_id = c.id
           AND cp.status = 'confirmed'
      ), 0)
      + coalesce((
        SELECT sum(a.amount)
          FROM customer_balance_adjustments a
         WHERE a.tenant_id = c.tenant_id AND a.customer_id = c.id
      ), 0)
    ) AS balance
  ) bal ON bal.balance < -0.005
ON CONFLICT (tenant_id, customer_id, kind)
  WHERE kind = 'legacy_negative_balance'
  DO NOTHING;
