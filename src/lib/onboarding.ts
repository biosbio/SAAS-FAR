import { randomBytes } from 'node:crypto';
import { insertAudit } from './audit';
import { servicePool, withTenant } from './db';
import { hashPassword, passwordPolicy, tryAcquireBcryptSlot } from './password';
import { SupportError } from './support';

// ---------------------------------------------------------------------------
// Onboarding pelo painel de suporte (modelo do dono, 2026-12-22):
// - cobrança é pessoal, fora do sistema: aqui só plano/prazo/estado;
// - quem cria a farmácia é o support_operator ao fechar a venda
//   (sem registo self-service público);
// - suspender/reativar é manual no painel; prazo expirado NÃO bloqueia
//   nem suspende sozinho — fica assinalado «expirada, aguarda decisão».
// Metadados de plataforma (estado/plano/prazo/contas) são visíveis ao
// suporte para gerir clientes; dados da farmácia (vendas/receitas)
// continuam a exigir grant aprovado (support.ts).
// ---------------------------------------------------------------------------

export const BASE_CATEGORIES = [
  'Analgésicos',
  'Antibióticos',
  'Antiparasitários',
  'Vitaminas e suplementos',
  'Higiene e curativos',
  'Saúde da mãe e da criança',
  'Outros',
] as const;

export function slugify(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 49)
    .replace(/-+$/g, '');
  return slug.length >= 2 ? slug : `farmacia-${slug}`.slice(0, 49);
}

/** Senha temporária forte, mostrada uma única vez ao suporte. */
export function generateTemporaryPassword(): string {
  // Sem caracteres ambíguos (0/O, 1/l/I) para ditar/entregar ao cliente.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  const body = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `${body.slice(0, 8)}-${body.slice(8)}9a`;
}

export type ExpiryState = 'ok' | 'expiring' | 'expired' | 'none';

export function expiryState(
  periodEnd: string | Date | null,
  now = new Date(),
): { state: ExpiryState; daysLeft: number | null } {
  if (!periodEnd) return { state: 'none', daysLeft: null };
  const ms = new Date(periodEnd).getTime() - now.getTime();
  const daysLeft = Math.ceil(ms / 86_400_000);
  if (ms <= 0) return { state: 'expired', daysLeft };
  if (daysLeft <= 15) return { state: 'expiring', daysLeft };
  return { state: 'ok', daysLeft };
}

async function assertOperator(operatorId: string): Promise<void> {
  const { rows } = await servicePool().query(
    `SELECT 1 FROM users
      WHERE id = $1 AND role = 'support_operator'
        AND is_active AND deleted_at IS NULL`,
    [operatorId],
  );
  if (!rows[0]) throw new SupportError('Operador de suporte inválido.', 403);
}

export type PlanRow = {
  id: string;
  code: string;
  name: string;
  price_xof: string;
  billing_period: string;
  max_users: number;
  max_terminals: number;
};

export async function listPlans(): Promise<PlanRow[]> {
  const { rows } = await servicePool().query<PlanRow>(
    `SELECT id, code, name, price_xof::text, billing_period,
            max_users, max_terminals
       FROM plans WHERE is_active ORDER BY price_xof ASC`,
  );
  return rows;
}

export type PharmacyRow = {
  id: string;
  slug: string;
  name: string;
  city: string | null;
  phone: string | null;
  status: string;
  planId: string | null;
  planName: string | null;
  maxUsers: number | null;
  maxUsersOverride: number | null;
  users: number;
  periodEnd: string | null;
  expiry: ExpiryState;
  daysLeft: number | null;
  lastActivity: string | null;
  createdAt: string;
};

export async function listPharmacies(): Promise<PharmacyRow[]> {
  const { rows } = await servicePool().query(
    `SELECT t.id, t.slug, t.name, t.city, t.phone, t.status::text AS status,
            t.plan_id, p.name AS plan_name,
            COALESCE(t.max_users_override, p.max_users) AS max_users,
            t.max_users_override,
            (SELECT count(*) FROM users u
              WHERE u.tenant_id = t.id AND u.deleted_at IS NULL)::int AS users,
            s.current_period_end,
            (SELECT max(u.last_login_at) FROM users u
              WHERE u.tenant_id = t.id) AS last_activity,
            t.created_at
       FROM tenants t
       LEFT JOIN plans p ON p.id = t.plan_id
       LEFT JOIN LATERAL (
         SELECT current_period_end FROM subscriptions
          WHERE tenant_id = t.id ORDER BY created_at DESC LIMIT 1
       ) s ON true
      WHERE t.deleted_at IS NULL
      ORDER BY t.created_at ASC`,
  );
  return rows.map((r) => {
    const expiry = expiryState(r.current_period_end);
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      city: r.city,
      phone: r.phone,
      status: r.status,
      planId: r.plan_id,
      planName: r.plan_name,
      maxUsers: r.max_users,
      maxUsersOverride: r.max_users_override,
      users: r.users,
      periodEnd: r.current_period_end,
      expiry: expiry.state,
      daysLeft: expiry.daysLeft,
      lastActivity: r.last_activity,
      createdAt: r.created_at,
    };
  });
}

export type CreatePharmacyInput = {
  operatorId: string;
  name: string;
  legalName?: string;
  nif?: string;
  phone?: string;
  email?: string;
  addressLine?: string;
  city?: string;
  planId: string;
  validUntil: string; // ISO date/datetime
  adminName: string;
  adminEmail: string;
  adminPhone?: string;
  maxUsersOverride?: number | null;
};

export async function createPharmacy(input: CreatePharmacyInput): Promise<{
  tenantId: string;
  slug: string;
  adminEmail: string;
  temporaryPassword: string;
  periodEnd: string;
}> {
  const name = input.name.trim();
  const adminName = input.adminName.trim();
  const adminEmail = input.adminEmail.trim().toLowerCase();
  if (name.length < 2) throw new SupportError('Indique o nome da farmácia.', 400);
  if (adminName.length < 2) throw new SupportError('Indique o nome do administrador.', 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) {
    throw new SupportError('E-mail do administrador inválido.', 400);
  }
  const periodEnd = new Date(input.validUntil);
  if (Number.isNaN(periodEnd.getTime()) || periodEnd <= new Date()) {
    throw new SupportError('A validade tem de ser uma data futura.', 400);
  }
  if (
    input.maxUsersOverride != null &&
    (!Number.isInteger(input.maxUsersOverride) || input.maxUsersOverride < 1)
  ) {
    throw new SupportError('Limite de utilizadores inválido.', 400);
  }

  await assertOperator(input.operatorId);

  const supportClash = await servicePool().query(
    `SELECT 1 FROM users WHERE email = $1 AND tenant_id IS NULL AND deleted_at IS NULL`,
    [adminEmail],
  );
  if (supportClash.rowCount !== 0) {
    throw new SupportError('Este e-mail pertence à conta de suporte; use outro para o administrador.', 409);
  }

  const temporaryPassword = generateTemporaryPassword();
  if (passwordPolicy(temporaryPassword)) {
    throw new SupportError('Falha a gerar a senha temporária; tente outra vez.', 500);
  }
  const release = tryAcquireBcryptSlot();
  if (!release) throw new SupportError('Demasiados pedidos. Tente novamente já a seguir.', 429);
  let passwordHash: string;
  try {
    passwordHash = await hashPassword(temporaryPassword);
  } finally {
    release();
  }

  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');

    const plan = await client.query<{ id: string; name: string }>(
      'SELECT id, name FROM plans WHERE id = $1 AND is_active',
      [input.planId],
    );
    if (!plan.rows[0]) throw new SupportError('Plano inexistente ou inativo.', 400);

    // Slug único a partir do nome (sufixo numérico em caso de colisão).
    const base = slugify(name);
    let slug = base;
    for (let i = 2; ; i += 1) {
      const clash = await client.query('SELECT 1 FROM tenants WHERE slug = $1', [slug]);
      if (clash.rowCount === 0) break;
      slug = `${base.slice(0, 45)}-${i}`;
    }

    const tenant = await client.query<{ id: string }>(
      `INSERT INTO tenants
         (slug, name, legal_name, nif, phone, email, address_line, city,
          country, currency, locale, timezone, invoice_footer,
          status, plan_id, max_users_override)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'GW','XOF','pt','Africa/Bissau',
               'Obrigado pela sua preferência. Guarde o talão.',
               'active',$9,$10)
       RETURNING id`,
      [
        slug, name,
        input.legalName?.trim() || null,
        input.nif?.trim() || null,
        input.phone?.trim() || null,
        input.email?.trim().toLowerCase() || null,
        input.addressLine?.trim() || null,
        input.city?.trim() || null,
        input.planId,
        input.maxUsersOverride ?? null,
      ],
    );
    const tenantId = tenant.rows[0].id;

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, current_period_end, notes)
       VALUES ($1, $2, 'active', $3, 'Criada pelo suporte ao fechar a venda; cobrança pessoal fora do sistema.')`,
      [tenantId, input.planId, periodEnd.toISOString()],
    );

    const admin = await client.query<{ id: string }>(
      `INSERT INTO users
         (tenant_id, email, password_hash, full_name, role, phone,
          mfa_enforced, must_change_password)
       VALUES ($1,$2,$3,$4,'pharmacy_admin',$5,true,true)
       RETURNING id`,
      [tenantId, adminEmail, passwordHash, adminName, input.adminPhone?.trim() || null],
    );

    for (const category of BASE_CATEGORIES) {
      await client.query(
        'INSERT INTO product_categories (tenant_id, name) VALUES ($1,$2)',
        [tenantId, category],
      );
    }
    await client.query(
      `INSERT INTO document_sequences (tenant_id, doc_type, series, period_year, next_value)
       VALUES ($1,'sale','A',extract(year from now())::int,1)
       ON CONFLICT DO NOTHING`,
      [tenantId],
    );

    await insertAudit(client, {
      tenantId,
      actorUserId: input.operatorId,
      actorRole: 'support_operator',
      action: 'tenant.created',
      entity: 'tenant',
      entityId: tenantId,
      after: {
        slug, name, plan: plan.rows[0].name,
        periodEnd: periodEnd.toISOString(),
        adminEmail, adminUserId: admin.rows[0].id,
        maxUsersOverride: input.maxUsersOverride ?? null,
      },
    });

    await client.query('COMMIT');
    return {
      tenantId, slug, adminEmail, temporaryPassword,
      periodEnd: periodEnd.toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export type ManageAction =
  | 'suspend' | 'reactivate' | 'cancel' | 'renew' | 'change_plan' | 'set_limits';

export async function managePharmacy(input: {
  operatorId: string;
  tenantId: string;
  action: ManageAction;
  reason: string;
  validUntil?: string;
  planId?: string;
  maxUsersOverride?: number | null;
}): Promise<{ status: string; periodEnd: string | null }> {
  const reason = input.reason.trim();
  if (reason.length < 5) {
    throw new SupportError('Indique o motivo (mínimo 5 caracteres).', 400);
  }
  await assertOperator(input.operatorId);

  const client = await servicePool().connect();
  try {
    await client.query('BEGIN');
    const tenant = await client.query<{
      status: string; plan_id: string | null; max_users_override: number | null;
    }>(
      `SELECT status::text, plan_id, max_users_override FROM tenants
        WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [input.tenantId],
    );
    if (!tenant.rows[0]) throw new SupportError('Farmácia inexistente.', 404);
    const before = tenant.rows[0];

    const sub = await client.query<{ id: string; status: string; current_period_end: string | null }>(
      `SELECT id, status::text, current_period_end FROM subscriptions
        WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [input.tenantId],
    );

    let status = before.status;
    let periodEnd = sub.rows[0]?.current_period_end ?? null;

    if (input.action === 'suspend') {
      if (before.status === 'cancelled') throw new SupportError('Farmácia cancelada não pode ser suspensa.', 409);
      await client.query(
        `UPDATE tenants SET status='suspended', updated_at=now() WHERE id=$1`,
        [input.tenantId],
      );
      await client.query(
        `UPDATE subscriptions SET status='suspended', suspended_at=now(), updated_at=now()
          WHERE tenant_id=$1 AND status IN ('trial','active','past_due')`,
        [input.tenantId],
      );
      await client.query(
        'UPDATE sessions SET revoked_at=now() WHERE tenant_id=$1 AND revoked_at IS NULL',
        [input.tenantId],
      );
      status = 'suspended';
    } else if (input.action === 'reactivate') {
      if (before.status === 'cancelled') throw new SupportError('Farmácia cancelada não pode ser reativada.', 409);
      await client.query(
        `UPDATE tenants SET status='active', updated_at=now() WHERE id=$1`,
        [input.tenantId],
      );
      await client.query(
        `UPDATE subscriptions SET status='active', suspended_at=NULL, updated_at=now()
          WHERE tenant_id=$1 AND status='suspended'`,
        [input.tenantId],
      );
      status = 'active';
    } else if (input.action === 'cancel') {
      await client.query(
        `UPDATE tenants SET status='cancelled', updated_at=now() WHERE id=$1`,
        [input.tenantId],
      );
      await client.query(
        `UPDATE subscriptions SET status='cancelled', cancelled_at=now(), updated_at=now()
          WHERE tenant_id=$1 AND status IN ('trial','active','past_due','suspended')`,
        [input.tenantId],
      );
      await client.query(
        'UPDATE sessions SET revoked_at=now() WHERE tenant_id=$1 AND revoked_at IS NULL',
        [input.tenantId],
      );
      status = 'cancelled';
    } else if (input.action === 'renew') {
      const until = new Date(input.validUntil ?? '');
      if (Number.isNaN(until.getTime()) || until <= new Date()) {
        throw new SupportError('A nova validade tem de ser uma data futura.', 400);
      }
      if (!sub.rows[0]) throw new SupportError('Farmácia sem subscrição registada.', 409);
      await client.query(
        'UPDATE subscriptions SET current_period_end=$2, updated_at=now() WHERE id=$1',
        [sub.rows[0].id, until.toISOString()],
      );
      periodEnd = until.toISOString();
    } else if (input.action === 'change_plan') {
      const plan = await client.query(
        'SELECT 1 FROM plans WHERE id=$1 AND is_active',
        [input.planId],
      );
      if (!plan.rows[0]) throw new SupportError('Plano inexistente ou inativo.', 400);
      await client.query(
        'UPDATE tenants SET plan_id=$2, updated_at=now() WHERE id=$1',
        [input.tenantId, input.planId],
      );
      await client.query(
        `UPDATE subscriptions SET plan_id=$2, updated_at=now()
          WHERE tenant_id=$1 AND status IN ('trial','active','past_due','suspended')`,
        [input.tenantId, input.planId],
      );
    } else if (input.action === 'set_limits') {
      if (
        input.maxUsersOverride != null &&
        (!Number.isInteger(input.maxUsersOverride) || input.maxUsersOverride < 1)
      ) {
        throw new SupportError('Limite de utilizadores inválido.', 400);
      }
      await client.query(
        'UPDATE tenants SET max_users_override=$2, updated_at=now() WHERE id=$1',
        [input.tenantId, input.maxUsersOverride ?? null],
      );
    }

    await insertAudit(client, {
      tenantId: input.tenantId,
      actorUserId: input.operatorId,
      actorRole: 'support_operator',
      action: `tenant.${input.action}`,
      entity: 'tenant',
      entityId: input.tenantId,
      reason,
      before: {
        status: before.status, planId: before.plan_id,
        maxUsersOverride: before.max_users_override,
        periodEnd: sub.rows[0]?.current_period_end ?? null,
      },
      after: { status, periodEnd, planId: input.planId ?? before.plan_id },
    });

    await client.query('COMMIT');
    return { status, periodEnd };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Aviso de prazo para o dashboard da farmácia (não bloqueia nada). */
export async function getExpiryNotice(tenantId: string): Promise<{
  state: ExpiryState; daysLeft: number | null; periodEnd: string | null;
}> {
  const { rows } = await servicePool().query<{ current_period_end: string | null }>(
    `SELECT current_period_end FROM subscriptions
      WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1`,
    [tenantId],
  );
  const periodEnd = rows[0]?.current_period_end ?? null;
  return { ...expiryState(periodEnd), periodEnd };
}

export type OnboardingStep = {
  key: string; label: string; done: boolean; href: string;
};

/** Primeiros passos derivados dos dados reais (sem tabela paralela). */
export async function getOnboardingChecklist(
  tenantId: string,
  userId: string,
): Promise<OnboardingStep[]> {
  return withTenant(
    { tenantId, userId },
    async (client) => {
      const { rows } = await client.query<{
        users: number; products: number; has_logo: boolean; has_palette: boolean;
        has_phone: boolean; cash_opened: boolean;
      }>(
        `SELECT
           (SELECT count(*) FROM users WHERE deleted_at IS NULL)::int AS users,
           (SELECT count(*) FROM products WHERE is_active)::int AS products,
           (SELECT logo_asset_id IS NOT NULL FROM tenants WHERE id=$1) AS has_logo,
           (SELECT palette_id IS NOT NULL FROM tenants WHERE id=$1) AS has_palette,
           (SELECT phone IS NOT NULL AND phone <> '' FROM tenants WHERE id=$1) AS has_phone,
           EXISTS (SELECT 1 FROM cash_sessions) AS cash_opened`,
        [tenantId],
      );
      const r = rows[0];
      return [
        { key: 'dados', label: 'Confirmar dados da farmácia (telefone, morada, rodapé da fatura)', done: r.has_phone, href: '/dashboard/configuracoes' },
        { key: 'identidade', label: 'Escolher cor e logo da farmácia (ou manter a identidade SAAS-FAR)', done: r.has_logo || r.has_palette, href: '/dashboard/configuracoes' },
        { key: 'equipa', label: 'Criar utilizadores da equipa (gerente, farmacêutico, técnico)', done: r.users > 1, href: '/dashboard/utilizadores' },
        { key: 'produtos', label: 'Adicionar produtos e stock inicial', done: r.products > 0, href: '/dashboard/produtos' },
        { key: 'caixa', label: 'Abrir a caixa e fazer a primeira venda', done: r.cash_opened, href: '/dashboard/caixa' },
      ];
    },
    { readOnly: true },
  );
}
