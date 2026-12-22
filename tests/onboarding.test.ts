import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

process.env.DATABASE_URL =
  'postgres://saasfar_service:teste@localhost:5433/saasfar';
process.env.DATABASE_URL_APP =
  'postgres://saasfar_app:teste@localhost:5433/saasfar';
process.env.APP_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.TOTP_ENCRYPTION_KEY = Buffer.from(
  Array.from({ length: 32 }, (_, i) => i * 3 + 7),
).toString('base64');

type Onboarding = typeof import('../src/lib/onboarding');
type Db = typeof import('../src/lib/db');
type Password = typeof import('../src/lib/password');
let onboarding: Onboarding;
let db: Db;
let password: Password;

beforeAll(async () => {
  onboarding = await import('../src/lib/onboarding');
  db = await import('../src/lib/db');
  password = await import('../src/lib/password');
});

describe('onboarding pelo suporte', () => {
  it('slug a partir do nome, sem acentos', () => {
    expect(onboarding.slugify('Farmácia São José')).toBe('farmacia-sao-jose');
    expect(onboarding.slugify('  Farmácia  Central! ')).toBe('farmacia-central');
    expect(onboarding.slugify('A')).toMatch(/^farmacia/);
  });

  it('senha temporária cumpre a política e é única', () => {
    const a = onboarding.generateTemporaryPassword();
    const b = onboarding.generateTemporaryPassword();
    expect(password.passwordPolicy(a)).toBeNull();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(16);
  });

  it('prazo: ok / a expirar / expirada / sem prazo', () => {
    const now = new Date('2026-12-22T00:00:00Z');
    expect(onboarding.expiryState('2027-06-01', now).state).toBe('ok');
    expect(onboarding.expiryState('2026-12-30', now)).toEqual({
      state: 'expiring', daysLeft: 8,
    });
    expect(onboarding.expiryState('2026-12-01', now).state).toBe('expired');
    expect(onboarding.expiryState(null, now).state).toBe('none');
  });

  it('subscrição ativa expirada NÃO bloqueia (suspensão é manual)', () => {
    const reason = db.tenantBlockReason(
      {
        tenantStatus: 'active',
        deletedAt: null,
        trialEndsAt: null,
        subscriptionStatus: 'active',
        subscriptionPeriodEnd: '2026-01-01T00:00:00Z',
      },
      { now: new Date('2026-12-22T00:00:00Z') },
    );
    expect(reason).toBeNull();
  });

  it('suspensa bloqueia escrita; cancelada bloqueia tudo', () => {
    const base = {
      deletedAt: null, trialEndsAt: null,
      subscriptionStatus: 'suspended', subscriptionPeriodEnd: null,
    };
    expect(db.tenantBlockReason({ ...base, tenantStatus: 'suspended' }))
      .toMatch(/suspensa/);
    expect(
      db.tenantBlockReason(
        { ...base, tenantStatus: 'suspended' },
        { readOnly: true },
      ),
    ).toBeNull();
    expect(db.tenantBlockReason({ ...base, tenantStatus: 'cancelled' }))
      .toMatch(/cancelada/);
  });

  it('criação semeia base e força troca+MFA; gestão exige motivo e audita', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/lib/onboarding.ts'), 'utf8',
    );
    expect(src).toContain("'pharmacy_admin'");
    expect(src).toContain('mfa_enforced, must_change_password');
    expect(src).toContain('BASE_CATEGORIES');
    expect(src).toContain("action: 'tenant.created'");
    expect(src).toContain('tenant.${input.action}');
    expect(src).toContain("role = 'support_operator'");
    // Senha temporária nunca vai para auditoria/logs.
    expect(src).not.toMatch(/insertAudit\([^)]*temporaryPassword/s);
    expect(src).not.toContain('console.log');
  });

  it('rotas só para support_operator com MFA', () => {
    for (const file of [
      'src/app/api/support/pharmacies/route.ts',
      'src/app/api/support/pharmacies/[id]/route.ts',
    ]) {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      expect(src).toContain("role !== 'support_operator'");
      expect(src).toContain('mfaVerified');
      expect(src).toContain('crossSiteRejection');
    }
  });
});
