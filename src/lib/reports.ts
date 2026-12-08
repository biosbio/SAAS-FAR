import { withTenant } from './db';

export type DailyPoint = {
  day: string;
  total: string;
  sales: number;
};

export type TopProduct = {
  name: string;
  quantity: string;
  revenue: string;
};

export type MethodTotal = {
  method: string;
  total: string;
  count: number;
};

export type ReportData = {
  daily: DailyPoint[];
  topProducts: TopProduct[];
  methods: MethodTotal[];
  month: { total: string; sales: number; average: string };
};

export async function getReports(
  tenantId: string,
  userId: string,
): Promise<ReportData> {
  return withTenant({ tenantId, userId }, async (client) => {
    const daily = await client.query<DailyPoint>(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              coalesce(sum(s.total), 0)::text AS total,
              count(s.id)::int AS sales
         FROM generate_series(
                date_trunc('day', now()) - interval '6 days',
                date_trunc('day', now()),
                interval '1 day'
              ) AS d(day)
         LEFT JOIN sales s
           ON s.created_at >= d.day
          AND s.created_at < d.day + interval '1 day'
          AND s.status = 'completed'
        GROUP BY d.day
        ORDER BY d.day ASC`,
    );

    const topProducts = await client.query<TopProduct>(
      `SELECT i.description AS name,
              sum(i.quantity)::text AS quantity,
              sum(i.line_total)::text AS revenue
         FROM sale_items i
         JOIN sales s ON s.id = i.sale_id AND s.created_at = i.created_at
        WHERE s.status = 'completed'
          AND s.created_at >= now() - interval '30 days'
        GROUP BY i.description
        ORDER BY sum(i.line_total) DESC
        LIMIT 8`,
    );

    const methods = await client.query<MethodTotal>(
      `SELECT p.method,
              sum(p.amount)::text AS total,
              count(*)::int AS count
         FROM payments p
         JOIN sales s ON s.id = p.sale_id AND s.created_at = p.created_at
        WHERE s.status = 'completed'
          AND p.created_at >= now() - interval '30 days'
        GROUP BY p.method
        ORDER BY sum(p.amount) DESC`,
    );

    const month = await client.query<{
      total: string;
      sales: number;
      average: string;
    }>(
      `SELECT coalesce(sum(total), 0)::text AS total,
              count(*)::int AS sales,
              coalesce(round(avg(total), 2), 0)::text AS average
         FROM sales
        WHERE status = 'completed'
          AND created_at >= date_trunc('month', now())`,
    );

    return {
      daily: daily.rows,
      topProducts: topProducts.rows,
      methods: methods.rows,
      month: month.rows[0] ?? { total: '0', sales: 0, average: '0' },
    };
  });
}
