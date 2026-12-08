import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import {
  createPurchaseOrder,
  listPurchaseOrders,
  PurchaseError,
} from '@/lib/purchases';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const itemSchema = z.object({
  productId: idSchema,
  quantity: z.number().positive().max(1_000_000),
  unitCost: z.number().min(0).max(100_000_000),
  batchNumber: z.string().max(60).nullish(),
  expiryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
});

const bodySchema = z.object({
  supplierId: idSchema,
  notes: z.string().max(500).nullish(),
  items: z.array(itemSchema).min(1).max(200),
});

export async function GET() {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const items = await listPurchaseOrders(
    result.session.user.tenantId,
    result.session.user.id,
  );

  return NextResponse.json({ items });
}

export async function POST(request: NextRequest) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados da encomenda inválidos.' },
      { status: 400 },
    );
  }

  try {
    const order = await createPurchaseOrder({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      supplierId: parsed.data.supplierId,
      notes: parsed.data.notes ?? null,
      items: parsed.data.items.map((item) => ({
        ...item,
        batchNumber: item.batchNumber ?? null,
        expiryDate: item.expiryDate ?? null,
      })),
    });

    return NextResponse.json({ ok: true, order }, { status: 201 });
  } catch (error) {
    if (error instanceof PurchaseError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[purchases] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar a encomenda.' },
      { status: 500 },
    );
  }
}
