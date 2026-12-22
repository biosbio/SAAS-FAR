import { insertAudit } from './audit';
import { servicePool } from './db';
import {
  attemptBucketKey,
  LOGIN_GLOBAL_MAX_FAILURES,
  LOGIN_IP_MAX_FAILURES,
  LOGIN_MAX_FAILURES,
  LOGIN_RATE_WINDOW_MINUTES,
  LOGIN_WINDOW_MINUTES,
  reserveAttempt,
  resolveAttempt,
  resolveAttemptWithAudit,
} from './mfa-guard';
import { tryAcquireBcryptSlot, verifyPassword } from './password';
import { createSessionInTransaction } from './session';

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
  | { kind: 'must_change'; token: string }
  | { kind: 'error'; status: number; message: string };

// Hash descartável para gastar o mesmo tempo quando o e-mail não existe
// (não revelar contas pelo tempo de resposta).
const DUMMY_HASH =
  '$2b$12$HRJ2gEOCicyM4G6YbeS8buc9tpj9GVa1WJg6/gA3ejE5BfLCJSEi.';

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
  mfa_secret_enc: string | null;
  must_change_password: boolean;
  tenant_slug: string | null;
  tenant_name: string | null;
  tenant_status: string | null;
  tenant_deleted_at: Date | null;
  tenant_trial_ends_at: Date | null;
  subscription_blocked: boolean;
};

const GENERIC = {
  kind: 'error',
  status: 401,
  message: 'Credenciais inválidas.',
} as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  const { rows } = await pool.query<UserRow>(
    `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.full_name, u.role,
            u.is_active, u.mfa_enabled, u.mfa_enforced, u.mfa_secret_enc,
            u.must_change_password,
            t.slug AS tenant_slug, t.name AS tenant_name,
            t.status::text AS tenant_status,
            t.deleted_at AS tenant_deleted_at,
            t.trial_ends_at AS tenant_trial_ends_at,
            EXISTS (
              SELECT 1 FROM subscriptions sub
               WHERE sub.tenant_id = t.id
                 AND (sub.status IN ('suspended', 'cancelled')
                      OR (sub.status = 'trial'
                          AND sub.current_period_end IS NOT NULL
                          AND sub.current_period_end <= now()))
            ) AS subscription_blocked
       FROM users u
       LEFT JOIN tenants t ON t.id = u.tenant_id
      WHERE u.email = $1
        AND u.deleted_at IS NULL`,
    [email],
  );

  let candidates = input.tenantSlug
    ? rows.filter((row) => row.tenant_slug === input.tenantSlug)
    : rows;

  // Sem slug, a conta de suporte (sem tenant) tem prioridade: uma conta
  // de farmácia criada com o e-mail do suporte não o pode trancar fora.
  if (!input.tenantSlug && candidates.length > 1) {
    const support = candidates.filter((row) => row.tenant_id === null);
    if (support.length === 1) candidates = support;
  }
  const user = candidates.length === 1 ? candidates[0] : null;

  // Reserva atómica do slot ANTES do bcrypt (bucket conta+IP, teto por
  // IP, cap global suave — ver mfa-guard.ts). Conta não resolvida
  // (inexistente/ambígua) reserva no bucket do e-mail+IP: não tranca a
  // vítima noutra farmácia nem revela existência, mas a rajada conta.
  const reservation = await reserveAttempt({
    kind: 'login',
    bucketKey: attemptBucketKey(
      'login',
      user ? `user:${user.id}` : `email:${email}`,
      input.ip,
    ),
    email,
    userId: user?.id ?? null,
    ip: input.ip ?? null,
    bucketMax: LOGIN_MAX_FAILURES,
    bucketWindowMinutes: LOGIN_WINDOW_MINUTES,
    ipMax: LOGIN_IP_MAX_FAILURES,
    globalMax: LOGIN_GLOBAL_MAX_FAILURES,
    rateWindowMinutes: LOGIN_RATE_WINDOW_MINUTES,
  });

  if (!reservation.allowed) {
    if (reservation.reason === 'bucket') {
      // Bloqueado neste IP: mesmo trabalho bcrypt e resposta genérica,
      // sem renovar o bloqueio (a tentativa ficou 'blocked', fora da
      // contagem do bucket) e sem revelar o estado da conta. Outro IP
      // — o do dono — não está bloqueado por estas falhas.
      const release = tryAcquireBcryptSlot();
      if (release) {
        try {
          await verifyPassword(input.password, DUMMY_HASH);
        } finally {
          release();
        }
      }
      return { ...GENERIC };
    }
    return {
      kind: 'error',
      status: 429,
      message: 'Demasiadas tentativas falhadas. Tente novamente em 10 minutos.',
    };
  }

  // Atraso progressivo/cap global suave sem prender slot de bcrypt.
  if (reservation.delayMs > 0) await sleep(reservation.delayMs);

  // Slot de bcrypt adquirido sincronamente, colado à verificação.
  const release = tryAcquireBcryptSlot();
  if (!release) {
    await resolveAttempt(reservation.id, 'blocked', 'concorrência bcrypt');
    return {
      kind: 'error',
      status: 429,
      message: 'Demasiados pedidos de acesso. Tente novamente já a seguir.',
    };
  }

  let valid = false;
  try {
    valid = await verifyPassword(
      input.password,
      user ? user.password_hash : DUMMY_HASH,
    );
  } finally {
    release();
  }

  if (!user || !valid) {
    // Auditoria em audit_log só na transição para bloqueado, na mesma
    // transação que resolve a reserva; as restantes falhas ficam em
    // login_attempts. Flood não enterra o registo de auditoria.
    try {
      await resolveAttemptWithAudit(
        reservation.id,
        'failure',
        !user
          ? candidates.length === 0
            ? 'utilizador inexistente'
            : 'e-mail ambíguo'
          : 'palavra-passe incorreta',
        user && reservation.attempts >= LOGIN_MAX_FAILURES
          ? {
              tenantId: user.tenant_id,
              actorUserId: user.id,
              actorRole: user.role,
              action: 'auth.login_locked',
              entity: 'user',
              entityId: user.id,
              ip: input.ip,
              userAgent: input.userAgent,
            }
          : null,
      );
    } catch (error) {
      // Falha fechado: a reserva fica 'pending' a contar para o
      // bucket e a resposta continua genérica.
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'login_failure_audit_failed',
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    return { ...GENERIC };
  }

  // Estado da conta só se revela a quem provou a palavra-passe.
  if (!user.is_active) {
    await resolveAttempt(reservation.id, 'failure', 'conta desativada');
    return { kind: 'error', status: 403, message: 'Conta desativada.' };
  }

  const trialExpired =
    user.tenant_status === 'trial' &&
    user.tenant_trial_ends_at !== null &&
    new Date(user.tenant_trial_ends_at) <= new Date();
  if (
    user.tenant_deleted_at !== null ||
    user.tenant_status === 'cancelled' ||
    user.tenant_status === 'suspended' ||
    trialExpired ||
    user.subscription_blocked
  ) {
    await resolveAttempt(reservation.id, 'failure', 'subscrição indisponível');
    return {
      kind: 'error',
      status: 403,
      message: 'A subscrição da farmácia está suspensa. Contacte o suporte.',
    };
  }

  const needsMfa = user.mfa_enabled;
  const needsSetup = !user.mfa_enabled && user.mfa_enforced;
  const mustChange = user.must_change_password;

  // Sessão + resolução da reserva + auditoria numa transação só, com a
  // sessão presa ao hash e ao estado MFA observados (corrida
  // login×enrollment/reset não cria sessão verificada sem fator).
  // Se a auditoria falhar, não nasce sessão sem registo.
  const client = await pool.connect();
  let token: string | null = null;
  try {
    await client.query('BEGIN');
    token = await createSessionInTransaction(client, {
      userId: user.id,
      tenantId: user.tenant_id,
      mfaVerified: !needsMfa && !needsSetup && !mustChange,
      ip: input.ip,
      userAgent: input.userAgent,
      expectedAuthState: {
        passwordHash: user.password_hash,
        mfaEnabled: user.mfa_enabled,
        mfaEnforced: user.mfa_enforced,
        mfaSecretEnc: user.mfa_secret_enc,
        mustChangePassword: user.must_change_password,
      },
    });
    if (!token) {
      await client.query('ROLLBACK');
    } else {
      await client.query(
        `UPDATE users
            SET failed_attempts = 0, locked_until = NULL,
                last_login_at = now()
          WHERE id = $1 AND password_hash = $2`,
        [user.id, user.password_hash],
      );
      await resolveAttempt(reservation.id, 'success', null, client);
      await insertAudit(client, {
        tenantId: user.tenant_id,
        actorUserId: user.id,
        actorRole: user.role,
        action: 'auth.login',
        entity: 'user',
        entityId: user.id,
        after: {
          mfaRequired: needsMfa,
          mfaSetupRequired: needsSetup,
          mustChangePassword: mustChange,
        },
        ip: input.ip,
        userAgent: input.userAgent,
      });
      await client.query('COMMIT');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'login_session_audit_failed',
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return {
      kind: 'error',
      status: 500,
      message: 'Não foi possível concluir o acesso. Tente novamente.',
    };
  } finally {
    client.release();
  }

  if (!token) {
    await resolveAttempt(
      reservation.id,
      'failure',
      'credencial ou estado MFA alterado em voo',
    );
    return { ...GENERIC };
  }

  if (needsMfa) return { kind: 'mfa', token };
  if (needsSetup) return { kind: 'mfa_setup', token };
  if (mustChange) return { kind: 'must_change', token };
  return { kind: 'ok', token };
}
