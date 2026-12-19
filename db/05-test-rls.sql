-- =============================================================================
-- SAAS-FAR — 05. Testes de isolamento e imutabilidade
--
-- Executar como o utilizador da APLICAÇÃO (sujeito a RLS), nunca como owner:
--   psql -U saasfar_app -d saasfar -v ON_ERROR_STOP=1 -f /db/05-test-rls.sql
--
-- Qualquer falha termina com exceção (ON_ERROR_STOP=1).
-- =============================================================================

\set ON_ERROR_STOP on
\echo '== Testes de RLS e imutabilidade =='

-- -----------------------------------------------------------------------------
-- 1. Sem contexto de tenant: nada é visível
-- -----------------------------------------------------------------------------
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM products;
  IF n <> 0 THEN
    RAISE EXCEPTION 'FALHA: sem tenant, products devolveu % linhas', n;
  END IF;
  SELECT count(*) INTO n FROM sales;
  IF n <> 0 THEN
    RAISE EXCEPTION 'FALHA: sem tenant, sales devolveu % linhas', n;
  END IF;
  RAISE NOTICE 'OK  sem contexto -> 0 linhas';
END $$;

-- -----------------------------------------------------------------------------
-- 2. Tenant A vê os seus dados
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';
SET LOCAL app.user_id   = '22222222-2222-2222-2222-222222222201';

DO $$
DECLARE
  n_produtos integer;
  n_tenants  integer;
  n_vendas   integer;
BEGIN
  SELECT count(*) INTO n_produtos FROM products;
  SELECT count(*) INTO n_tenants  FROM tenants;
  SELECT count(*) INTO n_vendas   FROM sales;

  IF n_produtos <> 5 THEN
    RAISE EXCEPTION 'FALHA: esperados 5 produtos, obtidos %', n_produtos;
  END IF;
  IF n_tenants <> 1 THEN
    RAISE EXCEPTION 'FALHA: esperado 1 tenant, obtidos %', n_tenants;
  END IF;
  IF n_vendas <> 1 THEN
    RAISE EXCEPTION 'FALHA: esperada 1 venda, obtidas %', n_vendas;
  END IF;

  RAISE NOTICE 'OK  tenant A -> 5 produtos, 1 tenant, 1 venda';
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 3. Outro tenant não vê nada
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '99999999-9999-9999-9999-999999999999';

DO $$
DECLARE
  n_produtos integer;
  n_tenants  integer;
BEGIN
  SELECT count(*) INTO n_produtos FROM products;
  SELECT count(*) INTO n_tenants  FROM tenants;

  IF n_produtos <> 0 OR n_tenants <> 0 THEN
    RAISE EXCEPTION 'FALHA: isolamento quebrado (% produtos, % tenants)',
      n_produtos, n_tenants;
  END IF;

  RAISE NOTICE 'OK  tenant B -> 0 linhas';
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 4. Escrita com tenant alheio é rejeitada
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
BEGIN
  BEGIN
    INSERT INTO products (tenant_id, sku, name)
    VALUES ('99999999-9999-9999-9999-999999999999', 'INTRUSO', 'Intruso');
    RAISE EXCEPTION 'FALHA: inserção cross-tenant foi aceite';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'OK  INSERT cross-tenant bloqueado (RLS)';
  END;
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 5. Auditoria imutável
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
BEGIN
  BEGIN
    UPDATE audit_log SET action = 'adulterado';
    RAISE EXCEPTION 'FALHA: UPDATE em audit_log foi aceite';
  EXCEPTION
    WHEN insufficient_privilege OR restrict_violation THEN
      RAISE NOTICE 'OK  UPDATE em audit_log bloqueado';
  END;

  BEGIN
    DELETE FROM audit_log;
    RAISE EXCEPTION 'FALHA: DELETE em audit_log foi aceite';
  EXCEPTION
    WHEN insufficient_privilege OR restrict_violation THEN
      RAISE NOTICE 'OK  DELETE em audit_log bloqueado';
  END;
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 6. Vendas: sem DELETE, campos fiscais imutáveis
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
BEGIN
  BEGIN
    DELETE FROM sales;
    RAISE EXCEPTION 'FALHA: DELETE de venda foi aceite';
  EXCEPTION
    WHEN restrict_violation THEN
      RAISE NOTICE 'OK  DELETE de venda bloqueado';
  END;

  BEGIN
    UPDATE sales SET total = 1;
    RAISE EXCEPTION 'FALHA: alteração do total foi aceite';
  EXCEPTION
    WHEN restrict_violation THEN
      RAISE NOTICE 'OK  alteração de total bloqueada';
  END;

  BEGIN
    UPDATE sales SET status = 'voided';
    RAISE EXCEPTION 'FALHA: anulação sem motivo foi aceite';
  EXCEPTION
    WHEN check_violation THEN
      RAISE NOTICE 'OK  anulação sem motivo bloqueada';
  END;
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 7. Pagamento digital confirmado exige referência
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
BEGIN
  BEGIN
    INSERT INTO payments (tenant_id, sale_id, method, amount, status, created_at)
    SELECT tenant_id, id, 'teletaku', 100, 'confirmed', created_at
      FROM sales
     LIMIT 1;
    RAISE EXCEPTION 'FALHA: pagamento digital sem referência foi aceite';
  EXCEPTION
    WHEN check_violation THEN
      RAISE NOTICE 'OK  pagamento digital sem referência bloqueado';
  END;
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 8. Stock coerente com os movimentos
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
DECLARE
  paracetamol numeric;
  soro        numeric;
BEGIN
  SELECT quantity_available INTO paracetamol
    FROM product_batches
   WHERE id = '77777777-7777-7777-7777-777777777701';

  SELECT quantity_available INTO soro
    FROM product_batches
   WHERE id = '77777777-7777-7777-7777-777777777703';

  IF paracetamol <> 48 THEN
    RAISE EXCEPTION 'FALHA: paracetamol com % (esperado 48)', paracetamol;
  END IF;
  IF soro <> 79 THEN
    RAISE EXCEPTION 'FALHA: soro com % (esperado 79)', soro;
  END IF;

  RAISE NOTICE 'OK  stock -> paracetamol 48, soro 79';
END $$;
COMMIT;

-- -----------------------------------------------------------------------------
-- 9. Numeração sequencial de documentos
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
DECLARE
  v_numero bigint;
BEGIN
  v_numero := app.next_document_number(
    '11111111-1111-1111-1111-111111111111',
    'sale',
    'A',
    extract(year from now())::int
  );

  IF v_numero <> 2 THEN
    RAISE EXCEPTION 'FALHA: número esperado 2, obtido %', v_numero;
  END IF;

  RAISE NOTICE 'OK  numeração -> venda nº 2';
END $$;
ROLLBACK;

-- -----------------------------------------------------------------------------
-- 10. Receitas médicas isoladas por farmácia
-- -----------------------------------------------------------------------------
BEGIN;
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM prescriptions;
  IF n <> 0 THEN
    RAISE EXCEPTION 'FALHA: tenant A viu % receitas', n;
  END IF;

  BEGIN
    INSERT INTO prescriptions (tenant_id, doctor_name)
    VALUES ('99999999-9999-9999-9999-999999999999', 'Dr. Intruso');
    RAISE EXCEPTION 'FALHA: receita cross-tenant foi aceite';
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'OK  receitas -> isoladas e INSERT cross-tenant bloqueado';
  END;
END $$;
COMMIT;

\echo '== Todos os testes passaram =='
