-- =============================================================================
-- SAAS-FAR — 10. Plataforma (2.ª ronda de segurança, 2026-12-19)
--
-- 1. Login de SERVIÇO least-privilege (`saasfar_service`): herda os
--    privilégios de `app_service`, tem BYPASSRLS próprio (em PostgreSQL o
--    atributo BYPASSRLS NÃO é herdado por membership — sem ele o login de
--    serviço ficava sujeito a RLS e o login/suporte partiam) e NUNCA é
--    superutilizador. A palavra-passe NÃO vive aqui: é definida por
--    deployment (ver db/README.md) — um papel recém-criado sem palavra-
--    passe não consegue ligar-se (fechado por omissão).
-- 2. Endurece os papéis existentes (app sem BYPASSRLS, grupos sem LOGIN).
-- 3. Suporte: a aprovação da farmácia também é travada na base de dados —
--    `approved` exige aprovador da farmácia, diferente do operador.
-- 4. Auditoria imutável também para o papel de serviço (só INSERT/SELECT).
--
-- Idempotente. Correr como superutilizador/dono, depois de 08-auditoria.sql.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1+2. Papéis e logins
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saasfar_service') THEN
    EXECUTE 'CREATE ROLE saasfar_service LOGIN NOSUPERUSER NOCREATEDB '
            'NOCREATEROLE NOREPLICATION BYPASSRLS';
  END IF;
END $$;

-- Mesmo em bases já criadas à mão: nunca superutilizador nem poderes extra.
ALTER ROLE saasfar_service LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION BYPASSRLS;
GRANT app_service TO saasfar_service;
GRANT USAGE ON SCHEMA public, app TO saasfar_service;

-- Grupos de privilégios nunca ligam diretamente.
ALTER ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
ALTER ROLE app_service NOLOGIN NOSUPERUSER BYPASSRLS;

-- Login da aplicação (se já provisionado por 00-login-app.sql): sujeito a
-- RLS, sem poderes extra. Em bases novas o 00 corre depois e cria-o já
-- assim por herança de app_user; a verificação de arranque (src/lib/db.ts)
-- falha fechado se algum dia deixar de ser verdade.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saasfar_app') THEN
    EXECUTE 'ALTER ROLE saasfar_app LOGIN NOSUPERUSER NOCREATEDB '
            'NOCREATEROLE NOREPLICATION NOBYPASSRLS';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Suporte: aprovação só pela farmácia, nunca pelo próprio operador
--    (NOT VALID: linhas antigas não partem a migração, mas toda a escrita
--    nova é verificada; validar depois de limpar legados — docs/07.)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'support_access_approved_by_pharmacy_chk'
  ) THEN
    ALTER TABLE support_access
      ADD CONSTRAINT support_access_approved_by_pharmacy_chk CHECK (
        status <> 'approved'
        OR (
          approved_by IS NOT NULL
          AND approved_at IS NOT NULL
          AND approved_by <> operator_user_id
        )
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'support_access_window_max_chk'
  ) THEN
    ALTER TABLE support_access
      ADD CONSTRAINT support_access_window_max_chk CHECK (
        expires_at <= granted_at + interval '4 hours'
      ) NOT VALID;
  END IF;
END $$;

-- Um só pedido pendente por (farmácia, operador): fecha a corrida de dois
-- pedidos simultâneos que passavam ambos a verificação da aplicação.
CREATE UNIQUE INDEX IF NOT EXISTS support_access_one_pending
  ON support_access (tenant_id, operator_user_id)
  WHERE status = 'pending' AND revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- 4. Auditoria: o papel de serviço escreve e lê, nunca altera nem apaga
--    (a app já não podia — db/03-rls.sql; faltava o serviço).
-- -----------------------------------------------------------------------------
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_service;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema_name, c.relname AS table_name
      FROM pg_inherits i
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE p.relname = 'audit_log'
  LOOP
    EXECUTE format(
      'REVOKE UPDATE, DELETE, TRUNCATE ON %I.%I FROM app_service',
      r.schema_name, r.table_name
    );
  END LOOP;
END $$;

COMMIT;
