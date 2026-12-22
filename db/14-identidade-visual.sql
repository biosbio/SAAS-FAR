-- 14: identidade visual da farmácia — paleta escolhida + logo na BD.
-- Sem escolha (palette_id NULL, sem logo) continua a identidade SAAS-FAR.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS palette_id text;
ALTER TABLE branding_assets ADD COLUMN IF NOT EXISTS content bytea;
ALTER TABLE branding_assets DROP CONSTRAINT IF EXISTS branding_assets_mime_type_check;
ALTER TABLE branding_assets ADD CONSTRAINT branding_assets_mime_type_check
  CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'));
