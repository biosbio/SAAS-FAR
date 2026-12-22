import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { crossSiteRejection } from '@/lib/guard';
import { managePharmacy } from '@/lib/onboarding';
import { getSession } from '@/lib/session';
import { SupportError } from '@/lib/support';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  action: z.enum([
    'suspend', 'reactivate', 'cancel', 'renew', 'change_plan', 'set_limits',
  ]),
  reason: z.string().trim().min(5).max(500),
  validUntil: z.string().min(8).max(40).optional(),
  planId: idSchema.optional(),
  maxUsersOverride: z.number().int().min(1).max(500).nullable().optional(),
});

// Suspender/reativar/renovar/plano/limites: manual, só suporte, com motivo.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const cross = crossSiteRejection(request);
  if (cross) return cross;

  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }
  if (session.user.role !== 'support_operator') {
    return NextResponse.json(
      { error: 'Apenas o suporte pode gerir farmácias.' },
      { status: 403 },
    );
  }
  if (!session.mfaVerified || session.user.mustChangePassword) {
    return NextResponse.json(
      { error: 'Verifique o segundo fator antes de continuar.' },
      { status: 403 },
    );
  }

  const { id } = await params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Farmácia inválida.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    const result = await managePharmacy({
      operatorId: session.user.id,
      tenantId: id,
      ...parsed.data,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof SupportError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[support] falha ao gerir farmácia');
    return NextResponse.json(
      { error: 'Não foi possível concluir a operação.' },
      { status: 500 },
    );
  }
}
