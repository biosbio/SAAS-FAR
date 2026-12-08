import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import { createSupplier, SupplierError } from '@/lib/suppliers';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  name: z.string().min(2).max(200),
  nif: z.string().max(40).nullish(),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  addressLine: z.string().max(300).nullish(),
});

export async function POST(request: NextRequest) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do fornecedor inválidos.' },
      { status: 400 },
    );
  }

  try {
    const supplier = await createSupplier({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      ...parsed.data,
    });

    return NextResponse.json({ ok: true, supplier }, { status: 201 });
  } catch (error) {
    if (error instanceof SupplierError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[suppliers] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar o fornecedor.' },
      { status: 500 },
    );
  }
}
