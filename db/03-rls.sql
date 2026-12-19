-- =============================================================================
-- SAAS-FAR — 03. Row Level Security
--
-- Princípio: fechar por omissão. Sem contexto de tenant (app.tenant_id), as
-- políticas não devolvem nem aceitam nenhuma linha.
--
-- A aplicação define, por transação:
--   SET LOCAL app.tenant_id = '<uuid>';
--   SET LOCAL app.user_id   = '<uuid>';
--
-- Executar depois de 02-partitions.sql.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Tabelas com coluna tenant_id: política única de isolamento
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  tabelas text[] := ARRAY[
    'branding_assets',
    'subscriptions',
    'sessions',
    'support_access',
    'terminals',
    'customers',
    'customer_payments',
    'suppliers',
    'prescriptions',
    'product_categories',
    'products',
    'product_batches',
    'purchase_orders',
    'purchase_order_items',
    'document_sequences',
    'sales',
    'sale_items',
    'payments',
    'sale_sync_keys',
    'stock_movements',
    'cash_sessions',
    'sync_batches'
  ];
BEGIN
  FOREACH t IN ARRAY tabelas LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         FOR ALL
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())',
      t
    );
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- tenants: a farmácia só vê o seu próprio registo
-- -----------------------------------------------------------------------------
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

CREATE POLICY tenants_self_read ON tenants
  FOR SELECT
  USING (id = app.current_tenant());

CREATE POLICY tenants_self_update ON tenants
  FOR UPDATE
  USING (id = app.current_tenant())
  WITH CHECK (id = app.current_tenant());

-- -----------------------------------------------------------------------------
-- users: apenas utilizadores da própria farmácia
-- (o login resolve a conta com o papel de serviço, antes de haver tenant)
-- -----------------------------------------------------------------------------
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;

CREATE POLICY users_tenant_isolation ON users
  FOR ALL
  USING (tenant_id = app.current_tenant())
  WITH CHECK (tenant_id = app.current_tenant());

-- -----------------------------------------------------------------------------
-- audit_log: leitura e inserção do próprio tenant; sem UPDATE nem DELETE
-- (o gatilho de imutabilidade é a segunda barreira)
-- -----------------------------------------------------------------------------
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_tenant_read ON audit_log
  FOR SELECT
  USING (tenant_id = app.current_tenant());

CREATE POLICY audit_tenant_insert ON audit_log
  FOR INSERT
  WITH CHECK (tenant_id = app.current_tenant());

-- -----------------------------------------------------------------------------
-- plans: catálogo comercial, leitura para todos; escrita só com app_service
-- -----------------------------------------------------------------------------
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans FORCE ROW LEVEL SECURITY;

CREATE POLICY plans_read ON plans
  FOR SELECT
  USING (true);

-- -----------------------------------------------------------------------------
-- login_attempts: sem políticas para app_user. Só o papel de serviço (BYPASSRLS)
-- escreve e consulta, no caminho de autenticação.
-- -----------------------------------------------------------------------------
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE login_attempts FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- Privilégios: app_user nunca altera nem apaga auditoria, mesmo com GRANT.
-- -----------------------------------------------------------------------------
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_user;
REVOKE UPDATE, DELETE ON login_attempts FROM app_user;
REVOKE INSERT, UPDATE, DELETE ON plans FROM app_user;

-- As partições têm ACL própria: repetir a revogação em todas as existentes.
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
      'REVOKE UPDATE, DELETE, TRUNCATE ON %I.%I FROM app_user',
      r.schema_name, r.table_name
    );
  END LOOP;
END $$;

COMMIT;
