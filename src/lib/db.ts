import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { env } from './env';

type Pools = { app: Pool; service: Pool };

const globalForPools = globalThis as unknown as { __saasfarPools?: Pools };

function createPools(): Pools {
  return {
    // Aplicação: sujeita a RLS. Nunca usar para login (não há tenant ainda).
    app: new Pool({
      connectionString: env.DATABASE_URL_APP,
      max: 10,
      idleTimeoutMillis: 30_000,
    }),
    // Serviço: BYPASSRLS. Só login, sessões e jobs internos.
    service: new Pool({
      connectionString: env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 30_000,
    }),
  };
}

const pools = (globalForPools.__saasfarPools ??= createPools());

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

/**
 * Executa uma função numa transação com o contexto de tenant definido.
 * O `set_config(..., true)` é o equivalente a `SET LOCAL`: morre no COMMIT
 * ou ROLLBACK e nunca vaza para o próximo pedido do pool.
 */
export async function withTenant<T>(
  ctx: TenantContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pools.app.connect();

  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true),
              set_config('app.user_id', $2, true)`,
      [ctx.tenantId, ctx.userId],
    );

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
