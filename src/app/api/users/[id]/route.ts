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
import { resetUserMfa, setUserActive, UserError } from '@/lib/users';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.union([
  z.object({
    isActive: z.boolean(),
    currentPassword: z.string().min(1).max(200).optional(),
  }),
  z.object({
    resetMfa: z.literal(true),
    currentPassword: z.string().min(1).max(200).optional(),
  }),
]);

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  const body = await readJsonBody(request, 8192);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Utilizador inválido.' }, { status: 400 });
  }

  const result = await guard('users.manage');
  if (isFailure(result)) return result.response;

  // Ativar/desativar e reset de MFA exigem sempre a palavra-passe
  // atual do admin: sessão roubada não desativa admins nem apaga
  // fatores sem provar a credencial (limite de tentativas no servidor).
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
  const proof = {
    sessionId: result.session.id,
    actorPasswordHash: reauth.passwordHash,
    ip: clientIp(request),
    userAgent: request.headers.get('user-agent'),
  };

  try {
    if ('resetMfa' in parsed.data) {
      await resetUserMfa(
        result.session.user.tenantId,
        result.session.user.id,
        id,
        proof,
      );
    } else {
      await setUserActive(
        result.session.user.tenantId,
        result.session.user.id,
        id,
        parsed.data.isActive,
        proof,
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[users] falha ao alterar', error);
    return NextResponse.json(
      { error: 'Não foi possível alterar o utilizador.' },
      { status: 500 },
    );
  }
}
