import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { login } from '@/lib/auth';
import {
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/lib/session';

const bodySchema = z.object({
  email: z.string().min(3).max(200),
  password: z.string().min(1).max(200),
  tenantSlug: z.string().max(60).optional(),
});

export async function POST(request: NextRequest) {
  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;

  const result = await login({
    ...parsed.data,
    ip,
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
    redirect: result.kind === 'ok' ? '/dashboard' : '/mfa',
  });

  response.cookies.set(
    SESSION_COOKIE,
    result.token,
    sessionCookieOptions(),
  );

  return response;
}
