-- =============================================================================
-- SAAS-FAR — 07. Segurança (auditoria 2026-12-19) p/ bases já criadas
-- Lockout do MFA. A rotação da senha conhecida do login da aplicação faz-se
-- com db/00-login-app.sql e uma senha nova gerada (nunca neste ficheiro).
-- =============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_failed_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_locked_until timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_mfa_failed_attempts_check'
  ) THEN
    ALTER TABLE users ADD CONSTRAINT users_mfa_failed_attempts_check
      CHECK (mfa_failed_attempts >= 0);
  END IF;
END $$;
