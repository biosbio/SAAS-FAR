import { NextResponse } from 'next/server';
import { encryptSecret } from '@/lib/crypto';
import { servicePool } from '@/lib/db';
import { getSession } from '@/lib/session';
import { generateSecret, otpauthUrl } from '@/lib/totp';

export const dynamic = 'force-dynamic';

export async function POST() {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }

  if (session.user.mfaEnabled) {
    return NextResponse.json(
      { error: 'A autenticação em dois passos já está ativa.' },
      { status: 409 },
    );
  }

  const secret = generateSecret();

  await servicePool().query(
    'UPDATE users SET mfa_secret_enc = $1 WHERE id = $2',
    [encryptSecret(secret), session.user.id],
  );

  return NextResponse.json({
    secret,
    otpauth: otpauthUrl(secret, session.user.email),
  });
}
