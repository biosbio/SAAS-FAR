import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { createSale, SaleError } from '@/lib/sales';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const paymentSchema = z.object({
  method: z.enum([
    'cash',
    'orange_money',
    'teletaku',
    'psi_cedeao',
    'card',
    'bank_transfer',
    'credit',
  ]),
  amount: z.number().positive().max(100_000_000),
  reference: z.string().max(120).nullish(),
});

const bodySchema = z.object({
  items: z
    .array(
      z.object({
        productId: idSchema,
        quantity: z.number().positive().max(1_000_000),
      }),
    )
    .min(1)
    .max(200),
  payments: z.array(paymentSchema).min(1).max(10),
  discount: z.number().min(0).max(100_000_000).optional(),
  customerId: idSchema.nullish(),
  localId: z.string().max(120).nullish(),
});

export async function POST(request: NextRequest) {
  const result = await guard('sales.create');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'Dados da venda inválidos.',
        ...(process.env.NODE_ENV !== 'production'
          ? { issues: parsed.error.issues }
          : {}),
      },
      { status: 400 },
    );
  }

  try {
    const sale = await createSale({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      items: parsed.data.items,
      payments: parsed.data.payments.map((payment) => ({
        ...payment,
        reference: payment.reference ?? null,
      })),
      discount: parsed.data.discount,
      customerId: parsed.data.customerId ?? null,
      localId: parsed.data.localId ?? null,
    });

    return NextResponse.json({ ok: true, sale }, { status: 201 });
  } catch (error) {
    if (error instanceof SaleError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[sales] falha ao criar venda', error);
    return NextResponse.json(
      { error: 'Não foi possível registar a venda.' },
      { status: 500 },
    );
  }
}
