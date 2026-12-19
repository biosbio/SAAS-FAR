import { writeAudit } from './audit';
import { withTenant } from './db';

export class CustomerError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CustomerError';
    this.status = status;
  }
}

export type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  created_at: string;
  sales_count: number;
  total_spent: string;
  balance: string;
};

export async function listCustomers(
  tenantId: string,
  userId: string,
  options: { search?: string; limit?: number } = {},
): Promise<CustomerRow[]> {
  const search = options.search?.trim() ?? '';
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<CustomerRow>(
      `SELECT c.id, c.name, c.phone, c.email, c.notes, c.created_at,
              count(s.id)::int AS sales_count,
              coalesce(sum(s.total), 0)::text AS total_spent,
              (
                coalesce((
                  SELECT sum(p.amount)
                    FROM payments p
                    JOIN sales cs ON cs.id = p.sale_id AND cs.tenant_id = p.tenant_id
                   WHERE p.tenant_id = c.tenant_id AND cs.customer_id = c.id
                     AND p.method = 'credit' AND cs.status = 'completed'
                ), 0)
                - coalesce((
                  SELECT sum(cp.amount)
                    FROM customer_payments cp
                   WHERE cp.tenant_id = c.tenant_id AND cp.customer_id = c.id
                ), 0)
              )::text AS balance
         FROM customers c
         LEFT JOIN sales s ON s.customer_id = c.id AND s.status = 'completed'
        WHERE c.anonymized_at IS NULL
          AND ($1 = '' OR c.name ILIKE '%' || $1 || '%' OR c.phone LIKE '%' || $1 || '%')
        GROUP BY c.id
        ORDER BY c.name ASC
        LIMIT $2`,
      [search, limit],
    );

    return rows;
  });
}

export type CreateCustomerInput = {
  tenantId: string;
  userId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
};

export async function createCustomer(
  input: CreateCustomerInput,
): Promise<{ id: string; name: string }> {
  const name = input.name.trim();

  if (name.length < 2) {
    throw new CustomerError('O nome do cliente é demasiado curto.', 400);
  }

  const email = input.email?.trim().toLowerCase() || null;

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new CustomerError('E-mail inválido.', 400);
  }

  const customer = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const { rows } = await client.query<{ id: string; name: string }>(
        `INSERT INTO customers (tenant_id, name, phone, email, notes)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name`,
        [
          input.tenantId,
          name,
          input.phone?.trim() || null,
          email,
          input.notes?.trim() || null,
        ],
      );

      return rows[0];
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'customer.created',
    entity: 'customer',
    entityId: customer.id,
    after: { name: customer.name },
  });

  return customer;
}
