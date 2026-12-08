import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { writeAudit } from '@/lib/audit';
import { decryptSecret } from '@/lib/crypto';
import { servicePool } from '@/lib/db';
import { getSession } from '@/lib/session';
import { verifyTotp } from '@/lib/totp';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  code: z.string().min(6).max(10),
});

export async function POST(request: NextRequest) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Código inválido.' }, { status: 400 });
  }

  const { rows } = await servicePool().query<{ mfa_secret_enc: string | null }>(
    'SELECT mfa_secret_enc FROM users WHERE id = $1',
    [session.user.id],
  );

  const encrypted = rows[0]?.mfa_secret_enc;

  if (!encrypted) {
    return NextResponse.json(
      { error: 'Gere primeiro o segredo de 2FA.' },
      { status: 409 },
    );
  }

  const secret = decryptSecret(encrypted);

  if (!verifyTotp(secret, parsed.data.code)) {
    await writeAudit({
      tenantId: session.user.tenantId,
      actorUserId: session.user.id,
      actorRole: session.user.role,
      action: 'auth.mfa_failed',
      entity: 'user',
      entityId: session.user.id,
    });

    return NextResponse.json({ error: 'Código inválido.' }, { status: 401 });
  }

  await servicePool().query(
    'UPDATE users SET mfa_enabled = true, mfa_enforced = true WHERE id = $1',
    [session.user.id],
  );

  await servicePool().query(
    'UPDATE sessions SET mfa_verified = true WHERE id = $1',
    [session.id],
  );

  await writeAudit({
    tenantId: session.user.tenantId,
    actorUserId: session.user.id,
    actorRole: session.user.role,
    action: 'auth.mfa_enabled',
    entity: 'user',
    entityId: session.user.id,
  });

  return NextResponse.json({ ok: true, redirect: '/dashboard' });
}
