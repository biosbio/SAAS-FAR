import { NextResponse, type NextRequest } from 'next/server';
import { clientIp, crossSiteRejection } from '@/lib/guard';
import {
  SESSION_COOKIE,
  revokeSessionWithAudit,
  sessionCookieOptions,
} from '@/lib/session';

export async function POST(request: NextRequest) {
  // Logout CSRF: pedido cross-site não revoga nem limpa a sessão.
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const response = NextResponse.json({ ok: true });

  if (token) {
    // Revogação + auditoria na mesma transação; repetir o logout com
    // o mesmo token não volta a registar.
    await revokeSessionWithAudit(
      token,
      clientIp(request),
      request.headers.get('user-agent'),
    );
    response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0));
  }

  return response;
}
