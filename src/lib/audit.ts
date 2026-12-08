import { servicePool, withTenant } from './db';

export type AuditEntry = {
  tenantId: string | null;
  actorUserId: string | null;
  actorRole?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
};

/**
 * Escreve no registo de auditoria imutável.
 * Uma falha de auditoria nunca deve derrubar a operação principal.
 */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  try {
    await servicePool().query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, entity, entity_id,
          before_data, after_data, reason, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        entry.tenantId,
        entry.actorUserId,
        entry.actorRole,
        entry.action,
        entry.entity,
        entry.entityId ?? null,
        entry.before === undefined ? null : JSON.stringify(entry.before),
        entry.after === undefined ? null : JSON.stringify(entry.after),
        entry.reason ?? null,
        entry.ip ?? null,
        entry.userAgent ?? null,
      ],
    );
  } catch (error) {
    console.error('[audit] falha ao registar', entry.action, error);
  }
}

export type AuditRow = {
  id: string;
  action: string;
  entity: string;
  entity_id: string | null;
  actor: string | null;
  actor_role: string | null;
  reason: string | null;
  ip: string | null;
  created_at: string;
};

export async function listAudit(
  tenantId: string,
  userId: string,
  options: { search?: string; limit?: number } = {},
): Promise<AuditRow[]> {
  const search = options.search?.trim() ?? '';
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<AuditRow>(
      `SELECT a.id,
              a.action,
              a.entity,
              a.entity_id,
              u.full_name AS actor,
              a.actor_role,
              a.reason,
              host(a.ip) AS ip,
              a.created_at
         FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE ($1 = '' OR a.action ILIKE '%' || $1 || '%'
               OR a.entity ILIKE '%' || $1 || '%')
        ORDER BY a.created_at DESC
        LIMIT $2`,
      [search, limit],
    );

    return rows;
  });
}
