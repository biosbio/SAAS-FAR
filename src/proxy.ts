import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE = 'saasfar_session';

/** Limite global do corpo dos pedidos de mutação à API (85): 256 KiB. */
export const MAX_BODY_BYTES = 256 * 1024;
/** Upload de logo (base64 de até 512 KB) só nesta rota autenticada. */
export const MAX_LOGO_BODY_BYTES = 800 * 1024;

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF (46/47/56): mutações autenticadas por cookie exigem origem própria.
 * - Origin presente tem de ser exatamente o host do pedido (subdomínio
 *   irmão, same-site mas cross-origin, é recusado — SameSite=Lax não chega);
 * - sem Origin, Referer presente tem de bater certo;
 * - Sec-Fetch-Site cross-site/same-site é recusado;
 * - sem nenhum destes cabeçalhos (clientes não-browser, smokes) passa —
 *   um browser a fazer POST cross-site envia sempre Origin.
 */
export function csrfViolation(headers: Headers): string | null {
  const fetchSite = headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
    return 'Pedido de origem não permitida.';
  }

  const host = headers.get('host');
  const origin = headers.get('origin');
  if (origin) {
    if (!host || !sameHost(origin, host)) {
      return 'Pedido de origem não permitida.';
    }
    return null;
  }

  const referer = headers.get('referer');
  if (referer && host && !sameHost(referer, host)) {
    return 'Pedido de origem não permitida.';
  }
  return null;
}

function sameHost(urlValue: string, host: string): boolean {
  try {
    return new URL(urlValue).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Limite de corpo antes de qualquer request.json() (85), incluindo rotas
 * não autenticadas (login). Sem Content-Length num pedido com corpo
 * (chunked) recusa-se: os clientes legítimos (browser fetch com JSON,
 * smokes) declaram sempre o comprimento.
 */
export function bodyViolation(headers: Headers, pathname = ''): {
  status: number;
  error: string;
} | null {
  const length = headers.get('content-length');
  if (length !== null) {
    const bytes = Number(length);
    if (!Number.isInteger(bytes) || bytes < 0) {
      return { status: 400, error: 'Content-Length inválido.' };
    }
    const limit = pathname === '/api/settings/branding' ? MAX_LOGO_BODY_BYTES : MAX_BODY_BYTES;
    if (bytes > limit) {
      return {
        status: 413,
        error: 'Pedido demasiado grande.',
      };
    }
    return null;
  }

  const encoding = headers.get('transfer-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') {
    return {
      status: 411,
      error: 'Content-Length obrigatório.',
    };
  }
  return null;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * HTTPS sempre (produção): qualquer pedido HTTP para um host público é
 * redirecionado 308 para HTTPS antes de tudo o resto. Localhost fica de
 * fora para o desenvolvimento local continuar a funcionar. O protocolo
 * real atrás de proxy só se lê de X-Forwarded-Proto com TRUST_PROXY=1 —
 * sem isso, o cabeçalho é texto livre do cliente.
 */
export function httpsRedirectUrl(input: {
  protocol: string;
  host: string | null;
  forwardedProto: string | null;
  trustProxy: boolean;
  isProduction: boolean;
  url: string;
}): string | null {
  if (!input.isProduction) return null;
  const hostname = (input.host ?? '').split(':')[0].toLowerCase();
  if (!hostname || LOCAL_HOSTS.has(hostname)) return null;

  const proto =
    input.trustProxy && input.forwardedProto
      ? input.forwardedProto.split(',')[0].trim().toLowerCase()
      : input.protocol.replace(':', '').toLowerCase();
  if (proto === 'https') return null;

  const url = new URL(input.url);
  url.protocol = 'https:';
  url.host = input.host ?? url.host;
  return url.toString();
}

function trustProxy(): boolean {
  const value = process.env.TRUST_PROXY?.trim().toLowerCase();
  return Boolean(value) && value !== '0' && value !== 'false';
}

/**
 * Next.js 16: o antigo `middleware` chama-se agora `proxy`.
 * Verificação otimista apenas — a autorização real é feita em cada página
 * e rota com `getSession()`. Aqui tratam-se as defesas globais da API:
 * CSRF/Origin, limite de corpo e X-Forwarded-For não confiável (83).
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const httpsUrl = httpsRedirectUrl({
    protocol: request.nextUrl.protocol,
    host: request.headers.get('host'),
    forwardedProto: request.headers.get('x-forwarded-proto'),
    trustProxy: trustProxy(),
    isProduction: process.env.NODE_ENV === 'production',
    url: request.url,
  });
  if (httpsUrl) {
    return NextResponse.redirect(httpsUrl, 308);
  }

  if (pathname.startsWith('/api/')) {
    if (MUTATION_METHODS.has(request.method)) {
      const csrf = csrfViolation(request.headers);
      if (csrf) {
        return NextResponse.json({ error: csrf }, { status: 403 });
      }
      const body = bodyViolation(request.headers, pathname);
      if (body) {
        return NextResponse.json(
          { error: body.error },
          { status: body.status },
        );
      }
    }

    // 83: sem proxy de confiança configurado, X-Forwarded-For/X-Real-IP
    // são texto livre do cliente — removidos para não envenenar a
    // auditoria nem limites por IP. Com TRUST_PROXY=1 (ex.: Vercel, que
    // sobrescreve o cabeçalho) mantém-se.
    if (!trustProxy()) {
      const headers = new Headers(request.headers);
      headers.delete('x-forwarded-for');
      headers.delete('x-real-ip');
      headers.delete('forwarded');
      return NextResponse.next({ request: { headers } });
    }
    return NextResponse.next();
  }

  if (
    pathname.startsWith('/dashboard') &&
    !request.cookies.get(SESSION_COOKIE)?.value
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Tudo menos assets estáticos: o redirect HTTPS cobre páginas e API.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
