import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { listSupportRequestsForTenant } from '@/lib/support';

export const dynamic = 'force-dynamic';

/** Pedidos de suporte recebidos pela farmácia do administrador. */
export async function GET() {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }
  if (
    !session.mfaVerified ||
    session.user.role !== 'pharmacy_admin' ||
    !session.user.tenantId
  ) {
    return NextResponse.json(
      { error: 'Apenas o administrador da farmácia pode ver os pedidos.' },
      { status: 403 },
    );
  }

  const requests = await listSupportRequestsForTenant(session.user.tenantId);
  return NextResponse.json(
    { requests },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
