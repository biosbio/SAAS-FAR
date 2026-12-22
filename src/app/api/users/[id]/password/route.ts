import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import {
  clientIp,
  crossSiteRejection,
  guard,
  isFailure,
  readJsonBody,
} from '@/lib/guard';
import { verifyCurrentPassword } from '@/lib/mfa-guard';
import { resetUserPassword, UserError } from '@/lib/users';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  password: z.string().min(12).max(200),
  currentPassword: z.string().min(1).max(200).optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  const body = await readJsonBody(request, 8192);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'A palavra-passe deve ter pelo menos 12 caracteres.' },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Utilizador inválido.' }, { status: 400 });
  }

  const result = await guard('users.manage');
  if (isFailure(result)) return result.response;

  // Reset de senha de outro (ou do próprio admin) exige a palavra-passe
  // atual do ator: sessão roubada não toma contas.
  const reauth = await verifyCurrentPassword({
    userId: result.session.user.id,
    tenantId: result.session.user.tenantId,
    role: result.session.user.role,
    email: result.session.user.email,
    password: parsed.data.currentPassword,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  });
  if (!reauth.ok) {
    return NextResponse.json(
      { error: reauth.message, reauthRequired: true },
      { status: reauth.status },
    );
  }

  try {
    await resetUserPassword(
      result.session.user.tenantId,
      result.session.user.id,
      id,
      parsed.data.password,
      {
        sessionId: result.session.id,
        actorPasswordHash: reauth.passwordHash,
        ip: clientIp(request),
        userAgent: request.headers.get('user-agent'),
      },
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[users] falha ao repor palavra-passe', error);
    return NextResponse.json(
      { error: 'Não foi possível repor a palavra-passe.' },
      { status: 500 },
    );
  }
}
