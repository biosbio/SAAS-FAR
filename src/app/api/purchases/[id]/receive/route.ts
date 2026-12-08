import { NextResponse, type NextRequest } from 'next/server';
import { guard, isFailure } from '@/lib/guard';
import { PurchaseError, receivePurchaseOrder } from '@/lib/purchases';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Encomenda inválida.' }, { status: 400 });
  }

  try {
    const received = await receivePurchaseOrder({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      orderId: id,
    });

    return NextResponse.json({ ok: true, ...received });
  } catch (error) {
    if (error instanceof PurchaseError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[purchases] falha ao receber', error);
    return NextResponse.json(
      { error: 'Não foi possível receber a encomenda.' },
      { status: 500 },
    );
  }
}
