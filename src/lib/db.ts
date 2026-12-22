import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { env } from './env';

type Pools = { app: Pool; service: Pool };

const globalForPools = globalThis as unknown as { __saasfarPools?: Pools };

function createPools(): Pools {
  return {
    // Aplicação: login sujeito a RLS (herda app_user). Nunca usar para
    // login (não há tenant ainda) e nunca superutilizador/BYPASSRLS —
    // verificado no arranque (achado 32), falha fechado.
    app: new Pool({
      connectionString: env.DATABASE_URL_APP,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    }),
    // Serviço: login least-privilege (saasfar_service) que herda os
    // privilégios de app_service e tem BYPASSRLS próprio (o atributo não
    // é herdado), só para login, sessões e jobs internos. NÃO é o
    // superutilizador: esse fica para migrações/manutenção fora da app.
    // Verificado no arranque — em produção, sem least-privilege não arranca.
    service: new Pool({
      connectionString: env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    }),
  };
}

const pools = (globalForPools.__saasfarPools ??= createPools());

// ---------------------------------------------------------------------------
// Verificação de papéis no arranque (32 + primitiva do pool de serviço)
// ---------------------------------------------------------------------------

export type DbRoleInfo = {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  member_of_privileged: boolean;
  member_of_superuser: boolean;
  member_of_app_service: boolean;
  member_of_app_user: boolean;
};

type RoleInfo = DbRoleInfo;

type RawQuery = (...args: unknown[]) => Promise<{ rows: RoleInfo[] }>;

async function roleInfo(pool: Pool): Promise<RoleInfo> {
  const rawQuery = (pool as unknown as { __saasfarRawQuery?: RawQuery })
    .__saasfarRawQuery;
  const query = rawQuery ?? (pool.query.bind(pool) as unknown as RawQuery);
  const { rows } = await query(
    `SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreatedb,
            r.rolcreaterole, r.rolreplication,
            EXISTS (
              SELECT 1 FROM pg_roles p
               WHERE p.oid <> r.oid
                 AND (p.rolsuper OR p.rolbypassrls)
                 AND pg_has_role(r.oid, p.oid, 'member')
            ) AS member_of_privileged,
            EXISTS (
              SELECT 1 FROM pg_roles p
               WHERE p.oid <> r.oid AND p.rolsuper
                 AND pg_has_role(r.oid, p.oid, 'member')
            ) AS member_of_superuser,
            EXISTS (
              SELECT 1 FROM pg_roles p
               WHERE p.rolname = 'app_service'
                 AND pg_has_role(r.oid, p.oid, 'member')
            ) AS member_of_app_service,
            EXISTS (
              SELECT 1 FROM pg_roles p
               WHERE p.rolname = 'app_user'
                 AND pg_has_role(r.oid, p.oid, 'member')
            ) AS member_of_app_user
       FROM pg_roles r
      WHERE r.rolname = current_user`,
  );
  if (!rows[0]) {
    throw new Error('Não foi possível verificar o papel da base de dados.');
  }
  return rows[0];
}

// A própria verificação usa os pools: sem este bypass contextual, o
// connect() interno do pg voltava a entrar na verificação (recursão).
const roleCheckBypass = new AsyncLocalStorage<boolean>();

let rolesVerified = false;
let rolesCheckInFlight: Promise<void> | null = null;
let serviceSuperuserWarned = false;

export type DbRoleViolations = {
  /** Bloqueiam sempre: a RLS deixaria de isolar farmácias. */
  fatal: string[];
  /**
   * Least-privilege do serviço: bloqueiam em produção; em desenvolvimento
   * local são aviso estruturado (o fluxo local/smokes usa o dono da base
   * até o login de serviço ser provisionado — db/10-plataforma.sql).
   */
  servicePrivilege: string[];
};

/**
 * Regra pura da verificação de papéis (testável sem base de dados):
 * - app: herda só app_user, sujeito a RLS — superutilizador/BYPASSRLS/
 *   membro de papel privilegiado é fatal em qualquer ambiente;
 * - serviço: login próprio, herda app_service e tem BYPASSRLS próprio
 *   (o atributo não é herdado por membership), nunca superutilizador nem
 *   CREATEDB/CREATEROLE/REPLICATION, e não herda app_user;
 * - os dois pools nunca partilham o mesmo login.
 */
export function dbRoleViolations(
  app: DbRoleInfo,
  service: DbRoleInfo,
): DbRoleViolations {
  const fatal: string[] = [];
  const servicePrivilege: string[] = [];

  if (app.rolsuper || app.rolbypassrls || app.member_of_privileged) {
    fatal.push(
      `DATABASE_URL_APP liga como "${app.rolname}", que ignora a RLS ` +
        '(superutilizador/BYPASSRLS). Use um login que herde apenas ' +
        'app_user; a aplicação recusou arrancar para não expor dados ' +
        'de outras farmácias.',
    );
  }
  if (app.rolname === service.rolname) {
    fatal.push(
      'DATABASE_URL e DATABASE_URL_APP usam o mesmo login da base de ' +
        'dados; os pools têm de ser logins distintos.',
    );
  }
  if (!service.rolbypassrls && !service.rolsuper) {
    // Sem BYPASSRLS próprio o pool de serviço fica sujeito a RLS e o
    // login/suporte falham de forma confusa: falhar fechado e legível.
    fatal.push(
      `DATABASE_URL liga como "${service.rolname}", sem BYPASSRLS próprio. ` +
        'O login de serviço tem de herdar app_service E ter o atributo ' +
        'BYPASSRLS (não é herdado por membership) — ver db/10-plataforma.sql.',
    );
  }

  if (service.rolsuper || service.member_of_superuser) {
    servicePrivilege.push(
      `DATABASE_URL usa o superutilizador "${service.rolname}". Crie o ` +
        'login least-privilege saasfar_service (herda app_service, ' +
        'BYPASSRLS, nunca superutilizador — db/10-plataforma.sql) e ' +
        'use-o na app; o superutilizador fica só para migrações.',
    );
  }
  if (service.rolcreatedb || service.rolcreaterole || service.rolreplication) {
    servicePrivilege.push(
      `O login de serviço "${service.rolname}" tem poderes a mais ` +
        '(CREATEDB/CREATEROLE/REPLICATION). Remova-os: ' +
        'ALTER ROLE ... NOCREATEDB NOCREATEROLE NOREPLICATION.',
    );
  }
  if (!service.member_of_app_service && !service.rolsuper) {
    servicePrivilege.push(
      `O login de serviço "${service.rolname}" não herda app_service; ` +
        'os privilégios de login/sessões/suporte vêm desse grupo ' +
        '(GRANT app_service TO ...).',
    );
  }
  if (service.member_of_app_user) {
    servicePrivilege.push(
      `O login de serviço "${service.rolname}" também herda app_user; ` +
        'os pools têm de estar separados (REVOKE app_user FROM ...).',
    );
  }

  return { fatal, servicePrivilege };
}

/**
 * Falha fechado no arranque (antes de qualquer query dos pools):
 * violações fatais bloqueiam sempre; least-privilege do serviço bloqueia
 * em produção e avisa em desenvolvimento local para não partir os smokes
 * de quem ainda não provisionou o login de serviço.
 */
export function ensureDbRoles(): Promise<void> {
  if (rolesVerified) return Promise.resolve();
  rolesCheckInFlight ??= (async () => {
    try {
      const [app, service] = await roleCheckBypass.run(true, () =>
        Promise.all([roleInfo(rawPools.app), roleInfo(rawPools.service)]),
      );

      const { fatal, servicePrivilege } = dbRoleViolations(app, service);
      if (fatal.length > 0) {
        throw new Error(fatal.join(' '));
      }
      if (servicePrivilege.length > 0) {
        if (process.env.NODE_ENV === 'production') {
          throw new Error(
            'Login de serviço sem least-privilege recusado em produção: ' +
              servicePrivilege.join(' '),
          );
        }
        if (!serviceSuperuserWarned) {
          serviceSuperuserWarned = true;
          console.warn(
            JSON.stringify({
              level: 'warn',
              event: 'db_service_role_not_least_privilege',
              role: service.rolname,
              message: servicePrivilege.join(' '),
            }),
          );
        }
      }
      rolesVerified = true;
    } catch (error) {
      // Não cachear a falha: se a BD estava em baixo, o próximo pedido
      // tenta outra vez; entretanto nada corre sem verificação.
      rolesCheckInFlight = null;
      throw error;
    }
  })();
  return rolesCheckInFlight;
}

// Todas as queries/connects dos pools passam pela verificação de papéis.
// rawPools guarda os métodos originais para a própria verificação.
const rawPools = { app: pools.app, service: pools.service };
for (const pool of [pools.app, pools.service]) {
  const marked = pool as unknown as {
    __saasfarRawQuery?: RawQuery;
    __saasfarWrapped?: boolean;
    query: unknown;
    connect: unknown;
  };
  // Hot-reload em dev reutiliza os pools globais: não envolver duas vezes
  // (a verificação usa sempre a query original guardada no pool).
  if (marked.__saasfarWrapped) continue;
  const originalQuery = pool.query.bind(pool) as (
    ...args: unknown[]
  ) => Promise<unknown>;
  const originalConnect = pool.connect.bind(pool) as () => Promise<PoolClient>;
  marked.__saasfarRawQuery = originalQuery as unknown as RawQuery;
  marked.__saasfarWrapped = true;
  // O pg-pool usa internamente a forma com callback de connect/query:
  // o wrapper tem de a respeitar, senão a query nunca resolve.
  marked.query = (...args: unknown[]) => {
    const callback =
      typeof args[args.length - 1] === 'function'
        ? (args.pop() as (error: unknown, result?: unknown) => void)
        : null;
    const run = async () => {
      if (!roleCheckBypass.getStore()) await ensureDbRoles();
      return originalQuery(...args);
    };
    if (callback) {
      run().then(
        (result) => callback(null, result),
        (error) => callback(error),
      );
      return undefined;
    }
    return run();
  };
  marked.connect = (
    callback?: (error: unknown, client?: PoolClient) => void,
  ) => {
    const run = async () => {
      if (!roleCheckBypass.getStore()) await ensureDbRoles();
      return originalConnect();
    };
    if (callback) {
      run().then(
        (client) => callback(null, client),
        (error) => callback(error),
      );
      return undefined;
    }
    return run();
  };
}

export function servicePool(): Pool {
  return pools.service;
}

export function appPool(): Pool {
  return pools.app;
}

export type TenantContext = {
  tenantId: string;
  userId: string;
};

// ---------------------------------------------------------------------------
// Estado da farmácia/subscrição (65 + 89)
// ---------------------------------------------------------------------------

export type TenantAccessState = {
  tenantStatus: string;
  deletedAt: string | null;
  trialEndsAt: string | null;
  subscriptionStatus: string | null;
  subscriptionPeriodEnd: string | null;
};

export class TenantAccessError extends Error {
  status = 403;

  constructor(message: string) {
    super(message);
    this.name = 'TenantAccessError';
  }
}

/**
 * Regra única de acesso por estado da farmácia/subscrição:
 * - cancelada/apagada ou trial expirado: sem acesso (nem leitura);
 * - suspensa (farmácia ou subscrição): escrita bloqueada, leitura e
 *   exportação permitidas (docs/05 §5);
 * - past_due: período de graça, acesso mantém-se até suspensão explícita.
 */
export function tenantBlockReason(
  state: TenantAccessState,
  options: { readOnly?: boolean; now?: Date } = {},
): string | null {
  const now = options.now ?? new Date();

  if (state.deletedAt || state.tenantStatus === 'cancelled') {
    return 'Esta farmácia foi cancelada.';
  }
  if (state.subscriptionStatus === 'cancelled') {
    return 'A subscrição desta farmácia foi cancelada.';
  }
  if (
    state.tenantStatus === 'trial' &&
    state.trialEndsAt &&
    new Date(state.trialEndsAt) <= now
  ) {
    return 'O período experimental terminou. Contacte o suporte para ativar a subscrição.';
  }
  if (
    state.subscriptionStatus === 'trial' &&
    state.subscriptionPeriodEnd &&
    new Date(state.subscriptionPeriodEnd) <= now
  ) {
    return 'O período experimental terminou. Contacte o suporte para ativar a subscrição.';
  }
  if (
    !options.readOnly &&
    (state.tenantStatus === 'suspended' ||
      state.subscriptionStatus === 'suspended')
  ) {
    return 'A subscrição está suspensa: escrita bloqueada (leitura e exportação continuam disponíveis).';
  }
  return null;
}

export async function getTenantAccessState(
  tenantId: string,
): Promise<TenantAccessState | null> {
  const { rows } = await pools.service.query<{
    status: string;
    deleted_at: string | null;
    trial_ends_at: string | null;
    sub_status: string | null;
    sub_period_end: string | null;
  }>(
    `SELECT t.status::text, t.deleted_at, t.trial_ends_at,
            s.status::text AS sub_status,
            s.current_period_end AS sub_period_end
       FROM tenants t
       LEFT JOIN LATERAL (
         SELECT status, current_period_end
           FROM subscriptions
          WHERE tenant_id = t.id
          ORDER BY created_at DESC
          LIMIT 1
       ) s ON true
      WHERE t.id = $1`,
    [tenantId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    tenantStatus: row.status,
    deletedAt: row.deleted_at,
    trialEndsAt: row.trial_ends_at,
    subscriptionStatus: row.sub_status,
    subscriptionPeriodEnd: row.sub_period_end,
  };
}

/**
 * Executa uma função numa transação com o contexto de tenant definido.
 * O `set_config(..., true)` é o equivalente a `SET LOCAL`: morre no COMMIT
 * ou ROLLBACK e nunca vaza para o próximo pedido do pool.
 *
 * Dentro da transação revalida o estado da farmácia/subscrição com
 * FOR SHARE (65/89): um pedido autorizado antes da suspensão/cancelamento
 * (ex.: corpo lento) não comete depois dela. Por omissão trata-se de
 * escrita — suspensa bloqueia; leituras/exportações passam
 * `{ readOnly: true }`.
 */
export async function withTenant<T>(
  ctx: TenantContext,
  fn: (client: PoolClient) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  const client = await pools.app.connect();

  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true),
              set_config('app.user_id', $2, true)`,
      [ctx.tenantId, ctx.userId],
    );

    const tenant = await client.query<{
      status: string;
      deleted_at: string | null;
      trial_ends_at: string | null;
    }>(
      `SELECT status::text, deleted_at, trial_ends_at
         FROM tenants
        WHERE id = $1
        FOR SHARE`,
      [ctx.tenantId],
    );
    if (!tenant.rows[0]) {
      throw new TenantAccessError('Farmácia inexistente ou sem acesso.');
    }

    const subscription = await client.query<{
      status: string;
      current_period_end: string | null;
    }>(
      `SELECT status::text, current_period_end
         FROM subscriptions
        WHERE tenant_id = $1
        ORDER BY created_at DESC
        LIMIT 1
        FOR SHARE`,
      [ctx.tenantId],
    );

    const blocked = tenantBlockReason(
      {
        tenantStatus: tenant.rows[0].status,
        deletedAt: tenant.rows[0].deleted_at,
        trialEndsAt: tenant.rows[0].trial_ends_at,
        subscriptionStatus: subscription.rows[0]?.status ?? null,
        subscriptionPeriodEnd:
          subscription.rows[0]?.current_period_end ?? null,
      },
      { readOnly: options.readOnly },
    );
    if (blocked) {
      throw new TenantAccessError(blocked);
    }

    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function queryOne<T extends QueryResultRow>(
  client: PoolClient | Pool,
  sql: string,
  params: unknown[] = [],
): Promise<T | null> {
  const { rows } = await client.query<T>(sql, params);
  return rows[0] ?? null;
}
