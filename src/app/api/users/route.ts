import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { createUser, TENANT_ROLES, UserError } from '@/lib/users';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  email: z.string().max(200),
  fullName: z.string().min(2).max(200),
  role: z.enum(TENANT_ROLES),
  password: z.string().min(12).max(200),
  mfaEnforced: z.boolean().optional(),
});

export async function POST(request: NextRequest) {
  const result = await guard('users.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do utilizador inválidos.' },
      { status: 400 },
    );
  }

  try {
    const user = await createUser({
      tenantId: result.session.user.tenantId,
      actorId: result.session.user.id,
      ...parsed.data,
    });

    return NextResponse.json({ ok: true, user }, { status: 201 });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[users] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar o utilizador.' },
      { status: 500 },
    );
  }
}
