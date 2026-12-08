import { servicePool } from './db';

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
