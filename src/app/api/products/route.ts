import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { listProducts } from '@/lib/catalog';
import { guard, isFailure } from '@/lib/guard';
import { createProduct, ProductError } from '@/lib/products';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const result = await guard('sales.create');

  if (isFailure(result)) return result.response;

  const params = request.nextUrl.searchParams;

  const data = await listProducts(
    result.session.user.tenantId,
    result.session.user.id,
    {
      search: params.get('q') ?? '',
      onlyActive: params.get('active') !== '0',
      lowStock: params.get('low') === '1',
      limit: Number(params.get('limit') ?? 50),
      offset: Number(params.get('offset') ?? 0),
    },
  );

  return NextResponse.json(data);
}

const bodySchema = z.object({
  sku: z.string().min(1).max(60),
  barcode: z.string().max(60).nullish(),
  name: z.string().min(2).max(200),
  categoryId: idSchema.nullish(),
  unit: z.string().max(10).optional(),
  requiresPrescription: z.boolean().optional(),
  taxRate: z.number().min(0).max(100).optional(),
  purchasePrice: z.number().min(0).max(100_000_000).optional(),
  salePrice: z.number().min(0).max(100_000_000),
  minStock: z.number().min(0).max(1_000_000).optional(),
});

export async function POST(request: NextRequest) {
  const result = await guard('stock.manage');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do produto inválidos.' },
      { status: 400 },
    );
  }

  try {
    const product = await createProduct({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      ...parsed.data,
      barcode: parsed.data.barcode ?? null,
      categoryId: parsed.data.categoryId ?? null,
    });

    return NextResponse.json({ ok: true, product }, { status: 201 });
  } catch (error) {
    if (error instanceof ProductError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[products] falha ao criar', error);
    return NextResponse.json(
      { error: 'Não foi possível criar o produto.' },
      { status: 500 },
    );
  }
}
