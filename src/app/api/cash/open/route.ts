import { NextResponse } from 'next/server';
import { CashError, openCashSession } from '@/lib/cash';
import { guard, isFailure } from '@/lib/guard';

export const dynamic = 'force-dynamic';

export async function POST() {
  const result = await guard('cash.close');

  if (isFailure(result)) return result.response;

  try {
    const session = await openCashSession(
      result.session.user.tenantId,
      result.session.user.id,
    );

    return NextResponse.json({ ok: true, session }, { status: 201 });
  } catch (error) {
    if (error instanceof CashError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }

    console.error('[cash] falha ao abrir', error);
    return NextResponse.json(
      { error: 'Não foi possível abrir a caixa.' },
      { status: 500 },
    );
  }
}
