import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { CreditError, registerCustomerPayment } from '@/lib/credit';
import { guard, isFailure } from '@/lib/guard';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  amount: z.number().positive().max(100_000_000),
  method: z.enum([
    'cash',
    'orange_money',
    'teletaku',
    'psi_cedeao',
    'card',
    'bank_transfer',
  ]),
  reference: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(300).nullish(),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  // Registar pagamento de dívida exige payments.validate (14):
  // o técnico vende, mas não valida/baixa dívida de cliente.
  const result = await guard('payments.validate');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Cliente inválido.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do pagamento inválidos.' },
      { status: 400 },
    );
  }

  try {
    const payment = await registerCustomerPayment({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      customerId: id,
      amount: parsed.data.amount,
      method: parsed.data.method,
      reference: parsed.data.reference ?? null,
      notes: parsed.data.notes ?? null,
    });

    return NextResponse.json({ ok: true, payment }, { status: 201 });
  } catch (error) {
    if (error instanceof CreditError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[customers] falha ao registar pagamento', error);
    return NextResponse.json(
      { error: 'Não foi possível registar o pagamento.' },
      { status: 500 },
    );
  }
}
