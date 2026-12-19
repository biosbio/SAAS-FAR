import { writeAudit } from './audit';
import { withTenant } from './db';

export class CreditError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CreditError';
    this.status = status;
  }
}

export type CreditSaleRow = {
  id: string;
  number: string;
  total: string;
  credit: string;
  created_at: string;
};

export type CustomerPaymentRow = {
  id: string;
  amount: string;
  method: string;
  reference: string | null;
  created_at: string;
  received_by_name: string | null;
};

export type CustomerAccount = {
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  };
  balance: string;
  creditSales: CreditSaleRow[];
  payments: CustomerPaymentRow[];
};

export async function getCustomerAccount(
  tenantId: string,
  userId: string,
  customerId: string,
): Promise<CustomerAccount | null> {
  return withTenant({ tenantId, userId }, async (client) => {
    const customer = await client.query<CustomerAccount['customer']>(
      `SELECT id, name, phone, email
         FROM customers
        WHERE id = $1 AND anonymized_at IS NULL`,
      [customerId],
    );

    if (customer.rowCount === 0) return null;

    const balance = await client.query<{ balance: string }>(
      `SELECT (
                coalesce((
                  SELECT sum(p.amount)
                    FROM payments p
                    JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
                   WHERE p.tenant_id = $1 AND s.customer_id = $2
                     AND p.method = 'credit' AND s.status = 'completed'
                ), 0)
                - coalesce((
                  SELECT sum(cp.amount)
                    FROM customer_payments cp
                   WHERE cp.tenant_id = $1 AND cp.customer_id = $2
                ), 0)
              )::text AS balance`,
      [tenantId, customerId],
    );

    const creditSales = await client.query<CreditSaleRow>(
      `SELECT s.id, s.series || '/' || s.number AS number, s.total::text,
              p.amount::text AS credit, s.created_at
         FROM sales s
         JOIN payments p ON p.sale_id = s.id AND p.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1 AND s.customer_id = $2
          AND p.method = 'credit' AND s.status = 'completed'
        ORDER BY s.created_at DESC
        LIMIT 50`,
      [tenantId, customerId],
    );

    const payments = await client.query<CustomerPaymentRow>(
      `SELECT cp.id, cp.amount::text, cp.method, cp.reference, cp.created_at,
              u.full_name AS received_by_name
         FROM customer_payments cp
         LEFT JOIN users u ON u.id = cp.received_by
        WHERE cp.tenant_id = $1 AND cp.customer_id = $2
        ORDER BY cp.created_at DESC
        LIMIT 50`,
      [tenantId, customerId],
    );

    return {
      customer: customer.rows[0],
      balance: balance.rows[0]?.balance ?? '0',
      creditSales: creditSales.rows,
      payments: payments.rows,
    };
  });
}

export type RegisterCustomerPaymentInput = {
  tenantId: string;
  userId: string;
  customerId: string;
  amount: number;
  method: 'cash' | 'orange_money' | 'teletaku' | 'psi_cedeao' | 'card' | 'bank_transfer';
  reference?: string | null;
  notes?: string | null;
};

const DIGITAL = new Set(['orange_money', 'teletaku', 'psi_cedeao']);

export async function registerCustomerPayment(
  input: RegisterCustomerPaymentInput,
): Promise<{ id: string; balance: string }> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new CreditError('Valor do pagamento inválido.', 400);
  }

  if (DIGITAL.has(input.method) && !input.reference?.trim()) {
    throw new CreditError(
      'Pagamentos digitais exigem uma referência de confirmação.',
      400,
    );
  }

  const result = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const customer = await client.query(
        'SELECT 1 FROM customers WHERE id = $1 AND anonymized_at IS NULL',
        [input.customerId],
      );

      if (customer.rowCount === 0) {
        throw new CreditError('Cliente inexistente.', 404);
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO customer_payments
           (tenant_id, customer_id, amount, method, reference, received_by,
            notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          input.tenantId,
          input.customerId,
          input.amount.toFixed(2),
          input.method,
          input.reference?.trim() || null,
          input.userId,
          input.notes?.trim() || null,
        ],
      );

      const balance = await client.query<{ balance: string }>(
        `SELECT (
                  coalesce((
                    SELECT sum(p.amount)
                      FROM payments p
                      JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
                     WHERE p.tenant_id = $1 AND s.customer_id = $2
                       AND p.method = 'credit' AND s.status = 'completed'
                  ), 0)
                  - coalesce((
                    SELECT sum(cp.amount)
                      FROM customer_payments cp
                     WHERE cp.tenant_id = $1 AND cp.customer_id = $2
                  ), 0)
                )::text AS balance`,
        [input.tenantId, input.customerId],
      );

      return {
        id: inserted.rows[0].id,
        balance: balance.rows[0]?.balance ?? '0',
      };
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'customer.payment',
    entity: 'customer',
    entityId: input.customerId,
    after: { amount: input.amount.toFixed(2), method: input.method },
  });

  return result;
}
