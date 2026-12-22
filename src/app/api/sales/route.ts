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
  discountReason: z.string().trim().max(300).nullish(),
  change: z.number().min(0).max(100_000_000).optional(),
  customerId: idSchema.nullish(),
  localId: z.string().max(120).nullish(),
  terminalCreatedAt: z.string().max(40).nullish(),
  creatorUserId: idSchema.nullish(),
  catalogCacheSavedAt: z.string().max(40).nullish(),
  prescription: z
    .object({
      doctorName: z.string().trim().max(120).nullish(),
      doctorLicense: z.string().trim().max(60).nullish(),
      issuedAt: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullish(),
      notes: z.string().trim().max(500).nullish(),
      photoPresented: z.boolean().nullish(),
    })
    .nullish(),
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
      role: result.session.user.role,
      items: parsed.data.items,
      payments: parsed.data.payments.map((payment) => ({
        ...payment,
        reference: payment.reference ?? null,
      })),
      discount: parsed.data.discount,
      discountReason: parsed.data.discountReason ?? null,
      change: parsed.data.change ?? 0,
      customerId: parsed.data.customerId ?? null,
      localId: parsed.data.localId ?? null,
      terminalCreatedAt: parsed.data.terminalCreatedAt ?? null,
      creatorUserId: parsed.data.creatorUserId ?? null,
      prescription: parsed.data.prescription
        ? {
            doctorName: parsed.data.prescription.doctorName ?? null,
            doctorLicense: parsed.data.prescription.doctorLicense ?? null,
            issuedAt: parsed.data.prescription.issuedAt ?? null,
            notes: parsed.data.prescription.notes ?? null,
            photoPresented: parsed.data.prescription.photoPresented ?? false,
          }
        : null,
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
