-- =============================================================================
-- SAAS-FAR — 00. Login da aplicação (provisionamento por deployment)
--
-- Cria/atualiza o login saasfar_app com a senha passada em variável psql.
-- A senha é gerada por deployment e vive só no .env do servidor — nunca
-- no repositório. Rodar como superutilizador, depois de 01-schema.sql:
--   psql -U saasfar -d saasfar -v app_password="$SAASFAR_APP_PASSWORD" \
--        -f db/00-login-app.sql
-- Em bases antigas isto também RODA a senha conhecida anterior.
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saasfar_app') THEN
    EXECUTE 'CREATE ROLE saasfar_app LOGIN';
  END IF;
END $$;

ALTER ROLE saasfar_app LOGIN PASSWORD :'app_password';
GRANT app_user TO saasfar_app;
GRANT USAGE ON SCHEMA public, app TO saasfar_app;
