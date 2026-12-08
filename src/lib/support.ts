import { writeAudit } from './audit';
import { servicePool } from './db';

export type SupportTenantRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
  city: string | null;
  plan: string | null;
  users: number;
  sales_30d: number;
  revenue_30d: string;
  last_sale_at: string | null;
};

/**
 * Visão de suporte: usa o papel de serviço (BYPASSRLS) porque o operador não
 * pertence a nenhuma farmácia. Só leitura e apenas para `support_operator`.
 */
export async function listTenantsForSupport(): Promise<SupportTenantRow[]> {
  const { rows } = await servicePool().query<SupportTenantRow>(
    `SELECT t.id, t.slug, t.name, t.status::text, t.city,
            p.name AS plan,
            (SELECT count(*) FROM users u
              WHERE u.tenant_id = t.id AND u.deleted_at IS NULL)::int AS users,
            (SELECT count(*) FROM sales s
              WHERE s.tenant_id = t.id
                AND s.status = 'completed'
                AND s.created_at >= now() - interval '30 days')::int AS sales_30d,
            (SELECT coalesce(sum(s.total), 0) FROM sales s
              WHERE s.tenant_id = t.id
                AND s.status = 'completed'
                AND s.created_at >= now() - interval '30 days')::text AS revenue_30d,
            (SELECT max(s.created_at) FROM sales s
              WHERE s.tenant_id = t.id) AS last_sale_at
       FROM tenants t
       LEFT JOIN plans p ON p.id = t.plan_id
      WHERE t.deleted_at IS NULL
      ORDER BY t.created_at ASC`,
  );

  return rows;
}

export type GrantInput = {
  tenantId: string;
  operatorId: string;
  reason: string;
  minutes: number;
};

export async function grantSupportAccess(input: GrantInput): Promise<{
  id: string;
  expiresAt: string;
}> {
  const reason = input.reason.trim();

  if (reason.length < 5) {
    throw new Error('Indique o motivo do acesso (mínimo 5 caracteres).');
  }

  const minutes = Math.min(Math.max(input.minutes, 5), 240);

  const { rows } = await servicePool().query<{ id: string; expires_at: string }>(
    `INSERT INTO support_access
       (tenant_id, operator_user_id, reason, granted_by, expires_at)
     VALUES ($1, $2, $3, $2, now() + make_interval(mins => $4))
     RETURNING id, expires_at`,
    [input.tenantId, input.operatorId, reason, minutes],
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.operatorId,
    action: 'support.access_granted',
    entity: 'support_access',
    entityId: rows[0].id,
    reason,
    after: { expiresAt: rows[0].expires_at },
  });

  return { id: rows[0].id, expiresAt: rows[0].expires_at };
}

export type SupportAccessRow = {
  id: string;
  tenant_name: string;
  operator_name: string;
  reason: string;
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
};

export async function listSupportAccess(): Promise<SupportAccessRow[]> {
  const { rows } = await servicePool().query<SupportAccessRow>(
    `SELECT s.id, t.name AS tenant_name, u.full_name AS operator_name,
            s.reason, s.granted_at, s.expires_at, s.revoked_at
       FROM support_access s
       JOIN tenants t ON t.id = s.tenant_id
       JOIN users u ON u.id = s.operator_user_id
      ORDER BY s.granted_at DESC
      LIMIT 50`,
  );

  return rows;
}
