import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { CustomerError, setCustomerCreditLimit } from '@/lib/customers';
import { guard, isFailure } from '@/lib/guard';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  creditLimit: z.number().min(0).max(100_000_000),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const result = await guard('sales.create');
  if (isFailure(result)) return result.response;

  const { id } = await params;
  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Cliente inválido.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Limite de fiado inválido.' },
      { status: 400 },
    );
  }

  try {
    await setCustomerCreditLimit({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      customerId: id,
      creditLimit: parsed.data.creditLimit,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof CustomerError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    console.error('[customers] falha ao definir limite de fiado', error);
    return NextResponse.json(
      { error: 'Não foi possível guardar o limite de fiado.' },
      { status: 500 },
    );
  }
}
