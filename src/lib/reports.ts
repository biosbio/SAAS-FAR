import type { PoolClient } from 'pg';
import { withTenant } from './db';

// ---------------------------------------------------------------------------
// Features do plano (72): plans.features.relatorios define o nível.
//   'basico'   -> vendas por dia, resumo do mês e exportações CSV
//   'completo' -> tudo + mais vendidos e meios de pagamento
//   'nenhum'/false -> sem relatórios nem exportações
// Sem plano/features definidos assume-se 'basico' (nunca 'completo').
// O plano resolve-se pela subscrição viva; sem ela, tenants.plan_id.
// ---------------------------------------------------------------------------

export type ReportTier = 'nenhum' | 'basico' | 'completo';

export function reportTier(features: unknown): ReportTier {
  if (!features || typeof features !== 'object') return 'basico';
  const value = (features as Record<string, unknown>).relatorios;
  if (value === 'completo') return 'completo';
  if (value === 'basico') return 'basico';
  if (value === 'nenhum' || value === false || value === null) {
    return 'nenhum';
  }
  return 'basico';
}

export async function resolveReportTier(
  client: PoolClient,
  tenantId: string,
): Promise<ReportTier> {
  const { rows } = await client.query<{ features: unknown }>(
    `SELECT p.features
       FROM tenants t
       LEFT JOIN subscriptions s
         ON s.tenant_id = t.id
        AND s.status IN ('trial', 'active', 'past_due')
       LEFT JOIN plans p ON p.id = coalesce(s.plan_id, t.plan_id)
      WHERE t.id = $1`,
    [tenantId],
  );
  return reportTier(rows[0]?.features);
}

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
  tier: ReportTier;
  daily: DailyPoint[];
  topProducts: TopProduct[];
  methods: MethodTotal[];
  month: { total: string; sales: number; average: string };
};

export async function getReports(
  tenantId: string,
  userId: string,
): Promise<ReportData> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      const tier = await resolveReportTier(client, tenantId);
      if (tier === 'nenhum') {
        return {
          tier,
          daily: [],
          topProducts: [],
          methods: [],
          month: { total: '0', sales: 0, average: '0' },
        };
      }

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

    const topProducts =
      tier === 'completo'
        ? await client.query<TopProduct>(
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
          )
        : { rows: [] as TopProduct[] };

    const methods =
      tier === 'completo'
        ? await client.query<MethodTotal>(
      `SELECT p.method,
              sum(p.amount)::text AS total,
              count(*)::int AS count
         FROM payments p
         JOIN sales s ON s.id = p.sale_id AND s.created_at = p.created_at
        WHERE s.status = 'completed'
          AND p.status = 'confirmed'
          AND p.created_at >= now() - interval '30 days'
        GROUP BY p.method
        ORDER BY sum(p.amount) DESC`,
          )
        : { rows: [] as MethodTotal[] };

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
      tier,
      daily: daily.rows,
      topProducts: topProducts.rows,
      methods: methods.rows,
      month: month.rows[0] ?? { total: '0', sales: 0, average: '0' },
    };
    },
    { readOnly: true },
  );
}
