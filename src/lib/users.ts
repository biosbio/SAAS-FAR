import { insertAudit } from './audit';
import { servicePool, withTenant } from './db';
import {
  hashPassword,
  passwordPolicy,
  tryAcquireBcryptSlot,
} from './password';

export class UserError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'UserError';
    this.status = status;
  }
}

export const TENANT_ROLES = [
  'pharmacy_admin',
  'manager',
  'pharmacist',
  'technician',
] as const;

export type TenantRole = (typeof TENANT_ROLES)[number];

export type UserRow = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  is_active: boolean;
  mfa_enabled: boolean;
  last_login_at: string | null;
  created_at: string;
};

export async function listUsers(
  tenantId: string,
  userId: string,
): Promise<UserRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<UserRow>(
      `SELECT id, email, full_name, role, is_active, mfa_enabled,
              last_login_at, created_at
         FROM users
        WHERE deleted_at IS NULL
        ORDER BY created_at ASC`,
    );
    return rows;
  });
}

type TenantClient = Parameters<Parameters<typeof withTenant>[1]>[0];

/**
 * Serializa mutações de utilizadores por farmácia: fecha as corridas
 * do último-admin, do limite de lugares do plano e do e-mail duplicado
 * sem depender de contagens check-then-act.
 */
async function lockTenantUsers(
  client: TenantClient,
  tenantId: string,
): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
    `users:${tenantId}`,
  ]);
}

/**
 * Revalida o ator DENTRO da transação: um pedido estacionado antes de
 * o admin ser desativado/revogado (ou a farmácia suspensa) não completa.
 * A sessão, quando indicada, tem de continuar viva e verificada.
 */
export type ActorProof = {
  sessionId?: string;
  /**
   * Hash provado na reautenticação (senha atual obrigatória em toda a
   * gestão de utilizadores). Se a palavra-passe do ator rodou depois
   * da reautenticação, o pedido estacionado morre aqui.
   */
  actorPasswordHash?: string;
  ip?: string | null;
  userAgent?: string | null;
};

async function assertActorStillAdmin(
  client: TenantClient,
  tenantId: string,
  actorId: string,
  proof: ActorProof = {},
): Promise<void> {
  const actor = await client.query<{
    role: string;
    must_change_password: boolean;
    password_hash: string;
  }>(
    `SELECT role, must_change_password, password_hash FROM users
      WHERE id = $1 AND is_active AND deleted_at IS NULL
      FOR UPDATE`,
    [actorId],
  );
  if (
    actor.rowCount === 0 ||
    actor.rows[0].role !== 'pharmacy_admin' ||
    actor.rows[0].must_change_password ||
    (proof.actorPasswordHash !== undefined &&
      actor.rows[0].password_hash !== proof.actorPasswordHash)
  ) {
    throw new UserError('Sem permissão para esta operação.', 403);
  }

  const tenant = await client.query<{ ok: boolean }>(
    `SELECT (
       t.deleted_at IS NULL
       AND t.status NOT IN ('suspended', 'cancelled')
       AND NOT (t.status = 'trial' AND t.trial_ends_at IS NOT NULL
                AND t.trial_ends_at <= now())
       AND NOT EXISTS (
         SELECT 1 FROM subscriptions sub
          WHERE sub.tenant_id = t.id
            AND (sub.status IN ('suspended', 'cancelled')
                 OR (sub.status = 'trial' AND sub.current_period_end IS NOT NULL
                     AND sub.current_period_end <= now()))
       )
     ) AS ok
       FROM tenants t WHERE t.id = $1`,
    [tenantId],
  );
  if (!tenant.rows[0]?.ok) {
    throw new UserError('A subscrição da farmácia está suspensa.', 403);
  }

  if (proof.sessionId) {
    const session = await client.query(
      `SELECT 1 FROM sessions
        WHERE id = $1 AND user_id = $2 AND tenant_id = $3
          AND revoked_at IS NULL AND expires_at > now()
          AND mfa_verified`,
      [proof.sessionId, actorId, tenantId],
    );
    if (session.rowCount === 0) {
      throw new UserError('Sessão inválida.', 401);
    }
  }
}

/**
 * Limite de lugares do plano (plans.max_users): plano da subscrição
 * viva, senão o plano do tenant. Conta utilizadores ativos.
 * Chamar com lockTenantUsers já tomado.
 */
async function assertSeatAvailable(
  client: TenantClient,
  tenantId: string,
): Promise<void> {
  const { rows } = await client.query<{
    max_users: number | null;
    active_users: number;
  }>(
    `SELECT
       COALESCE(
         (SELECT max_users_override FROM tenants WHERE id = $1),
         (SELECT p.max_users FROM subscriptions sub
            JOIN plans p ON p.id = sub.plan_id
           WHERE sub.tenant_id = $1
             AND sub.status IN ('trial', 'active', 'past_due')
           ORDER BY sub.created_at DESC LIMIT 1),
         (SELECT p.max_users FROM tenants t
            JOIN plans p ON p.id = t.plan_id
           WHERE t.id = $1)
       ) AS max_users,
       (SELECT count(*)::int FROM users
         WHERE tenant_id = $1 AND is_active AND deleted_at IS NULL)
         AS active_users`,
    [tenantId],
  );
  const max = rows[0]?.max_users;
  if (max !== null && max !== undefined && rows[0].active_users >= max) {
    throw new UserError(
      `O plano atual permite ${max} utilizador(es) ativo(s). Faça upgrade para adicionar mais.`,
      409,
    );
  }
}

export type CreateUserInput = {
  tenantId: string;
  actorId: string;
  email: string;
  fullName: string;
  role: TenantRole;
  password: string;
  mfaEnforced?: boolean;
} & ActorProof;

/** Hash com o teto de bcrypt concorrente (rajada não esgota a CPU). */
async function hashWithSlot(password: string): Promise<string> {
  const release = tryAcquireBcryptSlot();
  if (!release) {
    throw new UserError(
      'Demasiados pedidos. Tente novamente já a seguir.',
      429,
    );
  }
  try {
    return await hashPassword(password);
  } finally {
    release();
  }
}

export async function createUser(
  input: CreateUserInput,
): Promise<{ id: string; email: string }> {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new UserError('E-mail inválido.', 400);
  }
  if (fullName.length < 2) {
    throw new UserError('Indique o nome completo.', 400);
  }
  if (!TENANT_ROLES.includes(input.role)) {
    throw new UserError('Papel inválido.', 400);
  }

  const policy = passwordPolicy(input.password);
  if (policy) {
    throw new UserError(policy, 400);
  }

  // O e-mail do suporte (conta sem tenant) não é registável por uma
  // farmácia: criá-lo trancava o operador de suporte fora do login.
  const support = await servicePool().query(
    `SELECT 1 FROM users
      WHERE email = $1 AND tenant_id IS NULL AND deleted_at IS NULL`,
    [email],
  );
  if (support.rowCount !== 0) {
    throw new UserError('Já existe um utilizador com este e-mail.', 409);
  }

  const passwordHash = await hashWithSlot(input.password);

  // Criação + auditoria na mesma transação: conta nova sem registo
  // não comete (auditoria best-effort pós-commit era a primitiva).
  // A senha inicial definida pelo admin força troca no 1.º acesso e
  // a sessão até lá é limitada (must_change_password).
  return withTenant(
    { tenantId: input.tenantId, userId: input.actorId },
    async (client) => {
      await lockTenantUsers(client, input.tenantId);
      await assertActorStillAdmin(client, input.tenantId, input.actorId, input);
      await assertSeatAvailable(client, input.tenantId);

      const existing = await client.query(
        'SELECT 1 FROM users WHERE email = $1 AND deleted_at IS NULL',
        [email],
      );
      if (existing.rowCount !== 0) {
        throw new UserError('Já existe um utilizador com este e-mail.', 409);
      }

      const { rows } = await client.query<{ id: string; email: string }>(
        `INSERT INTO users
           (tenant_id, email, password_hash, full_name, role, mfa_enforced,
            must_change_password, password_changed_at)
         VALUES ($1, $2, $3, $4, $5, $6, true, now())
         RETURNING id, email`,
        [
          input.tenantId,
          email,
          passwordHash,
          fullName,
          input.role,
          (input.mfaEnforced ?? false) ||
            input.role === 'pharmacy_admin' ||
            input.role === 'manager',
        ],
      );

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.actorId,
        actorRole: 'pharmacy_admin',
        action: 'user.created',
        entity: 'user',
        entityId: rows[0].id,
        after: { email: rows[0].email, role: input.role },
        ip: input.ip,
        userAgent: input.userAgent,
      });

      return rows[0];
    },
  );
}

export async function setUserActive(
  tenantId: string,
  actorId: string,
  targetId: string,
  isActive: boolean,
  proof: ActorProof = {},
): Promise<void> {
  if (targetId === actorId && !isActive) {
    throw new UserError('Não pode desativar a sua própria conta.', 400);
  }
  if (targetId === actorId && isActive) {
    // Admin revogado não se reativa com um pedido estacionado.
    throw new UserError('Não pode reativar a sua própria conta.', 403);
  }

  // Alteração + revogação de sessões + auditoria na mesma transação:
  // desativar não deixa janela com sessão viva nem conclui sem registo.
  await withTenant({ tenantId, userId: actorId }, async (client) => {
    await lockTenantUsers(client, tenantId);
    await assertActorStillAdmin(client, tenantId, actorId, proof);

    const target = await client.query<{ role: string; is_active: boolean }>(
      `SELECT role, is_active FROM users
        WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [targetId],
    );
    if (target.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }

    if (!isActive && target.rows[0].role === 'pharmacy_admin') {
      // Com o lock por tenant, dois admins a desativarem-se um ao outro
      // serializam: o segundo vê a contagem já atualizada.
      const admins = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM users
          WHERE role = 'pharmacy_admin' AND is_active
            AND deleted_at IS NULL`,
      );
      if ((admins.rows[0]?.n ?? 0) <= 1) {
        throw new UserError(
          'Não pode desativar o último administrador da farmácia.',
          400,
        );
      }
    }

    if (isActive && !target.rows[0].is_active) {
      await assertSeatAvailable(client, tenantId);
    }

    const result = await client.query(
      'UPDATE users SET is_active = $2 WHERE id = $1 AND deleted_at IS NULL',
      [targetId, isActive],
    );
    if (result.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }

    if (!isActive) {
      await client.query(
        `UPDATE sessions SET revoked_at = now()
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [targetId],
      );
    }

    await insertAudit(client, {
      tenantId,
      actorUserId: actorId,
      actorRole: 'pharmacy_admin',
      action: isActive ? 'user.activated' : 'user.deactivated',
      entity: 'user',
      entityId: targetId,
      before: { isActive: target.rows[0].is_active },
      after: { isActive },
      ip: proof.ip,
      userAgent: proof.userAgent,
    });
  });
}

export async function resetUserPassword(
  tenantId: string,
  actorId: string,
  targetId: string,
  password: string,
  proof: ActorProof = {},
): Promise<void> {
  const policy = passwordPolicy(password);
  if (policy) {
    throw new UserError(policy, 400);
  }

  const passwordHash = await hashWithSlot(password);

  // Reset + revogação de TODAS as sessões do alvo + auditoria na mesma
  // transação: sessão antiga não sobrevive ao reset nem por uma janela
  // pós-commit, e a senha definida pelo admin força troca no acesso
  // seguinte (sem sessão plena até trocar).
  await withTenant({ tenantId, userId: actorId }, async (client) => {
    await lockTenantUsers(client, tenantId);
    await assertActorStillAdmin(client, tenantId, actorId, proof);
    const result = await client.query(
      `UPDATE users
          SET password_hash = $2,
              password_changed_at = now(),
              must_change_password = true,
              failed_attempts = 0,
              locked_until = NULL
        WHERE id = $1
          AND deleted_at IS NULL`,
      [targetId, passwordHash],
    );
    if (result.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }

    await client.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [targetId],
    );

    await insertAudit(client, {
      tenantId,
      actorUserId: actorId,
      actorRole: 'pharmacy_admin',
      action: 'user.password_reset',
      entity: 'user',
      entityId: targetId,
      ip: proof.ip,
      userAgent: proof.userAgent,
    });
  });
}

/**
 * Reset de MFA pelo administrador (telemóvel perdido / chave rodada):
 * apaga o segredo, desliga o MFA, limpa lockout e counter anti-replay,
 * obriga a configurar de novo e mata as sessões — tudo na mesma
 * transação que a auditoria.
 */
export async function resetUserMfa(
  tenantId: string,
  actorId: string,
  targetId: string,
  proof: ActorProof = {},
): Promise<void> {
  await withTenant({ tenantId, userId: actorId }, async (client) => {
    await lockTenantUsers(client, tenantId);
    await assertActorStillAdmin(client, tenantId, actorId, proof);
    const result = await client.query(
      `UPDATE users
          SET mfa_secret_enc = NULL,
              mfa_enabled = false,
              mfa_enforced = true,
              mfa_enabled_at = NULL,
              mfa_failed_attempts = 0,
              mfa_locked_until = NULL,
              totp_last_counter = NULL
        WHERE id = $1 AND deleted_at IS NULL`,
      [targetId],
    );
    if (result.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }

    await client.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE user_id = $1 AND revoked_at IS NULL`,
      [targetId],
    );

    await insertAudit(client, {
      tenantId,
      actorUserId: actorId,
      actorRole: 'pharmacy_admin',
      action: 'user.mfa_reset',
      entity: 'user',
      entityId: targetId,
      ip: proof.ip,
      userAgent: proof.userAgent,
    });
  });
}
