import type { PoolClient } from 'pg';
import { insertAudit, type AuditEntry } from './audit';
import { decryptSecret, encryptSecret, secretNeedsReencrypt } from './crypto';
import { servicePool } from './db';
import { tryAcquireBcryptSlot, verifyPassword } from './password';
import { verifyTotpCounter } from './totp';

/**
 * Limites de tentativas de autenticação (login, MFA, reautenticação)
 * por RESERVA atómica na BD, antes de qualquer verificação cara.
 *
 * Desenho (segunda ronda, achado do lockout renovável + rajada paralela
 * + cap global que negava login a todos):
 *
 * - Cada tentativa reserva primeiro uma linha em login_attempts
 *   (state='pending') dentro de uma transação com advisory locks por
 *   bucket/IP/global. Contar e inserir é atómico: uma rajada paralela
 *   serializa nos locks e só as tentativas dentro dos tetos chegam ao
 *   bcrypt/TOTP — check-then-record depois dos awaits deixava passar
 *   a rajada inteira.
 * - O bucket de bloqueio é por (conta, IP) — login/mfa/reauth:user:<id>:<ip>
 *   — nunca só pela conta. Falhas de um terceiro noutro IP não trancam
 *   o dono: ele entra do IP dele. Tentativas já bloqueadas ficam
 *   state='blocked' e NÃO contam para o bucket, por isso não renovam
 *   o bloqueio; ele expira quando as falhas saem da janela deslizante
 *   e um sucesso limpa o bucket (só contam falhas depois do último
 *   sucesso do bucket). Sem IP fiável (TRUST_PROXY desligado) o bucket
 *   é 'sem-ip' partilhado — limitação documentada do deployment; mesmo
 *   aí o bloqueio não se renova com tentativas bloqueadas e exige 5
 *   falhas novas depois de expirar.
 * - Teto por IP (login): falhas+reservas+bloqueadas na janela.
 * - Cap global SUAVE (login): acima do teto global só são recusados
 *   IPs desconhecidos (sem login com sucesso nos últimos 30 dias).
 *   IP conhecido da farmácia continua a entrar (sujeito ao bucket e ao
 *   teto por IP); sem IP fiável não se nega a todos — aplica-se um
 *   atraso progressivo e o teto de bcrypt concorrente protege a CPU.
 * - A auditoria de falhas em audit_log só é escrita na transição para
 *   bloqueado (a tentativa que atinge o teto do bucket), na mesma
 *   transação que resolve a reserva: um flood não enterra o registo
 *   nem apaga entradas; cada tentativa fica em login_attempts.
 */

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MINUTES = 15;
export const MFA_MAX_FAILURES = 5;
export const MFA_WINDOW_MINUTES = 15;
export const PASSWORD_MAX_FAILURES = 5;
export const PASSWORD_WINDOW_MINUTES = 15;
// Rate-limit de login por IP e cap global suave (falhas/10 min).
export const LOGIN_IP_MAX_FAILURES = 30;
export const LOGIN_GLOBAL_MAX_FAILURES = 300;
export const LOGIN_RATE_WINDOW_MINUTES = 10;
export const KNOWN_IP_DAYS = 30;

export type AttemptKind = 'login' | 'mfa' | 'reauth';
export type AttemptState = 'success' | 'failure' | 'consumed' | 'blocked';

export function attemptBucketKey(
  kind: AttemptKind,
  subject: string,
  ip: string | null | undefined,
): string {
  return `${kind}:${subject}:${ip ?? 'sem-ip'}`;
}

export type AttemptDecision =
  | { action: 'allow'; delayMs: number }
  | { action: 'bucket' | 'ip' | 'global'; delayMs: 0 };

/**
 * Decisão pura dos tetos (testável sem BD). Ordem: teto por IP e cap
 * global suave antes do bucket da conta — quem está a floodar recebe
 * 429 genérico; o bloqueio do bucket devolve o erro genérico de
 * credenciais para não revelar o estado da conta.
 */
export function decideAttemptReservation(input: {
  bucketCount: number;
  bucketMax: number;
  ipCount: number;
  ipMax: number | null;
  globalCount: number;
  globalMax: number | null;
  ip: string | null | undefined;
  knownIp: boolean;
}): AttemptDecision {
  if (input.ip && input.ipMax !== null && input.ipCount >= input.ipMax) {
    return { action: 'ip', delayMs: 0 };
  }
  let delayMs = 0;
  if (input.globalMax !== null && input.globalCount >= input.globalMax) {
    // Cap global suave: só IP desconhecido é recusado. IP conhecido
    // (a farmácia) e ausência de IP fiável nunca são negados a todos:
    // atraso progressivo em vez de negação.
    if (input.ip && !input.knownIp) {
      return { action: 'global', delayMs: 0 };
    }
    delayMs = 1500;
  }
  if (input.bucketCount >= input.bucketMax) {
    return { action: 'bucket', delayMs: 0 };
  }
  // Atraso progressivo nas últimas tentativas do bucket: abranda a
  // adivinhação sem trancar quem errou a palavra-passe duas vezes.
  if (input.bucketCount >= 3) {
    delayMs = Math.max(delayMs, (input.bucketCount - 2) * 500);
  }
  return { action: 'allow', delayMs };
}

export type AttemptReservation =
  | { allowed: true; id: number; attempts: number; delayMs: number }
  | { allowed: false; reason: 'bucket' | 'ip' | 'global'; attempts: number };

export type ReserveAttemptInput = {
  kind: AttemptKind;
  bucketKey: string;
  email: string;
  userId?: string | null;
  ip?: string | null;
  bucketMax: number;
  bucketWindowMinutes: number;
  /** Tetos por IP/global: só o login os usa. */
  ipMax?: number | null;
  globalMax?: number | null;
  rateWindowMinutes?: number;
};

/**
 * Reserva atomicamente um slot de tentativa. A transação é curta
 * (locks + contagens + insert) e fecha antes da verificação: nenhum
 * lock fica preso durante o bcrypt.
 */
export async function reserveAttempt(
  input: ReserveAttemptInput,
): Promise<AttemptReservation> {
  const ip = input.ip ?? null;
  const rateWindow = input.rateWindowMinutes ?? LOGIN_RATE_WINDOW_MINUTES;
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    // Ordem fixa de locks (global -> IP -> bucket) para não haver
    // deadlock entre reservas concorrentes.
    if (input.globalMax != null) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'attempt:login:global',
      ]);
    }
    if (ip && input.ipMax != null) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `attempt:login:ip:${ip}`,
      ]);
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `attempt:${input.bucketKey}`,
    ]);

    const { rows } = await client.query<{
      bucket_count: number;
      bucket_blocked_count: number;
      ip_count: number;
      global_count: number;
      known_ip: boolean;
    }>(
      `SELECT
         (SELECT count(*)::int FROM login_attempts
           WHERE bucket_key = $1
             AND state IN ('pending', 'failure', 'consumed')
             AND attempted_at > now() - make_interval(mins => $2)
             AND attempted_at > COALESCE(
                   (SELECT max(attempted_at) FROM login_attempts
                     WHERE bucket_key = $1 AND state = 'success'),
                   '-infinity'::timestamptz)) AS bucket_count,
         (SELECT count(*)::int FROM login_attempts
           WHERE bucket_key = $1 AND state = 'blocked'
             AND attempted_at > now() - make_interval(mins => $2))
           AS bucket_blocked_count,
         (SELECT count(*)::int FROM login_attempts
           WHERE kind = 'login' AND $3::inet IS NOT NULL AND ip = $3::inet
             AND state IN ('pending', 'failure', 'consumed', 'blocked')
             AND attempted_at > now() - make_interval(mins => $4))
           AS ip_count,
         (SELECT count(*)::int FROM login_attempts
           WHERE kind = 'login'
             AND state IN ('pending', 'failure', 'consumed', 'blocked')
             AND attempted_at > now() - make_interval(mins => $4))
           AS global_count,
         EXISTS (
           SELECT 1 FROM login_attempts
            WHERE kind = 'login' AND state = 'success'
              AND $3::inet IS NOT NULL AND ip = $3::inet
              AND attempted_at > now() - make_interval(days => $5)
         ) AS known_ip`,
      [input.bucketKey, input.bucketWindowMinutes, ip, rateWindow, KNOWN_IP_DAYS],
    );
    const counts = rows[0];
    const decision = decideAttemptReservation({
      bucketCount: counts.bucket_count,
      bucketMax: input.bucketMax,
      ipCount: counts.ip_count,
      ipMax: input.ipMax ?? null,
      globalCount: counts.global_count,
      globalMax: input.globalMax ?? null,
      ip,
      knownIp: counts.known_ip,
    });

    if (decision.action !== 'allow') {
      // Tentativa bloqueada pelo bucket fica registada (state='blocked',
      // fora da contagem do bucket: não renova o bloqueio), mas com teto
      // de registos por janela para o flood não encher a tabela. Recusa
      // por IP/global não insere nada: é o próprio flood a ser travado.
      if (
        decision.action === 'bucket' &&
        counts.bucket_blocked_count < input.bucketMax
      ) {
        await client.query(
          `INSERT INTO login_attempts
             (email, ip, success, reason, kind, user_id, bucket_key, state,
              resolved_at)
           VALUES ($1, $2, false, $3, $4, $5, $6, 'blocked', now())`,
          [
            input.email,
            ip,
            'bloqueado: limite de tentativas da conta/IP',
            input.kind,
            input.userId ?? null,
            input.bucketKey,
          ],
        );
      }
      await client.query('COMMIT');
      return {
        allowed: false,
        reason: decision.action,
        attempts: counts.bucket_count,
      };
    }

    const inserted = await client.query<{ id: number }>(
      `INSERT INTO login_attempts
         (email, ip, success, reason, kind, user_id, bucket_key, state)
       VALUES ($1, $2, false, 'reservado', $3, $4, $5, 'pending')
       RETURNING id`,
      [input.email, ip, input.kind, input.userId ?? null, input.bucketKey],
    );
    await client.query('COMMIT');

    // Poda oportunista fora da transação: a tabela não cresce sem fim
    // e os sucessos de IP conhecido vivem os mesmos 30 dias.
    if (Math.random() < 0.01) {
      await servicePool()
        .query(
          `DELETE FROM login_attempts
            WHERE ctid IN (
              SELECT ctid FROM login_attempts
               WHERE attempted_at < now() - interval '30 days'
                 AND state <> 'pending'
               LIMIT 1000
            )`,
        )
        .catch(() => undefined);
    }

    return {
      allowed: true,
      id: Number(inserted.rows[0].id),
      attempts: counts.bucket_count + 1,
      delayMs: decision.delayMs,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Resolve uma reserva (pending -> estado final). Com `client`, faz
 * parte da transação do chamador (sessão/auditoria/operação cometem
 * ou revertem juntos). Uma reserva nunca resolvida (processo morreu)
 * conta só dentro da janela — falha fechado, sem trancar para sempre.
 */
export async function resolveAttempt(
  id: number,
  state: AttemptState,
  reason: string | null,
  client?: PoolClient,
): Promise<void> {
  const sql = `UPDATE login_attempts
        SET state = $2, success = ($2 = 'success'), reason = $3,
            resolved_at = now()
      WHERE id = $1 AND state = 'pending'`;
  const params = [id, state, reason];
  if (client) {
    await client.query(sql, params);
  } else {
    await servicePool().query(sql, params);
  }
}

/**
 * Resolve a reserva e, quando indicado, escreve a auditoria na MESMA
 * transação: operação crítica não conclui sem registo e o registo não
 * fica órfão de uma operação revertida. Lança se a auditoria falhar —
 * a reserva fica 'pending' a contar para o bucket (falha fechado).
 */
export async function resolveAttemptWithAudit(
  id: number,
  state: AttemptState,
  reason: string | null,
  audit: AuditEntry | null,
): Promise<void> {
  if (!audit) {
    await resolveAttempt(id, state, reason);
    return;
  }
  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    await resolveAttempt(id, state, reason, client);
    await insertAudit(client, audit);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Reserva uma tentativa MFA (verify/enable/setup) antes de verificar. */
export async function claimMfaAttempt(input: {
  userId: string;
  email: string;
  ip?: string | null;
}): Promise<AttemptReservation> {
  return reserveAttempt({
    kind: 'mfa',
    bucketKey: attemptBucketKey('mfa', `user:${input.userId}`, input.ip),
    email: input.email,
    userId: input.userId,
    ip: input.ip ?? null,
    bucketMax: MFA_MAX_FAILURES,
    bucketWindowMinutes: MFA_WINDOW_MINUTES,
  });
}

export type TotpAcceptance =
  | { ok: true; counter: number; encryptedSecret: string }
  | { ok: false; reason: 'invalid' | 'replay' | 'changed' };

/**
 * Aceita um código TOTP uma única vez: o UPDATE só grava o counter se
 * for maior que o último aceite e se o segredo continuar a ser o que
 * foi verificado (fecha a corrida setup/enable). Com `client`, corre
 * na transação do chamador (rotação de sessão + auditoria juntas).
 * `expectedPasswordHash` prende o enrollment à palavra-passe provada
 * na reautenticação: um reset em voo invalida o enable estacionado.
 */
export async function acceptTotpCode(input: {
  userId: string;
  encryptedSecret: string;
  code: string;
  enable?: boolean;
  client?: PoolClient;
  expectedPasswordHash?: string;
}): Promise<TotpAcceptance> {
  let secret: string;
  try {
    secret = decryptSecret(input.encryptedSecret);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const counter = verifyTotpCounter(secret, input.code);
  if (counter === null) return { ok: false, reason: 'invalid' };

  const reencrypted = secretNeedsReencrypt(input.encryptedSecret)
    ? encryptSecret(secret)
    : input.encryptedSecret;

  const query = input.client
    ? input.client.query.bind(input.client)
    : servicePool().query.bind(servicePool());
  const result = await query(
    `UPDATE users
        SET totp_last_counter = $2,
            mfa_failed_attempts = 0,
            mfa_locked_until = NULL,
            mfa_secret_enc = $4
            ${input.enable ? ', mfa_enabled = true, mfa_enforced = true, mfa_enabled_at = clock_timestamp()' : ''}
      WHERE id = $1
        AND deleted_at IS NULL
        AND is_active
        AND mfa_secret_enc = $3
        AND ($5::text IS NULL OR password_hash = $5)
        AND (totp_last_counter IS NULL OR totp_last_counter < $2)
        ${input.enable ? 'AND mfa_enabled = false' : 'AND mfa_enabled = true'}`,
    [
      input.userId,
      counter,
      input.encryptedSecret,
      reencrypted,
      input.expectedPasswordHash ?? null,
    ],
  );
  if (result.rowCount === 1) {
    return { ok: true, counter, encryptedSecret: reencrypted };
  }

  // Distinguir replay de segredo trocado em voo (só para auditoria).
  const { rows } = await query<{
    totp_last_counter: string | null;
    mfa_secret_enc: string | null;
  }>(
    'SELECT totp_last_counter, mfa_secret_enc FROM users WHERE id = $1',
    [input.userId],
  );
  const last = rows[0]?.totp_last_counter;
  if (last !== null && last !== undefined && Number(last) >= counter) {
    return { ok: false, reason: 'replay' };
  }
  return { ok: false, reason: 'changed' };
}

export type ReauthResult =
  | { ok: true; passwordHash: string }
  | { ok: false; status: number; message: string };

/**
 * Reautenticação com a palavra-passe atual para ações sensíveis
 * (toda a gestão de utilizadores, enrollment MFA, troca da própria
 * senha). Reserva o slot no bucket (conta, IP) antes do bcrypt:
 * sessão roubada não é oráculo ilimitado e o flood de um IP não
 * tranca a reautenticação do dono noutro IP. No sucesso devolve o
 * hash provado — o chamador prende a operação a esse hash dentro da
 * transação, para um pedido estacionado não completar depois de a
 * palavra-passe rodar.
 */
export async function verifyCurrentPassword(input: {
  userId: string;
  tenantId: string | null;
  role: string;
  email: string;
  password: string | undefined;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<ReauthResult> {
  if (!input.password) {
    return {
      ok: false,
      status: 401,
      message: 'Confirme a sua palavra-passe atual para esta operação.',
    };
  }

  const reservation = await reserveAttempt({
    kind: 'reauth',
    bucketKey: attemptBucketKey('reauth', `user:${input.userId}`, input.ip),
    email: input.email,
    userId: input.userId,
    ip: input.ip ?? null,
    bucketMax: PASSWORD_MAX_FAILURES,
    bucketWindowMinutes: PASSWORD_WINDOW_MINUTES,
  });
  if (!reservation.allowed) {
    return {
      ok: false,
      status: 423,
      message: 'Demasiadas tentativas. Tente novamente em 15 minutos.',
    };
  }

  if (reservation.delayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, reservation.delayMs));
  }

  const release = tryAcquireBcryptSlot();
  if (!release) {
    await resolveAttempt(reservation.id, 'blocked', 'concorrência bcrypt');
    return {
      ok: false,
      status: 429,
      message: 'Demasiados pedidos. Tente novamente já a seguir.',
    };
  }

  let passwordHash: string | null = null;
  let valid = false;
  try {
    const { rows } = await servicePool().query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL AND is_active',
      [input.userId],
    );
    passwordHash = rows[0]?.password_hash ?? null;
    valid =
      passwordHash !== null &&
      (await verifyPassword(input.password, passwordHash));
  } finally {
    release();
  }

  if (!valid || passwordHash === null) {
    // Auditoria só na transição para bloqueado, na mesma transação
    // que resolve a reserva (flood não enterra o registo).
    await resolveAttemptWithAudit(
      reservation.id,
      'failure',
      'reauth: palavra-passe incorreta',
      reservation.attempts >= PASSWORD_MAX_FAILURES
        ? {
            tenantId: input.tenantId,
            actorUserId: input.userId,
            actorRole: input.role,
            action: 'auth.reauth_locked',
            entity: 'user',
            entityId: input.userId,
            ip: input.ip,
            userAgent: input.userAgent,
          }
        : null,
    );
    return {
      ok: false,
      status: 401,
      message: 'A palavra-passe atual não confere.',
    };
  }

  await resolveAttempt(reservation.id, 'success', null);
  return { ok: true, passwordHash };
}

/**
 * Enrollment MFA exige SEMPRE a palavra-passe atual, sem janela de
 * sessão acabada de nascer: uma sessão roubada ou um terminal
 * esquecido nos primeiros minutos não inscreve o fator do atacante
 * (parcial da reauditoria: os 10 min sem senha).
 */
export async function requireEnrollmentReauth(input: {
  userId: string;
  tenantId: string | null;
  role: string;
  email: string;
  currentPassword?: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<ReauthResult> {
  return verifyCurrentPassword({
    userId: input.userId,
    tenantId: input.tenantId,
    role: input.role,
    email: input.email,
    password: input.currentPassword,
    ip: input.ip,
    userAgent: input.userAgent,
  });
}
