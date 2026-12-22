import { z } from 'zod';

const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'host.docker.internal',
]);

export function isLocalDbHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/**
 * Valida as duas URLs da base de dados (achados 32/54 + primitiva do pool
 * de serviço):
 * - utilizadores distintos: o pool da aplicação (sujeito a RLS) e o pool de
 *   serviço (BYPASSRLS, least-privilege) nunca partilham o mesmo login —
 *   usar a mesma URL/superutilizador nos dois desliga o isolamento;
 * - fora de localhost, TLS é obrigatório (sslmode=require|verify-ca|
 *   verify-full; preferir verify-full com CA). Sem sslmode, o node-postgres
 *   liga em claro e as credenciais/dados atravessam a rede sem cifra.
 * Devolve a mensagem de erro ou null quando está tudo bem.
 */
export function validateDatabaseUrls(
  serviceUrl: string,
  appUrl: string,
): string | null {
  let service: URL;
  let app: URL;
  try {
    service = new URL(serviceUrl);
    app = new URL(appUrl);
  } catch {
    return 'DATABASE_URL/DATABASE_URL_APP não são URLs válidas';
  }

  for (const [nome, url] of [
    ['DATABASE_URL', service],
    ['DATABASE_URL_APP', app],
  ] as const) {
    if (!/^postgres(ql)?:$/.test(url.protocol)) {
      return `${nome} tem de ser uma URL postgres://`;
    }
    if (!url.username) {
      return `${nome} tem de indicar o utilizador da base de dados`;
    }
    // Socket Unix (host vazio ou parâmetro host=/...) é local por definição.
    const hostParam = url.searchParams.get('host');
    const isLocal =
      !url.hostname ||
      isLocalDbHost(url.hostname) ||
      (hostParam !== null && hostParam.startsWith('/'));
    if (!isLocal) {
      const sslmode = url.searchParams.get('sslmode');
      if (!sslmode || !['require', 'verify-ca', 'verify-full'].includes(sslmode)) {
        return (
          `${nome} aponta para um servidor remoto (${url.hostname}) sem TLS: ` +
          'acrescente ?sslmode=verify-full (ou, no mínimo, sslmode=require)'
        );
      }
    }
  }

  if (
    decodeURIComponent(service.username) === decodeURIComponent(app.username)
  ) {
    return (
      'DATABASE_URL e DATABASE_URL_APP usam o mesmo utilizador: o pool da ' +
      'aplicação tem de ser um login sujeito a RLS (herda app_user) e o de ' +
      'serviço um login least-privilege separado (herda app_service, ' +
      'BYPASSRLS mas nunca superutilizador)'
    );
  }

  return null;
}

const schema = z
  .object({
    DATABASE_URL: z.string().min(1, 'em falta'),
    DATABASE_URL_APP: z.string().min(1, 'em falta'),
    APP_SECRET: z.string().min(32, 'tem de ter pelo menos 32 caracteres'),
    TOTP_ENCRYPTION_KEY: z
      .string()
      .refine(
        (value) => Buffer.from(value, 'base64').length === 32,
        'tem de ser base64 de 32 bytes aleatórios',
      ),
    // Só '1'/'true'/N-saltos atrás de um proxy de confiança que
    // sobrescreve X-Forwarded-For (ex.: Vercel). Ver src/proxy.ts (83).
    TRUST_PROXY: z.string().regex(/^(0|false|true|[1-9]\d*)$/i).optional(),
  })
  .superRefine((value, ctx) => {
    const erro = validateDatabaseUrls(
      value.DATABASE_URL,
      value.DATABASE_URL_APP,
    );
    if (erro) {
      ctx.addIssue({ code: 'custom', message: erro, path: ['DATABASE_URL'] });
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const detalhe = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Configuração inválida (.env.local): ${detalhe}`);
}

export const env = parsed.data;
