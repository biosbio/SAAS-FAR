import { writeAudit } from './audit';
import { withTenant } from './db';
import { hashPassword, passwordPolicy } from './password';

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

export type CreateUserInput = {
  tenantId: string;
  actorId: string;
  email: string;
  fullName: string;
  role: TenantRole;
  password: string;
  mfaEnforced?: boolean;
};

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

  const passwordHash = await hashPassword(input.password);

  const user = await withTenant(
    { tenantId: input.tenantId, userId: input.actorId },
    async (client) => {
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
            password_changed_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         RETURNING id, email`,
        [
          input.tenantId,
          email,
          passwordHash,
          fullName,
          input.role,
          input.mfaEnforced ?? false,
        ],
      );

      return rows[0];
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.actorId,
    action: 'user.created',
    entity: 'user',
    entityId: user.id,
    after: { email: user.email, role: input.role },
  });

  return user;
}

export async function setUserActive(
  tenantId: string,
  actorId: string,
  targetId: string,
  isActive: boolean,
): Promise<void> {
  if (targetId === actorId && !isActive) {
    throw new UserError('Não pode desativar a sua própria conta.', 400);
  }

  await withTenant({ tenantId, userId: actorId }, async (client) => {
    const result = await client.query(
      'UPDATE users SET is_active = $2 WHERE id = $1 AND deleted_at IS NULL',
      [targetId, isActive],
    );
    if (result.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }
  });

  await writeAudit({
    tenantId,
    actorUserId: actorId,
    action: isActive ? 'user.activated' : 'user.deactivated',
    entity: 'user',
    entityId: targetId,
  });
}

export async function resetUserPassword(
  tenantId: string,
  actorId: string,
  targetId: string,
  password: string,
): Promise<void> {
  const policy = passwordPolicy(password);
  if (policy) {
    throw new UserError(policy, 400);
  }

  const passwordHash = await hashPassword(password);

  await withTenant({ tenantId, userId: actorId }, async (client) => {
    const result = await client.query(
      `UPDATE users
          SET password_hash = $2,
              password_changed_at = now(),
              failed_attempts = 0,
              locked_until = NULL
        WHERE id = $1
          AND deleted_at IS NULL`,
      [targetId, passwordHash],
    );
    if (result.rowCount === 0) {
      throw new UserError('Utilizador inexistente.', 404);
    }
  });

  await writeAudit({
    tenantId,
    actorUserId: actorId,
    action: 'user.password_reset',
    entity: 'user',
    entityId: targetId,
  });
}
