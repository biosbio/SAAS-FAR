import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import robots from '../src/app/robots';

// env.ts valida process.env ao importar db/audit: valores de teste antes
// dos imports dinâmicos (sem base de dados real nestes testes).
process.env.DATABASE_URL =
  'postgres://saasfar_service:teste@localhost:5433/saasfar';
process.env.DATABASE_URL_APP =
  'postgres://saasfar_app:teste@localhost:5433/saasfar';
process.env.APP_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
process.env.TOTP_ENCRYPTION_KEY = Buffer.from(
  Array.from({ length: 32 }, (_, i) => i * 5 + 1),
).toString('base64');

type DbModule = typeof import('../src/lib/db');
type AuditModule = typeof import('../src/lib/audit');
let dbRoleViolations: DbModule['dbRoleViolations'];
let audit: AuditModule;

beforeAll(async () => {
  ({ dbRoleViolations } = await import('../src/lib/db'));
  audit = await import('../src/lib/audit');
});

const role = (over: Partial<Parameters<DbModule['dbRoleViolations']>[0]>) => ({
  rolname: 'x',
  rolsuper: false,
  rolbypassrls: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolreplication: false,
  member_of_privileged: false,
  member_of_superuser: false,
  member_of_app_service: false,
  member_of_app_user: false,
  ...over,
});

const appOk = role({ rolname: 'saasfar_app', member_of_app_user: true });
const serviceOk = role({
  rolname: 'saasfar_service',
  rolbypassrls: true,
  member_of_app_service: true,
});

describe('papéis da BD: least-privilege (2.ª ronda)', () => {
  it('app sujeita a RLS + serviço least-privilege passam', () => {
    expect(dbRoleViolations(appOk, serviceOk)).toEqual({
      fatal: [],
      servicePrivilege: [],
    });
  });

  it('app que ignora a RLS é fatal', () => {
    const v = dbRoleViolations(
      role({ rolname: 'saasfar_app', rolbypassrls: true }),
      serviceOk,
    );
    expect(v.fatal.join(' ')).toMatch(/ignora a RLS/);
  });

  it('serviço superutilizador é violação de least-privilege', () => {
    const v = dbRoleViolations(
      appOk,
      role({ rolname: 'saasfar', rolsuper: true, rolbypassrls: true }),
    );
    expect(v.servicePrivilege.join(' ')).toMatch(/superutilizador/);
  });

  it('serviço sem BYPASSRLS próprio é fatal (não é herdado)', () => {
    const v = dbRoleViolations(
      appOk,
      role({ rolname: 'saasfar_service', member_of_app_service: true }),
    );
    expect(v.fatal.join(' ')).toMatch(/BYPASSRLS próprio/);
  });

  it('mesmo login nos dois pools é fatal; poderes extra são violação', () => {
    const v = dbRoleViolations(
      appOk,
      role({
        rolname: 'saasfar_app',
        rolbypassrls: true,
        rolcreaterole: true,
        member_of_app_service: true,
        member_of_app_user: true,
      }),
    );
    expect(v.fatal.join(' ')).toMatch(/mesmo login/);
    expect(v.servicePrivilege.join(' ')).toMatch(/poderes a mais/);
    expect(v.servicePrivilege.join(' ')).toMatch(/também herda app_user/);
  });
});

describe('auditoria: falha nunca silenciosa (2.ª ronda)', () => {
  it('insertAudit regista, conta e relança (rollback do chamador)', async () => {
    const before = audit.auditFailureCount();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = {
      query: vi.fn(async () => {
        throw Object.assign(new Error('detalhe com valores da linha'), {
          code: '42501',
        });
      }),
    };
    await expect(
      audit.insertAudit(client as never, {
        tenantId: 't1',
        actorUserId: 'u1',
        action: 'teste.critico',
        entity: 'teste',
        after: { segredo: 'nao-deve-ir-para-o-log' },
      }),
    ).rejects.toThrow();
    expect(audit.auditFailureCount()).toBe(before + 1);
    const logged = String(log.mock.calls[0]?.[0] ?? '');
    expect(logged).toContain('audit_write_failed');
    expect(logged).toContain('42501');
    expect(logged).not.toContain('nao-deve-ir-para-o-log');
    expect(logged).not.toContain('detalhe com valores');
    log.mockRestore();
  });

  it('insertAudit dentro da transação escreve com o cliente dado', async () => {
    const client = {
      query: vi.fn(async (..._args: unknown[]) => ({ rows: [] })),
    };
    await audit.insertAudit(client as never, {
      tenantId: 't1',
      actorUserId: 'u1',
      action: 'support.access_approved',
      entity: 'support_access',
    });
    expect(client.query).toHaveBeenCalledOnce();
    expect(String(client.query.mock.calls[0]?.[0])).toContain(
      'INSERT INTO audit_log',
    );
  });
});

describe('rotas previsíveis: defesa em profundidade (2.ª ronda)', () => {
  it('robots bloqueia áreas autenticadas e API', () => {
    const rules = robots().rules;
    const disallow = Array.isArray(rules) ? rules[0]?.disallow : rules.disallow;
    expect(disallow).toEqual(
      expect.arrayContaining(['/dashboard/', '/api/', '/login', '/mfa']),
    );
  });

  it('headers noindex nas áreas autenticadas/API', async () => {
    const config = (await import('../next.config')).default;
    const groups = (await config.headers?.()) ?? [];
    const noindex = groups.filter((g) =>
      g.headers.some(
        (h) => h.key === 'X-Robots-Tag' && h.value.includes('noindex'),
      ),
    );
    expect(noindex.map((g) => g.source)).toEqual(
      expect.arrayContaining([
        '/dashboard/:path*',
        '/login',
        '/mfa',
        '/api/:path*',
      ]),
    );
  });
});

describe('seed/CI/migração: travas presentes (2.ª ronda)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('seed recusa sem confirmação explícita, antes de qualquer INSERT', () => {
    const seed = read('db/04-seed.sql');
    const guard = seed.indexOf("seed_demo', true) IS DISTINCT FROM 'confirmo'");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(seed.indexOf('INSERT INTO plans'));
    expect(seed).toContain('já existem dados reais');
  });

  it('CI corre scan de dependências, typecheck e testes', () => {
    const ci = read('.github/workflows/security.yml');
    expect(ci).toContain('npm audit --audit-level=high');
    expect(ci).toContain('npm run typecheck');
    expect(ci).toContain('npm test');
  });

  it('migração 10 provisiona serviço e trava aprovação de suporte', () => {
    const sql = read('db/10-plataforma.sql');
    expect(sql).toContain('saasfar_service');
    expect(sql).toContain('NOSUPERUSER');
    expect(sql).toContain('approved_by <> operator_user_id');
    expect(sql).toContain('support_access_one_pending');
  });
});
