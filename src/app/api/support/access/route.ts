import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/session';
import { requestSupportAccess, SupportError } from '@/lib/support';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  tenantId: idSchema,
  reason: z.string().trim().min(10).max(500),
  minutes: z.number().min(5).max(240),
});

// O pedido fica pendente: só o administrador da farmácia aprova
// (POST /api/support/access/[id]/decision). Registar não concede acesso.
export async function POST(request: NextRequest) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }

  if (session.user.role !== 'support_operator') {
    return NextResponse.json(
      { error: 'Apenas o suporte interno pode pedir acessos.' },
      { status: 403 },
    );
  }

  if (!session.mfaVerified) {
    return NextResponse.json(
      { error: 'Verifique o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    const access = await requestSupportAccess({
      tenantId: parsed.data.tenantId,
      operatorId: session.user.id,
      reason: parsed.data.reason,
      minutes: parsed.data.minutes,
    });

    return NextResponse.json({ ok: true, access }, { status: 201 });
  } catch (error) {
    if (error instanceof SupportError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[support] falha ao registar pedido de acesso', error);
    return NextResponse.json(
      { error: 'Não foi possível registar o pedido de acesso.' },
      { status: 500 },
    );
  }
}
