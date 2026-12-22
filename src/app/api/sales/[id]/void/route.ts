import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { SaleError, voidSale } from '@/lib/sales';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  reason: z.string().min(5).max(500),
  refundMethod: z
    .enum([
      'cash',
      'orange_money',
      'teletaku',
      'psi_cedeao',
      'card',
      'bank_transfer',
    ])
    .nullish(),
  refundReference: z.string().trim().max(120).nullish(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await guard('sales.void');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Venda inválida.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Indique o motivo da anulação (mínimo 5 caracteres).' },
      { status: 400 },
    );
  }

  try {
    const voided = await voidSale(
      result.session.user.tenantId,
      result.session.user.id,
      id,
      parsed.data.reason,
      parsed.data.refundMethod
        ? {
            method: parsed.data.refundMethod,
            reference: parsed.data.refundReference ?? null,
          }
        : null,
    );

    return NextResponse.json({ ok: true, ...voided });
  } catch (error) {
    if (error instanceof SaleError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[sales] falha ao anular', error);
    return NextResponse.json(
      { error: 'Não foi possível anular a venda.' },
      { status: 500 },
    );
  }
}
