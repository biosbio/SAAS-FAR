import { insertAudit } from './audit';
import { canSeeCustomerFinancials } from './credit';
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
  credit_limit: string;
};

/** Vista minimizada para o POS (técnico): só identificar o cliente. */
export type CustomerSummaryRow = {
  id: string;
  name: string;
  phone: string | null;
};

export async function listCustomers(
  tenantId: string,
  userId: string,
  options: {
    search?: string;
    limit?: number;
    offset?: number;
    /** Sem papel autorizado, só id/nome/telefone (notas/dívida fora). */
    role?: string;
  } = {},
): Promise<Array<CustomerRow | CustomerSummaryRow>> {
  const search = options.search?.trim() ?? '';
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);
  const offset = Math.max(options.offset ?? 0, 0);
  const full = canSeeCustomerFinancials(options.role);

  return withTenant({ tenantId, userId }, async (client) => {
    if (!full) {
      const { rows } = await client.query<CustomerSummaryRow>(
        `SELECT c.id, c.name, c.phone
           FROM customers c
          WHERE c.anonymized_at IS NULL
            AND ($1 = '' OR c.name ILIKE '%' || $1 || '%'
                 OR c.phone LIKE '%' || $1 || '%')
          ORDER BY c.name ASC
          LIMIT $2 OFFSET $3`,
        [search, limit, offset],
      );
      return rows;
    }

    const { rows } = await client.query<CustomerRow>(
      `SELECT c.id, c.name, c.phone, c.email, c.notes, c.created_at,
              c.credit_limit::text,
              count(s.id)::int AS sales_count,
              coalesce(sum(s.total), 0)::text AS total_spent,
              greatest(0, (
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
                     AND cp.status = 'confirmed'
                ), 0)
                + coalesce((
                  SELECT sum(a.amount)
                    FROM customer_balance_adjustments a
                   WHERE a.tenant_id = c.tenant_id AND a.customer_id = c.id
                ), 0)
              ))::text AS balance
         FROM customers c
         LEFT JOIN sales s ON s.customer_id = c.id AND s.status = 'completed'
        WHERE c.anonymized_at IS NULL
          AND ($1 = '' OR c.name ILIKE '%' || $1 || '%' OR c.phone LIKE '%' || $1 || '%')
        GROUP BY c.id
        ORDER BY c.name ASC
        LIMIT $2 OFFSET $3`,
      [search, limit, offset],
    );

    return rows;
  });
}

export type CreateCustomerInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem cria — só gerente/admin pode autorizar limite de fiado. */
  role: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  creditLimit?: number;
};

export function canSetCreditLimit(role: string): boolean {
  return role === 'pharmacy_admin' || role === 'manager';
}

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

  const creditLimit = input.creditLimit ?? 0;
  if (!Number.isFinite(creditLimit) || creditLimit < 0) {
    throw new CustomerError('Limite de fiado inválido.', 400);
  }
  if (creditLimit > 0 && !canSetCreditLimit(input.role)) {
    throw new CustomerError(
      'Só o gerente ou administrador pode autorizar limite de fiado.',
      403,
    );
  }

  const customer = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const { rows } = await client.query<{ id: string; name: string }>(
        `INSERT INTO customers
           (tenant_id, name, phone, email, notes, credit_limit)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, name`,
        [
          input.tenantId,
          name,
          input.phone?.trim() || null,
          email,
          // Notas são dados sensíveis: quem não as pode ler (técnico)
          // também não as grava pelo cadastro rápido do POS.
          canSeeCustomerFinancials(input.role)
            ? input.notes?.trim() || null
            : null,
          creditLimit.toFixed(2),
        ],
      );

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'customer.created',
        entity: 'customer',
        entityId: rows[0].id,
        after: { name: rows[0].name, creditLimit: creditLimit.toFixed(2) },
      });
      return rows[0];
    },
  );

  return customer;
}

export async function setCustomerCreditLimit(input: {
  tenantId: string;
  userId: string;
  role: string;
  customerId: string;
  creditLimit: number;
}): Promise<void> {
  if (!canSetCreditLimit(input.role)) {
    throw new CustomerError(
      'Só o gerente ou administrador pode autorizar limite de fiado.',
      403,
    );
  }
  if (!Number.isFinite(input.creditLimit) || input.creditLimit < 0) {
    throw new CustomerError('Limite de fiado inválido.', 400);
  }

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const current = await client.query<{ credit_limit: string }>(
        `SELECT credit_limit::text FROM customers
          WHERE id = $1 AND anonymized_at IS NULL FOR UPDATE`,
        [input.customerId],
      );
      if (current.rowCount === 0) {
        throw new CustomerError('Cliente inexistente.', 404);
      }
      await client.query(
        `UPDATE customers SET credit_limit = $2, updated_at = now()
          WHERE id = $1 AND anonymized_at IS NULL`,
        [input.customerId, input.creditLimit.toFixed(2)],
      );
      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'customer.credit_limit',
        entity: 'customer',
        entityId: input.customerId,
        before: { creditLimit: current.rows[0].credit_limit },
        after: { creditLimit: input.creditLimit.toFixed(2) },
      });
      return current.rows[0].credit_limit;
    },
  );
}
