import { withTenant } from './db';

export type ExportKind = 'vendas' | 'stock' | 'caixa';

const BOM = '\uFEFF';

function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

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
): Promise<{ filename: string; csv: string }> {
  const to = options.to && /^\d{4}-\d{2}-\d{2}$/.test(options.to)
    ? options.to
    : isoDate(new Date());
  const from = options.from && /^\d{4}-\d{2}-\d{2}$/.test(options.from)
    ? options.from
    : isoDate(new Date(Date.now() - 29 * 86_400_000));

  if (kind === 'vendas') {
    const { rows } = await withTenant({ tenantId, userId }, (client) =>
      client.query<{
        created_at: string;
        series: string;
        number: number;
        status: string;
        cashier: string | null;
        customer: string | null;
        subtotal: string;
        discount: string;
        total: string;
      }>(
        `SELECT s.created_at, s.series, s.number, s.status::text,
                u.full_name AS cashier, c.name AS customer,
                s.subtotal::text, s.discount::text, s.total::text
           FROM sales s
           LEFT JOIN users u ON u.id = s.cashier_id
           LEFT JOIN customers c ON c.id = s.customer_id
          WHERE s.created_at >= $1::date
            AND s.created_at < ($2::date + 1)
          ORDER BY s.created_at ASC`,
        [from, to],
      ),
    );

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
      ]),
    );

    return { filename: `vendas-${from}-a-${to}.csv`, csv };
  }

  if (kind === 'stock') {
    const { rows } = await withTenant({ tenantId, userId }, (client) =>
      client.query<{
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
          ORDER BY p.name ASC, b.expiry_date ASC NULLS LAST`,
      ),
    );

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

    return { filename: `stock-${to}.csv`, csv };
  }

  const { rows } = await withTenant({ tenantId, userId }, (client) =>
    client.query<{
      opened_at: string;
      closed_at: string | null;
      opened_by: string | null;
      closed_by: string | null;
      status: string;
      expected: Record<string, string> | null;
      counted: Record<string, string> | null;
      difference: Record<string, string> | null;
      notes: string | null;
    }>(
      `SELECT c.opened_at, c.closed_at,
              uo.full_name AS opened_by, uc.full_name AS closed_by,
              c.status::text, c.expected, c.counted, c.difference, c.notes
         FROM cash_sessions c
         LEFT JOIN users uo ON uo.id = c.opened_by
         LEFT JOIN users uc ON uc.id = c.closed_by
        WHERE c.opened_at >= $1::date
          AND c.opened_at < ($2::date + 1)
        ORDER BY c.opened_at ASC`,
      [from, to],
    ),
  );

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
      'Notas',
    ],
    rows.map((row) => {
      const totalDiff = Object.values(row.difference ?? {}).reduce(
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
        row.notes ?? '',
      ];
    }),
  );

  return { filename: `caixa-${from}-a-${to}.csv`, csv };
}
