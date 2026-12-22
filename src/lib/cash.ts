import type { PoolClient } from 'pg';
import { hmacSign } from './crypto';
import { insertAudit } from './audit';
import { withTenant } from './db';
import { can } from './rbac';

export class CashError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CashError';
    this.status = status;
  }
}

export const CASH_METHODS = [
  'cash',
  'orange_money',
  'teletaku',
  'psi_cedeao',
  'card',
  'bank_transfer',
  // Fiado não é dinheiro em caixa: fica fora da conferência.
] as const;

export type CashMethod = (typeof CASH_METHODS)[number];

/** Métodos que não são dinheiro vivo nem fiado: exigem referência única. */
export const REFERENCE_METHODS = new Set<string>([
  'orange_money',
  'teletaku',
  'psi_cedeao',
  'card',
  'bank_transfer',
]);

export function requiresReference(method: string): boolean {
  return REFERENCE_METHODS.has(method);
}

/**
 * Estado inicial de um pagamento registado pelo vendedor/recebedor:
 * digital (referência) fica «por validar» — quem vende não confirma o
 * próprio recebimento; outro utilizador com payments.validate confirma
 * depois, sem bloquear a venda. Dinheiro vivo confirma no registo
 * (está fisicamente na caixa) e fiado é dívida, não recebimento.
 */
export function initialPaymentStatus(
  method: string,
): 'pending' | 'confirmed' {
  return requiresReference(method) ? 'pending' : 'confirmed';
}

export type CashState = {
  session: {
    id: string;
    opened_at: string;
    opened_by: string;
    terminal: string | null;
  } | null;
  /** Esperado CONFIRMADO por método (digital por validar fica fora). */
  expected: Record<string, string>;
  /** Digital registado mas ainda por validar, por método. */
  pendingValidation: Record<string, string>;
  total: string;
  pendingTotal: string;
  salesCount: number;
  /** Contagem cega: esperado escondido de quem fecha sem reports.view. */
  blind: boolean;
};

type ExpectedTotals = {
  /** Esperado CONFIRMADO por método (digital por validar fica fora). */
  expected: Record<string, string>;
  /** Digital registado mas ainda por validar, por método. */
  pendingValidation: Record<string, string>;
  /** Confirmado + por validar − reembolsos: total reclamado que a
   *  contagem do fecho confere, método a método. */
  claimed: Record<string, string>;
  total: string;
  pendingTotal: string;
  salesCount: number;
};

/**
 * Bloqueia a sessão de caixa aberta do tenant (FOR UPDATE) dentro da
 * transação de quem chama. Vendas, pagamentos de dívida, anulações e o
 * fecho passam todos por este bloqueio: nada entra nem sai da caixa
 * enquanto o fecho calcula o esperado (achados 36/67). Devolve null se
 * não houver caixa aberta (ou se ela fechar enquanto esperávamos).
 */
export async function lockOpenCashSession(
  client: PoolClient,
): Promise<{ id: string; opened_at: string } | null> {
  const { rows } = await client.query<{ id: string; opened_at: string }>(
    `SELECT id, opened_at FROM cash_sessions
      WHERE status = 'open'
      ORDER BY opened_at DESC
      LIMIT 1
      FOR UPDATE`,
  );
  return rows[0] ?? null;
}

/**
 * Referência de pagamento não-dinheiro tem de ser única por tenant+método
 * em TODAS as tabelas onde dinheiro entra/sai: pagamentos de venda,
 * pagamentos de dívida e reembolsos de anulação (achados 28/35). A tabela
 * payments é particionada e não tem índice único, por isso serializamos
 * com advisory lock transacional sobre (tenant, método, referência) e
 * verificamos dentro da transação. Quem chama lança o seu erro se true.
 */
export async function paymentReferenceAlreadyUsed(
  client: PoolClient,
  tenantId: string,
  method: string,
  reference: string,
): Promise<boolean> {
  const normalized = reference.trim();
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `payref:${tenantId}:${method}:${normalized.toLowerCase()}`,
  ]);
  const { rows } = await client.query<{ used: boolean }>(
    `SELECT (
       EXISTS (SELECT 1 FROM payments
                WHERE tenant_id = $1 AND method = $2::app.payment_method
                  AND reference IS NOT NULL
                  AND lower(btrim(reference)) = lower($3))
       OR EXISTS (SELECT 1 FROM customer_payments
                WHERE tenant_id = $1 AND method = $2::app.payment_method
                  AND reference IS NOT NULL
                  AND lower(btrim(reference)) = lower($3))
       OR EXISTS (SELECT 1 FROM sales
                WHERE tenant_id = $1
                  AND refund_method = $2::app.payment_method
                  AND refund_reference IS NOT NULL
                  AND lower(btrim(refund_reference)) = lower($3))
     ) AS used`,
    [tenantId, method, normalized],
  );
  return rows[0]?.used ?? false;
}

/**
 * Esperado da sessão: pagamentos ligados a ESTA sessão
 * (sales.cash_session_id / customer_payments.cash_session_id), menos os
 * reembolsos de anulações registados durante a sessão. Registos antigos
 * sem sessão ligada (anteriores à ligação) contam pela janela temporal
 * de abertura, para não desaparecerem da conferência do turno em curso.
 *
 * Anulação na mesma sessão da venda: os pagamentos originais continuam a
 * contar (venda anulada COM reembolso registado) e o reembolso subtrai —
 * líquido zero no mesmo método, e saída visível se o reembolso for por
 * outro método. Anulação em sessão posterior: só subtrai o reembolso na
 * sessão em que ele sai; o fecho antigo fica intacto (achado 37).
 */
async function expectedForSession(
  client: PoolClient,
  sessionId: string,
  openedAt: string,
): Promise<ExpectedTotals> {
  // Digital por validar (status='pending') nunca entra no esperado
  // confirmado: fica em pendingValidation até outro utilizador com
  // payments.validate confirmar a referência. A contagem do fecho
  // confere contra o total reclamado (confirmado + por validar).
  const salePayments = await client.query<{
    method: string;
    status: string;
    total: string;
  }>(
    `SELECT p.method::text, p.status::text, sum(p.amount)::text AS total
       FROM payments p
       JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
      WHERE p.method <> 'credit'
        AND p.status IN ('confirmed', 'pending')
        AND (s.status = 'completed'
             OR (s.status = 'voided' AND s.refund_amount IS NOT NULL
                 AND p.status = 'confirmed'))
        AND (s.cash_session_id = $1
             OR (s.cash_session_id IS NULL AND p.created_at >= $2))
      GROUP BY p.method, p.status`,
    [sessionId, openedAt],
  );

  const debtPayments = await client.query<{
    method: string;
    status: string;
    total: string;
  }>(
    `SELECT method::text, status::text, sum(amount)::text AS total
       FROM customer_payments
      WHERE status IN ('confirmed', 'pending')
        AND (cash_session_id = $1
             OR (cash_session_id IS NULL AND created_at >= $2))
      GROUP BY method, status`,
    [sessionId, openedAt],
  );

  const refunds = await client.query<{ method: string; total: string }>(
    `SELECT refund_method::text AS method, sum(refund_amount)::text AS total
       FROM sales
      WHERE status = 'voided'
        AND refund_amount IS NOT NULL AND refund_amount > 0
        AND refund_method IS NOT NULL
        AND voided_at >= $1
      GROUP BY refund_method`,
    [openedAt],
  );

  const sales = await client.query<{ sales: number }>(
    `SELECT count(*)::int AS sales
       FROM sales
      WHERE status = 'completed'
        AND (cash_session_id = $1
             OR (cash_session_id IS NULL AND created_at >= $2))`,
    [sessionId, openedAt],
  );

  const confirmed = new Map<string, number>();
  const pending = new Map<string, number>();
  for (const row of [...salePayments.rows, ...debtPayments.rows]) {
    const target = row.status === 'pending' ? pending : confirmed;
    target.set(row.method, (target.get(row.method) ?? 0) + Number(row.total));
  }
  for (const row of refunds.rows) {
    confirmed.set(
      row.method,
      (confirmed.get(row.method) ?? 0) - Number(row.total),
    );
  }

  const expected: Record<string, string> = {};
  const pendingValidation: Record<string, string> = {};
  const claimed: Record<string, string> = {};
  let total = 0;
  let pendingTotal = 0;
  for (const method of new Set([...confirmed.keys(), ...pending.keys()])) {
    const confirmedValue = confirmed.get(method) ?? 0;
    const pendingValue = pending.get(method) ?? 0;
    if (confirmed.has(method)) expected[method] = confirmedValue.toFixed(2);
    if (pendingValue !== 0) {
      pendingValidation[method] = pendingValue.toFixed(2);
    }
    claimed[method] = (confirmedValue + pendingValue).toFixed(2);
    total += confirmedValue;
    pendingTotal += pendingValue;
  }

  return {
    expected,
    pendingValidation,
    claimed,
    total: total.toFixed(2),
    pendingTotal: pendingTotal.toFixed(2),
    salesCount: sales.rows[0]?.sales ?? 0,
  };
}

/** Diferenças por método; justificação se QUALQUER método diferir (68). */
export function cashDifferences(
  expected: Record<string, string>,
  countedInput: Partial<Record<CashMethod, number>>,
): {
  counted: Record<string, string>;
  difference: Record<string, string>;
  totalDifference: number;
  needsJustification: boolean;
} {
  const counted: Record<string, string> = {};
  const difference: Record<string, string> = {};
  let totalDifference = 0;
  let needsJustification = false;

  for (const method of CASH_METHODS) {
    const expectedValue = Number(expected[method] ?? 0);
    // Método omitido conta como zero contado — nunca revelamos quais
    // métodos têm esperado > 0 (oráculo do achado 53).
    const value = countedInput[method] ?? 0;
    if (!Number.isFinite(value) || value < 0) {
      throw new CashError('Valor contado inválido.', 400);
    }
    const diff = Number((value - expectedValue).toFixed(2));
    counted[method] = value.toFixed(2);
    difference[method] = diff.toFixed(2);
    totalDifference = Number((totalDifference + diff).toFixed(2));
    if (Math.abs(diff) > 0.005) needsJustification = true;
  }

  return { counted, difference, totalDifference, needsJustification };
}

export async function getCashState(
  tenantId: string,
  userId: string,
  role?: string,
): Promise<CashState> {
  // Contagem cega (17): quem fecha sem reports.view (técnico) não vê o
  // esperado nem o total do turno antes de submeter a contagem. Quem tem
  // reports.view já pode reconstruir pelos relatórios; esconder seria
  // teatro. Sem papel conhecido, falha fechado (cego).
  const blind = !role || !can(role, 'reports.view');

  return withTenant({ tenantId, userId }, async (client) => {
    const session = await client.query<{
      id: string;
      opened_at: string;
      opened_by: string;
      terminal: string | null;
    }>(
      `SELECT c.id, c.opened_at, u.full_name AS opened_by, t.name AS terminal
         FROM cash_sessions c
         LEFT JOIN users u ON u.id = c.opened_by
         LEFT JOIN terminals t ON t.id = c.terminal_id
        WHERE c.status = 'open'
        ORDER BY c.opened_at DESC
        LIMIT 1`,
    );

    const open = session.rows[0] ?? null;

    if (!open) {
      return {
        session: null,
        expected: {},
        pendingValidation: {},
        total: '0',
        pendingTotal: '0',
        salesCount: 0,
        blind,
      };
    }

    if (blind) {
      return {
        session: open,
        expected: {},
        pendingValidation: {},
        total: '0',
        pendingTotal: '0',
        salesCount: 0,
        blind,
      };
    }

    const totals = await expectedForSession(client, open.id, open.opened_at);

    return {
      session: open,
      expected: totals.expected,
      pendingValidation: totals.pendingValidation,
      total: totals.total,
      pendingTotal: totals.pendingTotal,
      salesCount: totals.salesCount,
      blind,
    };
  });
}

export async function openCashSession(
  tenantId: string,
  userId: string,
): Promise<{ id: string }> {
  let opened: { id: string };
  try {
    opened = await withTenant({ tenantId, userId }, async (client) => {
      // Serializa aberturas concorrentes do tenant (44/87); o índice
      // único parcial (tenant_id WHERE status='open') é a rede final.
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [`cash-open:${tenantId}`],
      );

      const existing = await client.query(
        `SELECT 1 FROM cash_sessions WHERE status = 'open' LIMIT 1`,
      );

      if (existing.rowCount !== 0) {
        throw new CashError('Já existe uma caixa aberta.', 409);
      }

      const terminal = await client.query<{ id: string }>(
        `SELECT id FROM terminals WHERE is_active ORDER BY created_at ASC LIMIT 1`,
      );

      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO cash_sessions (tenant_id, terminal_id, opened_by, status)
         VALUES ($1, $2, $3, 'open')
         RETURNING id`,
        [tenantId, terminal.rows[0]?.id ?? null, userId],
      );

      await insertAudit(client, {
        tenantId,
        actorUserId: userId,
        action: 'cash.opened',
        entity: 'cash_session',
        entityId: rows[0].id,
      });
      return { id: rows[0].id };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error as { code?: string }).code === '23505'
    ) {
      throw new CashError('Já existe uma caixa aberta.', 409);
    }
    throw error;
  }

  return opened;
}

export type CloseCashInput = {
  tenantId: string;
  userId: string;
  counted: Partial<Record<CashMethod, number>>;
  notes?: string | null;
};

/** Tentativas de fecho falhadas permitidas por utilizador/sessão. */
export const MAX_CLOSE_FAILURES = 3;
/** Teto por sessão de caixa (rodar de utilizador não renova a sondagem). */
export const MAX_CLOSE_FAILURES_PER_SESSION = 9;
export const CLOSE_FAILURE_WINDOW_MINUTES = 30;

type CloseOutcome =
  | {
      kind: 'closed';
      expected: Record<string, string>;
      pendingValidation: Record<string, string>;
      difference: Record<string, string>;
      totalDifference: string;
    }
  | { kind: 'failed' }
  | { kind: 'limited' };

export async function closeCashSession(input: CloseCashInput): Promise<{
  expected: Record<string, string>;
  pendingValidation: Record<string, string>;
  difference: Record<string, string>;
  totalDifference: string;
}> {
  // Fecho numa só transação: bloqueia a sessão (vendas/pagamentos/
  // anulações esperam pelo mesmo bloqueio), recalcula o esperado nesse
  // instante e grava. Nada escapa entre o cálculo e o fecho (67).
  //
  // Sondagem da contagem cega: a recusa NÃO lança dentro da transação —
  // o contador de tentativas e a auditoria da falha cometem na mesma
  // transação, ainda com a sessão bloqueada. Tentativas em paralelo
  // esperam pelo bloqueio e veem o contador já atualizado; antes, a
  // auditoria era escrita depois do rollback e N sondas paralelas
  // passavam todas pelo limite.
  const outcome = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client): Promise<CloseOutcome> => {
      const open = await lockOpenCashSession(client);

      if (!open) {
        throw new CashError('Não há caixa aberta.', 409);
      }

      const attempts = await client.query<{
        user_id: string;
        failures: number;
        active: boolean;
      }>(
        `SELECT user_id, failures,
                last_failed_at > now() - ($2 || ' minutes')::interval
                  AS active
           FROM cash_close_attempts
          WHERE cash_session_id = $1`,
        [open.id, String(CLOSE_FAILURE_WINDOW_MINUTES)],
      );
      const activeFailures = attempts.rows.filter((row) => row.active);
      const myFailures =
        activeFailures.find((row) => row.user_id === input.userId)
          ?.failures ?? 0;
      const sessionFailures = activeFailures.reduce(
        (sum, row) => sum + row.failures,
        0,
      );
      if (
        myFailures >= MAX_CLOSE_FAILURES ||
        sessionFailures >= MAX_CLOSE_FAILURES_PER_SESSION
      ) {
        return { kind: 'limited' };
      }

      const totals = await expectedForSession(client, open.id, open.opened_at);
      // A contagem confere contra o total reclamado (confirmado + por
      // validar − reembolsos); o esperado confirmado fica separado.
      const { counted, difference, totalDifference, needsJustification } =
        cashDifferences(totals.claimed, input.counted);

      if (needsJustification && (!input.notes || input.notes.trim().length < 5)) {
        await client.query(
          `INSERT INTO cash_close_attempts
             (tenant_id, cash_session_id, user_id, failures, last_failed_at)
           VALUES ($1, $2, $3, 1, now())
           ON CONFLICT (tenant_id, cash_session_id, user_id)
           DO UPDATE SET
             failures = CASE
               WHEN cash_close_attempts.last_failed_at
                    <= now() - ($4 || ' minutes')::interval
               THEN 1
               ELSE cash_close_attempts.failures + 1
             END,
             last_failed_at = now()`,
          [
            input.tenantId,
            open.id,
            input.userId,
            String(CLOSE_FAILURE_WINDOW_MINUTES),
          ],
        );
        // Auditoria da falha na mesma transação (sem esperado/diferença:
        // a mensagem e o registo não são um oráculo do total).
        await insertAudit(client, {
          tenantId: input.tenantId,
          actorUserId: input.userId,
          action: 'cash.close_failed',
          entity: 'cash_session',
          entityId: open.id,
          after: { counted: input.counted },
        });
        return { kind: 'failed' };
      }

      const signature = hmacSign(
        JSON.stringify({
          session: open.id,
          closedBy: input.userId,
          expected: totals.expected,
          pendingValidation: totals.pendingValidation,
          counted,
          difference,
        }),
      );

      const updated = await client.query(
        `UPDATE cash_sessions
            SET status = 'closed',
                closed_by = $2,
                closed_at = now(),
                expected = $3::jsonb,
                pending_validation = $4::jsonb,
                counted = $5::jsonb,
                difference = $6::jsonb,
                notes = $7,
                signature_hash = $8
          WHERE id = $1
            AND status = 'open'`,
        [
          open.id,
          input.userId,
          JSON.stringify(totals.expected),
          JSON.stringify(totals.pendingValidation),
          JSON.stringify(counted),
          JSON.stringify(difference),
          input.notes?.trim() || null,
          signature,
        ],
      );

      if (updated.rowCount === 0) {
        throw new CashError('A caixa já foi fechada.', 409);
      }

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: 'cash.closed',
        entity: 'cash_session',
        entityId: open.id,
        after: {
          expected: totals.expected,
          pendingValidation: totals.pendingValidation,
          counted,
          difference,
        },
        reason: input.notes?.trim() || null,
      });

      return {
        kind: 'closed',
        expected: totals.expected,
        pendingValidation: totals.pendingValidation,
        difference,
        totalDifference: totalDifference.toFixed(2),
      };
    },
  );

  if (outcome.kind === 'limited') {
    throw new CashError(
      'Demasiadas tentativas de fecho falhadas. Peça a um gerente ou administrador para fechar a caixa.',
      429,
    );
  }
  if (outcome.kind === 'failed') {
    // Mensagem genérica: não diz que método difere nem quanto.
    throw new CashError(
      'Fecho recusado. Confirme a contagem de todos os métodos e, se houver diferença, inclua uma justificação nas observações (mínimo 5 caracteres).',
      400,
    );
  }

  return {
    expected: outcome.expected,
    pendingValidation: outcome.pendingValidation,
    difference: outcome.difference,
    totalDifference: outcome.totalDifference,
  };
}

export type PendingDigitalPayment = {
  kind: 'sale' | 'customer';
  payment_id: string;
  sale_id: string | null;
  customer_id: string | null;
  method: string;
  amount: string;
  reference: string | null;
  created_at: string;
  registered_by: string | null;
  registered_by_name: string | null;
  context: string | null;
};

/**
 * Pagamentos digitais por validar — só para quem pode validar
 * (payments.validate); para os restantes nem a lista existe, porque
 * revelaria valores do turno a quem faz contagem cega.
 */
export async function listPendingDigitalPayments(
  tenantId: string,
  userId: string,
  role: string,
  limit = 50,
): Promise<PendingDigitalPayment[]> {
  if (!can(role, 'payments.validate')) return [];
  const capped = Math.min(Math.max(limit, 1), 200);
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<PendingDigitalPayment>(
      `SELECT * FROM (
         SELECT 'sale' AS kind, p.id AS payment_id, p.sale_id,
                s.customer_id, p.method::text AS method,
                p.amount::text AS amount, p.reference, p.created_at,
                s.cashier_id AS registered_by,
                u.full_name AS registered_by_name,
                'Venda ' || s.series || '/' || s.number AS context
           FROM payments p
           JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
           LEFT JOIN users u ON u.id = s.cashier_id
          WHERE p.status = 'pending' AND s.status = 'completed'
         UNION ALL
         SELECT 'customer' AS kind, cp.id AS payment_id, NULL AS sale_id,
                cp.customer_id, cp.method::text AS method,
                cp.amount::text AS amount, cp.reference, cp.created_at,
                cp.received_by AS registered_by,
                u.full_name AS registered_by_name,
                'Dívida de ' || c.name AS context
           FROM customer_payments cp
           JOIN customers c ON c.id = cp.customer_id
           LEFT JOIN users u ON u.id = cp.received_by
          WHERE cp.status = 'pending'
       ) pending
       ORDER BY created_at ASC
       LIMIT $1`,
      [capped],
    );
    return rows;
  });
}

export type ValidatePaymentInput = {
  tenantId: string;
  userId: string;
  role: string;
  kind: 'sale' | 'customer';
  /** Venda (kind=sale) ou cliente (kind=customer) dono do pagamento. */
  ownerId: string;
  paymentId: string;
};

/**
 * Confirma um pagamento digital «por validar»: exige payments.validate
 * e separação de funções — quem vendeu/recebeu não confirma o próprio
 * recebimento. Auditoria na mesma transação.
 */
export async function validateDigitalPayment(
  input: ValidatePaymentInput,
): Promise<{ id: string; status: string; method: string; amount: string }> {
  if (!can(input.role, 'payments.validate')) {
    throw new CashError(
      'Este perfil não pode validar pagamentos. Peça a um gerente ou administrador.',
      403,
    );
  }

  return withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      let method: string;
      let amount: string;
      let reference: string | null;
      let registeredBy: string | null;

      if (input.kind === 'sale') {
        const sale = await client.query<{
          status: string;
          cashier_id: string | null;
        }>('SELECT status, cashier_id FROM sales WHERE id = $1 FOR UPDATE', [
          input.ownerId,
        ]);
        if (sale.rowCount === 0) {
          throw new CashError('Venda inexistente.', 404);
        }
        if (sale.rows[0].status !== 'completed') {
          throw new CashError(
            'Pagamento de venda anulada não pode ser validado.',
            409,
          );
        }
        const payment = await client.query<{
          method: string;
          amount: string;
          reference: string | null;
          status: string;
        }>(
          `SELECT method::text, amount::text, reference, status::text
             FROM payments WHERE id = $1 AND sale_id = $2 FOR UPDATE`,
          [input.paymentId, input.ownerId],
        );
        if (payment.rowCount === 0) {
          throw new CashError('Pagamento inexistente.', 404);
        }
        ({ method, amount, reference } = payment.rows[0]);
        if (payment.rows[0].status !== 'pending') {
          throw new CashError('Este pagamento já não está por validar.', 409);
        }
        registeredBy = sale.rows[0].cashier_id;

        if (registeredBy && registeredBy === input.userId) {
          throw new CashError(
            'Quem fez a venda não pode validar o próprio pagamento. Peça a outro gerente ou administrador.',
            403,
          );
        }

        await client.query(
          `UPDATE payments
              SET status = 'confirmed', confirmed_by = $2,
                  confirmed_at = now()
            WHERE id = $1 AND status = 'pending'`,
          [input.paymentId, input.userId],
        );
      } else {
        const payment = await client.query<{
          method: string;
          amount: string;
          reference: string | null;
          status: string;
          received_by: string | null;
        }>(
          `SELECT method::text, amount::text, reference, status::text,
                  received_by
             FROM customer_payments
            WHERE id = $1 AND customer_id = $2 FOR UPDATE`,
          [input.paymentId, input.ownerId],
        );
        if (payment.rowCount === 0) {
          throw new CashError('Pagamento inexistente.', 404);
        }
        ({ method, amount, reference } = payment.rows[0]);
        if (payment.rows[0].status !== 'pending') {
          throw new CashError('Este pagamento já não está por validar.', 409);
        }
        registeredBy = payment.rows[0].received_by;

        if (registeredBy && registeredBy === input.userId) {
          throw new CashError(
            'Quem registou o pagamento não pode validá-lo. Peça a outro gerente ou administrador.',
            403,
          );
        }

        await client.query(
          `UPDATE customer_payments
              SET status = 'confirmed', confirmed_by = $2,
                  confirmed_at = now()
            WHERE id = $1 AND status = 'pending'`,
          [input.paymentId, input.userId],
        );
      }

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'payment.validated',
        entity: input.kind === 'sale' ? 'payment' : 'customer_payment',
        entityId: input.paymentId,
        before: { status: 'pending' },
        after: {
          status: 'confirmed',
          kind: input.kind,
          ownerId: input.ownerId,
          method,
          amount,
          reference,
          registeredBy,
        },
      });

      return { id: input.paymentId, status: 'confirmed', method, amount };
    },
  );
}

/** Motivo de rejeição: obrigatório e com substância (como a anulação). */
export const MIN_REJECTION_REASON = 5;

export function rejectionReasonError(reason: string): string | null {
  return reason.trim().length >= MIN_REJECTION_REASON
    ? null
    : `Indique o motivo da rejeição (mínimo ${MIN_REJECTION_REASON} caracteres).`;
}

/**
 * Destino do valor de uma venda cujo pagamento digital é rejeitado
 * (decisão do dono): com cliente vira fiado por cobrar desse cliente;
 * sem cliente fica sinalizado como valor por cobrar/perda. Nunca
 * desaparece nem a venda parece paga.
 */
export function rejectedSaleOutcome(
  customerId: string | null,
): 'credit' | 'uncollected' {
  return customerId ? 'credit' : 'uncollected';
}

export type RejectPaymentInput = ValidatePaymentInput & { reason: string };

/**
 * Rejeita um pagamento digital «por validar» (o dinheiro nunca entrou):
 * mesma separação de funções da validação — quem vendeu/recebeu não
 * rejeita o próprio registo — motivo obrigatório e auditoria na mesma
 * transação.
 *
 * - Pagamento de dívida: a dívida mantém-se (só 'confirmed' baixa) e,
 *   saindo do «por validar», liberta registar outro pagamento.
 * - Venda com cliente: o valor vira fiado dessa venda (linha 'credit'
 *   nova, o rejeitado fica intacto) e entra no saldo por cobrar do
 *   cliente, mesmo acima do limite — a dívida já foi incorrida, o
 *   limite trava fiado novo, não apaga este.
 * - Venda sem cliente: fica sinalizada como valor por cobrar/perda
 *   (listUncollectedRejectedPayments + detalhe da venda) até o admin
 *   resolver, p.ex. anulando a venda.
 * - A referência rejeitada continua queimada: a unicidade de
 *   referências não filtra por estado.
 */
export async function rejectDigitalPayment(
  input: RejectPaymentInput,
): Promise<{
  id: string;
  status: string;
  method: string;
  amount: string;
  outcome: 'debt_kept' | 'credit' | 'uncollected';
}> {
  if (!can(input.role, 'payments.validate')) {
    throw new CashError(
      'Este perfil não pode rejeitar pagamentos. Peça a um gerente ou administrador.',
      403,
    );
  }
  const reasonError = rejectionReasonError(input.reason);
  if (reasonError) {
    throw new CashError(reasonError, 400);
  }
  const reason = input.reason.trim();

  return withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      let method: string;
      let amount: string;
      let reference: string | null;
      let registeredBy: string | null;
      let outcome: 'debt_kept' | 'credit' | 'uncollected';
      let customerId: string | null = null;
      let creditPaymentId: string | null = null;

      if (input.kind === 'sale') {
        const sale = await client.query<{
          status: string;
          cashier_id: string | null;
          customer_id: string | null;
          created_at: string;
        }>(
          `SELECT status, cashier_id, customer_id,
                  created_at::text AS created_at
             FROM sales WHERE id = $1 FOR UPDATE`,
          [input.ownerId],
        );
        if (sale.rowCount === 0) {
          throw new CashError('Venda inexistente.', 404);
        }
        if (sale.rows[0].status !== 'completed') {
          throw new CashError(
            'Pagamento de venda anulada não pode ser rejeitado.',
            409,
          );
        }
        const payment = await client.query<{
          method: string;
          amount: string;
          reference: string | null;
          status: string;
        }>(
          `SELECT method::text, amount::text, reference, status::text
             FROM payments WHERE id = $1 AND sale_id = $2 FOR UPDATE`,
          [input.paymentId, input.ownerId],
        );
        if (payment.rowCount === 0) {
          throw new CashError('Pagamento inexistente.', 404);
        }
        ({ method, amount, reference } = payment.rows[0]);
        if (payment.rows[0].status !== 'pending') {
          throw new CashError('Este pagamento já não está por validar.', 409);
        }
        registeredBy = sale.rows[0].cashier_id;
        customerId = sale.rows[0].customer_id;

        if (registeredBy && registeredBy === input.userId) {
          throw new CashError(
            'Quem fez a venda não pode rejeitar o próprio pagamento. Peça a outro gerente ou administrador.',
            403,
          );
        }

        await client.query(
          `UPDATE payments
              SET status = 'rejected', rejected_by = $2,
                  rejected_at = now(), rejection_reason = $3
            WHERE id = $1 AND status = 'pending'`,
          [input.paymentId, input.userId, reason],
        );

        outcome = rejectedSaleOutcome(customerId);
        if (outcome === 'credit') {
          // Fiado da própria venda: entra no saldo do cliente pela
          // mesma fórmula do fiado normal. created_at = o da venda
          // (FK composta payments -> sales e partição certa), em texto
          // para não perder os microssegundos no driver.
          const credit = await client.query<{ id: string }>(
            `INSERT INTO payments
               (tenant_id, sale_id, method, amount, status,
                confirmed_by, confirmed_at, notes, created_at)
             VALUES ($1, $2, 'credit', $3, 'confirmed', $4, now(), $5,
                     $6::timestamptz)
             RETURNING id`,
            [
              input.tenantId,
              input.ownerId,
              amount,
              input.userId,
              `Fiado criado ao rejeitar pagamento digital ${method}` +
                `${reference ? ` (ref. ${reference})` : ''}: ${reason}`,
              sale.rows[0].created_at,
            ],
          );
          creditPaymentId = credit.rows[0].id;
        }
      } else {
        const payment = await client.query<{
          method: string;
          amount: string;
          reference: string | null;
          status: string;
          received_by: string | null;
        }>(
          `SELECT method::text, amount::text, reference, status::text,
                  received_by
             FROM customer_payments
            WHERE id = $1 AND customer_id = $2 FOR UPDATE`,
          [input.paymentId, input.ownerId],
        );
        if (payment.rowCount === 0) {
          throw new CashError('Pagamento inexistente.', 404);
        }
        ({ method, amount, reference } = payment.rows[0]);
        if (payment.rows[0].status !== 'pending') {
          throw new CashError('Este pagamento já não está por validar.', 409);
        }
        registeredBy = payment.rows[0].received_by;
        customerId = input.ownerId;

        if (registeredBy && registeredBy === input.userId) {
          throw new CashError(
            'Quem registou o pagamento não pode rejeitá-lo. Peça a outro gerente ou administrador.',
            403,
          );
        }

        await client.query(
          `UPDATE customer_payments
              SET status = 'rejected', rejected_by = $2,
                  rejected_at = now(), rejection_reason = $3
            WHERE id = $1 AND status = 'pending'`,
          [input.paymentId, input.userId, reason],
        );

        // A dívida nunca baixou (só 'confirmed' baixa) e o valor sai
        // do «por validar»: pode registar-se outro pagamento.
        outcome = 'debt_kept';
      }

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'payment.rejected',
        entity: input.kind === 'sale' ? 'payment' : 'customer_payment',
        entityId: input.paymentId,
        reason,
        before: { status: 'pending' },
        after: {
          status: 'rejected',
          kind: input.kind,
          ownerId: input.ownerId,
          customerId,
          method,
          amount,
          reference,
          registeredBy,
          outcome,
          creditPaymentId,
        },
      });

      return { id: input.paymentId, status: 'rejected', method, amount, outcome };
    },
  );
}

export type UncollectedRejectedPayment = {
  payment_id: string;
  sale_id: string;
  sale_number: string;
  method: string;
  amount: string;
  reference: string | null;
  rejection_reason: string | null;
  rejected_at: string | null;
  rejected_by_name: string | null;
  sale_created_at: string;
};

/**
 * Valores por cobrar/perda: pagamentos digitais rejeitados de vendas
 * sem cliente (não há a quem cobrar fiado). Derivado dos registos —
 * não há tabela paralela que possa divergir — e visível só a quem
 * valida pagamentos (gerente/admin), como a lista «por validar».
 * Sai da lista se a venda for anulada.
 */
export async function listUncollectedRejectedPayments(
  tenantId: string,
  userId: string,
  role: string,
  limit = 50,
): Promise<UncollectedRejectedPayment[]> {
  if (!can(role, 'payments.validate')) return [];
  const capped = Math.min(Math.max(limit, 1), 200);
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<UncollectedRejectedPayment>(
      `SELECT p.id AS payment_id, p.sale_id,
              s.series || '/' || s.number AS sale_number,
              p.method::text AS method, p.amount::text AS amount,
              p.reference, p.rejection_reason, p.rejected_at,
              u.full_name AS rejected_by_name,
              s.created_at AS sale_created_at
         FROM payments p
         JOIN sales s ON s.id = p.sale_id AND s.tenant_id = p.tenant_id
         LEFT JOIN users u ON u.id = p.rejected_by
        WHERE p.status = 'rejected'
          AND s.status = 'completed'
          AND s.customer_id IS NULL
        ORDER BY p.rejected_at ASC NULLS LAST
        LIMIT $1`,
      [capped],
    );
    return rows;
  });
}

export type CashHistoryRow = {
  id: string;
  opened_at: string;
  closed_at: string | null;
  opened_by: string | null;
  closed_by: string | null;
  status: string;
  difference: Record<string, string>;
};

export async function listCashSessions(
  tenantId: string,
  userId: string,
  limit = 20,
): Promise<CashHistoryRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<CashHistoryRow>(
      `SELECT c.id, c.opened_at, c.closed_at,
              uo.full_name AS opened_by, uc.full_name AS closed_by,
              c.status, c.difference
         FROM cash_sessions c
         LEFT JOIN users uo ON uo.id = c.opened_by
         LEFT JOIN users uc ON uc.id = c.closed_by
        ORDER BY c.opened_at DESC
        LIMIT $1`,
      [Math.min(Math.max(limit, 1), 100)],
    );
    return rows;
  });
}
