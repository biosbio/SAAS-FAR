import { beforeAll, describe, expect, it } from 'vitest';
import { escapeCsvCell } from '../src/lib/csv';
import { bodyViolation, csrfViolation, MAX_BODY_BYTES } from '../src/proxy';

// env.ts valida process.env ao importar: definir valores de teste antes
// dos imports dinâmicos de env/db/reports.
process.env.DATABASE_URL =
  'postgres://saasfar_service:teste@localhost:5433/saasfar';
process.env.DATABASE_URL_APP =
  'postgres://saasfar_app:teste@localhost:5433/saasfar';
process.env.APP_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres-123';
process.env.TOTP_ENCRYPTION_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => i * 7 + 3)).toString('base64');

let validateDatabaseUrls: typeof import('../src/lib/env').validateDatabaseUrls;
let tenantBlockReason: typeof import('../src/lib/db').tenantBlockReason;
let reportTier: typeof import('../src/lib/reports').reportTier;

beforeAll(async () => {
  ({ validateDatabaseUrls } = await import('../src/lib/env'));
  ({ tenantBlockReason } = await import('../src/lib/db'));
  ({ reportTier } = await import('../src/lib/reports'));
});

describe('CSV formula injection (88)', () => {
  it('neutraliza sinais de fórmula, mesmo atrás de controlos', () => {
    expect(escapeCsvCell('=HYPERLINK("x")')).toContain("'=HYPERLINK");
    expect(escapeCsvCell('\u0001=HYPERLINK("x")')).toContain("'\u0001=HYPERLINK");
    expect(escapeCsvCell('  +2+2')).toMatch(/^'/);
    expect(escapeCsvCell('@SUM(A1)')).toMatch(/^'/);
    expect(escapeCsvCell('|calc')).toMatch(/^'/);
    expect(escapeCsvCell('%1+1')).toMatch(/^'/);
  });

  it('não parte células com vírgula/tab antes de uma fórmula', () => {
    expect(escapeCsvCell('x,=HYPERLINK("y")')).toBe('"x,=HYPERLINK(""y"")"');
    expect(escapeCsvCell('x\t=1+1')).toBe('"x\t=1+1"');
    expect(escapeCsvCell('a;b')).toBe('"a;b"');
  });

  it('deixa passar números negativos e texto normal', () => {
    expect(escapeCsvCell('-12.50')).toBe('-12.50');
    expect(escapeCsvCell('Paracetamol 500mg')).toBe('Paracetamol 500mg');
    expect(escapeCsvCell(null)).toBe('');
  });
});

describe('CSRF/Origin no proxy (46/47/56)', () => {
  const headers = (init: Record<string, string>) => new Headers(init);

  it('recusa Origin de subdomínio irmão e cross-site', () => {
    expect(
      csrfViolation(
        headers({ host: 'app.exemplo.gw', origin: 'https://evil.exemplo.gw' }),
      ),
    ).not.toBeNull();
    expect(
      csrfViolation(
        headers({ host: 'app.exemplo.gw', origin: 'https://outro.site' }),
      ),
    ).not.toBeNull();
    expect(
      csrfViolation(headers({ host: 'app.exemplo.gw', origin: 'null' })),
    ).not.toBeNull();
  });

  it('aceita mesma origem e clientes sem Origin (não-browser)', () => {
    expect(
      csrfViolation(
        headers({ host: 'app.exemplo.gw', origin: 'https://app.exemplo.gw' }),
      ),
    ).toBeNull();
    expect(csrfViolation(headers({ host: 'localhost:3000' }))).toBeNull();
  });

  it('usa Referer/Sec-Fetch-Site quando não há Origin', () => {
    expect(
      csrfViolation(
        headers({
          host: 'app.exemplo.gw',
          referer: 'https://evil.exemplo.gw/pagina',
        }),
      ),
    ).not.toBeNull();
    expect(
      csrfViolation(
        headers({ host: 'app.exemplo.gw', 'sec-fetch-site': 'same-site' }),
      ),
    ).not.toBeNull();
    expect(
      csrfViolation(
        headers({ host: 'app.exemplo.gw', 'sec-fetch-site': 'same-origin' }),
      ),
    ).toBeNull();
  });
});

describe('limite de corpo no proxy (85)', () => {
  it('recusa corpos acima do limite e chunked sem comprimento', () => {
    expect(
      bodyViolation(new Headers({ 'content-length': String(MAX_BODY_BYTES + 1) }))
        ?.status,
    ).toBe(413);
    expect(
      bodyViolation(new Headers({ 'transfer-encoding': 'chunked' }))?.status,
    ).toBe(411);
    expect(
      bodyViolation(new Headers({ 'content-length': 'abc' }))?.status,
    ).toBe(400);
  });

  it('aceita corpos normais e pedidos sem corpo', () => {
    expect(bodyViolation(new Headers({ 'content-length': '512' }))).toBeNull();
    expect(bodyViolation(new Headers())).toBeNull();
  });
});

describe('URLs da base de dados (32/54)', () => {
  it('exige utilizadores distintos nos dois pools', () => {
    expect(
      validateDatabaseUrls(
        'postgres://postgres:x@localhost:5433/db',
        'postgres://postgres:x@localhost:5433/db',
      ),
    ).toMatch(/mesmo utilizador/);
    expect(
      validateDatabaseUrls(
        'postgres://saasfar_service:x@localhost:5433/db',
        'postgres://saasfar_app:x@localhost:5433/db',
      ),
    ).toBeNull();
  });

  it('exige TLS fora de localhost', () => {
    expect(
      validateDatabaseUrls(
        'postgres://svc:x@db.exemplo.gw:5432/db',
        'postgres://app:x@db.exemplo.gw:5432/db',
      ),
    ).toMatch(/TLS/);
    expect(
      validateDatabaseUrls(
        'postgres://svc:x@db.exemplo.gw:5432/db?sslmode=disable',
        'postgres://app:x@db.exemplo.gw:5432/db?sslmode=verify-full',
      ),
    ).toMatch(/TLS/);
    expect(
      validateDatabaseUrls(
        'postgres://svc:x@db.exemplo.gw:5432/db?sslmode=verify-full',
        'postgres://app:x@db.exemplo.gw:5432/db?sslmode=require',
      ),
    ).toBeNull();
  });
});

describe('estado da farmácia/subscrição (65/89)', () => {
  const base = {
    tenantStatus: 'active',
    deletedAt: null,
    trialEndsAt: null,
    subscriptionStatus: 'active',
    subscriptionPeriodEnd: null,
  };

  it('ativa e past_due (graça) passam', () => {
    expect(tenantBlockReason(base)).toBeNull();
    expect(
      tenantBlockReason({ ...base, subscriptionStatus: 'past_due' }),
    ).toBeNull();
  });

  it('suspensa bloqueia escrita mas não leitura/exportação', () => {
    const suspended = { ...base, subscriptionStatus: 'suspended' };
    expect(tenantBlockReason(suspended)).toMatch(/suspensa/);
    expect(tenantBlockReason(suspended, { readOnly: true })).toBeNull();
    expect(
      tenantBlockReason({ ...base, tenantStatus: 'suspended' }),
    ).toMatch(/suspensa/);
  });

  it('cancelada/apagada/trial expirado bloqueia tudo', () => {
    expect(
      tenantBlockReason(
        { ...base, tenantStatus: 'cancelled' },
        { readOnly: true },
      ),
    ).not.toBeNull();
    expect(
      tenantBlockReason(
        { ...base, subscriptionStatus: 'cancelled' },
        { readOnly: true },
      ),
    ).not.toBeNull();
    expect(
      tenantBlockReason({
        ...base,
        tenantStatus: 'trial',
        trialEndsAt: '2020-01-01T00:00:00Z',
        subscriptionStatus: 'trial',
        subscriptionPeriodEnd: '2020-01-01T00:00:00Z',
      }),
    ).toMatch(/experimental/);
  });
});

describe('features do plano nos relatórios (72)', () => {
  it('resolve o nível a partir de plans.features', () => {
    expect(reportTier({ relatorios: 'completo' })).toBe('completo');
    expect(reportTier({ relatorios: 'basico' })).toBe('basico');
    expect(reportTier({ relatorios: 'nenhum' })).toBe('nenhum');
    expect(reportTier({ relatorios: false })).toBe('nenhum');
  });

  it('sem features/plano assume básico, nunca completo', () => {
    expect(reportTier(null)).toBe('basico');
    expect(reportTier({})).toBe('basico');
    expect(reportTier({ relatorios: 'desconhecido' })).toBe('basico');
  });
});
