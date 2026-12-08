import { cookies } from 'next/headers';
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
  tenantName: string | null;
  tenantSlug: string | null;
};

export type Session = {
  id: string;
  mfaVerified: boolean;
  user: SessionUser;
};

export type CreateSessionInput = {
  userId: string;
  tenantId: string | null;
  mfaVerified: boolean;
  ip?: string | null;
  userAgent?: string | null;
};

export function sessionCookieOptions(maxAge: number = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
  };
}

export async function createSession(input: CreateSessionInput): Promise<string> {
  const token = randomToken();

  await servicePool().query(
    `INSERT INTO sessions
       (user_id, tenant_id, token_hash, ip, user_agent, mfa_verified, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))`,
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

  return token;
}

export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;

  if (!token) return null;

  const { rows } = await servicePool().query(
    `SELECT s.id,
            s.mfa_verified,
            u.id            AS user_id,
            u.tenant_id,
            u.email,
            u.full_name,
            u.role,
            u.mfa_enabled,
            u.mfa_enforced,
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
      LIMIT 1`,
    [sha256(token)],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    id: row.id,
    mfaVerified: row.mfa_verified,
    user: {
      id: row.user_id,
      tenantId: row.tenant_id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      mfaEnabled: row.mfa_enabled,
      mfaEnforced: row.mfa_enforced,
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

export async function revokeAllSessions(userId: string): Promise<void> {
  await servicePool().query(
    `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
}
