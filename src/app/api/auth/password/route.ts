import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { writeAudit } from '@/lib/audit';
import { servicePool } from '@/lib/db';
import { hashPassword, passwordPolicy, verifyPassword } from '@/lib/password';
import { revokeAllSessions, SESSION_COOKIE, sessionCookieOptions } from '@/lib/session';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(12).max(200),
});

export async function POST(request: NextRequest) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
  }

  const json = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(json);

  if (!parsed.success) {
    return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  }

  const { rows } = await servicePool().query<{ password_hash: string }>(
    'SELECT password_hash FROM users WHERE id = $1',
    [session.user.id],
  );

  if (!rows[0]) {
    return NextResponse.json({ error: 'Conta inexistente.' }, { status: 404 });
  }

  const valid = await verifyPassword(
    parsed.data.currentPassword,
    rows[0].password_hash,
  );

  if (!valid) {
    return NextResponse.json(
      { error: 'A palavra-passe atual não confere.' },
      { status: 401 },
    );
  }

  const policy = passwordPolicy(parsed.data.newPassword);
  if (policy) {
    return NextResponse.json({ error: policy }, { status: 400 });
  }

  if (parsed.data.newPassword === parsed.data.currentPassword) {
    return NextResponse.json(
      { error: 'A nova palavra-passe deve ser diferente da atual.' },
      { status: 400 },
    );
  }

  const hash = await hashPassword(parsed.data.newPassword);

  await servicePool().query(
    `UPDATE users
        SET password_hash = $2, password_changed_at = now(),
            failed_attempts = 0, locked_until = NULL
      WHERE id = $1`,
    [session.user.id, hash],
  );

  await revokeAllSessions(session.user.id);

  await writeAudit({
    tenantId: session.user.tenantId,
    actorUserId: session.user.id,
    actorRole: session.user.role,
    action: 'auth.password_changed',
    entity: 'user',
    entityId: session.user.id,
  });

  const response = NextResponse.json({ ok: true, redirect: '/login' });
  response.cookies.set(SESSION_COOKIE, '', sessionCookieOptions(0));

  return response;
}
