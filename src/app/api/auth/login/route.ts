import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { login } from '@/lib/auth';
import {
  clientIp,
  crossSiteRejection,
  jsonContentTypeRejection,
  readJsonBody,
} from '@/lib/guard';
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';

const bodySchema = z.object({
  email: z.string().min(3).max(200),
  password: z.string().min(1).max(200),
  tenantSlug: z.string().max(60).optional(),
});

export async function POST(request: NextRequest) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;
  const contentType = jsonContentTypeRejection(request);
  if (contentType) return contentType;

  const body = await readJsonBody(request, 4096);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const result = await login({
    ...parsed.data,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });

  if (result.kind === 'error') {
    return NextResponse.json(
      { error: result.message },
      { status: result.status },
    );
  }

  const response = NextResponse.json({
    ok: result.kind === 'ok',
    mfaRequired: result.kind === 'mfa',
    mfaSetupRequired: result.kind === 'mfa_setup',
    mustChangePassword: result.kind === 'must_change',
    redirect: result.kind === 'ok' ? '/dashboard' : '/mfa',
  });

  response.cookies.set(SESSION_COOKIE, result.token, sessionCookieOptions());

  return response;
}
