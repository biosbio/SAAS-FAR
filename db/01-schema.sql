-- =============================================================================
-- SAAS-FAR — 01. Esquema base
-- PostgreSQL 15+ (desenvolvido para 17)
--
-- Executar como superutilizador (o utilizador do docker-compose é superuser).
-- Ordem: 01-schema.sql -> 02-partitions.sql -> 03-rls.sql -> 04-seed.sql
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Extensões
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- crypt/gen_salt (seed), gen_random_uuid
CREATE EXTENSION IF NOT EXISTS citext;     -- e-mails sem distinção de maiúsculas
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- pesquisa por nome no POS

-- -----------------------------------------------------------------------------
-- Esquema de apoio (funções e tipos)
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS app;

-- -----------------------------------------------------------------------------
-- Papéis
--   app_user    -> usado pela aplicação, sujeito a RLS
--   app_service -> trabalhos internos (BYPASSRLS), nunca serve pedidos
-- O login da aplicação (saasfar_app) é provisionado por deployment com
-- segredo gerado (db/00-login-app.sql) — nunca com senha conhecida do repo:
-- quem liga direto ao Postgres declara o tenant e furaria a RLS.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'CREATE ROLE app_user NOLOGIN';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'CREATE ROLE app_service NOLOGIN BYPASSRLS';
  END IF;

END $$;

GRANT USAGE ON SCHEMA public, app TO app_user, app_service;

-- -----------------------------------------------------------------------------
-- Contexto por transação (definido pela aplicação com SET LOCAL)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.is_support_session() RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(nullif(current_setting('app.is_support', true), '')::boolean, false)
$$;

-- -----------------------------------------------------------------------------
-- Tipos
-- -----------------------------------------------------------------------------
CREATE TYPE app.tenant_status       AS ENUM ('trial', 'active', 'suspended', 'cancelled');
CREATE TYPE app.user_role           AS ENUM ('pharmacy_admin', 'manager', 'pharmacist', 'technician', 'support_operator');
CREATE TYPE app.subscription_status AS ENUM ('trial', 'active', 'past_due', 'suspended', 'cancelled');
CREATE TYPE app.asset_kind          AS ENUM ('logo', 'pharmacy_photo', 'user_avatar');
CREATE TYPE app.movement_type       AS ENUM ('initial', 'purchase_in', 'sale_out', 'return_in', 'return_out', 'adjustment', 'loss', 'transfer_in', 'transfer_out');
CREATE TYPE app.sale_status         AS ENUM ('draft', 'pending_payment', 'completed', 'voided');
CREATE TYPE app.payment_method      AS ENUM ('cash', 'orange_money', 'teletaku', 'psi_cedeao', 'card', 'bank_transfer', 'credit');
CREATE TYPE app.payment_status      AS ENUM ('pending', 'confirmed', 'rejected');
CREATE TYPE app.doc_type            AS ENUM ('sale', 'credit_note', 'purchase_order', 'cash_session');
CREATE TYPE app.sync_status         AS ENUM ('pending', 'processing', 'applied', 'failed', 'duplicate');

-- -----------------------------------------------------------------------------
-- Plataforma
-- -----------------------------------------------------------------------------
CREATE TABLE plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  price_xof       numeric(14,2) NOT NULL DEFAULT 0 CHECK (price_xof >= 0),
  billing_period  text NOT NULL DEFAULT 'month' CHECK (billing_period IN ('month', 'year')),
  max_users       integer NOT NULL DEFAULT 3 CHECK (max_users > 0),
  max_terminals   integer NOT NULL DEFAULT 1 CHECK (max_terminals > 0),
  features        jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  name            text NOT NULL,
  legal_name      text,
  nif             text,
  phone           text,
  email           citext,
  address_line    text,
  city            text,
  region          text,
  country         text NOT NULL DEFAULT 'GW',
  currency        char(3) NOT NULL DEFAULT 'XOF',
  locale          text NOT NULL DEFAULT 'pt' CHECK (locale IN ('pt', 'en', 'fr')),
  timezone        text NOT NULL DEFAULT 'Africa/Bissau',
  primary_color   text NOT NULL DEFAULT '#0B6E4F',
  palette_id      text, -- NULL = paleta padrão SAAS-FAR
  invoice_footer  text,
  logo_asset_id   uuid,
  status          app.tenant_status NOT NULL DEFAULT 'trial',
  plan_id         uuid REFERENCES plans(id),
  trial_ends_at   timestamptz,
  max_users_override integer CHECK (max_users_override IS NULL OR max_users_override > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid REFERENCES tenants(id) ON DELETE CASCADE,
  email              citext NOT NULL,
  password_hash      text NOT NULL,
  full_name          text NOT NULL,
  role               app.user_role NOT NULL,
  phone              text,
  is_active          boolean NOT NULL DEFAULT true,
  mfa_secret_enc     text,
  mfa_enabled        boolean NOT NULL DEFAULT false,
  mfa_enforced       boolean NOT NULL DEFAULT false,
  -- Quando o fator foi ativado: sessão "verificada" anterior a isto
  -- não conta como verificada (corrida login×enrollment).
  mfa_enabled_at     timestamptz,
  failed_attempts    integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until       timestamptz,
  mfa_failed_attempts integer NOT NULL DEFAULT 0 CHECK (mfa_failed_attempts >= 0),
  mfa_locked_until   timestamptz,
  totp_last_counter  bigint,
  must_change_password boolean NOT NULL DEFAULT false,
  password_changed_at timestamptz,
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz,
  UNIQUE (tenant_id, id),
  CONSTRAINT users_role_tenant_chk CHECK (
    (role = 'support_operator' AND tenant_id IS NULL)
    OR (role <> 'support_operator' AND tenant_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX users_email_per_tenant
  ON users (tenant_id, email) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX users_email_support
  ON users (email) WHERE role = 'support_operator';
CREATE INDEX users_tenant_role ON users (tenant_id, role) WHERE deleted_at IS NULL;

CREATE TABLE branding_assets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind          app.asset_kind NOT NULL,
  storage_path  text NOT NULL,
  mime_type     text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')),
  byte_size     integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 2097152),
  width         integer,
  height        integer,
  checksum      text NOT NULL,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  is_current    boolean NOT NULL DEFAULT true,
  exif_stripped boolean NOT NULL DEFAULT false,
  content       bytea, -- logo guardado na BD (máx. 512 KB na app)
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);

CREATE UNIQUE INDEX branding_assets_one_current
  ON branding_assets (tenant_id, kind) WHERE is_current;

-- O logótipo atual pertence obrigatoriamente à mesma farmácia.
ALTER TABLE tenants
  ADD CONSTRAINT tenants_logo_asset_fk
  FOREIGN KEY (id, logo_asset_id) REFERENCES branding_assets (tenant_id, id);

CREATE TABLE subscriptions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan_id            uuid NOT NULL REFERENCES plans(id),
  status             app.subscription_status NOT NULL DEFAULT 'trial',
  started_at         timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz,
  suspended_at       timestamptz,
  cancelled_at       timestamptz,
  notes              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX subscriptions_one_live
  ON subscriptions (tenant_id) WHERE status IN ('trial', 'active', 'past_due');

-- -----------------------------------------------------------------------------
-- Sessões e acesso
-- -----------------------------------------------------------------------------
CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id    uuid REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  ip           inet,
  user_agent   text,
  mfa_verified boolean NOT NULL DEFAULT false,
  is_support   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz
);

CREATE INDEX sessions_user_live ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry ON sessions (expires_at) WHERE revoked_at IS NULL;

-- Tentativas de autenticação por reserva atómica (login/mfa/reauth):
-- a linha nasce 'pending' antes da verificação e resolve para
-- success/failure/consumed/blocked. O bucket (conta+IP) é a unidade
-- de bloqueio; 'blocked' não conta para o bucket (não renova).
CREATE TABLE login_attempts (
  id           bigserial PRIMARY KEY,
  email        citext NOT NULL,
  ip           inet,
  success      boolean NOT NULL,
  reason       text,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  kind         text NOT NULL DEFAULT 'login'
               CHECK (kind IN ('login', 'mfa', 'reauth')),
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  bucket_key   text,
  state        text NOT NULL DEFAULT 'failure'
               CHECK (state IN ('pending', 'success', 'failure',
                                'consumed', 'blocked')),
  resolved_at  timestamptz
);

CREATE INDEX login_attempts_email_time ON login_attempts (email, attempted_at DESC);
CREATE INDEX login_attempts_ip_time ON login_attempts (ip, attempted_at DESC);
CREATE INDEX login_attempts_bucket_time ON login_attempts (bucket_key, attempted_at DESC);
CREATE INDEX login_attempts_kind_time ON login_attempts (kind, attempted_at DESC);
CREATE INDEX login_attempts_user_time ON login_attempts (user_id, attempted_at DESC);

CREATE TABLE support_access (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  operator_user_id uuid NOT NULL REFERENCES users(id),
  granted_by       uuid NOT NULL REFERENCES users(id),
  reason           text NOT NULL,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','approved','rejected','revoked')),
  approved_by      uuid REFERENCES users(id),
  approved_at      timestamptz,
  CONSTRAINT support_access_window_chk CHECK (expires_at > granted_at)
);

CREATE INDEX support_access_live
  ON support_access (tenant_id, operator_user_id)
  WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- Operação da farmácia
-- -----------------------------------------------------------------------------
CREATE TABLE terminals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         text NOT NULL,
  device_id    text NOT NULL,
  app_version  text,
  is_active    boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  last_sync_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, device_id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE customers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name          text NOT NULL,
  phone         text,
  email         citext,
  birth_date    date,
  notes         text,
  -- Limite de fiado autorizado (0 = sem fiado). Só gerente/admin define.
  credit_limit  numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  anonymized_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX customers_tenant_name ON customers (tenant_id, name);
CREATE INDEX customers_tenant_phone ON customers (tenant_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE suppliers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name         text NOT NULL,
  nif          text,
  phone        text,
  email        citext,
  address_line text,
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE product_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id  uuid,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES product_categories (tenant_id, id)
);

CREATE TABLE products (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sku                   text NOT NULL,
  barcode               text,
  name                  text NOT NULL,
  category_id           uuid,
  unit                  text NOT NULL DEFAULT 'un',
  requires_prescription boolean NOT NULL DEFAULT false,
  tax_rate              numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  purchase_price        numeric(14,2) NOT NULL DEFAULT 0 CHECK (purchase_price >= 0),
  sale_price            numeric(14,2) NOT NULL DEFAULT 0 CHECK (sale_price >= 0),
  min_stock             numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  image_url             text,
  is_active             boolean NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES product_categories (tenant_id, id)
);

CREATE UNIQUE INDEX products_barcode
  ON products (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX products_tenant_name ON products (tenant_id, name);
CREATE INDEX products_name_trgm ON products USING gin (name gin_trgm_ops);
CREATE INDEX products_low_stock ON products (tenant_id) WHERE is_active;

CREATE TABLE product_batches (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  product_id         uuid NOT NULL,
  batch_number       text NOT NULL,
  expiry_date        date,
  quantity_received  numeric(14,3) NOT NULL DEFAULT 0,
  quantity_available numeric(14,3) NOT NULL DEFAULT 0,
  cost_price         numeric(14,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  supplier_id        uuid,
  received_at        timestamptz NOT NULL DEFAULT now(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, batch_number, expiry_date),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id)
);

CREATE INDEX batches_product ON product_batches (tenant_id, product_id);
CREATE INDEX batches_expiry
  ON product_batches (tenant_id, expiry_date) WHERE quantity_available > 0;

CREATE TABLE purchase_orders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  supplier_id uuid NOT NULL,
  number      text NOT NULL,
  status      text NOT NULL DEFAULT 'draft'
              CHECK (status IN ('draft', 'ordered', 'partial', 'received', 'cancelled')),
  ordered_at  timestamptz,
  received_at timestamptz,
  total       numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  notes       text,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);

CREATE TABLE purchase_order_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  purchase_order_id uuid NOT NULL,
  product_id        uuid NOT NULL,
  quantity          numeric(14,3) NOT NULL CHECK (quantity > 0),
  received_quantity numeric(14,3) CHECK (received_quantity IS NULL OR received_quantity >= 0),
  unit_cost         numeric(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  batch_number      text,
  expiry_date       date,
  FOREIGN KEY (tenant_id, purchase_order_id)
    REFERENCES purchase_orders (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

-- -----------------------------------------------------------------------------
-- Numeração sequencial de documentos (sem buracos, atribuída no servidor)
-- -----------------------------------------------------------------------------
CREATE TABLE document_sequences (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  doc_type    app.doc_type NOT NULL,
  series      text NOT NULL DEFAULT 'A',
  period_year integer NOT NULL CHECK (period_year BETWEEN 2000 AND 2200),
  next_value  bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, doc_type, series, period_year)
);

CREATE OR REPLACE FUNCTION app.next_document_number(
  p_tenant uuid,
  p_doc    app.doc_type,
  p_series text,
  p_year   integer
) RETURNS bigint
LANGUAGE plpgsql
AS $$
DECLARE
  v_next bigint;
BEGIN
  INSERT INTO document_sequences (tenant_id, doc_type, series, period_year, next_value)
  VALUES (p_tenant, p_doc, p_series, p_year, 2)
  ON CONFLICT (tenant_id, doc_type, series, period_year)
  DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = now()
  RETURNING next_value INTO v_next;

  RETURN v_next - 1;
END $$;

-- -----------------------------------------------------------------------------
-- Receitas médicas (obrigatórias para produtos que as exigem)
-- -----------------------------------------------------------------------------
CREATE TABLE prescriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id     uuid,
  doctor_name     text CHECK (doctor_name IS NULL OR length(trim(doctor_name)) >= 3),
  doctor_license  text,
  issued_at       date,
  notes           text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);

CREATE INDEX prescriptions_tenant_created
  ON prescriptions (tenant_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- Vendas (particionadas por mês em created_at)
-- -----------------------------------------------------------------------------
CREATE TABLE sales (
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  terminal_id          uuid,
  series               text NOT NULL DEFAULT 'A',
  number               bigint NOT NULL,
  customer_id          uuid,
  cashier_id           uuid,
  status               app.sale_status NOT NULL DEFAULT 'completed',
  subtotal             numeric(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount             numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  discount_reason      text,
  total                numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  change_amount        numeric(14,2) NOT NULL DEFAULT 0 CHECK (change_amount >= 0),
  prescription_id      uuid,
  -- Receita opcional (2026-12-22): como foi apresentada nesta venda.
  prescription_presentation text NOT NULL DEFAULT 'not_required'
    CHECK (prescription_presentation IN
      ('not_required', 'presented', 'photo', 'not_presented')),
  currency             char(3) NOT NULL DEFAULT 'XOF',
  invoice_logo_asset_id uuid,
  invoice_logo_path    text,
  invoice_footer       text,
  void_reason          text,
  voided_by            uuid,
  voided_at            timestamptz,
  local_id             text,
  cash_session_id      uuid,
  refund_method        app.payment_method,
  refund_reference     text,
  refund_amount        numeric(14,2) CHECK (refund_amount IS NULL OR refund_amount >= 0),
  terminal_created_at  timestamptz,
  synced_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  FOREIGN KEY (tenant_id, invoice_logo_asset_id) REFERENCES branding_assets (tenant_id, id),
  FOREIGN KEY (tenant_id, prescription_id) REFERENCES prescriptions (tenant_id, id),
  FOREIGN KEY (tenant_id, terminal_id) REFERENCES terminals (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, cashier_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES users (tenant_id, id)
) PARTITION BY RANGE (created_at);

CREATE INDEX sales_tenant_created ON sales (tenant_id, created_at DESC);
CREATE INDEX sales_tenant_number ON sales (tenant_id, series, number);
CREATE INDEX sales_customer ON sales (tenant_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX sales_pending ON sales (tenant_id) WHERE status = 'pending_payment';

CREATE TABLE sale_items (
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL,
  sale_id     uuid NOT NULL,
  product_id  uuid NOT NULL,
  batch_id    uuid,
  description text NOT NULL,
  quantity    numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price  numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  discount    numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax_rate    numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  line_total  numeric(14,2) NOT NULL CHECK (line_total >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  FOREIGN KEY (sale_id, created_at) REFERENCES sales (id, created_at) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES product_batches (tenant_id, id)
) PARTITION BY RANGE (created_at);

CREATE INDEX sale_items_sale ON sale_items (sale_id);
CREATE INDEX sale_items_product ON sale_items (tenant_id, product_id, created_at DESC);

CREATE TABLE payments (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  sale_id       uuid NOT NULL,
  method        app.payment_method NOT NULL,
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  reference     text,
  approval_code text,
  card_type     text,
  status        app.payment_status NOT NULL DEFAULT 'confirmed',
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  -- Rejeição do digital «por validar» (dinheiro nunca entrou): autor,
  -- data e motivo obrigatórios; o valor vira fiado (venda com cliente)
  -- ou fica valor por cobrar/perda (sem cliente). Referência queimada.
  rejected_by      uuid,
  rejected_at      timestamptz,
  rejection_reason text,
  notes         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  FOREIGN KEY (sale_id, created_at) REFERENCES sales (id, created_at) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES users (tenant_id, id),
  CONSTRAINT payments_rejected_by_fk
    FOREIGN KEY (tenant_id, rejected_by) REFERENCES users (tenant_id, id),
  CONSTRAINT payments_reference_chk CHECK (
    method NOT IN ('orange_money', 'teletaku', 'psi_cedeao')
    OR status = 'pending'
    OR (reference IS NOT NULL AND length(btrim(reference)) > 0)
  ),
  CONSTRAINT payments_rejection_chk CHECK (
    (status = 'rejected'
      AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
      AND rejection_reason IS NOT NULL
      AND length(btrim(rejection_reason)) >= 5
      AND confirmed_by IS NULL AND confirmed_at IS NULL)
    OR (status <> 'rejected'
      AND rejected_by IS NULL AND rejected_at IS NULL
      AND rejection_reason IS NULL)
  )
) PARTITION BY RANGE (created_at);

CREATE INDEX payments_sale ON payments (sale_id);
CREATE INDEX payments_pending ON payments (tenant_id, created_at) WHERE status = 'pending';
CREATE INDEX payments_rejected ON payments (tenant_id, rejected_at) WHERE status = 'rejected';

-- Pagamentos de dívida de clientes (fiado / conta corrente)
CREATE TABLE customer_payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL,
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  method      app.payment_method NOT NULL,
  reference   text,
  received_by uuid,
  cash_session_id uuid,
  -- Pagamento digital de dívida fica 'pending' (por validar) até outro
  -- utilizador com payments.validate confirmar; dinheiro vivo confirma
  -- no registo. Só 'confirmed' baixa a dívida.
  status        app.payment_status NOT NULL DEFAULT 'confirmed',
  confirmed_by  uuid,
  confirmed_at  timestamptz,
  -- Rejeição do digital «por validar»: a dívida mantém-se e liberta
  -- registar outro pagamento; referência continua queimada.
  rejected_by      uuid,
  rejected_at      timestamptz,
  rejection_reason text,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, received_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES users (tenant_id, id),
  CONSTRAINT customer_payments_rejected_by_fk
    FOREIGN KEY (tenant_id, rejected_by) REFERENCES users (tenant_id, id),
  CONSTRAINT customer_payments_pending_chk CHECK (
    status <> 'pending' OR (confirmed_by IS NULL AND confirmed_at IS NULL)
  ),
  CONSTRAINT customer_payments_rejection_chk CHECK (
    (status = 'rejected'
      AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
      AND rejection_reason IS NOT NULL
      AND length(btrim(rejection_reason)) >= 5
      AND confirmed_by IS NULL AND confirmed_at IS NULL)
    OR (status <> 'rejected'
      AND rejected_by IS NULL AND rejected_at IS NULL
      AND rejection_reason IS NULL)
  )
);

CREATE INDEX customer_payments_customer
  ON customer_payments (tenant_id, customer_id, created_at DESC);
CREATE UNIQUE INDEX customer_payments_reference_unique
  ON customer_payments (tenant_id, method, reference)
  WHERE reference IS NOT NULL AND length(btrim(reference)) > 0;

-- Lançamentos compensatórios do saldo de fiado. Anular uma venda a fiado
-- já paga pelo cliente gera reembolso e este lançamento (+excesso), para
-- o saldo voltar a >= 0 e nunca ficar negativo reutilizável acima do
-- limite autorizado. amount soma ao saldo (repõe dívida já paga).
CREATE TABLE customer_balance_adjustments (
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

CREATE INDEX customer_adjustments_customer
  ON customer_balance_adjustments (tenant_id, customer_id, created_at DESC);
CREATE UNIQUE INDEX customer_adjustments_sale_kind
  ON customer_balance_adjustments (tenant_id, sale_id, kind)
  WHERE sale_id IS NOT NULL;
CREATE UNIQUE INDEX customer_adjustments_legacy_once
  ON customer_balance_adjustments (tenant_id, customer_id, kind)
  WHERE kind = 'legacy_negative_balance';

ALTER TABLE customer_balance_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_balance_adjustments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_balance_adjustments
  FOR ALL
  USING (tenant_id = app.current_tenant())
  WITH CHECK (tenant_id = app.current_tenant());

-- Idempotência da sincronização offline: um local_id só entra uma vez por tenant.
CREATE TABLE sale_sync_keys (
  tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  local_id    text NOT NULL,
  sale_id     uuid NOT NULL,
  cashier_id  uuid,
  payload_hash text,
  terminal_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, local_id)
);

-- -----------------------------------------------------------------------------
-- Movimentos de stock (particionados)
-- -----------------------------------------------------------------------------
CREATE TABLE stock_movements (
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL,
  product_id     uuid NOT NULL,
  batch_id       uuid,
  type           app.movement_type NOT NULL,
  quantity       numeric(14,3) NOT NULL CHECK (quantity <> 0),
  unit_cost      numeric(14,2),
  reference_type text,
  reference_id   uuid,
  reason         text,
  user_id        uuid,
  local_id       text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES product_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id)
) PARTITION BY RANGE (created_at);

CREATE INDEX stock_movements_product
  ON stock_movements (tenant_id, product_id, created_at DESC);
CREATE INDEX stock_movements_batch ON stock_movements (tenant_id, batch_id);

-- -----------------------------------------------------------------------------
-- Caixa e sincronização
-- -----------------------------------------------------------------------------
CREATE TABLE cash_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  terminal_id    uuid,
  opened_by      uuid NOT NULL,
  opened_at      timestamptz NOT NULL DEFAULT now(),
  closed_by      uuid,
  closed_at      timestamptz,
  expected       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Pagamentos digitais por validar no fecho, por método (fora do
  -- esperado confirmado, mas dentro do total reclamado conferido).
  pending_validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  counted        jsonb NOT NULL DEFAULT '{}'::jsonb,
  difference     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'reopened')),
  notes          text,
  signature_hash text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, terminal_id) REFERENCES terminals (tenant_id, id),
  FOREIGN KEY (tenant_id, opened_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, closed_by) REFERENCES users (tenant_id, id)
);

CREATE UNIQUE INDEX cash_sessions_one_open
  ON cash_sessions (tenant_id) WHERE status = 'open';
CREATE UNIQUE INDEX cash_sessions_tenant_id ON cash_sessions (tenant_id, id);

-- Contador de tentativas de fecho falhadas (contagem cega): gravado na
-- MESMA transação que recusa o fecho, para sondagens em paralelo não
-- passarem todas pelo limite antes de a auditoria ser escrita.
CREATE TABLE cash_close_attempts (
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

ALTER TABLE cash_close_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_close_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cash_close_attempts
  FOR ALL
  USING (tenant_id = app.current_tenant())
  WITH CHECK (tenant_id = app.current_tenant());

CREATE TABLE sync_batches (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  terminal_id    uuid REFERENCES terminals(id),
  device_batch_id text NOT NULL,
  status         app.sync_status NOT NULL DEFAULT 'pending',
  item_count     integer NOT NULL DEFAULT 0,
  applied_count  integer NOT NULL DEFAULT 0,
  error          text,
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz,
  UNIQUE (tenant_id, device_batch_id)
);

-- -----------------------------------------------------------------------------
-- Auditoria (particionada, imutável)
-- -----------------------------------------------------------------------------
CREATE TABLE audit_log (
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id     uuid,
  actor_user_id uuid,
  actor_role    app.user_role,
  action        text NOT NULL,
  entity        text NOT NULL,
  entity_id     uuid,
  before_data   jsonb,
  after_data    jsonb,
  reason        text,
  ip            inet,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX audit_tenant_time ON audit_log (tenant_id, created_at DESC);
CREATE INDEX audit_entity ON audit_log (entity, entity_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- Gatilhos
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.prevent_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Registo imutável: %.% não é permitido.', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE OR REPLACE FUNCTION app.sales_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Vendas não podem ser apagadas. Use anulação com motivo.'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.tenant_id   IS DISTINCT FROM OLD.tenant_id
     OR NEW.series    IS DISTINCT FROM OLD.series
     OR NEW.number    IS DISTINCT FROM OLD.number
     OR NEW.subtotal  IS DISTINCT FROM OLD.subtotal
     OR NEW.discount  IS DISTINCT FROM OLD.discount
     OR NEW.total     IS DISTINCT FROM OLD.total
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'Campos fiscais da venda são imutáveis.'
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.status = 'voided'
     AND (NEW.void_reason IS NULL OR NEW.voided_by IS NULL) THEN
    RAISE EXCEPTION 'Anulação exige motivo e utilizador.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app.apply_stock_movement()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.batch_id IS NOT NULL THEN
    UPDATE product_batches
       SET quantity_available = quantity_available + NEW.quantity
     WHERE id = NEW.batch_id
       AND tenant_id = NEW.tenant_id;
  END IF;
  RETURN NULL;
END $$;

-- updated_at automático
CREATE TRIGGER plans_touch          BEFORE UPDATE ON plans          FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER tenants_touch        BEFORE UPDATE ON tenants        FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER users_touch          BEFORE UPDATE ON users          FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER subscriptions_touch  BEFORE UPDATE ON subscriptions  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER customers_touch      BEFORE UPDATE ON customers      FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER suppliers_touch      BEFORE UPDATE ON suppliers      FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER products_touch       BEFORE UPDATE ON products       FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

-- Imutabilidade
CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION app.prevent_change();

CREATE TRIGGER sale_items_immutable
  BEFORE UPDATE OR DELETE ON sale_items
  FOR EACH ROW EXECUTE FUNCTION app.prevent_change();

-- Pagamentos: imutáveis exceto pending -> confirmed/rejected com
-- autor/data (e motivo na rejeição). Valor, método, referência e
-- venda/cliente nunca mudam; DELETE nunca.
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

CREATE TRIGGER payments_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION app.payments_guard();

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

CREATE TRIGGER customer_payments_immutable
  BEFORE UPDATE OR DELETE ON customer_payments
  FOR EACH ROW EXECUTE FUNCTION app.customer_payments_guard();

CREATE TRIGGER stock_movements_immutable
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.prevent_change();

-- Vendas: sem DELETE, campos fiscais congelados, anulação com motivo
CREATE TRIGGER sales_guard
  BEFORE UPDATE OR DELETE ON sales
  FOR EACH ROW EXECUTE FUNCTION app.sales_guard();

-- Stock: manter quantity_available do lote coerente com os movimentos
CREATE TRIGGER stock_movements_apply
  AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.apply_stock_movement();

-- -----------------------------------------------------------------------------
-- Privilégios
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO app_user;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_service;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_service;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO app_service;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user, app_service;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_user, app_service;

COMMIT;
