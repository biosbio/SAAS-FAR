import { writeAudit } from './audit';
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
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<TenantSettings>(
      `SELECT id, slug, name, legal_name, nif, phone, email, address_line,
              city, region, locale, primary_color, invoice_footer, status
         FROM tenants
        WHERE id = $1`,
      [tenantId],
    );
    return rows[0] ?? null;
  });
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

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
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
          name,
          input.legalName?.trim() || null,
          input.nif?.trim() || null,
          input.phone?.trim() || null,
          input.email?.trim() || null,
          input.addressLine?.trim() || null,
          input.city?.trim() || null,
          input.region?.trim() || null,
          input.locale ?? 'pt',
          input.primaryColor ?? null,
          input.invoiceFooter?.trim() || null,
        ],
      );

      if (result.rowCount === 0) {
        throw new SettingsError('Farmácia inexistente.', 404);
      }
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'tenant.settings_updated',
    entity: 'tenant',
    entityId: input.tenantId,
    after: { name },
  });
}
