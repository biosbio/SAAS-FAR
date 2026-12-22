import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }

  return NextResponse.json({
    mfaEnabled: session.user.mfaEnabled,
    mfaEnforced: session.user.mfaEnforced,
    mfaVerified: session.mfaVerified,
    mustChangePassword: session.user.mustChangePassword,
    email: session.user.email,
  });
}
