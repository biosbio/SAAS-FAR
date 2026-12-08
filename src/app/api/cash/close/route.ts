import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { CashError, closeCashSession } from '@/lib/cash';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  counted: z.record(z.string(), z.number().min(0).max(1_000_000_000)),
  notes: z.string().max(500).nullish(),
});

export async function POST(request: NextRequest) {
  const result = await guard('cash.close');

  if (isFailure(result)) return result.response;

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  try {
    const summary = await closeCashSession({
      tenantId: result.session.user.tenantId,
      userId: result.session.user.id,
      counted: parsed.data.counted,
      notes: parsed.data.notes ?? null,
    });

    return NextResponse.json({ ok: true, ...summary });
  } catch (error) {
    if (error instanceof CashError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[cash] falha ao fechar', error);
    return NextResponse.json(
      { error: 'Não foi possível fechar a caixa.' },
      { status: 500 },
    );
  }
}
