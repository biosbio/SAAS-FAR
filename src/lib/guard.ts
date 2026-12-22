import { NextResponse, type NextRequest } from 'next/server';
import { getTenantAccessState, tenantBlockReason } from './db';
import { can, requiresMfa, type Action } from './rbac';
import { getSession, type Session } from './session';

export type Guarded = {
  session: Session & { user: Session['user'] & { tenantId: string } };
};

export type GuardFailure = { response: NextResponse };

/**
 * Verifica sessão, tenant, 2FA e permissão antes de executar uma ação.
 * Devolve a sessão já estreitada (tenantId garantido) ou uma resposta de erro.
 */
export async function guard(
  action?: Action,
): Promise<Guarded | GuardFailure> {
  const session = await getSession();

  if (!session) {
    return {
      response: NextResponse.json(
        { error: 'Sessão inválida.' },
        { status: 401 },
      ),
    };
  }

  if (session.user.mustChangePassword) {
    return {
      response: NextResponse.json(
        {
          error: 'Troque a palavra-passe inicial antes de continuar.',
          mustChangePassword: true,
        },
        { status: 403 },
      ),
    };
  }

  if (!session.mfaVerified) {
    return {
      response: NextResponse.json(
        { error: 'Verifique o segundo fator antes de continuar.' },
        { status: 403 },
      ),
    };
  }

  if (!session.user.tenantId) {
    return {
      response: NextResponse.json(
        { error: 'Esta operação exige uma conta de farmácia.' },
        { status: 403 },
      ),
    };
  }

  // Subscrição/tenant revalidados em cada pedido (65): uma farmácia
  // suspensa/cancelada ou com trial expirado não continua a operar só
  // porque a sessão foi emitida antes. Leitura/exportação (reports.view)
  // mantém-se na suspensão; a escrita é bloqueada. A mesma regra é
  // revalidada dentro da transação em withTenant (89).
  const accessState = await getTenantAccessState(session.user.tenantId);
  const blocked = accessState
    ? tenantBlockReason(accessState, {
        readOnly: action === 'reports.view',
      })
    : 'Farmácia inexistente ou sem acesso.';
  if (blocked) {
    return {
      response: NextResponse.json({ error: blocked }, { status: 403 }),
    };
  }

  if (action) {
    if (!can(session.user.role, action)) {
      return {
        response: NextResponse.json(
          { error: 'Não tem permissão para esta operação.' },
          { status: 403 },
        ),
      };
    }

    if (requiresMfa(action) && !session.mfaVerified) {
      return {
        response: NextResponse.json(
          { error: 'Esta operação exige 2FA.' },
          { status: 403 },
        ),
      };
    }
  }

  return {
    session: session as Guarded['session'],
  };
}

export function isFailure(value: Guarded | GuardFailure): value is GuardFailure {
  return 'response' in value;
}

// ---------------------------------------------------------------------------
// Pedidos: CSRF/Origin, limite de corpo e IP de confiança (rotas auth/users)
// ---------------------------------------------------------------------------

/**
 * Rejeita POST/PATCH cross-site. SameSite=Lax sozinho deixa janelas
 * same-site (subdomínio comprometido) e login/logout CSRF.
 * Sem Origin nem Sec-Fetch-Site (curl/smoke) não bloqueia: o browser
 * moderno manda sempre um dos dois em pedidos cross-site.
 */
export function crossSiteRejection(request: NextRequest): NextResponse | null {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite === 'cross-site') {
    return NextResponse.json({ error: 'Pedido recusado.' }, { status: 403 });
  }
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const host = request.headers.get('host');
      if (host && originHost !== host) {
        return NextResponse.json({ error: 'Pedido recusado.' }, { status: 403 });
      }
    } catch {
      return NextResponse.json({ error: 'Pedido recusado.' }, { status: 403 });
    }
  }
  return null;
}

export type JsonBody =
  | { ok: true; value: unknown }
  | { ok: false; response: NextResponse };

/**
 * Lê JSON com teto de bytes ANTES de parsear (Content-Length e stream):
 * request.json() sem limite deixa um corpo gigante encher a memória
 * do processo partilhado por todas as farmácias.
 */
export async function readJsonBody(
  request: NextRequest,
  maxBytes = 4096,
): Promise<JsonBody> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Pedido demasiado grande.' },
        { status: 413 },
      ),
    };
  }
  if (!request.body) return { ok: true, value: null };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'Pedido demasiado grande.' },
          { status: 413 },
        ),
      };
    }
    chunks.push(value);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: true, value: null };
  }
}

/** Exige Content-Type application/json (fecha o login CSRF por form). */
export function jsonContentTypeRejection(
  request: NextRequest,
): NextResponse | null {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return NextResponse.json(
      { error: 'Content-Type inválido.' },
      { status: 415 },
    );
  }
  return null;
}

const IP_RE = /^[0-9a-fA-F:.]+$/;

/**
 * IP do cliente para auditoria/rate-limit. X-Forwarded-For só é de
 * confiança atrás de proxy conhecido: sem TRUST_PROXY definido, o
 * header é forjável pelo cliente e registamos null (o Next não expõe
 * o IP direto). TRUST_PROXY=1 (ou N saltos) escolhe a entrada certa:
 * a que o proxy mais próximo acrescentou.
 */
export function clientIp(request: NextRequest): string | null {
  const trust = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!trust || trust === '0' || trust === 'false') return null;
  const hops = trust === 'true' ? 1 : Number.parseInt(trust, 10);
  if (!Number.isFinite(hops) || hops < 1) return null;

  const forwarded = request.headers.get('x-forwarded-for');
  if (!forwarded) return null;
  const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
  const candidate = parts[parts.length - hops];
  if (!candidate || candidate.length > 45 || !IP_RE.test(candidate)) {
    return null;
  }
  return candidate;
}
