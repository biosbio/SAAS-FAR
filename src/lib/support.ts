import { insertAudit } from './audit';
import { servicePool } from './db';

export class SupportError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'SupportError';
    this.status = status;
  }
}

/** Um pedido pendente caduca se a farmácia não decidir em 24 h. */
export const SUPPORT_REQUEST_TTL_HOURS = 24;

// ---------------------------------------------------------------------------
// Consola de suporte (62): sem grant aprovado e ativo, o operador vê apenas
// o mínimo para identificar a farmácia e pedir acesso (id/nome/slug).
// Estado, cidade, plano e nº de contas só com grant aprovado ativo dele
// para essa farmácia; motivos de outros operadores nunca são mostrados.
// ---------------------------------------------------------------------------

export type SupportTenantRow = {
  id: string;
  slug: string;
  name: string;
  status: string | null;
  city: string | null;
  plan: string | null;
  users: number | null;
  hasActiveGrant: boolean;
};

export async function listTenantsForSupport(
  operatorId: string,
): Promise<SupportTenantRow[]> {
  const { rows } = await servicePool().query<{
    id: string;
    slug: string;
    name: string;
    status: string | null;
    city: string | null;
    plan: string | null;
    users: number | null;
    has_active_grant: boolean;
  }>(
    `SELECT t.id, t.slug, t.name,
            CASE WHEN g.id IS NOT NULL THEN t.status::text END AS status,
            CASE WHEN g.id IS NOT NULL THEN t.city END AS city,
            CASE WHEN g.id IS NOT NULL THEN p.name END AS plan,
            CASE WHEN g.id IS NOT NULL THEN
              (SELECT count(*) FROM users u
                WHERE u.tenant_id = t.id AND u.deleted_at IS NULL)::int
            END AS users,
            (g.id IS NOT NULL) AS has_active_grant
       FROM tenants t
       LEFT JOIN plans p ON p.id = t.plan_id
       LEFT JOIN LATERAL (
         SELECT id FROM support_access
          WHERE tenant_id = t.id
            AND operator_user_id = $1
            AND status = 'approved'
            AND revoked_at IS NULL
            AND expires_at > now()
          LIMIT 1
       ) g ON true
      WHERE t.deleted_at IS NULL
      ORDER BY t.created_at ASC`,
    [operatorId],
  );

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    city: row.city,
    plan: row.plan,
    users: row.users,
    hasActiveGrant: row.has_active_grant,
  }));
}

// ---------------------------------------------------------------------------
// Pedido de acesso: fica PENDING até o administrador da farmácia aprovar.
// O operador nunca se auto-concede (primitivas suporte ×2). A janela
// (minutos pedidos) só começa a contar na aprovação.
// ---------------------------------------------------------------------------

export type GrantInput = {
  tenantId: string;
  operatorId: string;
  reason: string;
  minutes: number;
};

export async function requestSupportAccess(input: GrantInput): Promise<{
  id: string;
  status: 'pending';
  requestedMinutes: number;
}> {
  const reason = input.reason.trim();

  if (reason.length < 10) {
    throw new SupportError(
      'Indique o motivo do acesso (mínimo 10 caracteres).',
      400,
    );
  }

  const minutes = Math.min(Math.max(Math.round(input.minutes), 5), 240);
  const client = await servicePool().connect();

  try {
    await client.query('BEGIN');

    const tenant = await client.query(
      `SELECT 1 FROM tenants
        WHERE id = $1 AND deleted_at IS NULL
          AND status NOT IN ('cancelled')`,
      [input.tenantId],
    );
    if (tenant.rowCount === 0) {
      throw new SupportError('Farmácia inexistente.', 404);
    }

    const operator = await client.query<{
      full_name: string;
      email: string;
    }>(
      `SELECT full_name, email::text AS email FROM users
        WHERE id = $1 AND role = 'support_operator'
          AND is_active AND deleted_at IS NULL`,
      [input.operatorId],
    );
    if (!operator.rows[0]) {
      throw new SupportError('Operador de suporte inválido.', 403);
    }

    // Pedidos pendentes caducados deixam de bloquear novos pedidos.
    await client.query(
      `UPDATE support_access
          SET status = 'revoked', revoked_at = now()
        WHERE tenant_id = $1 AND operator_user_id = $2
          AND status = 'pending'
          AND granted_at < now() - make_interval(hours => $3)`,
      [input.tenantId, input.operatorId, SUPPORT_REQUEST_TTL_HOURS],
    );

    const existing = await client.query<{ status: string }>(
      `SELECT status FROM support_access
        WHERE tenant_id = $1 AND operator_user_id = $2
          AND revoked_at IS NULL
          AND (
            status = 'pending'
            OR (status = 'approved' AND expires_at > now())
          )
        LIMIT 1`,
      [input.tenantId, input.operatorId],
    );
    if (existing.rows[0]) {
      throw new SupportError(
        existing.rows[0].status === 'pending'
          ? 'Já existe um pedido pendente para esta farmácia, a aguardar aprovação do administrador.'
          : 'Já existe um acesso de suporte aprovado e ativo para esta farmácia.',
        409,
      );
    }

    // granted_at/expires_at guardam a duração pedida; na aprovação a
    // janela é reiniciada (granted_at = aprovação, expires_at = +duração).
    let rows: { id: string }[];
    try {
      ({ rows } = await client.query<{ id: string }>(
        `INSERT INTO support_access
           (tenant_id, operator_user_id, reason, granted_by, expires_at, status)
         VALUES ($1, $2, $3, $2, now() + make_interval(mins => $4), 'pending')
         RETURNING id`,
        [input.tenantId, input.operatorId, reason, minutes],
      ));
    } catch (error) {
      // Corrida: outro pedido pendente entrou entre a verificação e o
      // INSERT (índice único support_access_one_pending, db/10).
      if ((error as { code?: string }).code === '23505') {
        throw new SupportError(
          'Já existe um pedido pendente para esta farmácia, a aguardar aprovação do administrador.',
          409,
        );
      }
      throw error;
    }

    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.operatorId,
      actorRole: 'support_operator',
      action: 'support.access_requested',
      entity: 'support_access',
      entityId: rows[0].id,
      reason,
      after: {
        status: 'pending',
        requestedMinutes: minutes,
        actorName: operator.rows[0].full_name,
        actorEmail: operator.rows[0].email,
      },
    });

    await client.query('COMMIT');
    return { id: rows[0].id, status: 'pending', requestedMinutes: minutes };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * @deprecated Não concede nada: regista um pedido pendente. Mantido só
 * por compatibilidade de import; usar requestSupportAccess.
 */
export const grantSupportAccess = requestSupportAccess;

// ---------------------------------------------------------------------------
// Decisão do administrador da farmácia (aprovar / rejeitar / revogar)
// ---------------------------------------------------------------------------

export type SupportDecision = 'approved' | 'rejected' | 'revoked';

export async function decideSupportAccess(input: {
  accessId: string;
  tenantId: string;
  adminUserId: string;
  decision: SupportDecision;
}): Promise<{ id: string; status: SupportDecision; expiresAt: string | null }> {
  const client = await servicePool().connect();

  try {
    await client.query('BEGIN');

    const admin = await client.query<{ full_name: string; email: string }>(
      `SELECT full_name, email::text AS email FROM users
        WHERE id = $1 AND tenant_id = $2 AND role = 'pharmacy_admin'
          AND is_active AND deleted_at IS NULL
        FOR SHARE`,
      [input.adminUserId, input.tenantId],
    );
    if (!admin.rows[0]) {
      throw new SupportError(
        'Apenas o administrador desta farmácia pode decidir pedidos de suporte.',
        403,
      );
    }

    const access = await client.query<{
      id: string;
      status: string;
      reason: string;
      granted_at: string;
      expires_at: string;
      operator_name: string;
      operator_email: string;
      operator_user_id: string;
    }>(
      `SELECT s.id, s.status, s.reason, s.granted_at, s.expires_at,
              s.operator_user_id,
              u.full_name AS operator_name, u.email::text AS operator_email
         FROM support_access s
         JOIN users u ON u.id = s.operator_user_id
        WHERE s.id = $1 AND s.tenant_id = $2
        FOR UPDATE OF s`,
      [input.accessId, input.tenantId],
    );
    const row = access.rows[0];
    if (!row) {
      throw new SupportError('Pedido de suporte inexistente.', 404);
    }

    const requestAgeMs = Date.now() - new Date(row.granted_at).getTime();
    if (
      row.status === 'pending' &&
      requestAgeMs > SUPPORT_REQUEST_TTL_HOURS * 3_600_000
    ) {
      await client.query(
        `UPDATE support_access
            SET status = 'revoked', revoked_at = now()
          WHERE id = $1`,
        [row.id],
      );
      await client.query('COMMIT');
      throw new SupportError(
        'Este pedido caducou (sem decisão em 24 h). O suporte deve pedir outra vez.',
        409,
      );
    }

    if (input.decision === 'revoked') {
      if (row.status !== 'approved') {
        throw new SupportError(
          'Só um acesso aprovado pode ser revogado.',
          409,
        );
      }
    } else if (row.status !== 'pending') {
      throw new SupportError('Este pedido já foi decidido.', 409);
    }

    const durationMinutes = Math.min(
      Math.max(
        Math.round(
          (new Date(row.expires_at).getTime() -
            new Date(row.granted_at).getTime()) /
            60_000,
        ),
        5,
      ),
      240,
    );

    const updated = await client.query<{ expires_at: string }>(
      input.decision === 'approved'
        ? `UPDATE support_access
              SET status = 'approved',
                  approved_by = $2,
                  approved_at = now(),
                  granted_by = $2,
                  granted_at = now(),
                  expires_at = now() + make_interval(mins => $3),
                  revoked_at = NULL
            WHERE id = $1
            RETURNING expires_at`
        : input.decision === 'rejected'
          ? `UPDATE support_access
                SET status = 'rejected',
                    approved_by = $2,
                    approved_at = now()
              WHERE id = $1
              RETURNING expires_at`
          : `UPDATE support_access
                SET status = 'revoked', revoked_at = now()
              WHERE id = $1
              RETURNING expires_at`,
      input.decision === 'approved'
        ? [row.id, input.adminUserId, durationMinutes]
        : [row.id, input.adminUserId],
    );

    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.adminUserId,
      actorRole: 'pharmacy_admin',
      action: `support.access_${input.decision}`,
      entity: 'support_access',
      entityId: row.id,
      reason: row.reason,
      after: {
        status: input.decision,
        actorName: admin.rows[0].full_name,
        actorEmail: admin.rows[0].email,
        operatorName: row.operator_name,
        operatorEmail: row.operator_email,
        ...(input.decision === 'approved'
          ? {
              minutes: durationMinutes,
              expiresAt: updated.rows[0].expires_at,
            }
          : {}),
      },
    });

    await client.query('COMMIT');
    return {
      id: row.id,
      status: input.decision,
      expiresAt:
        input.decision === 'approved' ? updated.rows[0].expires_at : null,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Listagens
// ---------------------------------------------------------------------------

export type SupportAccessRow = {
  id: string;
  tenant_name: string;
  operator_name: string;
  reason: string;
  status: string;
  granted_at: string;
  expires_at: string;
  revoked_at: string | null;
};

/** Só os pedidos do próprio operador (62): motivos alheios nunca aparecem. */
export async function listSupportAccess(
  operatorId: string,
): Promise<SupportAccessRow[]> {
  const { rows } = await servicePool().query<SupportAccessRow>(
    `SELECT s.id, t.name AS tenant_name, u.full_name AS operator_name,
            s.reason, s.status, s.granted_at, s.expires_at, s.revoked_at
       FROM support_access s
       JOIN tenants t ON t.id = s.tenant_id
       JOIN users u ON u.id = s.operator_user_id
      WHERE s.operator_user_id = $1
      ORDER BY s.granted_at DESC
      LIMIT 50`,
    [operatorId],
  );

  return rows;
}

export type TenantSupportRequestRow = {
  id: string;
  operator_name: string;
  operator_email: string;
  reason: string;
  status: string;
  requested_minutes: number;
  granted_at: string;
  expires_at: string;
  approved_at: string | null;
};

/** Pedidos recebidos pela farmácia, para o administrador decidir. */
export async function listSupportRequestsForTenant(
  tenantId: string,
): Promise<TenantSupportRequestRow[]> {
  const { rows } = await servicePool().query<TenantSupportRequestRow>(
    `SELECT s.id,
            u.full_name AS operator_name,
            u.email::text AS operator_email,
            s.reason,
            s.status,
            GREATEST(5, LEAST(240,
              round(extract(epoch FROM (s.expires_at - s.granted_at)) / 60)::int
            )) AS requested_minutes,
            s.granted_at,
            s.expires_at,
            s.approved_at
       FROM support_access s
       JOIN users u ON u.id = s.operator_user_id
      WHERE s.tenant_id = $1
      ORDER BY (s.status = 'pending') DESC, s.granted_at DESC
      LIMIT 50`,
    [tenantId],
  );

  return rows;
}

/** Grant aprovado e ativo? Para futuros consumidores de dados de suporte. */
export async function hasActiveSupportGrant(
  tenantId: string,
  operatorId: string,
): Promise<boolean> {
  const { rows } = await servicePool().query(
    `SELECT 1 FROM support_access
      WHERE tenant_id = $1 AND operator_user_id = $2
        AND status = 'approved'
        AND revoked_at IS NULL
        AND expires_at > now()
      LIMIT 1`,
    [tenantId, operatorId],
  );
  return rows.length > 0;
}
