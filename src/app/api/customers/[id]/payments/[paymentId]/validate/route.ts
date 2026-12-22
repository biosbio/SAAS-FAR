import { NextResponse, type NextRequest } from 'next/server';
import { CashError, validateDigitalPayment } from '@/lib/cash';
import { guard, isFailure } from '@/lib/guard';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

/** Confirma pagamento digital de dívida que ficou «por validar». */
export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string; paymentId: string }> },
) {
  const result = await guard('payments.validate');
  if (isFailure(result)) return result.response;

  const { id, paymentId } = await context.params;
  if (!idSchema.safeParse(id).success || !idSchema.safeParse(paymentId).success) {
    return NextResponse.json({ error: 'Pagamento inválido.' }, { status: 400 });
  }

  try {
    const payment = await validateDigitalPayment({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      kind: 'customer',
      ownerId: id,
      paymentId,
    });
    return NextResponse.json({ ok: true, payment });
  } catch (error) {
    if (error instanceof CashError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('[customers] falha ao validar pagamento', error);
    return NextResponse.json(
      { error: 'Não foi possível validar o pagamento.' },
      { status: 500 },
    );
  }
}
