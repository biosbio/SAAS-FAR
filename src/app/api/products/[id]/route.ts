import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { ProductError, setProductActive } from '@/lib/products';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ isActive: z.boolean() });

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const { id } = await context.params;

  if (!idSchema.safeParse(id).success) {
    return NextResponse.json({ error: 'Produto inválido.' }, { status: 400 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    await setProductActive({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      productId: id,
      isActive: parsed.data.isActive,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ProductError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[products] falha ao alterar', error);
    return NextResponse.json(
      { error: 'Não foi possível alterar o produto.' },
      { status: 500 },
    );
  }
}
