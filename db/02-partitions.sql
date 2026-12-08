-- =============================================================================
-- SAAS-FAR — 02. Partições mensais
--
-- Cria as partições do mês anterior até 24 meses à frente e uma partição
-- DEFAULT por tabela (rede de segurança: um INSERT nunca falha por falta de
-- partição; o job mensal deve manter o DEFAULT vazio).
--
-- Executar depois de 01-schema.sql.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Criar N partições mensais a partir de p_from (inclusive).
-- Devolve o número de partições criadas.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ensure_monthly_partitions(
  p_parent regclass,
  p_from   date,
  p_months integer
) RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  v_schema  text;
  v_relname text;
  v_start   date;
  v_end     date;
  v_name    text;
  v_created integer := 0;
BEGIN
  IF p_months < 1 THEN
    RETURN 0;
  END IF;

  SELECT n.nspname, c.relname
    INTO v_schema, v_relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.oid = p_parent;

  IF v_relname IS NULL THEN
    RAISE EXCEPTION 'Tabela % não encontrada.', p_parent;
  END IF;

  FOR i IN 0 .. (p_months - 1) LOOP
    v_start := (date_trunc('month', p_from) + make_interval(months => i))::date;
    v_end   := (v_start + interval '1 month')::date;
    v_name  := v_relname || '_' || to_char(v_start, 'YYYYMM');

    IF NOT EXISTS (
      SELECT 1
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = v_schema
         AND c.relname = v_name
    ) THEN
      EXECUTE format(
        'CREATE TABLE %I.%I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
        v_schema, v_name, p_parent::text, v_start, v_end
      );
      v_created := v_created + 1;
    END IF;
  END LOOP;

  RETURN v_created;
END $$;

-- -----------------------------------------------------------------------------
-- Partições DEFAULT
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales_default           PARTITION OF sales           DEFAULT;
CREATE TABLE IF NOT EXISTS sale_items_default      PARTITION OF sale_items      DEFAULT;
CREATE TABLE IF NOT EXISTS payments_default        PARTITION OF payments        DEFAULT;
CREATE TABLE IF NOT EXISTS stock_movements_default PARTITION OF stock_movements DEFAULT;
CREATE TABLE IF NOT EXISTS audit_log_default       PARTITION OF audit_log       DEFAULT;

-- -----------------------------------------------------------------------------
-- Partições iniciais: mês anterior + 26 meses
-- -----------------------------------------------------------------------------
SELECT app.ensure_monthly_partitions(
  'sales'::regclass,
  (date_trunc('month', now()) - interval '1 month')::date,
  27
);

SELECT app.ensure_monthly_partitions(
  'sale_items'::regclass,
  (date_trunc('month', now()) - interval '1 month')::date,
  27
);

SELECT app.ensure_monthly_partitions(
  'payments'::regclass,
  (date_trunc('month', now()) - interval '1 month')::date,
  27
);

SELECT app.ensure_monthly_partitions(
  'stock_movements'::regclass,
  (date_trunc('month', now()) - interval '1 month')::date,
  27
);

SELECT app.ensure_monthly_partitions(
  'audit_log'::regclass,
  (date_trunc('month', now()) - interval '1 month')::date,
  27
);

-- -----------------------------------------------------------------------------
-- Privilégios nas partições criadas agora e nas futuras (via default privileges)
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE
  ON ALL TABLES IN SCHEMA public TO app_user, app_service;

COMMIT;
