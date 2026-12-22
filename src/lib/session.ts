import { cookies } from 'next/headers';
import type { PoolClient } from 'pg';
import { insertAudit } from './audit';
import { randomToken, sha256 } from './crypto';
import { servicePool } from './db';

export const SESSION_COOKIE = 'saasfar_session';
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

export type SessionUser = {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  role: string;
  mfaEnabled: boolean;
  mfaEnforced: boolean;
  /** Senha definida pelo admin: sessão limitada a trocar a palavra-passe. */
  mustChangePassword: boolean;
  tenantName: string | null;
  tenantSlug: string | null;
};

export type Session = {
  id: string;
  /**
   * Acesso completo: fator verificado E sem troca de senha pendente.
   * É isto que guard/layout devem usar.
   */
  mfaVerified: boolean;
  /** O segundo fator foi provado nesta sessão (ignora must-change). */
  mfaFactorVerified: boolean;
  createdAt: Date;
  user: SessionUser;
};

/** Estado MFA/credencial observado quando a palavra-passe foi provada. */
export type ExpectedAuthState = {
  passwordHash?: string;
  mfaEnabled: boolean;
  mfaEnforced: boolean;
  mfaSecretEnc: string | null;
  mustChangePassword: boolean;
};

export type CreateSessionInput = {
  userId: string;
  tenantId: string | null;
  mfaVerified: boolean;
  ip?: string | null;
  userAgent?: string | null;
  /**
   * Hash da palavra-passe provada no login. A sessão só nasce se o hash
   * continuar o mesmo — um reset em voo não pode ser anulado por um login
   * com a senha antiga que termine depois da revogação.
   */
  expectedPasswordHash?: string;
  /**
   * Estado MFA observado no login. A sessão só nasce se continuar
   * exatamente esse estado — corrida login×enrollment/reset MFA não
   * cria sessão verificada sem fator nem sessão de setup sobre um
   * fator já trocado.
   */
  expectedAuthState?: ExpectedAuthState;
};

/**
 * Tenant utilizável: não apagado, não suspenso/cancelado, trial não
 * expirado e sem subscrição suspensa/cancelada ou trial expirada.
 * Usado no nascimento e na leitura da sessão para a subscrição não
 * depender de alguém sincronizar tenants.status à mão.
 */
export const TENANT_USABLE_SQL = `(
  t.id IS NULL OR (
    t.deleted_at IS NULL
    AND t.status NOT IN ('suspended', 'cancelled')
    AND NOT (t.status = 'trial' AND t.trial_ends_at IS NOT NULL AND t.trial_ends_at <= now())
    AND NOT EXISTS (
      SELECT 1 FROM subscriptions sub
       WHERE sub.tenant_id = t.id
         AND (sub.status IN ('suspended', 'cancelled')
              OR (sub.status = 'trial' AND sub.current_period_end IS NOT NULL
                  AND sub.current_period_end <= now()))
    )
  )
)`;

export function sessionCookieOptions(maxAge: number = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

/**
 * O fator conta como provado nesta sessão? Segunda barreira além da
 * revogação no enable/reset: sessão "verificada" nascida antes de o
 * MFA ser ativado (ou depois de um reset que o desligou com
 * enforced=true) não continua verificada só porque a linha diz
 * mfa_verified=true.
 */
export function sessionFactorVerified(input: {
  mfaVerified: boolean;
  mfaEnabled: boolean;
  mfaEnforced: boolean;
  sessionCreatedAt: Date;
  mfaEnabledAt: Date | null;
}): boolean {
  if (!input.mfaVerified) return false;
  if (input.mfaEnforced && !input.mfaEnabled) return false;
  if (
    input.mfaEnabled &&
    input.mfaEnabledAt !== null &&
    input.sessionCreatedAt.getTime() < input.mfaEnabledAt.getTime()
  ) {
    return false;
  }
  return true;
}

/**
 * Cria a sessão dentro da transação do chamador, presa ao estado
 * atual da conta: a linha do utilizador é bloqueada FOR SHARE antes
 * de verificar hash/estado MFA e inserir — um reset de senha/MFA ou
 * desativação concorrente (UPDATE na mesma linha + revogação na
 * mesma transação) ou espera por nós e revoga a sessão nova, ou
 * comete primeiro e nós vemos o estado novo e recusamos. Sem o lock,
 * o INSERT ... WHERE EXISTS lia um snapshot velho e a sessão nascia
 * depois da revogação.
 * Devolve o token ou null se o estado já não for o esperado.
 */
export async function createSessionInTransaction(
  client: PoolClient,
  input: CreateSessionInput,
): Promise<string | null> {
  const expected = input.expectedAuthState;
  const { rows } = await client.query<{ id: string }>(
    `SELECT u.id
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
      WHERE u.id = $1 AND u.is_active AND u.deleted_at IS NULL
        AND u.tenant_id IS NOT DISTINCT FROM $2
        AND ($3::text IS NULL OR u.password_hash = $3)
        AND ($4::boolean IS NULL OR u.mfa_enabled = $4)
        AND ($5::boolean IS NULL OR u.mfa_enforced = $5)
        AND ($6::boolean IS NULL
             OR u.mfa_secret_enc IS NOT DISTINCT FROM $7)
        AND ($8::boolean IS NULL OR u.must_change_password = $8)
        AND ${TENANT_USABLE_SQL}
      FOR SHARE OF u`,
    [
      input.userId,
      input.tenantId,
      input.expectedPasswordHash ?? expected?.passwordHash ?? null,
      expected ? expected.mfaEnabled : null,
      expected ? expected.mfaEnforced : null,
      expected ? true : null,
      expected?.mfaSecretEnc ?? null,
      expected ? expected.mustChangePassword : null,
    ],
  );
  if (rows.length !== 1) return null;

  const token = randomToken();
  const result = await client.query(
    `INSERT INTO sessions
       (user_id, tenant_id, token_hash, ip, user_agent, mfa_verified,
        created_at, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6,
             clock_timestamp(), clock_timestamp(),
             clock_timestamp() + make_interval(secs => $7))`,
    [
      input.userId,
      input.tenantId,
      sha256(token),
      input.ip ?? null,
      input.userAgent ?? null,
      input.mfaVerified,
      SESSION_TTL_SECONDS,
    ],
  );
  return result.rowCount === 1 ? token : null;
}

export async function createSession(
  input: CreateSessionInput,
): Promise<string | null> {
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const token = await createSessionInTransaction(client, input);
    await client.query(token ? 'COMMIT' : 'ROLLBACK');
    return token;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;

  if (!token) return null;

  const { rows } = await servicePool().query(
    `SELECT s.id,
            s.mfa_verified,
            s.created_at,
            u.id            AS user_id,
            u.tenant_id,
            u.email,
            u.full_name,
            u.role,
            u.mfa_enabled,
            u.mfa_enforced,
            u.mfa_enabled_at,
            u.must_change_password,
            t.name          AS tenant_name,
            t.slug          AS tenant_slug
       FROM sessions s
       JOIN users u   ON u.id = s.user_id
       LEFT JOIN tenants t ON t.id = s.tenant_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND u.is_active
        AND u.deleted_at IS NULL
        AND s.tenant_id IS NOT DISTINCT FROM u.tenant_id
        AND ${TENANT_USABLE_SQL}
      LIMIT 1`,
    [sha256(token)],
  );

  const row = rows[0];
  if (!row) return null;

  const mustChange = row.must_change_password === true;
  const createdAt = new Date(row.created_at);
  const factorVerified = sessionFactorVerified({
    mfaVerified: row.mfa_verified === true,
    mfaEnabled: row.mfa_enabled === true,
    mfaEnforced: row.mfa_enforced === true,
    sessionCreatedAt: createdAt,
    mfaEnabledAt: row.mfa_enabled_at ? new Date(row.mfa_enabled_at) : null,
  });

  return {
    id: row.id,
    mfaVerified: factorVerified && !mustChange,
    mfaFactorVerified: factorVerified,
    createdAt,
    user: {
      id: row.user_id,
      tenantId: row.tenant_id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      mfaEnabled: row.mfa_enabled,
      mfaEnforced: row.mfa_enforced,
      mustChangePassword: mustChange,
      tenantName: row.tenant_name,
      tenantSlug: row.tenant_slug,
    },
  };
}

export async function revokeSession(token: string): Promise<void> {
  await servicePool().query(
    `UPDATE sessions
        SET revoked_at = now()
      WHERE token_hash = $1
        AND revoked_at IS NULL`,
    [sha256(token)],
  );
}

/**
 * Logout com auditoria na mesma transação da revogação: só a primeira
 * revogação regista (repetir com o mesmo token não inunda o registo).
 */
export async function revokeSessionWithAudit(
  token: string,
  ip?: string | null,
  userAgent?: string | null,
): Promise<boolean> {
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{
      user_id: string;
      tenant_id: string | null;
      role: string;
    }>(
      `UPDATE sessions s
          SET revoked_at = now()
         FROM users u
        WHERE s.token_hash = $1
          AND s.revoked_at IS NULL
          AND u.id = s.user_id
        RETURNING s.user_id, s.tenant_id, u.role`,
      [sha256(token)],
    );
    if (rows.length !== 1) {
      await client.query('ROLLBACK');
      return false;
    }
    await insertAudit(client, {
      tenantId: rows[0].tenant_id,
      actorUserId: rows[0].user_id,
      actorRole: rows[0].role,
      action: 'auth.logout',
      entity: 'user',
      entityId: rows[0].user_id,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeAllSessions(
  userId: string,
  client?: PoolClient,
): Promise<void> {
  const sql = `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL`;
  if (client) {
    await client.query(sql, [userId]);
  } else {
    await servicePool().query(sql, [userId]);
  }
}

/** Revoga todas as sessões do utilizador exceto a indicada. */
export async function revokeOtherSessions(
  userId: string,
  exceptSessionId: string,
  client?: PoolClient,
): Promise<void> {
  const sql = `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`;
  if (client) {
    await client.query(sql, [userId, exceptSessionId]);
  } else {
    await servicePool().query(sql, [userId, exceptSessionId]);
  }
}

/**
 * Roda o token na subida de privilégio (verify/enable MFA): a cópia
 * pré-MFA do cookie morre e nasce um token novo já verificado, numa
 * transação só. A linha do utilizador é bloqueada primeiro (ordem
 * utilizador -> sessões, como nos resets) e o estado MFA atual tem
 * de ser o do código aceite: um reset MFA em voo não deixa nascer
 * sessão verificada sobre um fator já apagado.
 * Com `client`, corre na transação do chamador (aceitação do código,
 * revogação das outras sessões e auditoria cometem juntas); nesse
 * caso null obriga o chamador a reverter.
 */
export async function rotateSessionToVerified(
  session: Session,
  ip?: string | null,
  userAgent?: string | null,
  options: {
    client?: PoolClient;
    expectedMfaSecretEnc?: string;
    expectedPasswordHash?: string;
  } = {},
): Promise<string | null> {
  const run = async (client: PoolClient): Promise<string | null> => {
    const user = await client.query<{ id: string }>(
      `SELECT u.id
         FROM users u
         LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE u.id = $1 AND u.is_active AND u.deleted_at IS NULL
          AND u.tenant_id IS NOT DISTINCT FROM $2
          AND u.mfa_enabled = true
          AND ($3::text IS NULL OR u.mfa_secret_enc = $3)
          AND ($4::text IS NULL OR u.password_hash = $4)
          AND ${TENANT_USABLE_SQL}
        FOR SHARE OF u`,
      [
        session.user.id,
        session.user.tenantId,
        options.expectedMfaSecretEnc ?? null,
        options.expectedPasswordHash ?? null,
      ],
    );
    if (user.rows.length !== 1) return null;

    const revoked = await client.query(
      `UPDATE sessions SET revoked_at = now()
        WHERE id = $1 AND user_id = $2
          AND revoked_at IS NULL AND expires_at > now()`,
      [session.id, session.user.id],
    );
    if (revoked.rowCount !== 1) return null;

    const token = randomToken();
    const inserted = await client.query(
      `INSERT INTO sessions
         (user_id, tenant_id, token_hash, ip, user_agent, mfa_verified,
          created_at, last_seen_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, true,
               clock_timestamp(), clock_timestamp(),
               clock_timestamp() + make_interval(secs => $6))`,
      [
        session.user.id,
        session.user.tenantId,
        sha256(token),
        ip ?? null,
        userAgent ?? null,
        SESSION_TTL_SECONDS,
      ],
    );
    return inserted.rowCount === 1 ? token : null;
  };

  if (options.client) return run(options.client);

  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const token = await run(client);
    await client.query(token ? 'COMMIT' : 'ROLLBACK');
    return token;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
