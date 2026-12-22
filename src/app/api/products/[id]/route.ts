import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { guard, isFailure } from '@/lib/guard';
import {
  ProductError,
  setProductActive,
  updateProduct,
} from '@/lib/products';
import { idSchema } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ isActive: z.boolean() });

const updateSchema = z.object({
  name: z.string().trim().min(2).max(160),
  sku: z.string().trim().min(1).max(40),
  barcode: z.string().trim().max(60).nullish(),
  categoryId: idSchema.nullish(),
  unit: z.string().trim().max(10).optional(),
  requiresPrescription: z.boolean().optional(),
  taxRate: z.number().min(0).max(100).optional(),
  purchasePrice: z.number().min(0).max(100_000_000).optional(),
  salePrice: z.number().min(0).max(100_000_000),
  minStock: z.number().min(0).max(1_000_000).optional(),
});

export async function PUT(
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
  const parsed = updateSchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Dados do produto inválidos.' },
      { status: 400 },
    );
  }

  try {
    await updateProduct({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      role: result.session.user.role,
      productId: id,
      name: parsed.data.name,
      sku: parsed.data.sku,
      barcode: parsed.data.barcode ?? null,
      categoryId: parsed.data.categoryId ?? null,
      unit: parsed.data.unit,
      requiresPrescription: parsed.data.requiresPrescription,
      taxRate: parsed.data.taxRate,
      purchasePrice: parsed.data.purchasePrice,
      salePrice: parsed.data.salePrice,
      minStock: parsed.data.minStock,
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof ProductError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[products] falha ao atualizar', error);
    return NextResponse.json(
      { error: 'Não foi possível atualizar o produto.' },
      { status: 500 },
    );
  }
}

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
