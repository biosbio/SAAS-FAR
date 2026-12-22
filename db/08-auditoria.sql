-- =============================================================================
-- SAAS-FAR — 08. Correções da auditoria 2026-12-19 p/ bases já criadas
-- =============================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_counter bigint;
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE support_access ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
ALTER TABLE support_access ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES users(id);
ALTER TABLE support_access ADD COLUMN IF NOT EXISTS approved_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='support_access_status_chk') THEN
    ALTER TABLE support_access ADD CONSTRAINT support_access_status_chk
      CHECK (status IN ('pending','approved','rejected','revoked'));
  END IF;
END $$;
ALTER TABLE purchase_order_items ADD COLUMN IF NOT EXISTS received_quantity numeric(14,3);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS cash_session_id uuid;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_method app.payment_method;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_reference text;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS refund_amount numeric(14,2);
ALTER TABLE customer_payments ADD COLUMN IF NOT EXISTS cash_session_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS customer_payments_reference_unique
  ON customer_payments (tenant_id, method, reference)
  WHERE reference IS NOT NULL AND length(btrim(reference)) > 0;
ALTER TABLE sale_sync_keys ADD COLUMN IF NOT EXISTS cashier_id uuid;
ALTER TABLE sale_sync_keys ADD COLUMN IF NOT EXISTS payload_hash text;
DROP INDEX IF EXISTS cash_sessions_one_open;
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_one_open
  ON cash_sessions (tenant_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS cash_sessions_tenant_id ON cash_sessions (tenant_id, id);

-- =============================================================================
-- Segunda ronda (auth/MFA/utilizadores) p/ bases já criadas
-- Reservas atómicas de tentativas por bucket (conta+IP), cap global
-- suave e sessão presa ao estado MFA. Idempotente.
-- =============================================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled_at timestamptz;
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'login';
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS bucket_key text;
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'failure';
ALTER TABLE login_attempts ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
-- Linhas antigas: estado derivado do sucesso registado.
UPDATE login_attempts SET state = 'success', resolved_at = attempted_at
 WHERE success = true AND state = 'failure' AND resolved_at IS NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='login_attempts_kind_chk') THEN
    ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_kind_chk
      CHECK (kind IN ('login', 'mfa', 'reauth'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='login_attempts_state_chk') THEN
    ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_state_chk
      CHECK (state IN ('pending', 'success', 'failure', 'consumed', 'blocked'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS login_attempts_bucket_time ON login_attempts (bucket_key, attempted_at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_kind_time ON login_attempts (kind, attempted_at DESC);
CREATE INDEX IF NOT EXISTS login_attempts_user_time ON login_attempts (user_id, attempted_at DESC);
