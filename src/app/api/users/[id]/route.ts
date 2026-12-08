import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { setUserActive, UserError } from '@/lib/users';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ isActive: z.boolean() });

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await guard('users.manage');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Utilizador inválido.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    await setUserActive(
      result.session.user.tenantId,
      result.session.user.id,
      id,
      parsed.data.isActive,
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[users] falha ao alterar', error);
    return NextResponse.json(
      { error: 'Não foi possível alterar o utilizador.' },
      { status: 500 },
    );
  }
}
