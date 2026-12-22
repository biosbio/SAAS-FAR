-- 13 — Onboarding pelo painel de suporte.
-- Cobrança pessoal fora do sistema: só plano/prazo/estado.
-- Idempotente: pode correr mais do que uma vez.

-- Limite de utilizadores negociado por farmácia (sobrepõe o do plano).
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS max_users_override integer
  CHECK (max_users_override IS NULL OR max_users_override > 0);

-- Planos base garantidos mesmo sem seed demo (produção limpa).
INSERT INTO plans (code, name, price_xof, billing_period, max_users, max_terminals, features)
VALUES
  ('essencial',    'Essencial',    7500,  'month',  3,  1,
   '{"relatorios":"basico","suporte":"email"}'::jsonb),
  ('profissional', 'Profissional', 15000, 'month', 10,  3,
   '{"relatorios":"completo","suporte":"prioritario"}'::jsonb),
  ('rede',         'Rede',         30000, 'month', 50, 20,
   '{"relatorios":"completo","multiloja":true,"suporte":"prioritario"}'::jsonb)
ON CONFLICT (code) DO NOTHING;

CREATE INDEX IF NOT EXISTS subscriptions_tenant_created
  ON subscriptions (tenant_id, created_at DESC);
