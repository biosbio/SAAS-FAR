import type { PoolClient } from 'pg';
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

let auditFailures = 0;

/** Nº de falhas de escrita de auditoria desde o arranque (métrica). */
export function auditFailureCount(): number {
  return auditFailures;
}

function recordAuditFailure(entry: AuditEntry, error: unknown): void {
  auditFailures += 1;
  // Log estruturado e sem payload: nem before/after, nem a mensagem da
  // base de dados (pode trazer valores da linha) — só o código do erro.
  // A falha nunca é silenciosa: log + contador auditFailureCount().
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'audit_write_failed',
      action: entry.action,
      entity: entry.entity,
      tenantId: entry.tenantId,
      actorUserId: entry.actorUserId,
      failures: auditFailures,
      errorCode: typeof code === 'string' ? code : 'desconhecido',
    }),
  );
}

export class AuditWriteError extends Error {
  status = 500;

  constructor(action: string) {
    super(
      `Não foi possível registar a auditoria (${action}); ` +
        'a operação não foi concluída.',
    );
    this.name = 'AuditWriteError';
  }
}

async function insertAuditRow(
  client: PoolClient,
  entry: AuditEntry,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log
       (tenant_id, actor_user_id, actor_role, action, entity, entity_id,
        before_data, after_data, reason, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      entry.tenantId,
      entry.actorUserId,
      entry.actorRole ?? null,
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
}

/**
 * Insere a entrada de auditoria usando um cliente/transação existente.
 * Lança em caso de falha — nos caminhos críticos (settings, suporte) a
 * auditoria faz parte da mesma transação da operação: ou comete tudo,
 * ou não comete nada (primitiva: auditoria best-effort pós-commit).
 */
export async function insertAudit(
  client: PoolClient,
  entry: AuditEntry,
): Promise<void> {
  try {
    await insertAuditRow(client, entry);
  } catch (error) {
    // Registar/contar e relançar: a transação do chamador faz rollback,
    // por isso a operação crítica não comete sem auditoria.
    recordAuditFailure(entry, error);
    throw error;
  }
}

/**
 * Escreve no registo de auditoria imutável (pool de serviço).
 * Devolve false (com log estruturado + métrica) se falhar, para os
 * caminhos críticos poderem recusar concluir sem auditoria — ex.:
 * exportações não são entregues se a auditoria falhar. Leituras e
 * operações já cometidas noutras áreas não são derrubadas por isto.
 */
export async function writeAudit(entry: AuditEntry): Promise<boolean> {
  try {
    const client = await servicePool().connect();
    try {
      await insertAuditRow(client, entry);
    } finally {
      client.release();
    }
    return true;
  } catch (error) {
    recordAuditFailure(entry, error);
    return false;
  }
}

/**
 * Auditoria obrigatória fora de transação (ex.: entregar uma exportação):
 * se a escrita falhar, lança AuditWriteError em vez de deixar a operação
 * concluir sem rasto. Preferir sempre insertAudit dentro da transação da
 * operação quando ela existe; isto é para os caminhos pós-commit que
 * ainda não foram migrados (lista em docs/04-seguranca.md §8).
 */
export async function writeAuditOrThrow(entry: AuditEntry): Promise<void> {
  if (!(await writeAudit(entry))) {
    throw new AuditWriteError(entry.action);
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
  before_data: unknown;
  after_data: unknown;
  created_at: string;
};

export async function listAudit(
  tenantId: string,
  userId: string,
  options: { search?: string; limit?: number } = {},
): Promise<AuditRow[]> {
  const search = options.search?.trim() ?? '';
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);

  return withTenant(
    { tenantId, userId },
    async (client) => {
      const { rows } = await client.query<AuditRow>(
        // 77: o autor de suporte não pertence ao tenant, por isso o JOIN
        // sob RLS não o resolve — usa-se o snapshot gravado na entrada
        // (after_data.actorName) e o actor_role.
        `SELECT a.id,
                a.action,
                a.entity,
                a.entity_id,
                coalesce(u.full_name, a.after_data->>'actorName') AS actor,
                a.actor_role,
                a.reason,
                host(a.ip) AS ip,
                a.before_data,
                a.after_data,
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
    },
    { readOnly: true },
  );
}
