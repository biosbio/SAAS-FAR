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
import { createUser, TENANT_ROLES, UserError } from '@/lib/users';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  email: z.string().max(200),
  fullName: z.string().min(2).max(200),
  role: z.enum(TENANT_ROLES),
  password: z.string().min(12).max(200),
  mfaEnforced: z.boolean().optional(),
  currentPassword: z.string().min(1).max(200).optional(),
});

export async function POST(request: NextRequest) {
  const crossSite = crossSiteRejection(request);
  if (crossSite) return crossSite;

  // Corpo lido/validado antes do guard: pedido estacionado não ganha
  // autorização velha (o ator é ainda revalidado na transação).
  const body = await readJsonBody(request, 8192);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do utilizador inválidos.' },
      { status: 400 },
    );
  }

  const result = await guard('users.manage');
  if (isFailure(result)) return result.response;

  // TODA a gestão de utilizadores exige a palavra-passe atual do
  // admin (qualquer papel criado): sessão roubada não cunha contas
  // persistentes nem mexe nas existentes sem provar a credencial.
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
    const { currentPassword: _ignored, ...data } = parsed.data;
    const user = await createUser({
      tenantId: result.session.user.tenantId,
      actorId: result.session.user.id,
      sessionId: result.session.id,
      actorPasswordHash: reauth.passwordHash,
      ip: clientIp(request),
      userAgent: request.headers.get('user-agent'),
      ...data,
    });

    return NextResponse.json({ ok: true, user }, { status: 201 });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[users] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar o utilizador.' },
      { status: 500 },
    );
  }
}
