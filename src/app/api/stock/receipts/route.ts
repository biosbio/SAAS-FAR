import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { receiveStock, StockError } from '@/lib/stock';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  productId: idSchema,
  batchNumber: z.string().min(1).max(60),
  expiryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  quantity: z.number().positive().max(1_000_000),
  costPrice: z.number().min(0).max(100_000_000),
  supplierId: idSchema.nullish(),
});

export async function POST(request: NextRequest) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados da entrada de stock inválidos.' },
      { status: 400 },
    );
  }

  try {
    const batch = await receiveStock({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      ...parsed.data,
      expiryDate: parsed.data.expiryDate ?? null,
      supplierId: parsed.data.supplierId ?? null,
    });

    return NextResponse.json({ ok: true, batch }, { status: 201 });
  } catch (error) {
    if (error instanceof StockError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[stock] falha na entrada', error);
    return NextResponse.json(
      { error: 'Não foi possível registar a entrada.' },
      { status: 500 },
    );
  }
}
