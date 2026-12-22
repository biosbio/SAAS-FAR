import { writeAuditOrThrow } from './audit';
import { withTenant } from './db';
import { can } from './rbac';

export class SupplierError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SupplierError';
    this.status = status;
  }
}

export type SupplierDetail = {
  id: string;
  name: string;
  nif: string | null;
  phone: string | null;
  email: string | null;
  address_line: string | null;
  is_active: boolean;
};

export async function listSupplierDetails(
  tenantId: string,
  userId: string,
  role?: string,
): Promise<SupplierDetail[]> {
  // NIF/contactos de fornecedores só com stock.manage (60).
  if (!role || !can(role, 'stock.manage')) return [];
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<SupplierDetail>(
      `SELECT id, name, nif, phone, email, address_line, is_active
         FROM suppliers
        ORDER BY name ASC`,
    );
    return rows;
  });
}

export type CreateSupplierInput = {
  tenantId: string;
  userId: string;
  name: string;
  nif?: string | null;
  phone?: string | null;
  email?: string | null;
  addressLine?: string | null;
};

export async function createSupplier(
  input: CreateSupplierInput,
): Promise<{ id: string; name: string }> {
  const name = input.name.trim();

  if (name.length < 2) {
    throw new SupplierError('O nome do fornecedor é demasiado curto.', 400);
  }

  const email = input.email?.trim().toLowerCase() || null;

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new SupplierError('E-mail inválido.', 400);
  }

  const supplier = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const existing = await client.query(
        'SELECT 1 FROM suppliers WHERE name = $1',
        [name],
      );

      if (existing.rowCount !== 0) {
        throw new SupplierError('Já existe um fornecedor com este nome.', 409);
      }

      const { rows } = await client.query<{ id: string; name: string }>(
        `INSERT INTO suppliers (tenant_id, name, nif, phone, email, address_line)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name`,
        [
          input.tenantId,
          name,
          input.nif?.trim() || null,
          input.phone?.trim() || null,
          email,
          input.addressLine?.trim() || null,
        ],
      );

      return rows[0];
    },
  );

  await writeAuditOrThrow({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'supplier.created',
    entity: 'supplier',
    entityId: supplier.id,
    after: { name: supplier.name },
  });

  return supplier;
}
