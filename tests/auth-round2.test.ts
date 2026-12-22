import { beforeAll, describe, expect, it } from 'vitest';

// env.ts valida process.env ao importar (mfa-guard/session puxam db).
process.env.DATABASE_URL =
  'postgres://saasfar_service:teste@localhost:5433/saasfar';
process.env.DATABASE_URL_APP =
  'postgres://saasfar_app:teste@localhost:5433/saasfar';
process.env.APP_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
process.env.TOTP_ENCRYPTION_KEY = Buffer.from(
  Array.from({ length: 32 }, (_, i) => i * 7 + 3),
).toString('base64');

let guard: typeof import('../src/lib/mfa-guard');
let session: typeof import('../src/lib/session');
let password: typeof import('../src/lib/password');

beforeAll(async () => {
  guard = await import('../src/lib/mfa-guard');
  session = await import('../src/lib/session');
  password = await import('../src/lib/password');
});

const base = {
  bucketCount: 0,
  bucketMax: 5,
  ipCount: 0,
  ipMax: 30,
  globalCount: 0,
  globalMax: 300,
  ip: '203.0.113.10',
  knownIp: false,
};

describe('reserva de tentativas: bucket conta+IP, cap global suave', () => {
  it('bucket cheio bloqueia só esse bucket (conta+IP)', () => {
    expect(guard.decideAttemptReservation({ ...base, bucketCount: 5 })).toEqual(
      { action: 'bucket', delayMs: 0 },
    );
    // O dono noutro IP tem outro bucket: não está bloqueado.
    expect(
      guard.attemptBucketKey('login', 'user:u1', '203.0.113.10'),
    ).not.toBe(guard.attemptBucketKey('login', 'user:u1', '198.51.100.7'));
    expect(guard.decideAttemptReservation({ ...base, bucketCount: 0 }).action)
      .toBe('allow');
  });

  it('teto por IP recusa antes do bucket', () => {
    expect(guard.decideAttemptReservation({ ...base, ipCount: 30 }).action)
      .toBe('ip');
  });

  it('cap global só recusa IP desconhecido; conhecido entra com atraso', () => {
    expect(
      guard.decideAttemptReservation({ ...base, globalCount: 300 }).action,
    ).toBe('global');
    const known = guard.decideAttemptReservation({
      ...base,
      globalCount: 10_000,
      knownIp: true,
    });
    expect(known.action).toBe('allow');
    expect(known.delayMs).toBeGreaterThan(0);
  });

  it('sem IP fiável o cap global atrasa, nunca nega a todos', () => {
    const semIp = guard.decideAttemptReservation({
      ...base,
      globalCount: 10_000,
      ip: null,
    });
    expect(semIp.action).toBe('allow');
    expect(semIp.delayMs).toBeGreaterThan(0);
    // E o teto por IP não se aplica sem IP.
    expect(
      guard.decideAttemptReservation({ ...base, ip: null, ipCount: 999 })
        .action,
    ).toBe('allow');
  });

  it('atraso progressivo nas últimas tentativas do bucket', () => {
    expect(guard.decideAttemptReservation({ ...base, bucketCount: 2 }).delayMs)
      .toBe(0);
    expect(guard.decideAttemptReservation({ ...base, bucketCount: 3 }).delayMs)
      .toBe(500);
    expect(guard.decideAttemptReservation({ ...base, bucketCount: 4 }).delayMs)
      .toBe(1000);
  });
});

describe('enrollment MFA e reauth exigem sempre a palavra-passe atual', () => {
  it('sem palavra-passe recusa sem tocar na BD (sem janela de sessão nova)', async () => {
    const enrollment = await guard.requireEnrollmentReauth({
      userId: '00000000-0000-0000-0000-000000000001',
      tenantId: null,
      role: 'pharmacy_admin',
      email: 'admin@demo.gw',
      currentPassword: undefined,
    });
    expect(enrollment.ok).toBe(false);
    if (!enrollment.ok) expect(enrollment.status).toBe(401);

    const reauth = await guard.verifyCurrentPassword({
      userId: '00000000-0000-0000-0000-000000000001',
      tenantId: null,
      role: 'pharmacy_admin',
      email: 'admin@demo.gw',
      password: undefined,
    });
    expect(reauth.ok).toBe(false);
    if (!reauth.ok) expect(reauth.status).toBe(401);
  });
});

describe('sessão verificada presa ao estado MFA', () => {
  const created = new Date('2026-12-19T10:00:00Z');
  const enabledAt = new Date('2026-12-19T11:00:00Z');

  it('sessão verificada anterior à ativação do MFA não conta', () => {
    expect(
      session.sessionFactorVerified({
        mfaVerified: true,
        mfaEnabled: true,
        mfaEnforced: true,
        sessionCreatedAt: created,
        mfaEnabledAt: enabledAt,
      }),
    ).toBe(false);
  });

  it('sessão rodada depois da ativação conta', () => {
    expect(
      session.sessionFactorVerified({
        mfaVerified: true,
        mfaEnabled: true,
        mfaEnforced: true,
        sessionCreatedAt: enabledAt,
        mfaEnabledAt: enabledAt,
      }),
    ).toBe(true);
  });

  it('reset MFA (enforced sem fator) despromove sessão verificada antiga', () => {
    expect(
      session.sessionFactorVerified({
        mfaVerified: true,
        mfaEnabled: false,
        mfaEnforced: true,
        sessionCreatedAt: created,
        mfaEnabledAt: null,
      }),
    ).toBe(false);
  });

  it('sem MFA exigido, sessão de login continua verificada', () => {
    expect(
      session.sessionFactorVerified({
        mfaVerified: true,
        mfaEnabled: false,
        mfaEnforced: false,
        sessionCreatedAt: created,
        mfaEnabledAt: null,
      }),
    ).toBe(true);
    expect(
      session.sessionFactorVerified({
        mfaVerified: false,
        mfaEnabled: true,
        mfaEnforced: true,
        sessionCreatedAt: created,
        mfaEnabledAt: null,
      }),
    ).toBe(false);
  });
});

describe('teto de bcrypt concorrente (aquisição síncrona)', () => {
  it('só MAX_CONCURRENT_BCRYPT slots; libertar é idempotente', () => {
    const releases: Array<() => void> = [];
    for (let i = 0; i < password.MAX_CONCURRENT_BCRYPT; i += 1) {
      const release = password.tryAcquireBcryptSlot();
      expect(release).not.toBeNull();
      releases.push(release as () => void);
    }
    expect(password.tryAcquireBcryptSlot()).toBeNull();
    releases[0]();
    releases[0](); // segunda libertação não cria slot extra
    const extra = password.tryAcquireBcryptSlot();
    expect(extra).not.toBeNull();
    expect(password.tryAcquireBcryptSlot()).toBeNull();
    extra?.();
    for (const release of releases.slice(1)) release();
  });
});
