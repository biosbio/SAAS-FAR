import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { PurchaseError, receivePurchaseOrder } from '@/lib/purchases';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  lines: z
    .array(
      z.object({
        itemId: idSchema.nullish(),
        productId: idSchema.nullish(),
        receivedQuantity: z.number().min(0).max(1_000_000),
      }),
    )
    .max(200)
    .nullish(),
  discrepancyReason: z.string().trim().max(500).nullish(),
  finalReceipt: z.boolean().optional(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Encomenda inválida.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json ?? {});

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Indique a quantidade contada de cada linha.' },
      { status: 400 },
    );
  }

  try {
    const received = await receivePurchaseOrder({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      orderId: id,
      lines: parsed.data.lines ?? null,
      discrepancyReason: parsed.data.discrepancyReason ?? null,
      finalReceipt: parsed.data.finalReceipt ?? false,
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
