import { insertAudit } from './audit';
import { withTenant } from './db';

export class SettingsError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SettingsError';
    this.status = status;
  }
}

export type TenantSettings = {
  id: string;
  slug: string;
  name: string;
  legal_name: string | null;
  nif: string | null;
  phone: string | null;
  email: string | null;
  address_line: string | null;
  city: string | null;
  region: string | null;
  locale: string;
  primary_color: string;
  invoice_footer: string | null;
  status: string;
};

export async function getTenantSettings(
  tenantId: string,
  userId: string,
): Promise<TenantSettings | null> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      const { rows } = await client.query<TenantSettings>(
      `SELECT id, slug, name, legal_name, nif, phone, email, address_line,
              city, region, locale, primary_color, invoice_footer, status
         FROM tenants
        WHERE id = $1`,
        [tenantId],
      );
      return rows[0] ?? null;
    },
    { readOnly: true },
  );
}

export type UpdateTenantInput = {
  tenantId: string;
  userId: string;
  name: string;
  legalName?: string | null;
  nif?: string | null;
  phone?: string | null;
  email?: string | null;
  addressLine?: string | null;
  city?: string | null;
  region?: string | null;
  locale?: 'pt' | 'en' | 'fr';
  primaryColor?: string;
  invoiceFooter?: string | null;
  actorRole?: string;
};

export async function updateTenantSettings(
  input: UpdateTenantInput,
): Promise<void> {
  const name = input.name.trim();

  if (name.length < 2) {
    throw new SettingsError('O nome da farmácia é demasiado curto.', 400);
  }

  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    throw new SettingsError('E-mail inválido.', 400);
  }

  if (input.primaryColor && !/^#[0-9a-fA-F]{6}$/.test(input.primaryColor)) {
    throw new SettingsError('Cor inválida (use #RRGGBB).', 400);
  }

  const after = {
    name,
    legalName: input.legalName?.trim() || null,
    nif: input.nif?.trim() || null,
    phone: input.phone?.trim() || null,
    email: input.email?.trim() || null,
    addressLine: input.addressLine?.trim() || null,
    city: input.city?.trim() || null,
    region: input.region?.trim() || null,
    locale: input.locale ?? 'pt',
    primaryColor: input.primaryColor ?? null,
    invoiceFooter: input.invoiceFooter?.trim() || null,
  };

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      // 76: antes/depois de TODOS os campos sensíveis (identidade fiscal
      // incluída), lidos e auditados na mesma transação da alteração —
      // se a auditoria falhar, a alteração não comete.
      const before = await client.query<{
        name: string;
        legal_name: string | null;
        nif: string | null;
        phone: string | null;
        email: string | null;
        address_line: string | null;
        city: string | null;
        region: string | null;
        locale: string;
        primary_color: string;
        invoice_footer: string | null;
      }>(
        `SELECT name, legal_name, nif, phone, email, address_line, city,
                region, locale, primary_color, invoice_footer
           FROM tenants
          WHERE id = $1
          FOR UPDATE`,
        [input.tenantId],
      );
      if (!before.rows[0]) {
        throw new SettingsError('Farmácia inexistente.', 404);
      }
      const b = before.rows[0];

      const result = await client.query(
        `UPDATE tenants
            SET name = $2,
                legal_name = $3,
                nif = $4,
                phone = $5,
                email = $6,
                address_line = $7,
                city = $8,
                region = $9,
                locale = $10,
                primary_color = coalesce($11, primary_color),
                invoice_footer = $12
          WHERE id = $1`,
        [
          input.tenantId,
          after.name,
          after.legalName,
          after.nif,
          after.phone,
          after.email,
          after.addressLine,
          after.city,
          after.region,
          after.locale,
          after.primaryColor,
          after.invoiceFooter,
        ],
      );

      if (result.rowCount === 0) {
        throw new SettingsError('Farmácia inexistente.', 404);
      }

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.actorRole ?? 'pharmacy_admin',
        action: 'tenant.settings_updated',
        entity: 'tenant',
        entityId: input.tenantId,
        before: {
          name: b.name,
          legalName: b.legal_name,
          nif: b.nif,
          phone: b.phone,
          email: b.email,
          addressLine: b.address_line,
          city: b.city,
          region: b.region,
          locale: b.locale,
          primaryColor: b.primary_color,
          invoiceFooter: b.invoice_footer,
        },
        after: {
          ...after,
          primaryColor: after.primaryColor ?? b.primary_color,
        },
      });
    },
  );
}
