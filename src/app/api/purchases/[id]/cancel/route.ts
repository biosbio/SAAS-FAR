import { NextResponse, type NextRequest } from 'next/server';
import { guard, isFailure } from '@/lib/guard';
import { cancelPurchaseOrder, PurchaseError } from '@/lib/purchases';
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
    await cancelPurchaseOrder(
      result.session.user.tenantId,
      result.session.user.id,
      id,
    );

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof PurchaseError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[purchases] falha ao anular', error);
    return NextResponse.json(
      { error: 'Não foi possível anular a encomenda.' },
      { status: 500 },
    );
  }
}
