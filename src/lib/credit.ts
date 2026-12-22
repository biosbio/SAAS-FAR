import { insertAudit } from './audit';
import {
  initialPaymentStatus,
  lockOpenCashSession,
  paymentReferenceAlreadyUsed,
  requiresReference,
} from './cash';
import { withTenant } from './db';
import { can } from './rbac';

export class CreditError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CreditError';
    this.status = status;
  }
}

/**
 * Saldo de fiado do cliente ($1 tenant, $2 cliente):
 * fiado de vendas concluídas
 * − pagamentos de dívida CONFIRMADOS (digital por validar não baixa)
 * + lançamentos compensatórios (anulação de fiado já pago repõe o
 *   saldo, nunca fica negativo reutilizável acima do limite).
 */
export function customerBalanceSql(excludeSaleParam?: string): string {
  const exclude = excludeSaleParam ? ` AND s.id <> ${excludeSaleParam}` : '';
  return `(
    coalesce((
      SELECT sum(p.amount)
        FROM payments p
        JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
       WHERE p.tenant_id = $1 AND s.customer_id = $2
         AND p.method = 'credit' AND s.status = 'completed'${exclude}
    ), 0)
    - coalesce((
      SELECT sum(cp.amount)
        FROM customer_payments cp
       WHERE cp.tenant_id = $1 AND cp.customer_id = $2
         AND cp.status = 'confirmed'
    ), 0)
    + coalesce((
      SELECT sum(a.amount)
        FROM customer_balance_adjustments a
       WHERE a.tenant_id = $1 AND a.customer_id = $2
    ), 0)
  )`;
}

/** Quem pode ver dívida/notas/limite do cliente (técnico: só POS). */
export function canSeeCustomerFinancials(role?: string): boolean {
  return Boolean(
    role && (can(role, 'payments.validate') || can(role, 'reports.view')),
  );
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
  status: string;
  created_at: string;
  received_by: string | null;
  received_by_name: string | null;
  confirmed_by_name: string | null;
  rejected_by_name: string | null;
  rejection_reason: string | null;
};

export type CustomerAccount = {
  /** false = técnico: só nome/telefone, sem dívida/limite/histórico. */
  financialsVisible: boolean;
  /** Saldo bruto; negativo só em dados legados por compensar. */
  rawBalance: string | null;
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    credit_limit: string | null;
  };
  balance: string | null;
  creditSales: CreditSaleRow[];
  payments: CustomerPaymentRow[];
};

export async function getCustomerAccount(
  tenantId: string,
  userId: string,
  customerId: string,
  role?: string,
): Promise<CustomerAccount | null> {
  // Sem reports.view, só os próprios registos: o histórico completo de
  // pagamentos permitiria reconstruir o esperado do turno (24).
  // Técnico nem dívida/limite/histórico vê: só nome e telefone (POS).
  const financialsVisible = canSeeCustomerFinancials(role);
  const ownOnly = !role || !can(role, 'reports.view');
  return withTenant({ tenantId, userId }, async (client) => {
    const customer = await client.query<CustomerAccount['customer']>(
      `SELECT id, name, phone, email, credit_limit::text
         FROM customers
        WHERE id = $1 AND anonymized_at IS NULL`,
      [customerId],
    );

    if (customer.rowCount === 0) return null;

    if (!financialsVisible) {
      const row = customer.rows[0];
      return {
        financialsVisible,
        customer: { ...row, email: null, credit_limit: null },
        rawBalance: null,
        balance: null,
        creditSales: [],
        payments: [],
      };
    }

    const balance = await client.query<{ balance: string }>(
      `SELECT ${customerBalanceSql()}::text AS balance`,
      [tenantId, customerId],
    );

    const creditSales = await client.query<CreditSaleRow>(
      `SELECT s.id, s.series || '/' || s.number AS number, s.total::text,
              p.amount::text AS credit, s.created_at
         FROM sales s
         JOIN payments p ON p.sale_id = s.id AND p.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1 AND s.customer_id = $2
          AND p.method = 'credit' AND s.status = 'completed'
          AND ($3::boolean IS FALSE OR s.cashier_id = $4)
        ORDER BY s.created_at DESC
        LIMIT 50`,
      [tenantId, customerId, ownOnly, userId],
    );

    const payments = await client.query<CustomerPaymentRow>(
      `SELECT cp.id, cp.amount::text, cp.method, cp.reference,
              cp.status::text, cp.created_at, cp.received_by,
              u.full_name AS received_by_name,
              uc.full_name AS confirmed_by_name,
              ur.full_name AS rejected_by_name, cp.rejection_reason
         FROM customer_payments cp
         LEFT JOIN users u ON u.id = cp.received_by
         LEFT JOIN users uc ON uc.id = cp.confirmed_by
         LEFT JOIN users ur ON ur.id = cp.rejected_by
        WHERE cp.tenant_id = $1 AND cp.customer_id = $2
          AND ($3::boolean IS FALSE OR cp.received_by = $4)
        ORDER BY cp.created_at DESC
        LIMIT 50`,
      [tenantId, customerId, ownOnly, userId],
    );

    const rawBalance = balance.rows[0]?.balance ?? '0';
    return {
      financialsVisible,
      customer: customer.rows[0],
      rawBalance,
      // Dívida nunca é negativa na apresentação nem utilizável (38).
      balance: Math.max(0, Number(rawBalance)).toFixed(2),
      creditSales: creditSales.rows,
      payments: payments.rows,
    };
  });
}

export type RegisterCustomerPaymentInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem regista — exige payments.validate (14). */
  role: string;
  customerId: string;
  amount: number;
  method: 'cash' | 'orange_money' | 'teletaku' | 'psi_cedeao' | 'card' | 'bank_transfer';
  reference?: string | null;
  notes?: string | null;
};

export async function registerCustomerPayment(
  input: RegisterCustomerPaymentInput,
): Promise<{ id: string; balance: string; status: string }> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new CreditError('Valor do pagamento inválido.', 400);
  }

  if (!can(input.role, 'payments.validate')) {
    throw new CreditError(
      'Este perfil não pode registar pagamentos de dívida. Peça a um gerente ou administrador.',
      403,
    );
  }

  if (requiresReference(input.method) && !input.reference?.trim()) {
    throw new CreditError(
      'Pagamentos sem dinheiro vivo exigem uma referência de confirmação.',
      400,
    );
  }

  const result = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      // Sem caixa aberta o pagamento escapa à conferência (29/30):
      // bloqueia a sessão, exige que exista e liga o pagamento a ela.
      const cashSession = await lockOpenCashSession(client);
      if (!cashSession) {
        throw new CreditError(
          'Não há caixa aberta. Abra a caixa antes de receber pagamentos de dívida.',
          409,
        );
      }

      if (requiresReference(input.method)) {
        const used = await paymentReferenceAlreadyUsed(
          client,
          input.tenantId,
          input.method,
          input.reference!.trim(),
        );
        if (used) {
          throw new CreditError(
            'Esta referência de pagamento já foi usada. Confirme a referência no comprovativo.',
            409,
          );
        }
      }

      const customer = await client.query(
        `SELECT 1 FROM customers
          WHERE id = $1 AND anonymized_at IS NULL
          FOR UPDATE`,
        [input.customerId],
      );

      if (customer.rowCount === 0) {
        throw new CreditError('Cliente inexistente.', 404);
      }

      const current = await client.query<{
        balance: string;
        pending: string;
      }>(
        `SELECT ${customerBalanceSql()}::text AS balance,
                coalesce((
                  SELECT sum(cp.amount) FROM customer_payments cp
                   WHERE cp.tenant_id = $1 AND cp.customer_id = $2
                     AND cp.status = 'pending'
                ), 0)::text AS pending`,
        [input.tenantId, input.customerId],
      );

      // Por validar ainda não baixou a dívida, mas já está reclamado:
      // registar outra vez por cima duplicaria o recebimento.
      const pendingAlready = Number(current.rows[0]?.pending ?? 0);
      if (
        input.amount + pendingAlready >
        Number(current.rows[0]?.balance ?? 0) + 0.001
      ) {
        throw new CreditError(
          pendingAlready > 0
            ? 'O pagamento excede a dívida por regularizar (há pagamento digital por validar). Valide-o antes de registar outro.'
            : 'O pagamento excede a dívida atual do cliente.',
          400,
        );
      }

      // Digital fica por validar por outro utilizador; dinheiro vivo
      // confirma no registo. Só confirmado baixa a dívida.
      const status = initialPaymentStatus(input.method);

      let inserted: { rows: Array<{ id: string }> };
      try {
        inserted = await client.query<{ id: string }>(
          `INSERT INTO customer_payments
             (tenant_id, customer_id, amount, method, reference, received_by,
              notes, cash_session_id, status, confirmed_by, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::app.payment_status,
                   CASE WHEN $9::text = 'confirmed' THEN $6::uuid END,
                   CASE WHEN $9::text = 'confirmed' THEN now() END)
           RETURNING id`,
          [
            input.tenantId,
            input.customerId,
            input.amount.toFixed(2),
            input.method,
            input.reference?.trim() || null,
            input.userId,
            input.notes?.trim() || null,
            cashSession.id,
            status,
          ],
        );
      } catch (error) {
        if (
          error instanceof Error &&
          (error as { code?: string }).code === '23505'
        ) {
          throw new CreditError(
            'Esta referência de pagamento já foi usada. Confirme a referência no comprovativo.',
            409,
          );
        }
        throw error;
      }

      const balance = await client.query<{ balance: string }>(
        `SELECT ${customerBalanceSql()}::text AS balance`,
        [input.tenantId, input.customerId],
      );

      const balanceAfter = Math.max(
        0,
        Number(balance.rows[0]?.balance ?? 0),
      ).toFixed(2);
      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'customer.payment',
        entity: 'customer',
        entityId: input.customerId,
        before: {
          balance: Math.max(
            0,
            Number(current.rows[0]?.balance ?? 0),
          ).toFixed(2),
        },
        after: {
          paymentId: inserted.rows[0].id,
          amount: input.amount.toFixed(2),
          method: input.method,
          reference: input.reference?.trim() || null,
          status,
          cashSessionId: cashSession.id,
          balance: balanceAfter,
        },
      });

      return {
        id: inserted.rows[0].id,
        balance: balanceAfter,
        status,
      };
    },
  );

  return result;
}
