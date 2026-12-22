import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/session';
import { decideSupportAccess, SupportError } from '@/lib/support';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  decision: z.enum(['approved', 'rejected', 'revoked']),
});

/**
 * Decisão do administrador da farmácia sobre um pedido de suporte.
 * Não usa guard(): uma farmácia suspensa continua a poder aprovar,
 * rejeitar ou revogar suporte. decideSupportAccess revalida
 * papel/tenant na base de dados dentro da transação.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }
  if (!session.mfaVerified) {
    return NextResponse.json(
      { error: 'Verifique o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }
  if (session.user.role !== 'pharmacy_admin' || !session.user.tenantId) {
    return NextResponse.json(
      { error: 'Apenas o administrador da farmácia pode decidir.' },
      { status: 403 },
    );
  }

  const { id } = await context.params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Decisão inválida.' }, { status: 400 });
  }

  try {
    const access = await decideSupportAccess({
      accessId: id,
      tenantId: session.user.tenantId,
      adminUserId: session.user.id,
      decision: parsed.data.decision,
    });
    return NextResponse.json({ ok: true, access });
  } catch (error) {
    if (error instanceof SupportError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[support] falha na decisão de acesso', error);
    return NextResponse.json(
      { error: 'Não foi possível registar a decisão.' },
      { status: 500 },
    );
  }
}
