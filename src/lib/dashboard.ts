import { withTenant } from './db';

export type DashboardData = {
  kpis: {
    produtos: number;
    vendasHoje: string;
    nVendasHoje: number;
    aExpirar: number;
    stockBaixo: number;
  };
  recentes: Array<{
    id: string;
    series: string;
    number: string;
    total: string;
    status: string;
    created_at: string;
  }>;
  alertas: Array<{
    name: string;
    batch_number: string;
    expiry_date: string | null;
    quantity_available: string;
  }>;
};

export async function getDashboardData(
  tenantId: string,
  userId: string,
): Promise<DashboardData> {
  return withTenant({ tenantId, userId }, async (client) => {
    const kpis = await client.query<{
      produtos: number;
      vendas_hoje: string;
      n_vendas_hoje: number;
      a_expirar: number;
      stock_baixo: number;
    }>(
      `SELECT
         (SELECT count(*) FROM products WHERE is_active)::int AS produtos,
         (SELECT coalesce(sum(total), 0)
            FROM sales
           WHERE status = 'completed'
             AND created_at >= date_trunc('day', now()))::text AS vendas_hoje,
         (SELECT count(*)
            FROM sales
           WHERE status = 'completed'
             AND created_at >= date_trunc('day', now()))::int AS n_vendas_hoje,
         (SELECT count(*)
            FROM product_batches
           WHERE quantity_available > 0
             AND expiry_date IS NOT NULL
             AND expiry_date <= current_date + 90)::int AS a_expirar,
         (SELECT count(*)
            FROM (
              SELECT p.id
                FROM products p
                LEFT JOIN product_batches b
                  ON b.product_id = p.id AND b.quantity_available > 0
               WHERE p.is_active
               GROUP BY p.id, p.min_stock
              HAVING coalesce(sum(b.quantity_available), 0) <= p.min_stock
            ) baixo)::int AS stock_baixo`,
    );

    const recentes = await client.query<{
      id: string;
      series: string;
      number: string;
      total: string;
      status: string;
      created_at: string;
    }>(
      `SELECT id, series, number::text, total::text, status, created_at
         FROM sales
        ORDER BY created_at DESC
        LIMIT 5`,
    );

    const alertas = await client.query<{
      name: string;
      batch_number: string;
      expiry_date: string | null;
      quantity_available: string;
    }>(
      `SELECT p.name,
              b.batch_number,
              b.expiry_date::text,
              b.quantity_available::text
         FROM product_batches b
         JOIN products p ON p.id = b.product_id
        WHERE b.quantity_available > 0
          AND b.expiry_date IS NOT NULL
          AND b.expiry_date <= current_date + 90
        ORDER BY b.expiry_date ASC
        LIMIT 5`,
    );

    const row = kpis.rows[0];

    return {
      kpis: {
        produtos: row?.produtos ?? 0,
        vendasHoje: row?.vendas_hoje ?? '0',
        nVendasHoje: row?.n_vendas_hoje ?? 0,
        aExpirar: row?.a_expirar ?? 0,
        stockBaixo: row?.stock_baixo ?? 0,
      },
      recentes: recentes.rows,
      alertas: alertas.rows,
    };
  });
}
