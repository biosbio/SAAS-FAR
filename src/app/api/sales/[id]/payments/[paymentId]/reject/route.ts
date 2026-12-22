import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { CashError, rejectDigitalPayment } from '@/lib/cash';
import { guard, isFailure, readJsonBody } from '@/lib/guard';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  reason: z.string().trim().min(5).max(500),
});

/**
 * Rejeita pagamento digital da venda que ficou «por validar» (o
 * dinheiro nunca entrou): motivo obrigatório; com cliente o valor
 * vira fiado, sem cliente fica valor por cobrar/perda.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; paymentId: string }> },
) {
  const result = await guard('payments.validate');
  if (isFailure(result)) return result.response;

  const { id, paymentId } = await context.params;
  if (!idSchema.safeParse(id).success || !idSchema.safeParse(paymentId).success) {
    return NextResponse.json({ error: 'Pagamento inválido.' }, { status: 400 });
  }

  const body = await readJsonBody(request, 4096);
  if (!body.ok) return body.response;
  const parsed = bodySchema.safeParse(body.value);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Indique o motivo da rejeição (mínimo 5 caracteres).' },
      { status: 400 },
    );
  }

  try {
    const payment = await rejectDigitalPayment({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      kind: 'sale',
      ownerId: id,
      paymentId,
      reason: parsed.data.reason,
    });
    return NextResponse.json({ ok: true, payment });
  } catch (error) {
    if (error instanceof CashError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[sales] falha ao rejeitar pagamento', error);
    return NextResponse.json(
      { error: 'Não foi possível rejeitar o pagamento.' },
      { status: 500 },
    );
  }
}
