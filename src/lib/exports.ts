import { writeAudit } from './audit';
import { escapeCsvCell } from './csv';
import { withTenant } from './db';
import { resolveReportTier } from './reports';

export type ExportKind = 'vendas' | 'stock' | 'caixa';

export class ExportError extends Error {
  status: number;
  retryAfterSeconds?: number;

  constructor(message: string, status = 400, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ExportError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Limite de exportações: cada exportação segura uma ligação do pool
 * partilhado e materializa até 50 mil linhas. Sem limite, um utilizador
 * (ou uma farmácia) esgota o pool para todos. Limites por instância do
 * servidor: concorrência global e por farmácia + janela por utilizador.
 */
export const EXPORT_LIMITS = {
  maxConcurrentGlobal: 4,
  maxConcurrentPerTenant: 2,
  maxPerUserWindow: 10,
  windowMs: 10 * 60_000,
} as const;

export class ExportLimiter {
  private activeGlobal = 0;
  private activeByTenant = new Map<string, number>();
  private attemptsByUser = new Map<string, number[]>();

  /** Reserva um lugar ou lança ExportError 429 com Retry-After. */
  acquire(
    tenantId: string,
    userId: string,
    now = Date.now(),
  ): () => void {
    const key = `${tenantId}:${userId}`;
    const windowStart = now - EXPORT_LIMITS.windowMs;
    const attempts = (this.attemptsByUser.get(key) ?? []).filter(
      (at) => at > windowStart,
    );
    this.attemptsByUser.set(key, attempts);

    if (attempts.length >= EXPORT_LIMITS.maxPerUserWindow) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((attempts[0] + EXPORT_LIMITS.windowMs - now) / 1000),
      );
      throw new ExportError(
        'Demasiadas exportações seguidas. Aguarde alguns minutos e tente outra vez.',
        429,
        retryAfterSeconds,
      );
    }
    if (this.activeGlobal >= EXPORT_LIMITS.maxConcurrentGlobal) {
      throw new ExportError(
        'Há exportações a decorrer neste momento. Tente outra vez daqui a pouco.',
        429,
        30,
      );
    }
    if (
      (this.activeByTenant.get(tenantId) ?? 0) >=
      EXPORT_LIMITS.maxConcurrentPerTenant
    ) {
      throw new ExportError(
        'A farmácia já tem exportações a decorrer. Aguarde que terminem.',
        429,
        30,
      );
    }

    attempts.push(now);
    this.attemptsByUser.set(key, attempts);
    this.activeGlobal += 1;
    this.activeByTenant.set(
      tenantId,
      (this.activeByTenant.get(tenantId) ?? 0) + 1,
    );

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeGlobal = Math.max(0, this.activeGlobal - 1);
      const tenantActive = (this.activeByTenant.get(tenantId) ?? 1) - 1;
      if (tenantActive <= 0) this.activeByTenant.delete(tenantId);
      else this.activeByTenant.set(tenantId, tenantActive);
    };
  }
}

const exportLimiter = new ExportLimiter();

const MAX_EXPORT_ROWS = 50_000;
const MAX_RANGE_DAYS = 366;

const BOM = '\uFEFF';

/**
 * 70: nunca truncar em silêncio. As queries pedem MAX+1 linhas; se vier
 * a linha extra, a exportação é recusada com indicação para reduzir o
 * intervalo, em vez de entregar um ficheiro incompleto.
 */
function assertNotTruncated(rowCount: number): void {
  if (rowCount > MAX_EXPORT_ROWS) {
    throw new ExportError(
      `Exportação com mais de ${MAX_EXPORT_ROWS} linhas: reduza o intervalo de datas.`,
      413,
    );
  }
}

const cell = escapeCsvCell;

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.map(cell).join(';'),
    ...rows.map((row) => row.map(cell).join(';')),
  ];
  return BOM + lines.join('\r\n') + '\r\n';
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export async function buildExport(
  kind: ExportKind,
  tenantId: string,
  userId: string,
  options: { from?: string; to?: string } = {},
): Promise<{ filename: string; csv: string; rows: number }> {
  const to = options.to && /^\d{4}-\d{2}-\d{2}$/.test(options.to)
    ? options.to
    : isoDate(new Date());
  const from = options.from && /^\d{4}-\d{2}-\d{2}$/.test(options.from)
    ? options.from
    : isoDate(new Date(Date.now() - 29 * 86_400_000));

  if (from > to) {
    throw new ExportError('Intervalo de datas inválido.', 400);
  }
  const rangeDays =
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
    86_400_000;
  if (rangeDays > MAX_RANGE_DAYS) {
    throw new ExportError(
      `Exporte no máximo ${MAX_RANGE_DAYS} dias de cada vez.`,
      400,
    );
  }

  const release = exportLimiter.acquire(tenantId, userId);
  let result: { filename: string; csv: string; rows: number };
  try {
    result = await buildExportInner(kind, tenantId, userId, from, to);
  } finally {
    release();
  }

  const audited = await writeAudit({
    tenantId,
    actorUserId: userId,
    action: 'export.generated',
    entity: 'export',
    after: { kind, from, to, filename: result.filename, rows: result.rows },
  });
  if (!audited) {
    // Exportação sem auditoria não é entregue (primitiva best-effort).
    throw new ExportError(
      'Não foi possível registar a exportação na auditoria; tente outra vez.',
      500,
    );
  }

  return result;
}

async function buildExportInner(
  kind: ExportKind,
  tenantId: string,
  userId: string,
  from: string,
  to: string,
): Promise<{ filename: string; csv: string; rows: number }> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      // 72: features do plano também nas exportações.
      const tier = await resolveReportTier(client, tenantId);
      if (tier === 'nenhum') {
        throw new ExportError(
          'O plano atual não inclui relatórios/exportações.',
          403,
        );
      }
      return buildExportRows(kind, client, from, to);
    },
    { readOnly: true },
  );
}

async function buildExportRows(
  kind: ExportKind,
  client: import('pg').PoolClient,
  from: string,
  to: string,
): Promise<{ filename: string; csv: string; rows: number }> {
  if (kind === 'vendas') {
    const { rows } = await client.query<{
        created_at: string;
        series: string;
        number: number;
        status: string;
        cashier: string | null;
        customer: string | null;
        subtotal: string;
        discount: string;
        total: string;
        pending_validation: string;
      }>(
        `SELECT s.created_at, s.series, s.number, s.status::text,
                u.full_name AS cashier, c.name AS customer,
                s.subtotal::text, s.discount::text, s.total::text,
                coalesce((
                  SELECT sum(p.amount) FROM payments p
                   WHERE p.sale_id = s.id AND p.status = 'pending'
                ), 0)::text AS pending_validation
           FROM sales s
           LEFT JOIN users u ON u.id = s.cashier_id
           LEFT JOIN customers c ON c.id = s.customer_id
          WHERE s.created_at >= $1::date
            AND s.created_at < ($2::date + 1)
          ORDER BY s.created_at ASC
          LIMIT $3`,
        [from, to, MAX_EXPORT_ROWS + 1],
      );
    assertNotTruncated(rows.length);

    const csv = toCsv(
      [
        'Data',
        'Série',
        'Número',
        'Estado',
        'Operador',
        'Cliente',
        'Subtotal',
        'Desconto',
        'Total',
        'Digital por validar',
      ],
      rows.map((row) => [
        new Date(row.created_at).toISOString().slice(0, 19).replace('T', ' '),
        row.series,
        row.number,
        row.status,
        row.cashier ?? '',
        row.customer ?? 'Consumidor final',
        Number(row.subtotal).toFixed(2),
        Number(row.discount).toFixed(2),
        Number(row.total).toFixed(2),
        Number(row.pending_validation).toFixed(2),
      ]),
    );

    return { filename: `vendas-${from}-a-${to}.csv`, csv, rows: rows.length };
  }

  if (kind === 'stock') {
    const { rows } = await client.query<{
        name: string;
        sku: string;
        batch_number: string | null;
        expiry_date: string | null;
        quantity_available: string | null;
        cost_price: string | null;
        sale_price: string;
      }>(
        `SELECT p.name, p.sku, b.batch_number,
                to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date,
                b.quantity_available::text, b.cost_price::text,
                p.sale_price::text
           FROM products p
           LEFT JOIN product_batches b
             ON b.product_id = p.id AND b.quantity_available > 0
          WHERE p.is_active
          ORDER BY p.name ASC, b.expiry_date ASC NULLS LAST
          LIMIT $1`,
        [MAX_EXPORT_ROWS + 1],
      );
    assertNotTruncated(rows.length);

    const csv = toCsv(
      [
        'Produto',
        'SKU',
        'Lote',
        'Validade',
        'Quantidade',
        'Custo unitário',
        'Preço de venda',
        'Valor em stock (custo)',
      ],
      rows.map((row) => [
        row.name,
        row.sku,
        row.batch_number ?? '',
        row.expiry_date ?? '',
        row.quantity_available ? Number(row.quantity_available) : 0,
        row.cost_price ? Number(row.cost_price).toFixed(2) : '',
        Number(row.sale_price).toFixed(2),
        row.quantity_available && row.cost_price
          ? (Number(row.quantity_available) * Number(row.cost_price)).toFixed(2)
          : '0.00',
      ]),
    );

    return { filename: `stock-${to}.csv`, csv, rows: rows.length };
  }

  const { rows } = await client.query<{
      opened_at: string;
      closed_at: string | null;
      opened_by: string | null;
      closed_by: string | null;
      status: string;
      expected: Record<string, string> | null;
      pending_validation: Record<string, string> | null;
      counted: Record<string, string> | null;
      difference: Record<string, string> | null;
      notes: string | null;
    }>(
      `SELECT c.opened_at, c.closed_at,
              uo.full_name AS opened_by, uc.full_name AS closed_by,
              c.status::text, c.expected, c.pending_validation,
              c.counted, c.difference, c.notes
         FROM cash_sessions c
         LEFT JOIN users uo ON uo.id = c.opened_by
         LEFT JOIN users uc ON uc.id = c.closed_by
        WHERE c.opened_at >= $1::date
          AND c.opened_at < ($2::date + 1)
        ORDER BY c.opened_at ASC
        LIMIT $3`,
      [from, to, MAX_EXPORT_ROWS + 1],
    );
  assertNotTruncated(rows.length);

  const methods = [
    'cash',
    'orange_money',
    'teletaku',
    'psi_cedeao',
    'card',
    'bank_transfer',
    'credit',
  ];

  const csv = toCsv(
    [
      'Abertura',
      'Fecho',
      'Aberta por',
      'Fechada por',
      'Estado',
      ...methods.flatMap((method) => [
        `Esperado ${method}`,
        `Contado ${method}`,
        `Diferença ${method}`,
      ]),
      'Diferença total',
      'Digital por validar (total)',
      'Notas',
    ],
    rows.map((row) => {
      const totalDiff = Object.values(row.difference ?? {}).reduce(
        (sum, value) => sum + Number(value),
        0,
      );
      const totalPending = Object.values(row.pending_validation ?? {}).reduce(
        (sum, value) => sum + Number(value),
        0,
      );

      return [
        new Date(row.opened_at).toISOString().slice(0, 19).replace('T', ' '),
        row.closed_at
          ? new Date(row.closed_at).toISOString().slice(0, 19).replace('T', ' ')
          : '',
        row.opened_by ?? '',
        row.closed_by ?? '',
        row.status,
        ...methods.flatMap((method) => [
          Number(row.expected?.[method] ?? 0).toFixed(2),
          row.counted?.[method] !== undefined
            ? Number(row.counted[method]).toFixed(2)
            : '',
          row.difference?.[method] !== undefined
            ? Number(row.difference[method]).toFixed(2)
            : '',
        ]),
        totalDiff.toFixed(2),
        totalPending.toFixed(2),
        row.notes ?? '',
      ];
    }),
  );

  return { filename: `caixa-${from}-a-${to}.csv`, csv, rows: rows.length };
}
