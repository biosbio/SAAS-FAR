import { createHash } from 'node:crypto';
import { insertAudit } from './audit';
import { withTenant } from './db';

/**
 * Identidade visual da farmácia (decisão do dono): lista de paletas
 * curadas + logo próprio. Sem escolha do cliente (palette_id NULL e
 * sem logo), o sistema continua com a identidade SAAS-FAR.
 * Tema sempre claro; texto branco sobre a cor primária (600) tem
 * contraste >= 4.5:1 em todas as paletas (verificado em teste).
 */

export class BrandingError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'BrandingError';
    this.status = status;
  }
}

export type Palette = {
  id: string;
  name: string;
  shades: Record<string, string>; // 50..900
};

function palette(id: string, name: string, shades: string[]): Palette {
  const keys = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900'];
  return {
    id,
    name,
    shades: Object.fromEntries(keys.map((k, i) => [k, shades[i]])),
  };
}

export const DEFAULT_PALETTE_ID = 'verde-saasfar';

export const PALETTES: Palette[] = [
  palette(DEFAULT_PALETTE_ID, 'Verde SAAS-FAR (padrão)', [
    '#eefbf4', '#d6f5e3', '#b0e9cb', '#7bd6ac', '#45bd8b',
    '#1fa273', '#0f7a54', '#0c6f4e', '#0b5740', '#0a4736',
  ]),
  palette('azul-confianca', 'Azul Confiança', [
    '#eff6ff', '#dbeafe', '#bfdbfe', '#93c5fd', '#60a5fa',
    '#3b82f6', '#1d4ed8', '#1e40af', '#1e3a8a', '#172554',
  ]),
  palette('turquesa-mar', 'Turquesa do Mar', [
    '#f0fdfa', '#ccfbf1', '#99f6e4', '#5eead4', '#2dd4bf',
    '#14b8a6', '#0f766e', '#115e59', '#134e4a', '#042f2e',
  ]),
  palette('azul-petroleo', 'Azul Petróleo', [
    '#ecfeff', '#cffafe', '#a5f3fc', '#67e8f9', '#22d3ee',
    '#06b6d4', '#0e7490', '#155e75', '#164e63', '#083344',
  ]),
  palette('roxo-violeta', 'Roxo Violeta', [
    '#f5f3ff', '#ede9fe', '#ddd6fe', '#c4b5fd', '#a78bfa',
    '#8b5cf6', '#6d28d9', '#5b21b6', '#4c1d95', '#2e1065',
  ]),
  palette('rosa-cuidado', 'Rosa Cuidado', [
    '#fdf2f8', '#fce7f3', '#fbcfe8', '#f9a8d4', '#f472b6',
    '#ec4899', '#be185d', '#9d174d', '#831843', '#500724',
  ]),
  palette('laranja-energia', 'Laranja Energia', [
    '#fff7ed', '#ffedd5', '#fed7aa', '#fdba74', '#fb923c',
    '#f97316', '#c2410c', '#9a3412', '#7c2d12', '#431407',
  ]),
  palette('vermelho-vida', 'Vermelho Vida', [
    '#fef2f2', '#fee2e2', '#fecaca', '#fca5a5', '#f87171',
    '#ef4444', '#b91c1c', '#991b1b', '#7f1d1d', '#450a0a',
  ]),
  palette('dourado-premium', 'Dourado Premium', [
    '#fffbeb', '#fef3c7', '#fde68a', '#fcd34d', '#fbbf24',
    '#d97706', '#b45309', '#92400e', '#78350f', '#451a03',
  ]),
];

export function findPalette(id: string | null | undefined): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}

export function isValidPaletteId(id: unknown): id is string {
  return typeof id === 'string' && PALETTES.some((p) => p.id === id);
}

/** Variáveis CSS que substituem a escala brand do Tailwind. */
export function paletteCssVars(p: Palette): Record<string, string> {
  return Object.fromEntries(
    Object.entries(p.shades).map(([k, v]) => [`--color-brand-${k}`, v]),
  );
}

// ---------------------------------------------------------------------------
// Logo: validação por conteúdo (não pela extensão/MIME declarado)
// ---------------------------------------------------------------------------

export const LOGO_MAX_BYTES = 512 * 1024;
export const LOGO_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
] as const;
export type LogoMime = (typeof LOGO_MIMES)[number];

export function detectLogoMime(bytes: Buffer): LogoMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) return 'image/webp';
  const text = bytes.toString('utf8', 0, Math.min(bytes.length, 4096)).trimStart();
  if (/^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) {
    return 'image/svg+xml';
  }
  return null;
}

/** SVG só sem scripts, eventos, javascript: nem conteúdo externo. */
export function svgIsSafe(bytes: Buffer): boolean {
  const text = bytes.toString('utf8');
  return !/<script|<foreignObject|javascript:|\son\w+\s*=|<iframe|<object|<embed|<a[\s>]|xlink:href\s*=\s*["'](?!#)|href\s*=\s*["'](?!#)/i.test(
    text,
  );
}

export function validateLogo(bytes: Buffer): { mime: LogoMime; checksum: string } {
  if (bytes.length === 0) throw new BrandingError('Ficheiro vazio.');
  if (bytes.length > LOGO_MAX_BYTES) {
    throw new BrandingError(
      `Logo demasiado grande (máximo ${LOGO_MAX_BYTES / 1024} KB).`,
      413,
    );
  }
  const mime = detectLogoMime(bytes);
  if (!mime) {
    throw new BrandingError(
      'Formato não aceite. Use PNG, JPG, WebP ou SVG.',
    );
  }
  if (mime === 'image/svg+xml' && !svgIsSafe(bytes)) {
    throw new BrandingError(
      'SVG recusado: contém scripts, eventos ou ligações externas.',
    );
  }
  return {
    mime,
    checksum: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
  };
}

export function decodeLogoDataUrl(dataUrl: string): Buffer {
  const match = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(
    dataUrl.trim(),
  );
  if (!match) throw new BrandingError('Imagem inválida.');
  return Buffer.from(match[1], 'base64');
}

// ---------------------------------------------------------------------------
// Base de dados (sempre dentro do tenant — RLS)
// ---------------------------------------------------------------------------

export type TenantBranding = {
  palette: Palette;
  paletteChosen: boolean;
  hasLogo: boolean;
  logoVersion: number | null;
};

export async function getTenantBranding(
  tenantId: string,
  userId: string,
): Promise<TenantBranding> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      const { rows } = await client.query<{
        palette_id: string | null;
        logo_version: number | null;
      }>(
        `SELECT t.palette_id,
                (SELECT version FROM branding_assets
                  WHERE tenant_id = t.id AND kind = 'logo'
                    AND is_current AND content IS NOT NULL) AS logo_version
           FROM tenants t WHERE t.id = $1`,
        [tenantId],
      );
      const row = rows[0];
      return {
        palette: findPalette(row?.palette_id),
        paletteChosen: Boolean(row?.palette_id),
        hasLogo: row?.logo_version != null,
        logoVersion: row?.logo_version ?? null,
      };
    },
    { readOnly: true },
  );
}

function assertAdmin(role: string) {
  if (role !== 'pharmacy_admin') {
    throw new BrandingError(
      'Só o administrador da farmácia pode mudar a identidade visual.',
      403,
    );
  }
}

export async function setTenantPalette(input: {
  tenantId: string; userId: string; role: string; paletteId: string | null;
}): Promise<void> {
  assertAdmin(input.role);
  if (input.paletteId !== null && !isValidPaletteId(input.paletteId)) {
    throw new BrandingError('Paleta desconhecida.');
  }
  const palette = findPalette(input.paletteId);
  await withTenant({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
    const before = await client.query<{ palette_id: string | null }>(
      'SELECT palette_id FROM tenants WHERE id = $1 FOR UPDATE',
      [input.tenantId],
    );
    if (!before.rows[0]) throw new BrandingError('Farmácia inexistente.', 404);
    await client.query(
      'UPDATE tenants SET palette_id = $2, primary_color = $3 WHERE id = $1',
      [input.tenantId, input.paletteId, palette.shades['600']],
    );
    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.userId,
      actorRole: input.role,
      action: 'tenant.branding_palette',
      entity: 'tenant',
      entityId: input.tenantId,
      before: { paletteId: before.rows[0].palette_id },
      after: { paletteId: input.paletteId },
    });
  });
}

export async function uploadTenantLogo(input: {
  tenantId: string; userId: string; role: string; bytes: Buffer;
}): Promise<{ version: number }> {
  assertAdmin(input.role);
  const { mime, checksum } = validateLogo(input.bytes);
  return withTenant({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
    const current = await client.query<{ version: number }>(
      `SELECT version FROM branding_assets
        WHERE tenant_id = $1 AND kind = 'logo'
        ORDER BY version DESC LIMIT 1 FOR UPDATE`,
      [input.tenantId],
    );
    const version = (current.rows[0]?.version ?? 0) + 1;
    await client.query(
      `UPDATE branding_assets SET is_current = false
        WHERE tenant_id = $1 AND kind = 'logo' AND is_current`,
      [input.tenantId],
    );
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO branding_assets
         (tenant_id, kind, storage_path, mime_type, byte_size, checksum,
          version, is_current, exif_stripped, created_by, content)
       VALUES ($1, 'logo', $2, $3, $4, $5, $6, true, false, $7, $8)
       RETURNING id`,
      [
        input.tenantId,
        `db:logo/v${version}`,
        mime,
        input.bytes.length,
        checksum,
        version,
        input.userId,
        input.bytes,
      ],
    );
    await client.query(
      'UPDATE tenants SET logo_asset_id = $2 WHERE id = $1',
      [input.tenantId, inserted.rows[0].id],
    );
    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.userId,
      actorRole: input.role,
      action: 'tenant.branding_logo_uploaded',
      entity: 'tenant',
      entityId: input.tenantId,
      before: { logoVersion: current.rows[0]?.version ?? null },
      after: { logoVersion: version, mime, byteSize: input.bytes.length },
    });
    return { version };
  });
}

export async function removeTenantLogo(input: {
  tenantId: string; userId: string; role: string;
}): Promise<void> {
  assertAdmin(input.role);
  await withTenant({ tenantId: input.tenantId, userId: input.userId }, async (client) => {
    await client.query(
      'UPDATE tenants SET logo_asset_id = NULL WHERE id = $1',
      [input.tenantId],
    );
    await client.query(
      `UPDATE branding_assets SET is_current = false
        WHERE tenant_id = $1 AND kind = 'logo' AND is_current`,
      [input.tenantId],
    );
    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.userId,
      actorRole: input.role,
      action: 'tenant.branding_logo_removed',
      entity: 'tenant',
      entityId: input.tenantId,
      before: {},
      after: { logoVersion: null },
    });
  });
}

export async function getTenantLogo(
  tenantId: string,
  userId: string,
): Promise<{ mime: string; content: Buffer; version: number } | null> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      const { rows } = await client.query<{
        mime_type: string; content: Buffer; version: number;
      }>(
        `SELECT mime_type, content, version FROM branding_assets
          WHERE tenant_id = $1 AND kind = 'logo'
            AND is_current AND content IS NOT NULL`,
        [tenantId],
      );
      const row = rows[0];
      return row
        ? { mime: row.mime_type, content: row.content, version: row.version }
        : null;
    },
    { readOnly: true },
  );
}
