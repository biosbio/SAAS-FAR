import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { resetUserPassword, UserError } from '@/lib/users';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  password: z.string().min(12).max(200),
});

export async function POST(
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
    return NextResponse.json(
      { error: 'A palavra-passe deve ter pelo menos 12 caracteres.' },
      { status: 400 },
    );
  }

  try {
    await resetUserPassword(
      result.session.user.tenantId,
      result.session.user.id,
      id,
      parsed.data.password,
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof UserError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[users] falha ao repor palavra-passe', error);
    return NextResponse.json(
      { error: 'Não foi possível repor a palavra-passe.' },
      { status: 500 },
    );
  }
}
