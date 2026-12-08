import { sha256 } from './crypto';
import { writeAudit } from './audit';
import { withTenant } from './db';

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
  'credit',
] as const;

export type CashMethod = (typeof CASH_METHODS)[number];

export type CashState = {
  session: {
    id: string;
    opened_at: string;
    opened_by: string;
    terminal: string | null;
  } | null;
  expected: Record<string, string>;
  total: string;
  salesCount: number;
};

export async function getCashState(
  tenantId: string,
  userId: string,
): Promise<CashState> {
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
      return { session: null, expected: {}, total: '0', salesCount: 0 };
    }

    const totals = await client.query<{
      method: string;
      total: string;
      sales: number;
    }>(
      `SELECT p.method::text,
              sum(p.amount)::text AS total,
              count(DISTINCT p.sale_id)::int AS sales
         FROM payments p
         JOIN sales s ON s.id = p.sale_id AND s.created_at = p.created_at
        WHERE s.status = 'completed'
          AND p.created_at >= $1
        GROUP BY p.method`,
      [open.opened_at],
    );

    const expected: Record<string, string> = {};
    let total = 0;
    let salesCount = 0;

    for (const row of totals.rows) {
      expected[row.method] = row.total;
      total += Number(row.total);
      salesCount = Math.max(salesCount, row.sales);
    }

    return {
      session: open,
      expected,
      total: total.toFixed(2),
      salesCount,
    };
  });
}

export async function openCashSession(
  tenantId: string,
  userId: string,
): Promise<{ id: string }> {
  return withTenant({ tenantId, userId }, async (client) => {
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

    await writeAudit({
      tenantId,
      actorUserId: userId,
      action: 'cash.opened',
      entity: 'cash_session',
      entityId: rows[0].id,
    });

    return { id: rows[0].id };
  });
}

export type CloseCashInput = {
  tenantId: string;
  userId: string;
  counted: Partial<Record<CashMethod, number>>;
  notes?: string | null;
};

export async function closeCashSession(input: CloseCashInput): Promise<{
  expected: Record<string, string>;
  difference: Record<string, string>;
  totalDifference: string;
}> {
  const state = await getCashState(input.tenantId, input.userId);

  if (!state.session) {
    throw new CashError('Não há caixa aberta.', 409);
  }

  const counted: Record<string, string> = {};
  const difference: Record<string, string> = {};
  let totalDifference = 0;

  for (const method of CASH_METHODS) {
    const value = input.counted[method];
    if (value === undefined) continue;

    if (!Number.isFinite(value) || value < 0) {
      throw new CashError('Valor contado inválido.', 400);
    }

    const expected = Number(state.expected[method] ?? 0);
    const diff = Number((value - expected).toFixed(2));

    counted[method] = value.toFixed(2);
    difference[method] = diff.toFixed(2);
    totalDifference += diff;
  }

  const signature = sha256(
    JSON.stringify({
      session: state.session.id,
      expected: state.expected,
      counted,
      difference,
    }),
  );

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const updated = await client.query(
        `UPDATE cash_sessions
            SET status = 'closed',
                closed_by = $2,
                closed_at = now(),
                expected = $3::jsonb,
                counted = $4::jsonb,
                difference = $5::jsonb,
                notes = $6,
                signature_hash = $7
          WHERE id = $1
            AND status = 'open'`,
        [
          state.session!.id,
          input.userId,
          JSON.stringify(state.expected),
          JSON.stringify(counted),
          JSON.stringify(difference),
          input.notes?.trim() || null,
          signature,
        ],
      );

      if (updated.rowCount === 0) {
        throw new CashError('A caixa já foi fechada.', 409);
      }
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'cash.closed',
    entity: 'cash_session',
    entityId: state.session.id,
    after: { expected: state.expected, counted, difference },
  });

  return {
    expected: state.expected,
    difference,
    totalDifference: totalDifference.toFixed(2),
  };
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
