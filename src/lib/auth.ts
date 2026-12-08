import { writeAudit } from './audit';
import { servicePool } from './db';
import { verifyPassword } from './password';
import { createSession } from './session';

export type LoginInput = {
  email: string;
  password: string;
  tenantSlug?: string;
  ip?: string | null;
  userAgent?: string | null;
};

export type LoginOutcome =
  | { kind: 'ok'; token: string }
  | { kind: 'mfa'; token: string }
  | { kind: 'mfa_setup'; token: string }
  | { kind: 'error'; status: number; message: string };

const MAX_FAILURES = 10;
const WINDOW_MINUTES = 10;
const LOCK_AFTER = 5;
const LOCK_MINUTES = 15;

type UserRow = {
  id: string;
  tenant_id: string | null;
  email: string;
  password_hash: string;
  full_name: string;
  role: string;
  is_active: boolean;
  mfa_enabled: boolean;
  mfa_enforced: boolean;
  locked_until: Date | null;
  tenant_slug: string | null;
  tenant_name: string | null;
  tenant_status: string | null;
};

async function recordAttempt(
  email: string,
  ip: string | null | undefined,
  success: boolean,
  reason: string | null,
): Promise<void> {
  await servicePool().query(
    `INSERT INTO login_attempts (email, ip, success, reason)
     VALUES ($1, $2, $3, $4)`,
    [email, ip ?? null, success, reason],
  );
}

export async function login(input: LoginInput): Promise<LoginOutcome> {
  const email = input.email.trim().toLowerCase();

  if (!email || !input.password) {
    return {
      kind: 'error',
      status: 400,
      message: 'Preencha o e-mail e a palavra-passe.',
    };
  }

  const pool = servicePool();

  const attempts = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n
       FROM login_attempts
      WHERE email = $1
        AND success = false
        AND attempted_at > now() - make_interval(mins => $2)`,
    [email, WINDOW_MINUTES],
  );

  if ((attempts.rows[0]?.n ?? 0) >= MAX_FAILURES) {
    return {
      kind: 'error',
      status: 429,
      message: 'Demasiadas tentativas falhadas. Tente novamente em 10 minutos.',
    };
  }

  const { rows } = await pool.query<UserRow>(
    `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.full_name, u.role,
            u.is_active, u.mfa_enabled, u.mfa_enforced, u.locked_until,
            t.slug AS tenant_slug, t.name AS tenant_name, t.status AS tenant_status
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
      WHERE u.email = $1
        AND u.deleted_at IS NULL`,
    [email],
  );

  const candidates = input.tenantSlug
    ? rows.filter((row) => row.tenant_slug === input.tenantSlug)
    : rows;

  if (candidates.length === 0) {
    await recordAttempt(email, input.ip, false, 'utilizador inexistente');
    return { kind: 'error', status: 401, message: 'Credenciais inválidas.' };
  }

  if (candidates.length > 1) {
    return {
      kind: 'error',
      status: 409,
      message:
        'Existe mais de uma farmácia com este e-mail. Indique o identificador da farmácia.',
    };
  }

  const user = candidates[0];

  if (!user.is_active) {
    await recordAttempt(email, input.ip, false, 'conta desativada');
    return { kind: 'error', status: 403, message: 'Conta desativada.' };
  }

  if (user.tenant_status === 'cancelled' || user.tenant_status === 'suspended') {
    return {
      kind: 'error',
      status: 403,
      message: 'A subscrição da farmácia está suspensa. Contacte o suporte.',
    };
  }

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return {
      kind: 'error',
      status: 423,
      message: 'Conta temporariamente bloqueada por tentativas falhadas.',
    };
  }

  const valid = await verifyPassword(input.password, user.password_hash);

  if (!valid) {
    await pool.query(
      `UPDATE users
          SET failed_attempts = failed_attempts + 1,
              locked_until = CASE
                WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3)
                ELSE locked_until
              END
        WHERE id = $1`,
      [user.id, LOCK_AFTER, LOCK_MINUTES],
    );

    await recordAttempt(email, input.ip, false, 'palavra-passe incorreta');

    await writeAudit({
      tenantId: user.tenant_id,
      actorUserId: user.id,
      actorRole: user.role,
      action: 'auth.login_failed',
      entity: 'user',
      entityId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
    });

    return { kind: 'error', status: 401, message: 'Credenciais inválidas.' };
  }

  await pool.query(
    `UPDATE users
        SET failed_attempts = 0,
            locked_until = NULL,
            last_login_at = now()
      WHERE id = $1`,
    [user.id],
  );

  await recordAttempt(email, input.ip, true, null);

  const needsMfa = user.mfa_enabled;
  const needsSetup = !user.mfa_enabled && user.mfa_enforced;

  const token = await createSession({
    userId: user.id,
    tenantId: user.tenant_id,
    mfaVerified: !needsMfa && !needsSetup,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  await writeAudit({
    tenantId: user.tenant_id,
    actorUserId: user.id,
    actorRole: user.role,
    action: 'auth.login',
    entity: 'user',
    entityId: user.id,
    ip: input.ip,
    userAgent: input.userAgent,
  });

  if (needsMfa) return { kind: 'mfa', token };
  if (needsSetup) return { kind: 'mfa_setup', token };
  return { kind: 'ok', token };
}
