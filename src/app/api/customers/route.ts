import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { createCustomer, CustomerError, listCustomers } from '@/lib/customers';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const result = await guard('sales.create');

  if (isFailure(result)) return result.response;

  const search = request.nextUrl.searchParams.get('q') ?? '';

  const items = await listCustomers(
    result.session.user.tenantId,
    result.session.user.id,
    {
      search,
      // Técnico só recebe id/nome/telefone; notas/dívida/limite fora.
      role: result.session.user.role,
      limit: Number(request.nextUrl.searchParams.get('limit') ?? 20),
      offset: Number(request.nextUrl.searchParams.get('offset') ?? 0),
    },
  );

  return NextResponse.json({ items });
}

const bodySchema = z.object({
  name: z.string().min(2).max(200),
  phone: z.string().max(40).nullish(),
  email: z.string().max(200).nullish(),
  notes: z.string().max(500).nullish(),
  creditLimit: z.number().min(0).max(100_000_000).optional(),
});

export async function POST(request: NextRequest) {
  const result = await guard('sales.create');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados do cliente inválidos.' }, { status: 400 });
  }

  try {
    const customer = await createCustomer({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      ...parsed.data,
    });

    return NextResponse.json({ ok: true, customer }, { status: 201 });
  } catch (error) {
    if (error instanceof CustomerError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[customers] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar o cliente.' },
      { status: 500 },
    );
  }
}
