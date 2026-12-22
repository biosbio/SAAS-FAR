-- =============================================================================
-- SAAS-FAR — 04. Dados de demonstração
--
-- APENAS PARA DESENVOLVIMENTO. Nunca executar em produção.
-- Credenciais (ver db/README.md):
--   admin@demo.gw        / Demo!Admin2026
--   gerente@demo.gw      / Demo!Gerente2026
--   farmaceutico@demo.gw / Demo!Farmacia2026
--   tecnico@demo.gw      / Demo!Tecnico2026
--   suporte@saasfar.gw   / Demo!Suporte2026
--
-- Executar depois de 03-rls.sql (o superutilizador ignora RLS).
--
-- TRAVA OBRIGATÓRIA (2.ª ronda): este ficheiro cria contas admin/suporte
-- com palavras-passe conhecidas, por isso RECUSA correr sem confirmação
-- explícita na linha de comando do psql — mesmo numa base vazia:
--
--   psql -v ON_ERROR_STOP=1 -v seed_demo=confirmo -f db/04-seed.sql
--
-- Sem `-v seed_demo=confirmo` (ou fora do psql) falha fechado, antes de
-- qualquer INSERT. Só `db/apply.ps1` (fluxo local de desenvolvimento)
-- passa esta confirmação. Produção NUNCA corre o seed; remover os dados
-- demo/teste é passo obrigatório antes de vender (docs/07).
-- =============================================================================

-- A confirmação chega como variável psql e fica numa GUC de sessão para
-- a trava em SQL a poder verificar dentro da transação.
\if :{?seed_demo}
SELECT set_config('saasfar.seed_demo', :'seed_demo', false);
\else
SELECT set_config('saasfar.seed_demo', '', false);
\endif

BEGIN;

-- Travas: (1) confirmação explícita; (2) se já houver
-- farmácia/utilizador real, recusar (mantido da 1.ª ronda).
DO $$
BEGIN
  IF current_setting('saasfar.seed_demo', true) IS DISTINCT FROM 'confirmo' THEN
    RAISE EXCEPTION
      'Seed demo recusado: falta a confirmação explícita. '
      'Só em desenvolvimento local: psql -v seed_demo=confirmo -f db/04-seed.sql. '
      'Produção nunca corre o seed.';
  END IF;

  IF EXISTS (SELECT 1 FROM tenants WHERE slug <> 'farmacia-demo')
     OR EXISTS (
       SELECT 1 FROM users
        WHERE email NOT LIKE '%@demo.gw' AND email <> 'suporte@saasfar.gw'
     ) THEN
    RAISE EXCEPTION 'Seed demo recusado: já existem dados reais nesta base.';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Planos
-- -----------------------------------------------------------------------------
INSERT INTO plans (id, code, name, price_xof, billing_period, max_users, max_terminals, features)
VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001', 'essencial',    'Essencial',    7500,  'month',  3,  1,
   '{"relatorios":"basico","suporte":"email"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'profissional', 'Profissional', 15000, 'month', 10,  3,
   '{"relatorios":"completo","suporte":"prioritario"}'::jsonb),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'rede',         'Rede',         30000, 'month', 50, 20,
   '{"relatorios":"completo","multiloja":true,"suporte":"prioritario"}'::jsonb)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Farmácia de demonstração
-- -----------------------------------------------------------------------------
INSERT INTO tenants (
  id, slug, name, legal_name, nif, phone, email,
  address_line, city, region, invoice_footer, status, plan_id, trial_ends_at
) VALUES (
  '11111111-1111-1111-1111-111111111111',
  'farmacia-demo',
  'Farmácia Demo',
  'Farmácia Demo, Lda.',
  '500123456',
  '+245 955 000 000',
  'geral@farmacia-demo.gw',
  'Rua 1, Bairro de Belém',
  'Bissau',
  'Bissau',
  'Obrigado pela sua preferência. Guarde o talão.',
  'active',
  'aaaaaaaa-0000-0000-0000-000000000002',
  now() + interval '30 days'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO subscriptions (id, tenant_id, plan_id, status, started_at, current_period_end)
VALUES (
  'bbbbbbbb-0000-0000-0000-000000000001',
  '11111111-1111-1111-1111-111111111111',
  'aaaaaaaa-0000-0000-0000-000000000002',
  'active',
  now() - interval '15 days',
  now() + interval '15 days'
)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Utilizadores
-- -----------------------------------------------------------------------------
INSERT INTO users (id, tenant_id, email, password_hash, full_name, role, mfa_enforced)
VALUES
  ('22222222-2222-2222-2222-222222222201',
   '11111111-1111-1111-1111-111111111111',
   'admin@demo.gw',
   crypt('Demo!Admin2026', gen_salt('bf', 12)),
   'Admin Demo', 'pharmacy_admin', false),

  ('22222222-2222-2222-2222-222222222202',
   '11111111-1111-1111-1111-111111111111',
   'gerente@demo.gw',
   crypt('Demo!Gerente2026', gen_salt('bf', 12)),
   'Gerente Demo', 'manager', false),

  ('22222222-2222-2222-2222-222222222203',
   '11111111-1111-1111-1111-111111111111',
   'farmaceutico@demo.gw',
   crypt('Demo!Farmacia2026', gen_salt('bf', 12)),
   'Farmacêutico Demo', 'pharmacist', false),

  ('22222222-2222-2222-2222-222222222204',
   '11111111-1111-1111-1111-111111111111',
   'tecnico@demo.gw',
   crypt('Demo!Tecnico2026', gen_salt('bf', 12)),
   'Técnico Demo', 'technician', false),

  ('22222222-2222-2222-2222-222222222299',
   NULL,
   'suporte@saasfar.gw',
   crypt('Demo!Suporte2026', gen_salt('bf', 12)),
   'Suporte Interno', 'support_operator', false)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Identidade visual
-- -----------------------------------------------------------------------------
INSERT INTO branding_assets (
  id, tenant_id, kind, storage_path, mime_type, byte_size, width, height,
  checksum, version, is_current, exif_stripped, created_by
) VALUES (
  '99999999-9999-9999-9999-999999999901',
  '11111111-1111-1111-1111-111111111111',
  'logo',
  'tenant/11111111-1111-1111-1111-111111111111/logo/v1.png',
  'image/png', 48213, 512, 512,
  'sha256:0000000000000000000000000000000000000000000000000000000000000000',
  1, true, true,
  '22222222-2222-2222-2222-222222222201'
)
ON CONFLICT (id) DO NOTHING;

UPDATE tenants
   SET logo_asset_id = '99999999-9999-9999-9999-999999999901'
 WHERE id = '11111111-1111-1111-1111-111111111111'
   AND logo_asset_id IS NULL;

-- -----------------------------------------------------------------------------
-- Terminal
-- -----------------------------------------------------------------------------
INSERT INTO terminals (id, tenant_id, name, device_id, app_version, last_seen_at)
VALUES (
  '33333333-3333-3333-3333-333333333301',
  '11111111-1111-1111-1111-111111111111',
  'Balcão 1', 'demo-terminal-01', '0.1.0', now()
)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Fornecedor, categorias e produtos
-- -----------------------------------------------------------------------------
INSERT INTO suppliers (id, tenant_id, name, nif, phone, email)
VALUES (
  '44444444-4444-4444-4444-444444444401',
  '11111111-1111-1111-1111-111111111111',
  'Distribuidora Saúde Bissau', '600987654', '+245 966 111 222', 'encomendas@dsb.gw'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO product_categories (id, tenant_id, name)
VALUES
  ('55555555-5555-5555-5555-555555555501', '11111111-1111-1111-1111-111111111111', 'Analgésicos'),
  ('55555555-5555-5555-5555-555555555502', '11111111-1111-1111-1111-111111111111', 'Antibióticos'),
  ('55555555-5555-5555-5555-555555555503', '11111111-1111-1111-1111-111111111111', 'Higiene e curativos')
ON CONFLICT (id) DO NOTHING;

INSERT INTO products (
  id, tenant_id, sku, barcode, name, category_id, unit,
  requires_prescription, purchase_price, sale_price, min_stock
) VALUES
  ('66666666-6666-6666-6666-666666666601', '11111111-1111-1111-1111-111111111111',
   'PARA500-20', '5601234500011', 'Paracetamol 500 mg 20 comp', '55555555-5555-5555-5555-555555555501',
   'cx', false, 180, 350, 10),

  ('66666666-6666-6666-6666-666666666602', '11111111-1111-1111-1111-111111111111',
   'AMOX500-16', '5601234500028', 'Amoxicilina 500 mg 16 cáps', '55555555-5555-5555-5555-555555555502',
   'cx', true, 700, 1200, 5),

  ('66666666-6666-6666-6666-666666666603', '11111111-1111-1111-1111-111111111111',
   'SORO500', '5601234500035', 'Soro fisiológico 500 ml', '55555555-5555-5555-5555-555555555503',
   'un', false, 250, 500, 20),

  ('66666666-6666-6666-6666-666666666604', '11111111-1111-1111-1111-111111111111',
   'IBU400-20', '5601234500042', 'Ibuprofeno 400 mg 20 comp', '55555555-5555-5555-5555-555555555501',
   'cx', false, 300, 600, 10),

  ('66666666-6666-6666-6666-666666666605', '11111111-1111-1111-1111-111111111111',
   'VITC1000-20', '5601234500059', 'Vitamina C 1000 mg 20 comp', '55555555-5555-5555-5555-555555555503',
   'cx', false, 450, 900, 5)
ON CONFLICT (id) DO NOTHING;

-- Lotes: quantidade disponível começa a 0 e é preenchida pelos movimentos
-- iniciais (exercita o gatilho app.apply_stock_movement).
INSERT INTO product_batches (
  id, tenant_id, product_id, batch_number, expiry_date,
  quantity_received, quantity_available, cost_price, supplier_id
) VALUES
  ('77777777-7777-7777-7777-777777777701', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666601', 'L2026A', current_date + interval '18 months',
   50, 0, 180, '44444444-4444-4444-4444-444444444401'),

  ('77777777-7777-7777-7777-777777777702', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666602', 'L2026B', current_date + interval '12 months',
   20, 0, 700, '44444444-4444-4444-4444-444444444401'),

  ('77777777-7777-7777-7777-777777777703', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666603', 'L2026C', current_date + interval '24 months',
   80, 0, 250, '44444444-4444-4444-4444-444444444401'),

  ('77777777-7777-7777-7777-777777777704', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666604', 'L2026D', current_date + interval '20 months',
   40, 0, 300, '44444444-4444-4444-4444-444444444401'),

  ('77777777-7777-7777-7777-777777777705', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666605', 'L2026E', current_date + interval '10 months',
   30, 0, 450, '44444444-4444-4444-4444-444444444401')
ON CONFLICT (id) DO NOTHING;

-- Entradas iniciais de stock (+)
INSERT INTO stock_movements (
  id, tenant_id, product_id, batch_id, type, quantity, unit_cost,
  reason, user_id, created_at
) VALUES
  ('15151515-1515-1515-1515-151515151501', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666601', '77777777-7777-7777-7777-777777777701',
   'initial', 50, 180, 'Carga inicial de demonstração',
   '22222222-2222-2222-2222-222222222202', now()),

  ('15151515-1515-1515-1515-151515151502', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666602', '77777777-7777-7777-7777-777777777702',
   'initial', 20, 700, 'Carga inicial de demonstração',
   '22222222-2222-2222-2222-222222222202', now()),

  ('15151515-1515-1515-1515-151515151503', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666603', '77777777-7777-7777-7777-777777777703',
   'initial', 80, 250, 'Carga inicial de demonstração',
   '22222222-2222-2222-2222-222222222202', now()),

  ('15151515-1515-1515-1515-151515151504', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666604', '77777777-7777-7777-7777-777777777704',
   'initial', 40, 300, 'Carga inicial de demonstração',
   '22222222-2222-2222-2222-222222222202', now()),

  ('15151515-1515-1515-1515-151515151505', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666605', '77777777-7777-7777-7777-777777777705',
   'initial', 30, 450, 'Carga inicial de demonstração',
   '22222222-2222-2222-2222-222222222202', now());

-- -----------------------------------------------------------------------------
-- Cliente
-- -----------------------------------------------------------------------------
INSERT INTO customers (id, tenant_id, name, phone, birth_date)
VALUES (
  '88888888-8888-8888-8888-888888888801',
  '11111111-1111-1111-1111-111111111111',
  'Cliente de Demonstração', '+245 955 123 456', '1985-04-12'
)
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- Venda de demonstração
-- now() é estável dentro da transação, por isso sales/sale_items/payments
-- partilham exatamente o mesmo created_at (chave das FKs compostas).
-- -----------------------------------------------------------------------------
INSERT INTO document_sequences (tenant_id, doc_type, series, period_year, next_value)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  'sale', 'A', extract(year from now())::int, 2
)
ON CONFLICT (tenant_id, doc_type, series, period_year) DO NOTHING;

INSERT INTO sales (
  id, tenant_id, terminal_id, series, number, customer_id, cashier_id, status,
  subtotal, discount, total, invoice_logo_asset_id, invoice_logo_path,
  invoice_footer, local_id, terminal_created_at, synced_at, created_at
) VALUES (
  '12121212-1212-1212-1212-121212121201',
  '11111111-1111-1111-1111-111111111111',
  '33333333-3333-3333-3333-333333333301',
  'A', 1,
  '88888888-8888-8888-8888-888888888801',
  '22222222-2222-2222-2222-222222222203',
  'completed',
  1200, 0, 1200,
  '99999999-9999-9999-9999-999999999901',
  'tenant/11111111-1111-1111-1111-111111111111/logo/v1.png',
  'Obrigado pela sua preferência. Guarde o talão.',
  'demo-local-0001', now(), now(), now()
);

INSERT INTO sale_items (
  id, tenant_id, sale_id, product_id, batch_id, description,
  quantity, unit_price, discount, tax_rate, line_total, created_at
) VALUES
  ('14141414-1414-1414-1414-141414141401',
   '11111111-1111-1111-1111-111111111111',
   '12121212-1212-1212-1212-121212121201',
   '66666666-6666-6666-6666-666666666601',
   '77777777-7777-7777-7777-777777777701',
   'Paracetamol 500 mg 20 comp', 2, 350, 0, 0, 700, now()),

  ('14141414-1414-1414-1414-141414141402',
   '11111111-1111-1111-1111-111111111111',
   '12121212-1212-1212-1212-121212121201',
   '66666666-6666-6666-6666-666666666603',
   '77777777-7777-7777-7777-777777777703',
   'Soro fisiológico 500 ml', 1, 500, 0, 0, 500, now());

INSERT INTO payments (
  id, tenant_id, sale_id, method, amount, reference, status,
  confirmed_by, confirmed_at, created_at
) VALUES
  ('13131313-1313-1313-1313-131313131301',
   '11111111-1111-1111-1111-111111111111',
   '12121212-1212-1212-1212-121212121201',
   'cash', 1000, NULL, 'confirmed',
   '22222222-2222-2222-2222-222222222203', now(), now()),

  ('13131313-1313-1313-1313-131313131302',
   '11111111-1111-1111-1111-111111111111',
   '12121212-1212-1212-1212-121212121201',
   'orange_money', 200, 'OM-2026-000123', 'confirmed',
   '22222222-2222-2222-2222-222222222203', now(), now());

INSERT INTO sale_sync_keys (tenant_id, local_id, sale_id, terminal_id)
VALUES (
  '11111111-1111-1111-1111-111111111111',
  'demo-local-0001',
  '12121212-1212-1212-1212-121212121201',
  '33333333-3333-3333-3333-333333333301'
);

-- Saídas de stock da venda (-)
INSERT INTO stock_movements (
  id, tenant_id, product_id, batch_id, type, quantity,
  reference_type, reference_id, reason, user_id, created_at
) VALUES
  ('15151515-1515-1515-1515-151515151506', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666601', '77777777-7777-7777-7777-777777777701',
   'sale_out', -2, 'sale', '12121212-1212-1212-1212-121212121201',
   'Venda de demonstração', '22222222-2222-2222-2222-222222222203', now()),

  ('15151515-1515-1515-1515-151515151507', '11111111-1111-1111-1111-111111111111',
   '66666666-6666-6666-6666-666666666603', '77777777-7777-7777-7777-777777777703',
   'sale_out', -1, 'sale', '12121212-1212-1212-1212-121212121201',
   'Venda de demonstração', '22222222-2222-2222-2222-222222222203', now());

-- -----------------------------------------------------------------------------
-- Caixa aberta e auditoria
-- -----------------------------------------------------------------------------
INSERT INTO cash_sessions (id, tenant_id, terminal_id, opened_by, status, expected)
VALUES (
  '16161616-1616-1616-1616-161616161601',
  '11111111-1111-1111-1111-111111111111',
  '33333333-3333-3333-3333-333333333301',
  '22222222-2222-2222-2222-222222222201',
  'open',
  '{"cash":0,"orange_money":0,"teletaku":0,"psi_cedeao":0,"card":0}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO audit_log (
  tenant_id, actor_user_id, actor_role, action, entity, entity_id, after_data
) VALUES (
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222201',
  'pharmacy_admin',
  'seed.demo_data',
  'tenant',
  '11111111-1111-1111-1111-111111111111',
  '{"origem":"db/04-seed.sql"}'::jsonb
);

COMMIT;
